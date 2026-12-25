/**
 * process-kit-full-check.test.mjs — story 99.5: the full check, `kit/core/.saen/full-check.mjs`.
 *
 * Two kinds of test, and they never mix:
 * - `[fixture]` tests import the script and call `main` in this process with a made-up system, or call its pure
 *   functions. Their `startRunner` only writes down the call, so nothing is started; `process.kill` is blocked here.
 * - `[real]` tests run the script only through `tests/fixtures/kit/full-check/wrapper.mjs`, which adds a guard to every
 *   signal (only the test's own processes, by a token on their command line; SIGKILL only where a test allows it)
 *   and writes each one down. The check is always `stand-in.cjs`, which ends by itself within 40 seconds. A test
 *   never signals anything: after each test, it waits until every process it started has ended by itself.
 *
 * Story 104.4: the runner runs the check under a broker lease of class `final` (leases/ in the test's state folder).
 *
 * Each test has its own temporary repo and its own SAEN_STATE_DIR, inside a folder that test made; after the last
 * test, nothing in the real `~/.saen-kit` may name one of this file's temporary folders.
 */
import { describe, it, expect, afterAll, afterEach, beforeAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { cpus as osCpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import nodeProcess from 'node:process'
import { pathToFileURL } from 'node:url'
import { REAL_STATE, tracesOf } from '../fixtures/kit/real-state.mjs'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_FULL_CHECK_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'full-check.mjs')
const LEDGER_SCRIPT = join(REPO, 'kit', 'core', '.saen', 'run-ledger.mjs')
/** 119.15 (R33): the tools line start prints first (owed.mjs nodeCheck), in a repo that asks for no Python. */
const TOOLS = `full-check: tools: node ${process.versions.node} (${process.execPath}), python: not asked\n`
const FIXTURES = join(__dirname, '..', 'fixtures', 'kit', 'full-check')
const WRAPPER = join(FIXTURES, 'wrapper.mjs')
const STAND_IN = join(FIXTURES, 'stand-in.cjs')
const MIB = 1024 * 1024
const LINUX = process.platform === 'linux'

// eslint-disable-line @typescript-eslint/no-explicit-any

// ── safety: the real state folder, and no signal from this process ───────────

// The real state folder is the user's own and can change while the tests run: only what belongs to this file
// counts (tests/fixtures/kit/real-state.mjs).

const kills = []
nodeProcess.kill = ((...args) => {
  kills.push(args)
  throw new Error('process.kill is blocked in these tests')
})

const scratch = []
function temp(prefix = 'kit-full-check-') {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(dir)
  return dir
}
const HOME = temp('kit-full-check-home-')
const ENV = { PATH: process.env.PATH ?? '', HOME, XDG_CONFIG_HOME: HOME, TMPDIR: tmpdir(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }

function git(dir, ...args) {
  const ran = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.file.allow=always', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: ENV,
  })
  if (ran.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${ran.stderr}`)
  return ran.stdout.trim()
}

/** Whether a process of this test (its token on its command line) is still there. */
function ours(pid, token) {
  try {
    if (LINUX) {
      const stat = readFileSync(`/proc/${pid}/stat`, 'latin1')
      if (/^\d+ \([^]*\) [ZXx] /.test(stat)) return false
      return readFileSync(`/proc/${pid}/cmdline`, 'latin1').includes(token)
    }
    const ran = spawnSync('/bin/ps', ['-ww', '-p', String(pid), '-o', 'stat=', '-o', 'command='], { encoding: 'latin1', env: {} })
    return ran.status === 0 && !ran.stdout.trim().startsWith('Z') && ran.stdout.includes(token)
  } catch {
    return false
  }
}
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const readJsonLines = (path) =>
  existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []

// ── a lab: one repo, one state folder, one token ─────────────────────────────

const labs = []

class Lab {
  dir = temp()
  /** Its own; a test of two repos on one computer gives the second the first one's */
  state = join(this.dir, 'state')
  token = `kit-test-${randomUUID()}`
  repo
  configPath = join(this.dir, 'config.json')
  #plans = 0

  constructor(settings = {}, verifyPr = null, config = {}) {
    labs.push(this)
    this.repo = join(this.dir, 'repo')
    mkdirSync(join(this.repo, '.saen'), { recursive: true })
    git(this.repo, 'init', '-q', '-b', 'main')
    this.settings(settings, verifyPr ?? this.check({ life: 300 }))
    this.config(config)
  }

  /** Writes and commits the settings. */
  settings(settings, verifyPr, repo = this.repo) {
    const text = JSON.stringify({ optIn: { agentLimits: true }, commands: { verifyPr }, ...settings })
    writeFileSync(join(repo, '.saen', 'process.json'), text)
    git(repo, 'add', '-A')
    git(repo, 'commit', '-qm', `settings ${this.#plans}`)
  }

  config(extra) {
    writeFileSync(this.configPath, JSON.stringify({ script: SCRIPT, token: this.token, ...extra }))
  }

  /** A command that runs the stand-in with this plan. */
  check(plan, name = `plan-${(this.#plans += 1)}`) {
    const path = join(this.dir, `${name}.json`)
    writeFileSync(path, JSON.stringify(plan))
    return `node '${STAND_IN}' ${this.token} '${path}'`
  }

  /** Writes a plan file only (for a child). Returns its file name. */
  plan(plan, name = `child-${(this.#plans += 1)}`) {
    writeFileSync(join(this.dir, `${name}.json`), JSON.stringify(plan))
    return `${name}.json`
  }

  run(args, env = {}, cwd = this.repo) {
    const ran = spawnSync(process.execPath, [WRAPPER, this.configPath, this.token, ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...ENV, ...env, SAEN_STATE_DIR: this.state },
      timeout: 90_000,
    })
    expect(ran.error, 'the command ended on its own').toBeUndefined()
    expect(ran.stderr, 'no stack trace').not.toMatch(/\n {4}at |ERR_/)
    return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr }
  }

  runAsync(args, cwd = this.repo) {
    return new Promise((done) => {
      const child = spawn(process.execPath, [WRAPPER, this.configPath, this.token, ...args], {
        cwd,
        env: { ...ENV, SAEN_STATE_DIR: this.state },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (data) => (stdout += data))
      child.stderr.on('data', (data) => (stderr += data))
      child.on('exit', (status) => done({ status, stdout, stderr }))
    })
  }

  /** Every run folder: { id, path, files }. */
  runs() {
    const top = join(this.state, 'checks')
    if (!existsSync(top)) return []
    return readdirSync(top).flatMap((repoId) =>
      readdirSync(join(top, repoId)).map((id) => {
        const path = join(top, repoId, id)
        const files = {}
        for (const name of readdirSync(path)) {
          if (['record', 'started', 'result', 'queued'].includes(name)) {
            try {
              files[name] = JSON.parse(readFileSync(join(path, name), 'utf8'))
            } catch {
              files[name] = 'bad'
            }
          } else files[name] = true
        }
        return { id, path, files }
      }),
    )
  }
  one() {
    const runs = this.runs()
    expect(runs).toHaveLength(1)
    return runs[0]
  }
  reports = () => readdirSync(this.dir).filter((name) => /^report-\d+\.json$/.test(name)).map((name) => JSON.parse(readFileSync(join(this.dir, name), 'utf8')))
  ends = () => readdirSync(this.dir).filter((name) => /^end-\d+\.json$/.test(name)).map((name) => ({ pid: Number(/\d+/.exec(name) [0]), ...JSON.parse(readFileSync(join(this.dir, name), 'utf8')) }))
  signals = () => readJsonLines(join(this.dir, 'signals.jsonl'))
  pssReads = () => readJsonLines(join(this.dir, 'pss-reads.jsonl')).length
  pids = () => [...this.reports().map((one) => one.pid), ...readJsonLines(join(this.dir, 'runners.jsonl')).map((one) => one.pid)]

  /** Waits until `count` stand-ins have reported. */
  async reported(count = 1, ms = 20_000) {
    const end = Date.now() + ms
    while (this.reports().length < count && Date.now() < end) await sleep(50)
    return this.reports()
  }

  /** Waits until every process of this lab has ended by itself. */
  async settle(ms = 50_000) {
    const end = Date.now() + ms
    let left = this.pids().filter((pid) => ours(pid, this.token))
    while (left.length > 0 && Date.now() < end) {
      await sleep(200)
      left = this.pids().filter((pid) => ours(pid, this.token))
    }
    return left
  }
}

afterEach(async () => {
  const left = []
  for (const lab of labs.splice(0)) left.push(...(await lab.settle()))
  expect(left, 'every process a test started has ended by itself').toEqual([])
  expect(kills.splice(0), 'nothing in this process reached process.kill').toEqual([])
}, 120_000)
afterAll(() => {
  expect(tracesOf(REAL_STATE, scratch), "nothing in the real state folder is this file's").toEqual([])
  for (const dir of scratch) {
    try {
      chmodSync(dir, 0o700)
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // a folder of the OS's temp folder: it is left
    }
  }
})

/** A free port on 127.0.0.1, for a stand-in that listens. */
function freePort() {
  return new Promise((done) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => done(port))
    })
  })
}

// ── in-process: the script's own functions ───────────────────────────────────

let api
let ledger
beforeAll(async () => {
  api = (await import(/* @vite-ignore */ pathToFileURL(SCRIPT).href))
  ledger = (await import(/* @vite-ignore */ pathToFileURL(LEDGER_SCRIPT).href))
})

/** `main` in this process, with a system that starts nothing. */
async function inProcess(lab, args, extra = {}) {
  let stdout = ''
  let stderr = ''
  const runners = []
  const system = {
    ...api.SYSTEM,
    cwd: () => lab.repo,
    stateDir: () => lab.state,
    out: (text) => (stdout += text),
    err: (text) => (stderr += text),
    startRunner: (list) => {
      runners.push(list)
      return undefined
    },
    signal: () => {
      throw new Error('no signal in a fixture test')
    },
    ...extra,
  }
  const status = await api.main(args, system)
  return { status, stdout, stderr, runners }
}

// ── the suites ───────────────────────────────────────────────────────────────

describe('refusals', () => {
  const refusedAndNothingWritten = (run, lab, why) => {
    expect(run.stderr).toMatch(why)
    expect(run.status).toBe(3)
    expect(run.runners).toEqual([])
    expect(existsSync(lab.state), 'nothing is written').toBe(false)
  }

  it('[fixture] the switch off in HEAD, or on only in the work tree', async () => {
    const lab = new Lab({ optIn: { agentLimits: false } })
    refusedAndNothingWritten(await inProcess(lab, ['start']), lab, /refused: optIn\.agentLimits is off in HEAD/)
    const settings = JSON.parse(readFileSync(join(lab.repo, '.saen', 'process.json'), 'utf8'))
    settings.optIn.agentLimits = true
    writeFileSync(join(lab.repo, '.saen', 'process.json'), JSON.stringify(settings))
    git(lab.repo, 'update-index', '--assume-unchanged', '.saen/process.json') // only so that the clean check is not the one that refuses
    const run = await inProcess(lab, ['start'])
    expect(run.stderr).toMatch(/refused: optIn\.agentLimits is off in HEAD|the work tree is not clean/)
    expect(run.status).toBe(3)
    expect(existsSync(lab.state)).toBe(false)
  })

  it('[fixture] settings in error', async () => {
    const lab = new Lab({ optIn: { agentLimits: 'yes' } })
    refusedAndNothingWritten(await inProcess(lab, ['start']), lab, /refused: the settings in HEAD are in error/)
  })

  it('[fixture] a work tree that is not clean: an edit, a staged file, an untracked file', async () => {
    const lab = new Lab()
    writeFileSync(join(lab.repo, 'new.txt'), 'x')
    refusedAndNothingWritten(await inProcess(lab, ['start']), lab, /refused: the work tree is not clean/)
    git(lab.repo, 'add', 'new.txt')
    refusedAndNothingWritten(await inProcess(lab, ['start']), lab, /refused: the work tree is not clean/)
    git(lab.repo, 'commit', '-qm', 'new')
    writeFileSync(join(lab.repo, 'new.txt'), 'y')
    refusedAndNothingWritten(await inProcess(lab, ['start']), lab, /refused: the work tree is not clean/)
  })

  it('[fixture] a detached HEAD', async () => {
    const lab = new Lab()
    git(lab.repo, 'checkout', '-q', '--detach')
    refusedAndNothingWritten(await inProcess(lab, ['start']), lab, /refused: HEAD is detached/)
  })

  it('[fixture] a placeholder with no value is refused; a bad value is a bad argument', async () => {
    const lab = new Lab({}, 'echo {story} {port}')
    refusedAndNothingWritten(await inProcess(lab, ['start', '--port', '4000']), lab, /refused: commands\.verifyPr needs --story/)
    refusedAndNothingWritten(await inProcess(lab, ['start', '--story', '99.5']), lab, /refused: commands\.verifyPr needs --port/)
    for (const bad of [['--story', 'a;b'], ['--story', '$(id)'], ['--story', "a'b"], ['--story', 'a\nb'], ['--port', '0'], ['--port', '65536'], ['--port', '1;2'], ['--story', '']]) {
      const run = await inProcess(lab, ['start', ...bad, ...(bad[0] === '--story' ? ['--port', '4000'] : ['--story', 's'])])
      expect(run.status, JSON.stringify(bad)).toBe(2)
      expect(run.stderr).not.toContain(bad[1] || '\0')
      expect(run.runners).toEqual([])
      expect(existsSync(lab.state)).toBe(false)
    }
  })

  it('[fixture] a system that is not supported: every command', async () => {
    const lab = new Lab()
    for (const command of ['start', 'wait', 'status', 'stop']) {
      const run = await inProcess(lab, [command], { platform: 'win32' })
      expect(run.status).toBe(3)
      expect(run.stderr).toMatch(/not supported on win32/)
    }
    expect(existsSync(lab.state)).toBe(false)
  })

  it('[fixture] commands.verifyPr missing in HEAD', async () => {
    const lab = new Lab()
    writeFileSync(join(lab.repo, '.saen', 'process.json'), JSON.stringify({ optIn: { agentLimits: true } }))
    git(lab.repo, 'commit', '-qam', 'no command')
    refusedAndNothingWritten(await inProcess(lab, ['start']), lab, /refused: commands\.verifyPr is missing in HEAD/)
  })

  it('[fixture] wait, status and stop with no run to use exit 3, and signal nothing', async () => {
    const lab = new Lab()
    for (const command of ['wait', 'status', 'stop']) {
      const signals = []
      const run = await inProcess(lab, [command], { signal: (...args) => signals.push(args) })
      expect(run.status, command).toBe(3)
      expect(run.stderr).toMatch(/there is no run to use/)
      expect(signals).toEqual([])
    }
  })

  it('[fixture] bad arguments exit 2', async () => {
    const lab = new Lab()
    const id = 'w000000000000-20260101T000000000-00000000'
    const commit = 'a'.repeat(40)
    for (const args of [[], ['go'], ['start', '--run', 'x'], ['wait', '--story', 's'], ['status', '--run'], ['start', '--story', 'a', '--story', 'b'], ['stop', '--run', '../x'], ['_runner'], ['_runner', '--run', id], ['_runner', '--commit', commit]]) {
      expect((await inProcess(lab, args)).status, JSON.stringify(args)).toBe(2)
    }
  })
})

describe('the same check', () => {
  it('[real] the command is HEAD’s, byte for byte, with only its placeholders filled; it gets start’s environment, which is never saved', async () => {
    const lab = new Lab()
    const path = join(lab.dir, 'same.json')
    writeFileSync(path, JSON.stringify({ life: 200 }))
    const command = `node '${STAND_IN}' ${lab.token} '${path}' 'a  b' "éß" {story} {port} '{story}x' '{port}x'`
    mkdirSync(join(lab.repo, 'inner'))
    writeFileSync(join(lab.repo, 'inner', 'keep.txt'), 'x')
    lab.settings({}, command)
    // started from a folder inside the repo: the check still runs from the top folder
    const secret = `kit-secret-${randomUUID()}`
    const started = lab.run(['start', '--story', '99.5', '--port', '4100'], { KIT_TEST_ENV: secret, TURBO_FORCE: 'true' }, join(lab.repo, 'inner'))
    expect(started.status, started.stderr).toBe(0)
    expect(lab.run(['wait']).status).toBe(0)
    const [report] = lab.reports()
    expect(report.argv).toEqual([lab.token, path, 'a  b', 'éß', '99.5', '4100', '99.5x', '4100x'])
    expect(report.env).toBe(secret)
    expect(report.cwd).toBe(lab.repo)
    const filled = command.replaceAll('{story}', '99.5').replaceAll('{port}', '4100')
    const { files, path: folder } = lab.one()
    expect(files.record.commandHash).toBe(createHash('sha256').update(filled).digest('hex'))
    for (const name of readdirSync(folder)) expect(readFileSync(join(folder, name), 'utf8')).not.toContain(secret)
    expect(started.stdout + lab.run(['status']).stdout).not.toContain(lab.token)
  }, 60_000)

  it('[real] a commit, a new file or a detached HEAD after start but before the command is refused, and nothing runs', async () => {
    const changes = {
      commit: (repo) => {
        writeFileSync(join(repo, 'late.txt'), 'x')
        git(repo, 'add', 'late.txt')
        git(repo, 'commit', '-qm', 'late')
      },
      'new file': (repo) => writeFileSync(join(repo, 'late.txt'), 'x'),
      detached: (repo) => git(repo, 'checkout', '-q', '--detach'),
    }
    for (const [name, change] of Object.entries(changes)) {
      const lab = new Lab()
      // the change lands after start's own check and before the runner's
      const run = await inProcess(lab, ['start'], {
        startRunner: (list) => {
          change(lab.repo)
          const env = { ...ENV, SAEN_STATE_DIR: lab.state }
          const { pid } = spawn(process.execPath, [WRAPPER, lab.configPath, lab.token, '_runner', ...list], { cwd: lab.repo, detached: true, stdio: 'ignore', env })
          writeFileSync(join(lab.dir, 'runners.jsonl'), `${JSON.stringify({ pid })}\n`, { flag: 'a' })
          return pid
        },
      })
      expect(run.status, `${name}: ${run.stderr}`).toBe(3)
      expect(run.stderr).toMatch(/refused: the work tree changed before the check started/)
      expect(lab.reports()).toEqual([])
      expect(lab.one().files.result.state).toBe('refused')
      // the refused run, named: its status is refused, exit 3
      const status = lab.run(['status', '--run', lab.one().id])
      expect([word(status), status.status], name).toEqual(['refused', 3])
    }
  }, 60_000)
})

// ── helpers for real runs ────────────────────────────────────────────────────

/** The first line after `state folder:`, without the mark that ends it. */
const word = (run) => run.stdout.split('\n')[1]?.replace(/ \(state folder overridden\)$/, '')
const runIdOf = (run) => /(w[0-9a-f]{12}-\d{8}T\d{9}-[0-9a-f]{8})/.exec(run.stdout + run.stderr)?.[1] ?? ''

/** Starts the lab's check, then waits for it. */
function startAndWait(lab, args = []) {
  const started = lab.run(['start', ...args])
  expect(started.status, started.stderr).toBe(0)
  return { started, waited: lab.run(['wait']) }
}

/** A lab whose check follows this plan. */
function labWith(plan, settings = {}, config = {}) {
  const lab = new Lab(settings, null, config)
  lab.settings(settings, lab.check(plan))
  return lab
}

const endOf = (lab, pid) => lab.ends().find((one) => one.pid === pid)?.why
async function ended(lab, pid, ms = 45_000) {
  const end = Date.now() + ms
  while (endOf(lab, pid) === undefined && Date.now() < end) await sleep(100)
  return endOf(lab, pid)
}

/** The ids the script uses for this lab's repo and worktree. */
function idsOf(lab, top = lab.repo) {
  const sha = (text) => createHash('sha256').update(text).digest('hex')
  return { repoId: sha(realpathSync(join(lab.repo, '.git'))), here: `w${sha(top).slice(0, 12)}` }
}

/** Saves a made-up run in the lab's state folder, with run-ledger.mjs's own saveOnce. */
function forge(lab, files, id, repoId) {
  const ids = idsOf(lab)
  const runId = id ?? `${ids.here}-20260101T000000000-${randomUUID().slice(0, 8)}`
  const state = ledger.openState({ ...ledger.SYSTEM, stateDir: () => lab.state })
  for (const [name, value] of Object.entries(files)) {
    const text = typeof value === 'string' ? value : JSON.stringify({ id: runId, ...value })
    expect(ledger.saveOnce(state, `checks/${repoId ?? ids.repoId}/${runId}/${name}`, text)).toBe(true)
  }
  return runId
}

/** A stand-in that the test starts itself, in its own group: outside any check. */
async function outsider(lab, plan) {
  const before = lab.reports().length
  const path = join(lab.dir, `outside-${randomUUID().slice(0, 8)}.json`)
  writeFileSync(path, JSON.stringify(plan))
  spawn(process.execPath, [STAND_IN, lab.token, path], { detached: true, stdio: 'ignore', env: ENV }).unref()
  // Wait for this stand-in's own report: on a busy machine its child can report first, or it can take over 20 s.
  const end = Date.now() + 60_000
  let mine
  for (let want = before + 1; mine === undefined && Date.now() < end; want += 1) {
    mine = (await lab.reported(want, end - Date.now())).find((one) => one.argv[1] === path)
  }
  if (mine === undefined) throw new Error(`the outside stand-in ${path} did not report within 60 s`)
  return mine
}

function recordOf(lab, identity, extra = {}) {
  const ids = idsOf(lab)
  return {
    repoId: ids.repoId,
    top: lab.repo,
    commit: git(lab.repo, 'rev-parse', 'HEAD'),
    tree: git(lab.repo, 'rev-parse', 'HEAD^{tree}'),
    commandHash: '0'.repeat(64),
    timeoutMinutes: 1,
    memoryLimit: 1024,
    lowered: false,
    runner: identity,
    at: Date.now(),
    ...extra,
  }
}

describe('results', () => {
  it('[real] passed: the command exited 0, nothing changed and nothing is left', async () => {
    const { waited } = startAndWait(labWith({ life: 200, says: 'FAILED\n' }))
    expect(word(waited)).toBe('passed')
    expect(waited.status).toBe(0)
    expect(waited.stdout).toContain('exit code: 0')
  }, 60_000)

  it('[real] failed: another exit code; a log that says passed with exit 1; a signal; a program that cannot start', async () => {
    for (const [plan, code] of [[{ life: 100, exit: 3 }, '3'], [{ life: 100, exit: 1, says: 'PASS\npassed\n' }, '1'], [{ life: 5000, self: 'SIGKILL' }, null]]) {
      const lab = labWith(plan)
      const { waited } = startAndWait(lab)
      expect(word(waited), JSON.stringify(plan)).toBe('failed')
      expect(waited.status).toBe(1)
      if (code) expect(waited.stdout).toContain(`exit code: ${code}`)
      expect(waited.stdout).not.toMatch(/PASS/)
    }
    const lab = new Lab({}, '/nonexistent-kit-test/program')
    const { waited } = startAndWait(lab)
    expect(word(waited)).toBe('failed')
    expect(waited.stdout).toContain('exit code: 127')
  }, 90_000)

  it('[real] changed: a tracked file edited, an untracked file left, a new commit', async () => {
    for (const plan of [{ edit: 'tracked.txt' }, { untracked: 'left.txt' }, { edit: 'tracked.txt', commit: true }]) {
      const lab = new Lab()
      writeFileSync(join(lab.repo, 'tracked.txt'), 'a\n')
      lab.settings({}, lab.check({ life: 100, ...plan }))
      const { waited } = startAndWait(lab)
      expect(word(waited), JSON.stringify(plan)).toBe('changed')
      expect(waited.status).toBe(1)
    }
  }, 90_000)

  it('[real] incomplete: a child that ignores SIGTERM is named and left running, with no SIGKILL', async () => {
    const lab = new Lab()
    lab.settings({}, lab.check({ life: 100, child: lab.plan({ life: 13_000, ignores: true }) }))
    const { waited } = startAndWait(lab)
    expect(word(waited)).toBe('incomplete')
    expect(waited.status).toBe(1)
    const child = (await lab.reported(2)).find((one) => one.parent !== 0 && !waited.stdout.includes(`still running: ${one.parent} `))
    expect(waited.stdout).toMatch(/still running: \d+ node/)
    expect(lab.signals().filter((one) => one.name === 'SIGKILL')).toEqual([])
    expect(await ended(lab, child.pid)).toBe('life')
  }, 90_000)

  it('[fixture] the order when more than one fits', () => {
    const ok = { code: 0, signal: null, error: false }
    const bad = { code: 1, signal: null, error: false }
    const base = { refused: false, stop: null, exit: ok, left: [], gitFailed: false, same: true }
    const left = [{ pid: 5 }]
    expect(api.decide(base)).toBe('passed')
    expect(api.decide({ ...base, refused: true, stop: 'cancelled' })).toBe('refused')
    expect(api.decide({ ...base, stop: 'cancelled', exit: bad, left })).toBe('cancelled')
    expect(api.decide({ ...base, stop: 'timed-out', exit: bad, left })).toBe('timed-out')
    expect(api.decide({ ...base, stop: 'over-memory', exit: bad, left })).toBe('over-memory')
    expect(api.decide({ ...base, exit: bad, left, same: false })).toBe('failed')
    expect(api.decide({ ...base, exit: { code: null, signal: 'SIGKILL', error: false } })).toBe('failed')
    expect(api.decide({ ...base, exit: { code: null, signal: null, error: true } })).toBe('failed')
    expect(api.decide({ ...base, exit: null })).toBe('failed')
    expect(api.decide({ ...base, left, same: false })).toBe('incomplete')
    expect(api.decide({ ...base, left: null })).toBe('incomplete')
    expect(api.decide({ ...base, gitFailed: true, same: false })).toBe('incomplete')
    expect(api.decide({ ...base, same: false })).toBe('changed')
  })

  it('[fixture] start: no answer from the runner in 30 seconds exits 1 and names the run', async () => {
    const lab = new Lab()
    let clock = 0
    const run = await inProcess(lab, ['start'], {
      startRunner: () => 999_999_999,
      now: () => clock,
      sleep: async () => {
        clock += 1000
      },
    })
    expect(run.status).toBe(1)
    expect(run.stderr).toMatch(/no answer from the runner within 30 seconds: run w[0-9a-f]{12}-/)
    expect(clock).toBeGreaterThanOrEqual(30_000)
    expect(clock).toBeLessThan(32_000)
  })

  it('[real] a result that is broken, has a wrong field, or is for another run, and a leftover draft: incomplete, never passed', async () => {
    const lab = new Lab()
    const at = Date.now() - 60_000
    const record = recordOf(lab, deadIdentity())
    const results = [
      'not a result\n',
      JSON.stringify({ id: 'w000000000000-20260101T000000000-00000000', state: 'passed', seconds: 1, left: [] }),
      { state: 'great', seconds: 1, left: [] },
      { state: 'passed', seconds: 1, left: 'none' },
      { state: 'passed', seconds: 'one', left: [] },
    ]
    for (const result of results) {
      const id = forge(lab, { record, started: { at }, result })
      const status = lab.run(['status', '--run', id])
      expect(word(status), JSON.stringify(result)).toBe('incomplete')
      expect(status.status).toBe(1)
    }
    const id = forge(lab, { record, started: { at } })
    const folder = join(lab.state, 'checks', idsOf(lab).repoId, id)
    writeFileSync(join(folder, `.${randomUUID()}`), JSON.stringify({ id, state: 'passed', seconds: 1, left: [] }), { mode: 0o600 })
    expect(word(lab.run(['status', '--run', id]))).toBe('incomplete')
    // a passed result under a record for another run, or of another worktree's top folder: incomplete
    const passed = { state: 'passed', seconds: 1, left: [] }
    for (const [name, extra] of [['another run', { id: 'w000000000000-20260101T000000000-00000000' }], ['another top', { top: '/kit-test/another-worktree' }]]) {
      const status = lab.run(['status', '--run', forge(lab, { record: { ...record, ...extra }, started: { at }, result: passed })])
      expect([word(status), status.status], name).toEqual(['incomplete', 1])
    }
    // `started` saved for another run: not this worktree's latest run, so there is none
    const fresh = new Lab()
    forge(fresh, { record: recordOf(fresh, deadIdentity()), started: { id: 'w000000000000-20260101T000000000-00000000', at }, result: passed })
    const latest = fresh.run(['status'])
    expect(latest.status, latest.stdout).toBe(3)
    expect(latest.stderr).toMatch(/there is no run to use/)
  }, 60_000)
})

describe('killed', () => {
  it('[real] before the record is saved: nothing to show, never passed', async () => {
    const lab = labWith({ life: 100 }, {}, { killAt: 'record', fastStart: true })
    const started = lab.run(['start'])
    expect(started.status).toBe(1)
    const id = runIdOf(started)
    expect(lab.runs().every((one) => one.files.record === undefined)).toBe(true)
    const status = lab.run(['status', '--run', id])
    expect(status.status).toBe(3)
    expect(status.stdout).not.toMatch(/passed/)
    expect(lab.reports()).toEqual([])
  }, 60_000)

  it('[real] before and after `started` is saved, while the command runs, and before the result gets its name: incomplete', async () => {
    for (const killAt of ['started', 'after-started', 'running', 'result']) {
      const lab = labWith(killAt === 'running' ? { life: 6000 } : { life: 100 }, {}, { killAt, fastStart: true, killDelayMs: 500 })
      const started = lab.run(['start'])
      const id = runIdOf(started)
      expect(started.status, killAt).toBe(killAt === 'started' ? 1 : 0)
      const waited = lab.run(['wait', '--run', id])
      expect(word(waited), killAt).toBe('incomplete')
      expect(waited.status).toBe(1)
      expect(lab.run(['status', '--run', id]).stdout).not.toMatch(/passed/)
      expect(lab.one().files.result, killAt).toBeUndefined()
      if (killAt === 'running') {
        const [check] = await lab.reported(1)
        expect(waited.stdout).toMatch(/still running: \d+/)
        expect(lab.signals()).toEqual([])
        expect(await ended(lab, check.pid)).toBe('life')
      }
      if (killAt === 'result') expect(Object.keys(lab.one().files).some((name) => name.startsWith('.'))).toBe(true)
    }
  }, 120_000)
})

describe('time limit', () => {
  // a quiet computer: since 1.8.2 the limit grows with the load (full-check-time.mjs scaleOf), and on a loaded one
  // 2 x 3 seconds plus the 10-second stop wait outlives the 14-second check, which then ends on its own unnamed
  const QUIET_TIME = { minuteMs: 1000, cpus: 4, loadavg: [0, 0, 0] }
  it('[real] a check that stops on SIGTERM is timed-out', async () => {
    const lab = labWith({ life: 20_000 }, { fullCheck: { timeoutMinutes: 2 } }, QUIET_TIME)
    const { waited } = startAndWait(lab)
    expect(word(waited)).toBe('timed-out')
    expect(waited.status).toBe(1)
    const [check] = lab.reports()
    expect(await ended(lab, check.pid)).toBe('term')
    expect(lab.signals().every((one) => one.name === 'SIGTERM' && one.sent)).toBe(true)
  }, 60_000)

  it('[real] one that ignores SIGTERM is timed-out, named and left running, with no SIGKILL', async () => {
    const lab = labWith({ life: 14_000, ignores: true }, { fullCheck: { timeoutMinutes: 2 } }, QUIET_TIME)
    const { waited } = startAndWait(lab)
    expect(word(waited)).toBe('timed-out')
    const [check] = lab.reports()
    expect(waited.stdout).toContain(`still running: `)
    expect(waited.stdout).toMatch(new RegExp(`still running: .*\\b${check.pid}\\b`))
    expect(lab.signals().filter((one) => one.name === 'SIGKILL')).toEqual([])
    expect(await ended(lab, check.pid)).toBe('life')
  }, 90_000)
})

describe('stopping', () => {
  it('[real] a child the check leaves behind is stopped, and the run passes', async () => {
    const lab = new Lab()
    lab.settings({}, lab.check({ life: 100, child: lab.plan({ life: 15_000 }) }))
    const { waited } = startAndWait(lab)
    expect(word(waited)).toBe('passed')
    const child = (await lab.reported(2)).find((one) => lab.ends().every((end) => end.pid !== one.pid) || endOf(lab, one.pid) === 'term')
    expect(await ended(lab, child.pid)).toBe('term')
  }, 60_000)

  it('[real] a standing service is never signalled: incomplete, named', async () => {
    const lab = new Lab()
    const port = await freePort()
    lab.settings({ standingServices: [{ port, name: 'kit test service' }] }, lab.check({ life: 300, child: lab.plan({ life: 6000, listen: port }) }))
    const { waited } = startAndWait(lab)
    expect(word(waited)).toBe('incomplete')
    expect(waited.stdout).toMatch(/still running: \d+/)
    expect(lab.signals()).toEqual([])
  }, 60_000)

  it('[real] stop: one SIGTERM to the runner only; cancelled; nothing left, exit 0', async () => {
    const lab = labWith({ life: 20_000 })
    expect(lab.run(['start']).status).toBe(0)
    await lab.reported(1)
    const stopped = lab.run(['stop'])
    expect(stopped.status, stopped.stdout).toBe(0)
    expect(stopped.stdout).toMatch(/asked the runner to stop\ncancelled/)
    const runner = lab.one().files.record.runner.pid
    const byStop = lab.signals().filter((one) => one.by === 'stop')
    expect(byStop).toEqual([{ pid: runner, name: 'SIGTERM', sent: true, why: null, by: 'stop' }])
    expect(lab.run(['status']).status).toBe(1)
  }, 60_000)

  it('[real] stop signals only a runner whose identity still matches: never a reused PID, PID 0, 1 or a negative one', async () => {
    const lab = new Lab()
    const other = await outsider(lab, { life: 4000 })
    const real = ledger.identity(other.pid)
    expect(real.is).toBe('running')
    const identity = { pid: real.pid, bootId: real.bootId, start: real.start, group: real.group, uid: real.uid }
    const runners = [
      { ...identity, start: `${identity.start}1` },
      { ...identity, group: identity.group + 1 },
      { ...identity, pid: 0, group: 0 },
      { ...identity, pid: 1, group: 1 },
      { ...identity, pid: -5, group: -5 },
    ]
    for (const runner of runners) {
      const id = forge(lab, { record: recordOf(lab, runner), started: { at: Date.now() } })
      const stopped = lab.run(['stop', '--run', id])
      expect(stopped.stdout).not.toMatch(/asked the runner/)
      expect(stopped.stdout).not.toMatch(/passed/)
    }
    expect(lab.signals()).toEqual([])
    expect(await ended(lab, other.pid)).toBe('life')
  }, 60_000)

  it.skipIf(!LINUX)('[fixture] stop: a runner that is another process at stop’s own read (its PID used again after the state was read) gets no signal', async () => {
    const lab = new Lab()
    const other = await outsider(lab, { life: 4000 })
    const real = ledger.identity(other.pid)
    const id = forge(lab, { record: recordOf(lab, { pid: real.pid, bootId: real.bootId, start: real.start, group: real.group, uid: real.uid }), started: { at: Date.now() } })
    // made-up process data: from the second read of its stat file on, the process has another start time
    const path = `/proc/${other.pid}/stat`
    let reads = 0
    const readFile = (file) => {
      const bytes = api.SYSTEM.readFile(file)
      if (file !== path || (reads += 1) < 2) return bytes
      const text = bytes.toString('latin1')
      const cut = text.lastIndexOf(') ') + 2
      const fields = text.slice(cut).split(' ')
      fields[19] = String(Number(fields[19]) + 1) // the start time, field 22
      return Buffer.from(text.slice(0, cut) + fields.join(' '), 'latin1')
    }
    const signals = []
    const stopped = await inProcess(lab, ['stop', '--run', id], { readFile, signal: (...args) => signals.push(args) })
    expect(reads, 'the state was read as running first').toBeGreaterThanOrEqual(2)
    expect(signals).toEqual([])
    expect(stopped.stdout).not.toMatch(/asked the runner|could not be asked/)
    expect(await ended(lab, other.pid)).toBe('life')
  }, 60_000)
})

// ── helpers for the later suites ─────────────────────────────────────────────

const sha = (text) => createHash('sha256').update(text).digest('hex')
const GIB = 2 ** 30
/** One line per printed line, both streams. */
const linesOf = (run) => `${run.stdout}${run.stderr}`.split('\n').filter((line) => line !== '').length
/** The identity of a process the test started, as a record holds it. */
function identityOf(pid) {
  const real = ledger.identity(pid)
  expect(real.is).toBe('running')
  return { pid: real.pid, bootId: real.bootId, start: real.start, group: real.group, uid: real.uid }
}
/** An identity no process has: its PID is past any PID the system gives. */
function deadIdentity() {
  const me = ledger.identity(nodeProcess.pid)
  return { pid: 2_147_480_000, group: 2_147_480_000, bootId: me.bootId, start: '1', uid: me.uid }
}
/** The environment of a test of the memory rule alone: no broker lease (story 104.4). */
const NO_BROKER = { SAEN_BROKER: 'off' }
/** The leases in a lab's state folder (broker.mjs's files), as their JSON. */
const leasesOf = (lab) => {
  const dir = join(lab.state, 'leases')
  return existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.json')).map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8'))) : []
}
/** A run id in a worktree whose top folder is `top`. */
const runIdIn = (top) => `w${sha(top).slice(0, 12)}-20260101T000000000-${randomUUID().slice(0, 8)}`
/** The session of a process (Linux). */
const sessionOf = (pid) => Number(readFileSync(`/proc/${pid}/stat`, 'latin1').replace(/^[^]*\) /, '').split(' ')[3])

describe('the story id rule', () => {
  it('[fixture] the copy in full-check.mjs is run-ledger.mjs’s rule, character for character (ruling F2)', () => {
    const rule = (path, name) => new RegExp(`^const ${name} = (/\\^.*?\\$/[a-z]*)`, 'm').exec(readFileSync(path, 'utf8'))?.[1]
    const original = rule(LEDGER_SCRIPT, 'ID')
    expect(original).toBe('/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/')
    expect(rule(SCRIPT, 'STORY')).toBe(original)
  })
})

describe('one at a time', () => {
  // 1 GB each, so the total memory limit never refuses here: only the rule for this worktree's runs can
  const ONE_GB = { fullCheck: { memoryMaxGb: 1 } }

  it('[real] ten starts at once in one worktree: at most one check starts', async () => {
    const lab = labWith({ life: 3000 }, ONE_GB)
    const runs = await Promise.all(Array.from({ length: 10 }, () => lab.runAsync(['start'])))
    expect(runs.every((one) => one.status === 0 || one.status === 3), runs.map((one) => one.stderr).join('')).toBe(true)
    expect(runs.filter((one) => one.status === 0).length).toBeLessThanOrEqual(1)
    expect(lab.runs()).toHaveLength(10)
    const started = lab.runs().filter((one) => one.files.started)
    expect(started.length).toBeLessThanOrEqual(1)
    expect(lab.runs().filter((one) => one.files.result?.state === 'refused')).toHaveLength(10 - started.length)
    expect(await lab.settle()).toEqual([])
    expect(lab.reports().length).toBe(started.length)
  }, 90_000)

  it('[real] while a run is going, start exits 3, and wait, status and stop still use that run', async () => {
    const lab = labWith({ life: 20_000 }, ONE_GB)
    const first = lab.run(['start'])
    expect(first.status, first.stderr).toBe(0)
    const id = runIdOf(first)
    await lab.reported(1)
    const again = lab.run(['start'])
    expect(again.status).toBe(3)
    expect(again.stderr).toMatch(/refused: another run could still be going: /)
    expect(again.stderr).toContain(id)
    const status = lab.run(['status'])
    expect([word(status), status.status, runIdOf(status)]).toEqual(['running', 4, id])
    const stopped = lab.run(['stop'])
    expect(stopped.status, stopped.stdout).toBe(0)
    expect(runIdOf(stopped)).toBe(id)
    const waited = lab.run(['wait'])
    expect([word(waited), waited.status, runIdOf(waited)]).toEqual(['cancelled', 1, id])
  }, 60_000)

  it('[real] after a runner is killed, start refuses until the check it left is gone, and then works', async () => {
    const lab = labWith({ life: 9000 }, ONE_GB, { killAt: 'running', fastStart: true, killDelayMs: 300 })
    expect(lab.run(['start']).status).toBe(0)
    const [check] = await lab.reported(1)
    const [{ pid: runner }] = readJsonLines(join(lab.dir, 'runners.jsonl'))
    const end = Date.now() + 10_000
    while (ours(runner, lab.token) && Date.now() < end) await sleep(100)
    expect(ours(runner, lab.token), 'the runner is gone').toBe(false)
    lab.config({})
    lab.settings(ONE_GB, lab.check({ life: 100 }))
    const refused = lab.run(['start'])
    expect(refused.status, refused.stderr).toBe(3)
    expect(refused.stderr).toMatch(/refused: another run could still be going/)
    expect(ours(check.pid, lab.token), 'the check was still there').toBe(true)
    expect(await ended(lab, check.pid)).toBe('life')
    expect(word(startAndWait(lab).waited)).toBe('passed')
    expect(lab.signals()).toEqual([])
  }, 60_000)

  it('[real] after a run leaves a process running, start refuses until it is gone, and then works', async () => {
    const lab = new Lab()
    lab.settings(ONE_GB, lab.check({ life: 100, child: lab.plan({ life: 16_000, ignores: true }) }))
    const { waited } = startAndWait(lab)
    expect(word(waited)).toBe('incomplete')
    const child = lab.reports().find((one) => waited.stdout.includes(`still running: ${one.pid} `))
    expect(child, waited.stdout).toBeDefined()
    lab.settings(ONE_GB, lab.check({ life: 100 }))
    const refused = lab.run(['start'])
    expect(refused.status, refused.stderr).toBe(3)
    expect(refused.stderr).toMatch(/refused: another run could still be going/)
    expect(await ended(lab, child.pid)).toBe('life')
    expect(word(startAndWait(lab).waited)).toBe('passed')
  }, 90_000)

  it('[real] a run with no result whose runner is alive and alone in its group blocks start, and is named; once the runner is gone it does not (made-up run)', async () => {
    // only the alive-runner rule can block here: the group holds nothing but the runner, so it reads as empty
    // (a real runner is in this state from its record until its check starts)
    const lab = labWith({ life: 100 }, ONE_GB)
    const lone = await outsider(lab, { life: 10_000 })
    const blocking = forge(lab, { record: recordOf(lab, identityOf(lone.pid)), started: { at: Date.now() } })
    const refused = lab.run(['start'])
    expect(ours(lone.pid, lab.token), 'the made-up runner was alive throughout').toBe(true)
    expect(refused.status, refused.stderr).toBe(3)
    expect(refused.stderr).toMatch(/refused: another run could still be going: /)
    expect(refused.stderr).toContain(blocking)
    expect(lab.reports()).toHaveLength(1)
    expect(await ended(lab, lone.pid)).toBe('life')
    expect(word(startAndWait(lab).waited)).toBe('passed')
    expect(lab.signals()).toEqual([])
  }, 60_000)

  it('[real] a reused group number or a restart does not block start (made-up runs); a record that cannot be read does, and is named', async () => {
    const lab = labWith({ life: 100 }, ONE_GB)
    // a group of two: its leader and a child, so the group has a member besides the recorded runner's PID
    const other = await outsider(lab, { life: 9000, child: lab.plan({ life: 9000 }) })
    const alive = identityOf(other.pid)
    // a group whose leader has ended and whose child is left in it: recorded from before a restart, it is empty
    const gone = await outsider(lab, { life: 1500, child: lab.plan({ life: 9000 }) })
    const goneIdentity = identityOf(gone.pid)
    const kids = await lab.reported(4)
    expect(kids.filter((one) => one.parent === other.pid || one.parent === gone.pid)).toHaveLength(2)
    expect(await ended(lab, gone.pid)).toBe('life')
    const at = Date.now() - 60_000
    forge(lab, { record: recordOf(lab, { ...goneIdentity, bootId: 'kit-test-another-boot' }), started: { at } })
    // its group number now belongs to another process; one from before a restart; a result naming one from before a restart
    forge(lab, { record: recordOf(lab, { ...alive, start: `${alive.start}1` }), started: { at } })
    forge(lab, { record: recordOf(lab, { ...alive, bootId: 'kit-test-another-boot' }), started: { at } })
    forge(lab, {
      record: recordOf(lab, { ...alive, start: `${alive.start}1` }),
      started: { at },
      result: { state: 'incomplete', seconds: 1, left: [{ ...alive, bootId: 'kit-test-another-boot' }] },
    })
    expect(word(startAndWait(lab).waited)).toBe('passed')
    const unreadable = forge(lab, { record: 'not a record\n', started: { at } })
    const refused = lab.run(['start'])
    expect(refused.status, refused.stderr).toBe(3)
    expect(refused.stderr).toMatch(/refused: another run could still be going/)
    expect(refused.stderr).toContain(unreadable)
    expect(lab.signals()).toEqual([])
    expect(await ended(lab, other.pid)).toBe('life')
  }, 60_000)

  it('[real] two worktrees of one repo each run one at the same time, when both fit the total memory limit', async () => {
    // broker off: this test is about the per-worktree rule letting both checks run at the same time, and the
    // broker would run two final leases one after the other (each asks for every free CPU; story 104.4)
    const lab = labWith({ life: 5000 }, ONE_GB)
    const second = join(lab.dir, 'second')
    git(lab.repo, 'worktree', 'add', '-q', '-b', 'second', second)
    const a = lab.run(['start'], NO_BROKER)
    const b = lab.run(['start'], NO_BROKER, second)
    expect(a.status, a.stderr).toBe(0)
    expect(b.status, b.stderr).toBe(0)
    expect(runIdOf(a).slice(0, 13)).not.toBe(runIdOf(b).slice(0, 13))
    expect(await lab.reported(2)).toHaveLength(2)
    expect(lab.run(['wait']).status).toBe(0)
    expect(lab.run(['wait'], {}, second).status).toBe(0)
  }, 60_000)

  it.skipIf(!LINUX)('[real] a finished run with no list of what it left, whose group cannot be read, blocks start and is named (made-up process data)', async () => {
    // the made-up runner leads the group; its stat file cannot be read, so neither can its group
    const dead = deadIdentity()
    const lab = labWith({ life: 100 }, ONE_GB, { files: { [`/proc/${dead.pid}/stat`]: null } })
    const finished = forge(lab, {
      record: recordOf(lab, dead),
      started: { at: Date.now() - 60_000 },
      result: { state: 'incomplete', seconds: 1, left: null },
    })
    const refused = lab.run(['start'])
    expect(refused.status, refused.stderr).toBe(3)
    expect(refused.stderr).toMatch(/refused: another run could still be going: /)
    expect(refused.stderr).toContain(finished)
    expect(lab.reports()).toEqual([])
    // the same run with its group read: the runner is gone and the group is empty, so it blocks nothing
    lab.config({})
    expect(word(startAndWait(lab).waited)).toBe('passed')
    expect(lab.signals()).toEqual([])
  }, 60_000)
})

describe('one exact commit', () => {
  const notCurrent = (run, why = '') => {
    expect(word(run), `${why} ${run.stdout}${run.stderr}`).toBe('passed, but not for the current commit')
    expect(run.status, why).toBe(1)
  }
  const stillPassed = (run, why = '') => {
    expect(word(run), `${why} ${run.stdout}${run.stderr}`).toBe('passed')
    expect(run.status, why).toBe(0)
  }

  it('[real] a pass counts for its commit only: a new commit, a tracked edit, a new untracked file; the records leave git status as it was', async () => {
    const lab = new Lab()
    writeFileSync(join(lab.repo, 'tracked.txt'), 'a\n')
    lab.settings({}, lab.check({ life: 100 }))
    const gitStatus = () => git(lab.repo, 'status', '--porcelain=v2', '--untracked-files=all', '--ignored=matching', '--ignore-submodules=none')
    const before = gitStatus()
    stillPassed(startAndWait(lab).waited)
    expect(gitStatus()).toBe(before)
    const head = git(lab.repo, 'rev-parse', 'HEAD')
    git(lab.repo, 'commit', '-q', '--allow-empty', '-m', 'later') // the same tree: only the commit differs
    notCurrent(lab.run(['status']), 'a new commit')
    notCurrent(lab.run(['wait']), 'a new commit')
    git(lab.repo, 'reset', '-q', '--hard', head)
    stillPassed(lab.run(['status']))
    writeFileSync(join(lab.repo, 'tracked.txt'), 'b\n')
    notCurrent(lab.run(['status']), 'a tracked edit')
    git(lab.repo, 'checkout', '-q', '--', 'tracked.txt')
    writeFileSync(join(lab.repo, 'new.txt'), 'x')
    notCurrent(lab.run(['status']), 'an untracked file')
    rmSync(join(lab.repo, 'new.txt'))
    stillPassed(lab.run(['wait']))
  }, 60_000)

  it('[real] the clean check is not fooled by git settings, hidden flags or a submodule (start and a pass)', async () => {
    const lab = new Lab()
    const sub = join(lab.dir, 'sub')
    mkdirSync(sub)
    git(sub, 'init', '-q', '-b', 'main')
    writeFileSync(join(sub, 'a.txt'), 'a\n')
    git(sub, 'add', '-A')
    git(sub, 'commit', '-qm', 'sub')
    git(lab.repo, 'submodule', 'add', '-q', sub, 'sub')
    writeFileSync(join(lab.repo, 'tracked.txt'), 'a\n')
    lab.settings({}, lab.check({ life: 100 }))
    stillPassed(startAndWait(lab).waited)
    const file = join(lab.repo, 'tracked.txt')
    const tricks = [
      [
        'status.showUntrackedFiles=no and an untracked file',
        () => {
          git(lab.repo, 'config', 'status.showUntrackedFiles', 'no')
          writeFileSync(join(lab.repo, 'new.txt'), 'x')
        },
        () => {
          rmSync(join(lab.repo, 'new.txt'))
          git(lab.repo, 'config', '--unset', 'status.showUntrackedFiles')
        },
      ],
      [
        'diff.ignoreSubmodules=all and an edit in the submodule',
        () => {
          git(lab.repo, 'config', 'diff.ignoreSubmodules', 'all')
          git(lab.repo, 'config', 'submodule.sub.ignore', 'all')
          writeFileSync(join(lab.repo, 'sub', 'a.txt'), 'b\n')
        },
        () => {
          git(join(lab.repo, 'sub'), 'checkout', '-q', '--', 'a.txt')
          git(lab.repo, 'config', '--unset', 'diff.ignoreSubmodules')
          git(lab.repo, 'config', '--unset', 'submodule.sub.ignore')
        },
      ],
      [
        'an assume-unchanged file, edited',
        () => {
          git(lab.repo, 'update-index', '--assume-unchanged', 'tracked.txt')
          writeFileSync(file, 'b\n')
        },
        () => {
          git(lab.repo, 'update-index', '--no-assume-unchanged', 'tracked.txt')
          git(lab.repo, 'checkout', '-q', '--', 'tracked.txt')
        },
      ],
      [
        'a skip-worktree file, edited',
        () => {
          git(lab.repo, 'update-index', '--skip-worktree', 'tracked.txt')
          writeFileSync(file, 'b\n')
        },
        () => {
          git(lab.repo, 'update-index', '--no-skip-worktree', 'tracked.txt')
          git(lab.repo, 'checkout', '-q', '--', 'tracked.txt')
        },
      ],
      [
        // git status exits 0 and only warns on stderr; the files in the folder are not seen
        'a folder git cannot read, with a new file in it',
        () => {
          mkdirSync(join(lab.repo, 'locked'))
          writeFileSync(join(lab.repo, 'locked', 'new.txt'), 'x')
          chmodSync(join(lab.repo, 'locked'), 0)
        },
        () => {
          chmodSync(join(lab.repo, 'locked'), 0o700)
          rmSync(join(lab.repo, 'locked'), { recursive: true })
        },
      ],
    ]
    for (const [name, make, undo] of tricks) {
      make()
      expect(git(lab.repo, 'status', '--porcelain'), `${name}: git's own status is fooled`).toBe('')
      notCurrent(await inProcess(lab, ['status']), name)
      const start = await inProcess(lab, ['start'])
      const unreadable = name.startsWith('a folder')
      expect(start.stderr, name).toMatch(unreadable ? /git cannot say whether the work tree is clean/ : /refused: the work tree is not clean/)
      expect(start.status, name).toBe(unreadable ? 1 : 3)
      expect(start.runners).toEqual([])
      undo()
      stillPassed(await inProcess(lab, ['status']), `${name}, undone`)
    }
  }, 60_000)

  it('[real] GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE from outside are ignored; a git error is never passed', async () => {
    const lab = labWith({ life: 100 })
    stillPassed(startAndWait(lab).waited)
    const other = join(lab.dir, 'other')
    mkdirSync(other)
    git(other, 'init', '-q', '-b', 'main')
    git(other, 'commit', '-q', '--allow-empty', '-m', 'other')
    const elsewhere = { GIT_DIR: join(other, '.git'), GIT_WORK_TREE: other }
    stillPassed(lab.run(['status'], elsewhere), 'GIT_DIR names a repo on another commit')
    writeFileSync(join(lab.repo, 'new.txt'), 'x')
    notCurrent(lab.run(['status'], elsewhere), 'GIT_DIR names a clean repo')
    rmSync(join(lab.repo, 'new.txt'))
    stillPassed(lab.run(['status'], { GIT_INDEX_FILE: join(lab.dir, 'no-such-index') }), 'GIT_INDEX_FILE names no index')
    const index = join(lab.repo, '.git', 'index')
    const saved = readFileSync(index)
    writeFileSync(index, 'not an index')
    notCurrent(lab.run(['status']), 'git cannot read the index')
    writeFileSync(index, saved)
    stillPassed(lab.run(['status']))
  }, 60_000)

  it('[real] a replace ref does not change what start sees: HEAD’s own commit, its own command, a clean work tree', async () => {
    const lab = labWith({ life: 100 })
    const own = git(lab.repo, 'rev-parse', 'HEAD')
    git(lab.repo, 'checkout', '-q', '-b', 'replacement')
    lab.settings({}, lab.check({ life: 100 }, 'replacement'))
    const replacement = git(lab.repo, 'rev-parse', 'HEAD')
    git(lab.repo, 'checkout', '-q', 'main')
    git(lab.repo, 'replace', own, replacement)
    stillPassed(startAndWait(lab).waited, 'a replace ref on HEAD')
    // labWith's own plan is the lab's second; the replacement's is replacement.json
    expect(lab.reports().map((one) => one.argv[1])).toEqual([join(lab.dir, 'plan-2.json')])
    expect(lab.one().files.record.commit).toBe(own)
  }, 60_000)

  it('[real] a git command that fails at the end of a run: incomplete, never passed, and the why line names it (no git output)', async () => {
    const { waited } = startAndWait(labWith({ life: 100 }, {}, { gitFailAfterStart: true }))
    expect(word(waited)).toBe('incomplete')
    expect(waited.status).toBe(1)
    expect(waited.stdout).toMatch(/^why: a git command failed at the end$/m)
    expect(`${waited.stdout}${waited.stderr}`).not.toContain('made to fail')
  }, 60_000)

  it('[real] wait and status --run from another worktree of the repo never say passed: not this worktree’s run, exit 1', async () => {
    const lab = labWith({ life: 100 })
    const { started, waited } = startAndWait(lab)
    stillPassed(waited)
    const id = runIdOf(started)
    // the same commit, clean: only the worktree differs
    const second = join(lab.dir, 'second')
    git(lab.repo, 'worktree', 'add', '-q', '-b', 'second', second)
    for (const command of ['status', 'wait']) {
      const run = lab.run([command, '--run', id], {}, second)
      expect(word(run), `${command}: ${run.stdout}${run.stderr}`).toBe("passed, but not this worktree's run")
      expect(run.status, command).toBe(1)
      expect(runIdOf(run), command).toBe(id)
    }
    stillPassed(lab.run(['status', '--run', id]), 'from its own worktree')
    expect(lab.run(['status'], {}, second).status, 'the second worktree has no run of its own').toBe(3)
  }, 60_000)
})

describe('short result', () => {
  const states = (run) => run.stdout.match(/^(passed|failed|incomplete|running|cancelled)\b/gm)

  it('[real] wait returns once for a result, and when the runner is killed, without waiting for the check', async () => {
    for (const [plan, expected] of [[{ life: 2500 }, 'passed'], [{ life: 2500, exit: 2 }, 'failed']]) {
      const lab = labWith(plan)
      expect(lab.run(['start']).status).toBe(0)
      const waited = await lab.runAsync(['wait'])
      expect(states(waited), JSON.stringify(plan)).toEqual([expected])
      expect(lab.ends(), 'wait returned after the end').toHaveLength(1)
    }
    const lab = labWith({ life: 8000 }, {}, { killAt: 'running', fastStart: true, killDelayMs: 1000 })
    expect(lab.run(['start']).status).toBe(0)
    const waited = await lab.runAsync(['wait'])
    expect(states(waited)).toEqual(['incomplete'])
    const [check] = lab.reports()
    expect(endOf(lab, check.pid), 'wait returned before the check ended').toBeUndefined()
    expect(await ended(lab, check.pid)).toBe('life')
  }, 90_000)

  it('[real] no command prints more than 12 lines, log text or the command; control characters are escaped; the log is 0600', async () => {
    const lab = new Lab()
    lab.state = join(lab.dir, 'state \x1b[31m\x07\nend')
    const marker = `kit-log-${randomUUID()}`
    // seven children that ignore SIGTERM, each still there long after the result
    let child = lab.plan({ life: 22_000, ignores: true })
    for (let i = 0; i < 6; i += 1) child = lab.plan({ life: 22_000, ignores: true, child })
    lab.settings({}, lab.check({ life: 1500, says: `${marker}\nPASS\npassed\n`, child }))
    const started = lab.run(['start'])
    expect(started.status, started.stderr).toBe(0)
    // 1.8.8 (112.3 DW-4): the plan line at the start; 1.9.7 (118.2): after the review rule's line, off on main
    expect(started.stdout).toMatch(/^state folder: .*\nreview rule: off \(main is not an epic's integration branch\)\nplan: .*\nstarted: w/)
    const outputs = [started, lab.run(['status'])]
    const waited = lab.run(['wait'])
    expect(word(waited)).toBe('incomplete')
    expect(waited.stdout).toMatch(/^incomplete \(state folder overridden\)$/m)
    expect(waited.stdout).toMatch(/still running: \d+ node, \d+ node, \d+ node, \d+ node, \d+ node, and 2 more\n/)
    const again = lab.run(['start'])
    expect(again.status).toBe(3)
    expect(again.stderr).toContain('state \\x1b[31m\\x07\\x0aend')
    const stopped = lab.run(['stop'])
    expect(stopped.status, 'stop: something is still running').toBe(1)
    outputs.push(waited, again, stopped, lab.run(['status']), lab.run(['bad']))
    const id = forge(lab, {
      record: recordOf(lab, deadIdentity()),
      started: { at: Date.now() - 60_000 },
      result: { state: 'failed', seconds: 1, left: [], exitCode: 1, signal: null, why: 'a\x1b]0;title\x07\nb‮' },
    })
    const forged = lab.run(['status', '--run', id])
    outputs.push(forged)
    for (const run of outputs) {
      const text = `${run.stdout}${run.stderr}`
      expect(linesOf(run), text).toBeLessThanOrEqual(12)
      expect(text).not.toContain(marker)
      expect(text).not.toContain(lab.token) // the command holds it
      expect(text).not.toMatch(/[\x00-\x09\x0b-\x1f\x7f-\x9f‮]/) // eslint-disable-line no-control-regex
    }
    expect(started.stdout).toContain('state \\x1b[31m\\x07\\x0aend')
    expect(forged.stdout).toContain('why: a\\x1b]0;title\\x07\\x0ab\\u202e')
    const run = lab.runs().find((one) => one.id === runIdOf(started))
    const log = join(run.path, 'log')
    expect(statSync(log).mode & 0o777).toBe(0o600)
    expect(readFileSync(log, 'utf8')).toContain(marker)
  }, 90_000)
})

describe('lifetime', () => {
  it('[real] the check keeps going after the shell that started it closes; it is in another session', async () => {
    const lab = labWith({ life: 5000 })
    const shell = await new Promise((done) => {
      const child = spawn('/bin/bash', ['-c', 'echo "shell $$"; "$@"; echo "start exit $?"', 'kit-shell', process.execPath, WRAPPER, lab.configPath, lab.token, 'start'], {
        cwd: lab.repo,
        env: { ...ENV, SAEN_STATE_DIR: lab.state },
        detached: true, // a session of its own, as a terminal's shell has
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (data) => (stdout += data))
      child.stderr.on('data', (data) => (stderr += data))
      // 'close': every process that held the shell's output has let it go
      child.on('close', (status) => done({ status, stdout, stderr, pid: child.pid }))
    })
    expect(shell.stdout, shell.stderr).toMatch(/start exit 0/)
    const [check] = await lab.reported(1)
    expect(endOf(lab, check.pid), 'the check is still going after the shell closed').toBeUndefined()
    expect(ours(check.pid, lab.token)).toBe(true)
    if (LINUX) {
      const [{ pid: runner }] = readJsonLines(join(lab.dir, 'runners.jsonl'))
      expect(sessionOf(check.pid)).not.toBe(shell.pid)
      expect(sessionOf(check.pid)).toBe(runner)
    }
    expect(word(lab.run(['wait']))).toBe('passed')
    expect(endOf(lab, check.pid)).toBe('life')
  }, 60_000)
})

describe('safety', () => {
  it('[real] the wrapper runs nothing without a full SAEN_STATE_DIR, or with another token', () => {
    const lab = new Lab()
    const cases = [
      [{}, lab.token, /SAEN_STATE_DIR must be set/],
      [{ SAEN_STATE_DIR: 'state' }, lab.token, /SAEN_STATE_DIR must be set/],
      [{ SAEN_STATE_DIR: lab.state }, `kit-test-${randomUUID()}`, /the token is not/],
    ]
    for (const [env, token, why] of cases) {
      const ran = spawnSync(process.execPath, [WRAPPER, lab.configPath, token, 'status'], { cwd: lab.repo, env: { ...ENV, ...env }, encoding: 'utf8' })
      expect(ran.status).not.toBe(0)
      expect(ran.stderr).toMatch(why)
    }
    expect(existsSync(lab.state)).toBe(false)
    expect(existsSync(join(lab.repo, 'state'))).toBe(false)
  })

  it('[real] each test has its own repo and state folder; this process cannot signal; nothing in the real state folder is theirs', async () => {
    const a = new Lab()
    const b = new Lab()
    expect(a.repo).not.toBe(b.repo)
    expect(a.state).not.toBe(b.state)
    expect(a.state.startsWith(`${a.dir}/`) && a.repo.startsWith(`${a.dir}/`)).toBe(true)
    expect(a.dir.startsWith(realpathSync(tmpdir()))).toBe(true)
    expect(() => nodeProcess.kill(nodeProcess.pid, 0)).toThrow(/blocked/)
    kills.splice(0)
    expect(word(startAndWait(a).waited)).toBe('passed')
    expect(existsSync(a.state)).toBe(true)
    expect(existsSync(b.state)).toBe(false)
    expect(tracesOf(REAL_STATE, [a.dir, b.dir])).toEqual([])
  }, 60_000)

  it('[real] the signal guard: a runner whose identity matches but that is not the test’s own gets no signal', async () => {
    const lab = new Lab()
    const path = join(lab.dir, 'stranger.json')
    writeFileSync(path, JSON.stringify({ life: 5000 }))
    const stranger = `kit-stranger-${randomUUID()}`
    spawn(process.execPath, [STAND_IN, stranger, path], { detached: true, stdio: 'ignore', env: ENV }).unref()
    const [report] = await lab.reported(1)
    expect(report.token).toBe(stranger)
    const id = forge(lab, { record: recordOf(lab, identityOf(report.pid)), started: { at: Date.now() } })
    const stopped = lab.run(['stop', '--run', id])
    expect(stopped.stdout).toMatch(/the runner could not be asked to stop/)
    expect(lab.signals()).toEqual([{ pid: report.pid, name: 'SIGTERM', sent: false, why: 'not the test’s own process', by: 'stop' }])
    expect(await ended(lab, report.pid)).toBe('life')
  }, 60_000)

  it('[real] a runner started by hand: not leading its group, for another worktree, a record already there, a log planted as a link', async () => {
    const lab = labWith({ life: 100 })
    const commit = git(lab.repo, 'rev-parse', 'HEAD')
    const { repoId, here } = idsOf(lab)
    const id = () => `${here}-20260101T000000000-${randomUUID().slice(0, 8)}`
    const byHand = (run, args = ['--run', run, '--commit', commit]) =>
      new Promise((done) => {
        const child = spawn(process.execPath, [WRAPPER, lab.configPath, lab.token, '_runner', ...args], {
          cwd: lab.repo,
          env: { ...ENV, SAEN_STATE_DIR: lab.state },
          detached: true, // so it leads its group, as start's runner does
          stdio: 'ignore',
        })
        writeFileSync(join(lab.dir, 'runners.jsonl'), `${JSON.stringify({ pid: child.pid })}\n`, { flag: 'a' })
        child.on('exit', (code) => done(code))
      })
    expect(lab.run(['_runner', '--run', id(), '--commit', commit]).status, 'not the leader of its group').toBe(2)
    expect(await byHand(runIdIn('/kit-test/another-worktree')), 'a run id of another worktree').toBe(2)
    // leading its group, as start's runner does, but without --commit or --run: bad arguments, nothing saved
    expect(await byHand('', ['--run', id()]), 'no --commit').toBe(2)
    expect(await byHand('', ['--commit', commit]), 'no --run').toBe(2)
    expect(lab.runs()).toEqual([])
    const taken = forge(lab, { record: 'saved before\n' })
    expect(await byHand(taken), 'the record cannot be saved').toBe(1)
    expect(lab.runs()[0].files.started).toBeUndefined()
    utimesSync(join(lab.state, 'checks', repoId, taken), 946_684_800, 946_684_800) // from before the restart, so it blocks nothing
    const planted = id()
    const folder = join(lab.state, 'checks', repoId, planted)
    mkdirSync(folder, { mode: 0o700 })
    writeFileSync(join(lab.dir, 'target.txt'), 'kept\n')
    symlinkSync(join(lab.dir, 'target.txt'), join(folder, 'log'))
    expect(await byHand(planted), 'a log planted as a link').toBe(1)
    expect(word(lab.run(['status', '--run', planted]))).toBe('failed')
    expect(readFileSync(join(lab.dir, 'target.txt'), 'utf8')).toBe('kept\n')
    expect(lab.reports()).toEqual([])
  }, 60_000)
})

describe('memory limit', () => {
  // 100 MB in the test's unit (MiB), so a stand-in that holds 300 MB is over it
  const LIMIT = { fullCheck: { memoryMaxGb: 100 } }
  const GROW = { grow: 300, step: 32 }
  const noPs = { '/bin/ps -A -o pid= -o rss=': null }

  it('[real] a check over the limit is over-memory, never passed; so is one whose child holds the memory; a separate process keeps running', async () => {
    for (const where of ['the check', 'its child']) {
      const lab = new Lab(LIMIT, null, { gib: MIB })
      lab.settings(LIMIT, lab.check(where === 'the check' ? { life: 20_000, ...GROW } : { life: 20_000, child: lab.plan({ life: 20_000, ...GROW }) }))
      const other = await outsider(lab, { life: 9000 })
      const { waited } = startAndWait(lab)
      expect(word(waited), where).toBe('over-memory')
      expect(waited.status).toBe(1)
      expect(waited.stdout).not.toMatch(/still running|memory could not be measured/)
      expect(ours(other.pid, lab.token), 'the separate process is still running').toBe(true)
      expect(lab.signals().every((one) => one.name === 'SIGTERM' && one.sent && one.pid !== other.pid)).toBe(true)
      if (LINUX) expect(lab.pssReads()).toBeGreaterThan(0)
      for (const one of lab.reports().filter((report) => report.pid !== other.pid)) expect(await ended(lab, one.pid), where).toBe('term')
      expect(await ended(lab, other.pid)).toBe('life')
    }
  }, 120_000)

  it('[real] one that ignores SIGTERM gets one SIGKILL after 10 seconds and is gone: over-memory, nothing left; a separate process keeps running', async () => {
    const lab = labWith({ life: 35_000, ignores: true, ...GROW }, LIMIT, { gib: MIB, allowKill: true })
    const other = await outsider(lab, { life: 25_000 })
    const { waited } = startAndWait(lab)
    expect(word(waited)).toBe('over-memory')
    expect(waited.stdout).not.toMatch(/still running/)
    const check = lab.reports().find((one) => one.pid !== other.pid)
    expect(lab.signals().map((one) => [one.pid, one.name, one.sent, one.by])).toEqual([
      [check.pid, 'SIGTERM', true, '_runner'],
      [check.pid, 'SIGKILL', true, '_runner'],
    ])
    expect(lab.runs()[0].files.result.seconds).toBeGreaterThanOrEqual(10)
    expect(ours(check.pid, lab.token)).toBe(false)
    expect(endOf(lab, check.pid), 'killed: it never saved its end').toBeUndefined()
    expect(ours(other.pid, lab.token), 'the separate process is still running').toBe(true)
    expect(await ended(lab, other.pid)).toBe('life')
  }, 90_000)

  it('[real] memory that cannot be read 5 times in a row: over-memory, `memory could not be measured`, and no SIGKILL even where the test allows one', async () => {
    const lab = labWith({ life: 20_000, ignores: true }, LIMIT, { gib: MIB, failStatm: true, tools: noPs, allowKill: true })
    const { waited } = startAndWait(lab)
    expect(word(waited)).toBe('over-memory')
    expect(waited.stdout).toContain('why: memory could not be measured')
    const [check] = lab.reports()
    expect(waited.stdout).toMatch(new RegExp(`still running: ${check.pid}\\b`))
    expect(lab.signals().map((one) => one.name)).toEqual(['SIGTERM'])
    expect(lab.runs()[0].files.result.seconds).toBeGreaterThanOrEqual(4)
    expect(await ended(lab, check.pid)).toBe('life')
  }, 90_000)

  it('[real] children that keep starting and ending are never `memory could not be measured`: members gone when read (made-up), and a real case', async () => {
    const cases = [
      [{ life: 7000 }, { failStatm: 'gone', tools: { '/bin/ps -A -o pid= -o rss=': '    1  1\n' } }],
      [{ life: 9000, churn: 8000 }, {}],
    ]
    // a reading that fails now and then, never 5 times in a row (made-up): the count starts again after a good one
    if (LINUX) cases.push([{ life: 12_000 }, { failStatm: 'alternate' }])
    // a member whose file gives an error other than "gone", and that has ended when it is read again (made-up)
    if (LINUX) cases.push([{ life: 7000 }, { failStatm: 'then-gone' }])
    for (const [plan, config] of cases) {
      const { waited } = startAndWait(labWith(plan, {}, config))
      expect(word(waited), JSON.stringify(plan)).toBe('passed')
      expect(waited.stdout).not.toMatch(/memory could not be measured/)
    }
  }, 90_000)

  it.skipIf(!LINUX)('[real] PSS is read only when RSS is over the limit, and then only PSS counts', async () => {
    const under = labWith({ life: 3500 }, LIMIT, { gib: MIB })
    expect(word(startAndWait(under).waited)).toBe('passed')
    expect(under.pssReads(), 'RSS under the limit: no PSS read').toBe(0)
    const over = labWith({ life: 4000, ...GROW }, LIMIT, { gib: MIB, pssKb: 1024 })
    expect(word(startAndWait(over).waited), 'RSS over, PSS under (made-up): only PSS counts').toBe('passed')
    expect(over.pssReads()).toBeGreaterThan(0)
    const noPss = labWith({ life: 6000, ...GROW }, LIMIT, { gib: MIB, failPss: true })
    expect(word(startAndWait(noPss).waited), 'RSS over, PSS cannot be read (made-up): RSS counts').toBe('over-memory')
    expect(noPss.pssReads()).toBeGreaterThan(0)
  }, 60_000)

  // On macOS one ps call gives both the group's members and each identity, so the list alone cannot fail there
  it.skipIf(!LINUX)('[real] a group that cannot be listed (made-up): a short check is incomplete; a long one is over-memory, `memory could not be measured`', async () => {
    const short = labWith({ life: 100 }, {}, { failDir: '^/proc$' })
    const first = startAndWait(short).waited
    expect([word(first), first.status]).toEqual(['incomplete', 1])
    expect(first.stdout).toContain('still running: cannot be read')
    const long = labWith({ life: 9000 }, {}, { failDir: '^/proc$' })
    const second = startAndWait(long).waited
    expect([word(second), second.status]).toEqual(['over-memory', 1])
    expect(second.stdout).toContain('why: memory could not be measured')
    expect(long.signals()).toEqual([])
    const [check] = long.reports()
    expect(await ended(long, check.pid)).toBe('life')
  }, 60_000)

  it.skipIf(!LINUX)('[real] a group that cannot be listed (made-up), read while the runner that saved the result is still ending: `cannot be read`, not silence', () => {
    const lab = labWith({ life: 100 }, {}, { failDir: '^/proc$', lingerMs: 5000 })
    const { waited } = startAndWait(lab)
    expect([word(waited), waited.status]).toEqual(['incomplete', 1])
    expect(waited.stdout).toContain('still running: cannot be read')
  }, 60_000)

  it.skipIf(!LINUX)('[real] the stand-in stops growing at 512 MB, even with no limit at all', async () => {
    const lab = new Lab()
    const path = join(lab.dir, 'big.json')
    writeFileSync(path, JSON.stringify({ life: 5000, grow: 4096, step: 64 }))
    const child = spawn(process.execPath, [STAND_IN, lab.token, path], { stdio: 'ignore', env: ENV })
    let most = 0
    while (endOf(lab, child.pid) === undefined) {
      try {
        most = Math.max(most, Number(/^VmRSS:\s+(\d+) kB$/m.exec(readFileSync(`/proc/${child.pid}/status`, 'latin1'))?.[1] ?? 0) * 1024)
      } catch {
        // it has ended
      }
      await sleep(100)
    }
    expect(most).toBeGreaterThan(512 * MIB)
    expect(most).toBeLessThan(640 * MIB)
  }, 30_000)
})

describe('total memory', () => {
  /** Test data: a computer of `gib` GiB; on Linux, a cgroup path whose upper folder has memory.max `cgroup`. */
  const computer = (gib, cgroup = 'max', extra = {}) => ({
    ...extra,
    files: {
      '/proc/meminfo': `MemTotal:       ${gib * 1024 * 1024} kB\n`,
      '/proc/self/cgroup': '0::/kit-test/inner\n',
      '/sys/fs/cgroup/kit-test/memory.max': `${cgroup}\n`,
      '/sys/fs/cgroup/kit-test/inner/memory.max': 'max\n',
      ...extra.files,
    },
    tools: { '/usr/sbin/sysctl -n hw.memsize': `${gib * GIB}\n`, ...extra.tools },
  })
  const limitLine = (run) => /memory limit: .*/.exec(run.stdout)?.[0]

  it('[fixture] the limit: half of the smaller figure with no key; lowered to three quarters; the computer’s with no cgroup limit', () => {
    expect(api.memoryLimit(null, 8 * GIB, 4 * GIB)).toEqual({ bytes: 2 * GIB, lowered: false })
    expect(api.memoryLimit(null, 4 * GIB, 8 * GIB)).toEqual({ bytes: 2 * GIB, lowered: false })
    expect(api.memoryLimit(null, 8 * GIB, Infinity)).toEqual({ bytes: 4 * GIB, lowered: false })
    expect(api.memoryLimit(3, 8 * GIB, 4 * GIB)).toEqual({ bytes: 3 * GIB, lowered: false })
    expect(api.memoryLimit(4, 8 * GIB, 4 * GIB)).toEqual({ bytes: 3 * GIB, lowered: true })
    expect(api.memoryLimit(6, 8 * GIB, Infinity)).toEqual({ bytes: 6 * GIB, lowered: false })
    expect(api.memoryLimit(7, 8 * GIB, Infinity)).toEqual({ bytes: 6 * GIB, lowered: true })
    expect(api.memoryLimit(100, 8 * GIB, Infinity, MIB)).toEqual({ bytes: 100 * MIB, lowered: false })
  })

  it('[real] start prints the limit in use, from the computer’s memory and the cgroup limit (test data)', async () => {
    const cases = [
      [{}, '4294967296', 'memory limit: 2.00 GB'],
      [{ fullCheck: { memoryMaxGb: 5 } }, '4294967296', 'memory limit: 3.00 GB (memory limit lowered)'],
      [{ fullCheck: { memoryMaxGb: 3 } }, '4294967296', 'memory limit: 3.00 GB'],
      [{}, 'max', 'memory limit: 4.00 GB'],
    ]
    for (const [settings, cgroup, line] of LINUX ? cases : cases.slice(3)) {
      const lab = labWith({ life: 100 }, settings, computer(8, cgroup))
      const { started, waited } = startAndWait(lab)
      expect(limitLine(started), line).toBe(line)
      expect(word(waited)).toBe('passed')
    }
    if (LINUX) {
      // cgroup v1 only: no limit this script can read, so the computer's memory
      const lab = labWith({ life: 100 }, {}, computer(8, 'max', { files: { '/proc/self/cgroup': '4:memory:/kit-test\n' } }))
      expect(limitLine(startAndWait(lab).started)).toBe('memory limit: 4.00 GB')
    }
  }, 60_000)

  it('[real] 104.4 DW-3: past three quarters a check is still refused, before it takes a lease; the one that runs holds a final lease of its limit', async () => {
    // the total may be 6 GB; the broker sees the same 8 GB computer (4 CPUs, no load, all free) with no reserve and no
    // live caps, so the final lease gets its 3 GB on any machine (a 2-CPU, 7 GB runner leaves no room beside the
    // default reserve)
    const config = computer(8, 'max', { cpus: 4, loadavg: [0, 0, 0], memory: { totalGb: 8, availableGb: 8 } })
    const broker = { reserveCpu: 0, reserveMemGb: 0, caps: 'off' }
    const a = labWith({ life: 8000 }, { fullCheck: { memoryMaxGb: 3 }, broker }, config)
    const b = labWith({ life: 100 }, { fullCheck: { memoryMaxGb: 4 }, broker }, config)
    b.state = a.state
    const first = a.run(['start'])
    expect(first.status, first.stderr).toBe(0)
    const refused = b.run(['start'])
    expect(refused.status).toBe(3)
    expect(refused.stderr).toMatch(/refused: the total memory limit would be too high/)
    expect(leasesOf(a)).toEqual([expect.objectContaining({ class: 'final', what: runIdOf(first), mem: { min: 2, max: 3, grant: 3 } })])
    expect(word(a.run(['wait']))).toBe('passed')
    expect(leasesOf(a)).toEqual([])
  }, 60_000)

  it('[real] checks in two repos start together only when their limits fit the total', async () => {
    // with the broker, b's final lease waits for CPUs until a ends: b is queued, which still starts it (exit 0) and
    // counts in c's total (story 104.4, ruling R11)
    const config = computer(8) // the total may be 6 GB
    const a = labWith({ life: 8000 }, { fullCheck: { memoryMaxGb: 3 } }, config)
    const b = labWith({ life: 8000 }, { fullCheck: { memoryMaxGb: 3 } }, config)
    const c = labWith({ life: 100 }, { fullCheck: { memoryMaxGb: 1 } }, config)
    b.state = a.state
    c.state = a.state
    expect(a.run(['start']).status).toBe(0)
    const second = b.run(['start'])
    expect(second.status, second.stderr).toBe(0)
    const refused = c.run(['start'])
    expect(refused.status).toBe(3)
    expect(refused.stderr).toMatch(/refused: the total memory limit would be too high/)
    expect(refused.stderr).not.toMatch(/counted as half/)
    expect(word(a.run(['wait']))).toBe('passed')
    expect(word(b.run(['wait']))).toBe('passed')
    expect(word(startAndWait(c).waited), 'finished runs count as nothing').toBe('passed')
  }, 60_000)

  it('[real] ten that cannot all fit start at once: the ones that start never go over the total', async () => {
    const config = computer(8)
    const ten = Array.from({ length: 10 }, () => labWith({ life: 4000 }, { fullCheck: { memoryMaxGb: 2 } }, config))
    for (const lab of ten) lab.state = ten[0].state
    const runs = await Promise.all(ten.map((lab) => lab.runAsync(['start'])))
    expect(runs.every((one) => one.status === 0 || one.status === 3), runs.map((one) => one.stderr).join('')).toBe(true)
    const all = ten[0].runs()
    expect(all).toHaveLength(10)
    // with the broker, an admitted run either started or waits in the broker's line (queued): both count in the total
    const admitted = all.filter((one) => one.files.started || one.files.queued)
    expect(admitted.length * 2, 'GB admitted at once').toBeLessThanOrEqual(6)
    expect(runs.filter((one) => one.status === 0)).toHaveLength(admitted.length)
  }, 90_000)

  it('[real] a list of runs or a memory figure that cannot be read: refused, and nothing runs', async () => {
    const cases = [
      [{ failDir: '/checks$' }, /refused: the list of runs cannot be read/],
      [{ failDir: '/checks/[0-9a-f]{64}$' }, /refused: the list of runs cannot be read/],
      [{ files: { '/proc/meminfo': null }, tools: { '/usr/sbin/sysctl -n hw.memsize': null } }, /refused: the memory the check can use cannot be read/],
      // read once for the limit, then not for the total (made-up: the second read fails)
      [
        computer(8, 'max', { files: { '/proc/meminfo': [`MemTotal:       ${8 * 1024 * 1024} kB\n`, null] }, tools: { '/usr/sbin/sysctl -n hw.memsize': [`${8 * GIB}\n`, null] } }),
        /refused: the computer memory cannot be read/,
      ],
    ]
    if (LINUX) {
      cases.push([{ files: { '/proc/self/cgroup': null } }, /refused: the memory the check can use cannot be read/])
      cases.push([computer(8, 'not a number'), /refused: the memory the check can use cannot be read/])
      cases.push([computer(8, 'max', { files: { '/sys/fs/cgroup/kit-test/memory.max': null } }), /refused: the memory the check can use cannot be read/])
      // the cgroup read once for the limit, then not for the total (made-up: the second read fails)
      cases.push([computer(8, 'max', { files: { '/proc/self/cgroup': ['0::/kit-test/inner\n', null] } }), /refused: the memory the check can use cannot be read/])
    }
    for (const [config, why] of cases) {
      const lab = labWith({ life: 100 }, {}, config)
      const run = lab.run(['start'])
      expect(run.status, JSON.stringify(config)).toBe(3)
      expect(run.stderr).toMatch(why)
      expect(lab.one().files.result.state).toBe('refused')
      expect(lab.reports()).toEqual([])
    }
  }, 60_000)

  it('[real] other runs: unreadable or with no valid limit count as half and are named, unless from before the restart (test data); a finished run counts as nothing', async () => {
    const now = Math.floor(Date.now() / 1000)
    const boot = now - 600
    const config = computer(8, 'max', {
      files: { '/proc/stat': `cpu  1 2 3 4\nbtime ${boot}\n` },
      tools: { '/usr/sbin/sysctl -n kern.boottime': `{ sec = ${boot}, usec = 0 } Thu Jan  1 00:00:00 2026\n` },
    })
    // 3 GB, and half the computer is 4: one run counted as half is too many (the total may be 6)
    const lab = labWith({ life: 100 }, { fullCheck: { memoryMaxGb: 3 } }, config)
    const other = await outsider(lab, { life: 15_000 })
    const alive = identityOf(other.pid)
    const ids = idsOf(lab)
    const anotherRepo = 'a'.repeat(64)
    const elsewhere = '/kit-test/another-worktree'
    const folder = (id, repoId = ids.repoId) => join(lab.state, 'checks', repoId, id)
    const refusedNaming = (...paths) => {
      const run = lab.run(['start'])
      expect(run.status, run.stderr).toBe(3)
      expect(run.stderr).toMatch(/refused: the total memory limit would be too high; counted as half: /)
      for (const path of paths) expect(run.stderr).toContain(path)
    }
    const passes = (why) => expect(word(startAndWait(lab).waited), why).toBe('passed')
    const beforeBoot = (path) => utimesSync(path, now - 3600, now - 3600)

    // an unreadable record in another worktree of this repo: half, and named; from before the restart: nothing
    const unreadable = forge(lab, { record: 'not a record\n' }, runIdIn(elsewhere))
    refusedNaming(folder(unreadable))
    beforeBoot(folder(unreadable))
    passes('an unreadable record from before the restart')

    // a record with no limit, its runner alive, in another repo: half; a record with a bad limit: half; both named
    const record = recordOf(lab, alive, { repoId: anotherRepo, top: elsewhere })
    const noLimit = forge(lab, { record: { ...record, memoryLimit: null }, started: { at: Date.now() } }, runIdIn(elsewhere), anotherRepo)
    refusedNaming(folder(noLimit, anotherRepo))
    const badLimit = forge(lab, { record: { ...record, memoryLimit: -5 }, started: { at: Date.now() } }, runIdIn(elsewhere), anotherRepo)
    refusedNaming(folder(noLimit, anotherRepo), folder(badLimit, anotherRepo))

    // finished: nothing; the bad one from before the restart: nothing
    forge(lab, { result: { state: 'passed', seconds: 1, left: [] } }, noLimit, anotherRepo)
    beforeBoot(folder(badLimit, anotherRepo))
    passes('a finished run and an unreadable one from before the restart')

    // a good record (1 GB) with a broken result: half, named; from before the restart: nothing
    const brokenResult = forge(lab, { record: { ...record, memoryLimit: GIB }, started: { at: Date.now() }, result: 'not a result\n' }, runIdIn(elsewhere), anotherRepo)
    refusedNaming(folder(brokenResult, anotherRepo))
    beforeBoot(folder(brokenResult, anotherRepo))
    passes('a broken result from before the restart')

    // a valid limit counts as itself: 3 + 1 fits; a finished run with a large one counts as nothing
    forge(lab, { record: { ...record, memoryLimit: GIB }, started: { at: Date.now() } }, runIdIn(elsewhere), anotherRepo)
    forge(lab, { record: { ...record, memoryLimit: 6 * GIB }, started: { at: Date.now() }, result: { state: 'failed', seconds: 1, left: [] } }, runIdIn(elsewhere), anotherRepo)
    passes('a running 1 GB check and a finished 6 GB one')
    expect(lab.signals()).toEqual([])
    expect(await ended(lab, other.pid)).toBe('life')
  }, 90_000)

  const tooHigh = (lab, why) => {
    const run = lab.run(['start'])
    expect(run.status, `${why}: ${run.stderr}`).toBe(3)
    expect(run.stderr, why).toMatch(/refused: the total memory limit would be too high$/m)
  }

  it.skipIf(!LINUX)('[real] the total is three quarters of M, the cgroup limit when it is smaller, and half is half of M (test data; owner answer 25)', async () => {
    // a computer of 8 GB in a window of 4: the total may be 3 GB, and half is 2
    const config = computer(8, String(4 * GIB))
    const a = labWith({ life: 8000 }, { fullCheck: { memoryMaxGb: 2 } }, config)
    const b = labWith({ life: 100 }, { fullCheck: { memoryMaxGb: 2 } }, config)
    const c = labWith({ life: 100 }, { fullCheck: { memoryMaxGb: 1 } }, config)
    b.state = a.state
    c.state = a.state
    const first = a.run(['start'])
    expect(first.status, first.stderr).toBe(0)
    tooHigh(b, '2 + 2 is more than 3')
    expect(word(startAndWait(c).waited), '2 + 1 fits in 3').toBe('passed')
    expect(word(a.run(['wait']))).toBe('passed')
    // an unreadable record in another worktree counts as half of M (2), not half of the computer (4)
    const unreadable = forge(b, { record: 'not a record\n' }, runIdIn('/kit-test/another-worktree'))
    expect(word(startAndWait(c).waited), '1 + 2 fits in 3').toBe('passed')
    const named = b.run(['start'])
    expect(named.status, named.stderr).toBe(3)
    expect(named.stderr).toMatch(/refused: the total memory limit would be too high; counted as half: /)
    expect(named.stderr).toContain(unreadable)
  }, 60_000)

  it.skipIf(!LINUX)('[real] a run in another worktree whose runner or group cannot be read counts as the larger of its own limit and half (made-up process data)', async () => {
    // the total may be 6 GB and half is 4; the made-up runners' stat files cannot be read
    const one = deadIdentity()
    const two = { ...one, pid: one.pid + 1, group: one.pid + 1 }
    const unreadable = (...who) => computer(8, 'max', { files: Object.fromEntries(who.map((id) => [`/proc/${id.pid}/stat`, null])) })
    const lab = labWith({ life: 100 }, { fullCheck: { memoryMaxGb: 2 } }, unreadable(one, two))
    const elsewhere = '/kit-test/another-worktree'
    const at = Date.now()
    // 5 GB, its runner cannot be read: 2 + 5 is more than 6, and it is counted as itself, not as half
    const large = forge(lab, { record: recordOf(lab, one, { top: elsewhere, memoryLimit: 5 * GIB }), started: { at } }, runIdIn(elsewhere))
    tooHigh(lab, 'a runner that cannot be read')
    // finished, with no list of what it left, and its group cannot be read: the same
    forge(lab, { result: { state: 'incomplete', seconds: 1, left: null } }, large)
    tooHigh(lab, 'a group that cannot be read')
    // its group read again (gone): it counts as nothing. 1 GB that cannot be read counts as half (4) and is named
    lab.config(unreadable(two))
    const small = forge(lab, { record: recordOf(lab, two, { top: elsewhere, memoryLimit: GIB }), started: { at } }, runIdIn(elsewhere))
    expect(word(startAndWait(lab).waited), '2 + 4 fits in 6').toBe('passed')
    lab.settings({ fullCheck: { memoryMaxGb: 3 } }, lab.check({ life: 100 }))
    const named = lab.run(['start'])
    expect(named.status, named.stderr).toBe(3)
    expect(named.stderr).toMatch(/refused: the total memory limit would be too high; counted as half: /)
    expect(named.stderr).toContain(small)
    expect(named.stderr).not.toContain(large)
    lab.config(computer(8))
    expect(word(startAndWait(lab).waited), 'both read: nothing is going').toBe('passed')
    expect(lab.signals()).toEqual([])
  }, 60_000)
})

describe('the broker lease (story 104.4 DW-3)', () => {
  /** A lab whose check writes its SAEN_LEASE, SAEN_CPUS and SAEN_MEM_GB to lease.txt, then runs the stand-in. */
  const leaseLab = (settings = {}) => {
    const lab = new Lab(settings)
    // no folder counts as in memory: with the real answer, a TMPDIR on tmpfs adds `tmpKept` to `started`
    lab.config({ inMemory: [] })
    const out = join(lab.dir, 'lease.txt')
    lab.settings(settings, `printf '%s %s %s' "$SAEN_LEASE" "$SAEN_CPUS" "$SAEN_MEM_GB" > '${out}'; ${lab.check({ life: 3000 })}`)
    return { lab, seen: () => readFileSync(out, 'utf8').split(' ') }
  }

  it('[real] the check runs under a final lease named by its run id, its memory limit as the lease\'s memory; the lease is freed at the end', async () => {
    const { lab, seen } = leaseLab({ fullCheck: { memoryMaxGb: 1 } })
    const started = lab.run(['start'])
    expect(started.status, started.stderr).toBe(0)
    await lab.reported(1)
    const [lease] = leasesOf(lab)
    // 110.12 DW-12: the CPUs are broker-caps.mjs classRange('final'), as broker.mjs run takes them
    const caps = await import(/* @vite-ignore */ pathToFileURL(join(SCRIPT, '..', 'broker-caps.mjs')).href)
    const range = caps.classRange('final', {}, osCpus().length)
    expect(lease).toMatchObject({ class: 'final', what: runIdOf(started), mem: { min: 1, max: 1, grant: 1 }, cpu: { min: range.min, max: range.max } })
    expect(lease.pid).toBe(lab.one().files.record.runner.pid)
    expect(lab.one().files.started.lease).toBe(lease.id)
    expect(seen()).toEqual([lease.id, String(lease.cpu.grant), '1'])
    expect(word(lab.run(['wait']))).toBe('passed')
    expect(leasesOf(lab)).toEqual([])
  }, 60_000)

  it('[real] SAEN_BROKER=off: no lease, and the check runs as before', async () => {
    const { lab, seen } = leaseLab({ fullCheck: { memoryMaxGb: 1 } })
    const started = lab.run(['start'], { SAEN_BROKER: 'off' })
    expect(started.status, started.stderr).toBe(0)
    expect(word(lab.run(['wait']))).toBe('passed')
    expect(lab.one().files.started.lease).toBe(null)
    expect(seen()).toEqual(['', '', ''])
    expect(leasesOf(lab)).toEqual([])
  }, 60_000)

  it('[real] break-it: a broker that refuses (its leases folder is not this user\'s own 0700 folder): the check still runs, without a lease', async () => {
    // 1.7.0 made the broker refuse with a reserve that left 0.5 GB; from 1.8.0 (106.1 DW-7) a reserve is at most a
    // quarter of the memory, so no reserve refuses the check's minimum. A leases folder of mode 0755 makes it refuse.
    const { lab, seen } = leaseLab({ fullCheck: { memoryMaxGb: 1 } })
    mkdirSync(join(lab.state, 'leases'), { recursive: true, mode: 0o700 })
    chmodSync(lab.state, 0o700)
    chmodSync(join(lab.state, 'leases'), 0o755)
    const started = lab.run(['start'])
    expect(started.status, started.stderr).toBe(0)
    // F12: start says why there is no lease, and `started` keeps it
    expect(started.stderr).toMatch(/^full-check: tools: [^\n]*\nfull-check: no broker lease \([^\n]*\/leases must be this user's own folder \(mode 0700\)\): the check runs outside the broker\n$/)
    expect(word(lab.run(['wait']))).toBe('passed')
    expect(lab.one().files.started.lease).toBe(null)
    expect(lab.one().files.started.noLease).toMatch(/^\/[^\n]*\/leases must be this user's own folder \(mode 0700\)$/)
    expect(seen()).toEqual(['', '', ''])
  }, 60_000)

  /**
   * The broker settings of a lab whose real `broker.mjs run` must get a lease on any machine: no reserve (the default
   * 4 CPUs and 8 GB leave no room for a 2 GB minimum on a 2-CPU, 7 GB runner) and no live caps, which these tests do
   * not test.
   */
  const OWN_ROOM = { reserveCpu: 0, reserveMemGb: 0, caps: 'off' }

  /** A real `broker.mjs run` in the lab's state folder that holds its lease until `go` is written: { lease, go, done }. */
  const outerLease = async (lab) => {
    const go = join(lab.dir, 'outer-go')
    const child = spawn(process.execPath, [join(SCRIPT, '..', 'broker.mjs'), 'run', '--class', 'builder', '--cpu', '1-2', '--mem', '2G', '--what', 'outer', '--', '/bin/sh', '-c', `while [ ! -e '${go}' ]; do sleep 0.1; done`], {
      cwd: lab.repo,
      env: { ...ENV, SAEN_STATE_DIR: lab.state },
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    let stderr = ''
    child.stderr.on('data', (data) => (stderr += data))
    const done = new Promise((resolve) => child.on('exit', (code) => resolve({ code, stderr })))
    const end = Date.now() + 30_000
    while (leasesOf(lab).length === 0 && Date.now() < end) await sleep(50)
    const [lease] = leasesOf(lab)
    expect(lease, stderr).toMatchObject({ class: 'builder', what: 'outer' })
    return { lease, go: () => (writeFileSync(go, ''), done) }
  }

  it('[real] inside a live lease (SAEN_LEASE): no second lease, one line says so, and the check runs within its grant', async () => {
    const { lab, seen } = leaseLab({ fullCheck: { memoryMaxGb: 1 }, broker: OWN_ROOM })
    const outer = await outerLease(lab)
    try {
      const started = lab.run(['start'], { SAEN_LEASE: outer.lease.id })
      expect(started.status, started.stderr).toBe(0)
      const cpus = outer.lease.cpu.grant
      expect(started.stderr).toBe(`${TOOLS}full-check: inside lease ${outer.lease.id}, the check runs within its grant (${cpus} CPUs, 1 GB); no second lease\n`)
      expect(started.stdout).toMatch(/^started: /m)
      await lab.reported(1)
      expect(leasesOf(lab).map((one) => one.id)).toEqual([outer.lease.id]) // no final lease
      expect(lab.one().files.started).toMatchObject({ lease: null, within: outer.lease.id, cpus, memGb: 1 })
      expect(seen()).toEqual([outer.lease.id, String(cpus), '1'])
      expect(word(lab.run(['wait']))).toBe('passed')
      expect(leasesOf(lab).map((one) => one.id), 'the outer lease is not freed by the check').toEqual([outer.lease.id])
    } finally {
      const ended = await outer.go()
      expect(ended.code, ended.stderr).toBe(0)
    }
    expect(leasesOf(lab)).toEqual([])
  }, 90_000)

  it('[real] F4: a check that runs within a lease ends cancelled when that lease ends, and says why', async () => {
    const settings = { fullCheck: { memoryMaxGb: 1 }, broker: OWN_ROOM }
    const lab = new Lab(settings)
    lab.settings(settings, lab.check({ life: 20_000 }))
    const outer = await outerLease(lab)
    const started = lab.run(['start'], { SAEN_LEASE: outer.lease.id })
    expect(started.status, started.stderr).toBe(0)
    await lab.reported(1)
    const ended = await outer.go() // the outer run ends and frees its lease while the check runs
    expect(ended.code, ended.stderr).toBe(0)
    const waited = lab.run(['wait'])
    expect(word(waited)).toBe('cancelled')
    expect(lab.one().files.result).toMatchObject({ state: 'cancelled', why: 'the lease it ran within ended: start the full check outside broker.mjs run' })
  }, 90_000)

  it('[real] a SAEN_LEASE that names no live lease: one line says it is ignored, and the check takes its own final lease', async () => {
    const { lab, seen } = leaseLab({ fullCheck: { memoryMaxGb: 1 } })
    const stale = randomUUID()
    const started = lab.run(['start'], { SAEN_LEASE: stale })
    expect(started.status, started.stderr).toBe(0)
    expect(started.stderr).toBe(`${TOOLS}full-check: SAEN_LEASE names no live lease of this user; it is ignored\n`)
    await lab.reported(1)
    const [lease] = leasesOf(lab)
    expect(lease).toMatchObject({ class: 'final', what: runIdOf(started) })
    // 108.2: started also holds the time limit read at the start; the load is the machine's, so the scale is bounded
    const { files } = lab.one()
    expect(files.started).toEqual({
      id: runIdOf(started),
      at: expect.any(Number),
      lease: lease.id,
      scale: expect.any(Number),
      limitMinutes: Math.min(720, Math.ceil(240 * files.started.scale)),
      load: expect.any(Number),
      grantCpus: lease.cpu.grant,
    })
    expect(files.started.scale).toBeGreaterThanOrEqual(1)
    expect(files.started.scale).toBeLessThanOrEqual(3)
    expect(seen()[0]).toBe(lease.id)
    expect(word(lab.run(['wait']))).toBe('passed')
  }, 60_000)

  /**
   * Two labs on one state folder whose broker sees a computer with room for exactly one final lease: 2 CPUs less a
   * reserve of 1, no load, 4 GB free, no reserve of memory and no live caps; so the machine's own load cannot change
   * whether the second one waits.
   */
  const roomForOne = (lives) => {
    const settings = { fullCheck: { memoryMaxGb: 1 }, broker: { reserveCpu: 1, reserveMemGb: 0, caps: 'off' } }
    const room = { cpus: 2, loadavg: [0, 0, 0], memory: { totalGb: 8, availableGb: 4 } }
    const [a, b] = lives.map((life) => labWith({ life }, settings, room))
    b.state = a.state
    return [a, b]
  }

  it('[real] the room for one: the first final lease takes the 1 CPU beside the reserve, at any load of the machine', async () => {
    const [a] = roomForOne([3000, 300])
    expect(a.run(['start']).status).toBe(0)
    await a.reported(1)
    expect(leasesOf(a)).toMatchObject([{ class: 'final', cpu: { min: 1, max: 1, grant: 1 }, mem: { grant: 1 } }])
    expect(word(a.run(['wait']))).toBe('passed')
  }, 60_000)

  it('[real] R11: two full checks with room for one: the second prints queued and exits 0, shows queued, then runs after the first; both pass', async () => {
    const [a, b] = roomForOne([3000, 300])
    const first = a.run(['start'])
    expect(first.status, first.stderr).toBe(0)
    // a's final lease took the one free CPU, so b waits in the broker's line
    const second = b.run(['start'])
    expect(second.status, second.stderr).toBe(0)
    const id = runIdOf(second)
    // 1.8.0 (106.7 DW-2): the line names what it waits for, here room, and keeps its place in the line
    expect(second.stdout).toMatch(new RegExp(`^queued: ${id} waits for the broker \\(1 CPUs / 0 GB short\\) \\(queue 1\\)$`, 'm'))
    const filesOf = (runId) => a.runs().find((one) => one.id === runId).files // one state folder for both labs
    expect(filesOf(id).queued).toMatchObject({ id, queue: 1 })
    const shown = b.run(['status'])
    expect([word(shown), shown.status]).toEqual(['queued', 4])
    expect(shown.stdout).toMatch(/^waits for the broker \(1 CPUs \/ 0 GB short\) \(queue 1\)$/m) // status shows the same reason
    expect(word(a.run(['wait']))).toBe('passed')
    const waited = b.run(['wait'])
    expect([word(waited), waited.status]).toEqual(['passed', 0])
    const [ra, rb] = [filesOf(runIdOf(first)), filesOf(id)]
    expect(rb.started.at).toBeGreaterThanOrEqual(ra.result.seconds * 1000 + ra.started.at - 1000)
    expect(rb.started.lease).toMatch(/^[0-9a-f-]{36}$/)
    expect(leasesOf(a)).toEqual([])
  }, 90_000)

  it('[real] R11: stop on a queued run removes its wait entry and ends it as cancelled; its check never runs', async () => {
    const [a, b] = roomForOne([4000, 300])
    expect(a.run(['start']).status).toBe(0)
    const second = b.run(['start'])
    expect(second.stdout).toMatch(/^queued: /m)
    const files = () => a.runs().find((one) => one.id === runIdOf(second)).files // one state folder for both labs
    const waits = () => readdirSync(join(a.state, 'leases')).filter((name) => name.endsWith('.wait'))
    expect(waits()).toHaveLength(1)
    const stopped = b.run(['stop'])
    expect(stopped.status, stopped.stdout).toBe(0)
    expect(stopped.stdout).toMatch(/asked the runner to stop\ncancelled/)
    expect(waits()).toEqual([])
    expect(files().started).toBeUndefined()
    expect(files().result).toMatchObject({ state: 'cancelled' })
    expect(word(a.run(['wait']))).toBe('passed')
    expect(b.reports()).toEqual([])
  }, 90_000)

  it('[real] 113.3 review H2: a queued full check whose wait is cancelled (broker.mjs cancel) is refused with that line; it never runs outside the broker', async () => {
    const [a, b] = roomForOne([4000, 300])
    expect(a.run(['start']).status).toBe(0)
    const second = b.run(['start'])
    expect(second.stdout).toMatch(/^queued: /m)
    const files = () => a.runs().find((one) => one.id === runIdOf(second)).files // one state folder for both labs
    const waits = () => readdirSync(join(a.state, 'leases')).filter((name) => name.endsWith('.wait'))
    expect(waits()).toHaveLength(1)
    // the mark broker.mjs cancel writes, put in this test's own state folder (the runner was started detached, so no
    // process of this test is in its parent chain)
    writeFileSync(join(a.state, 'leases', waits()[0].replace(/\.wait$/, '.cancel')), JSON.stringify({ by: nodeProcess.pid, at: Date.now() }), { mode: 0o600 })
    const end = Date.now() + 30_000
    while (files().result === undefined && Date.now() < end) await new Promise((done) => setTimeout(done, 100))
    expect(files().result).toMatchObject({ state: 'refused' })
    expect(files().result.why).toMatch(/was cancelled while it waited \(broker\.mjs cancel\); it did not start/)
    expect(files().started).toBeUndefined()
    expect(waits()).toEqual([])
    expect(word(a.run(['wait']))).toBe('passed')
    expect(b.reports()).toEqual([])
  }, 90_000)

  it('[real] F5 and 110.12 DW-12: 32 CPUs, 59 GB, no memoryMaxGb: the final lease asks 4-21 CPUs (classRange) and 2-7.3 GB with no scope; it starts beside a builder and a builder starts beside it', async () => {
    const settings = { broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'auto' } }
    const files = { '/proc/meminfo': `MemTotal:       ${59 * 1024 * 1024} kB\n`, '/proc/self/cgroup': '0::/kit-test\n', '/sys/fs/cgroup/kit-test/memory.max': 'max\n' }
    const lab = labWith({ life: 8000 }, settings, { cpus: 32, loadavg: [0, 0, 0], memory: { totalGb: 59, availableGb: 24 }, files })
    const broker = await import(/* @vite-ignore */ pathToFileURL(join(SCRIPT, '..', 'broker.mjs')).href)
    const view = { ...broker.SYSTEM, cwd: () => lab.repo, stateDir: () => lab.state, cpus: () => 32, loadavg: () => [0, 0, 0], busyCores: () => null, memory: () => ({ total: 59 * GIB, available: 24 * GIB }), memoryUse: () => 0, err: () => {} }
    view.settings = () => ({ ok: true, errors: [], settings: { workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'off' } } })
    const builder = (abort) => broker.acquire({ class: 'builder', what: 'builder', abort }, view)
    const first = await builder()
    try {
      const started = lab.run(['start'])
      expect(started.status, started.stderr).toBe(0)
      expect(started.stdout).toMatch(/^started: /m) // not queued behind the builder
      const final = leasesOf(lab).find((one) => one.class === 'final')
      expect(final).toMatchObject({ what: runIdOf(started), cpu: { min: 4, max: 21, grant: 21 }, mem: { min: 2, max: 7.3, grant: 7.3 } })
      expect(final.scope).toBeUndefined()
      const stop = AbortSignal.timeout(5_000)
      const second = await builder(stop)
      expect([second.cpu.grant, second.mem.grant]).toEqual([3, 4]) // 28 - 4 - 21 CPUs; 24 - 8 - 4 - 7.3 GB free
      await broker.release(second.id, view)
      expect(word(lab.run(['wait']))).toBe('passed')
    } finally {
      await broker.release(first.id, view)
    }
  }, 60_000)

  it.skipIf(!LINUX)('[fixture] stop reads again while a runner that has saved its result is ending and cannot be read for a moment (the DW-5 flake)', async () => {
    const lab = new Lab()
    const dead = deadIdentity()
    const id = forge(lab, {
      record: recordOf(lab, dead),
      started: { at: Date.now() },
      result: { state: 'cancelled', why: null, exitCode: null, signal: null, seconds: 1, left: [] },
    })
    // made-up process data: the runner is a zombie whose threads are still ending for its first four reads, then gone
    const path = `/proc/${dead.pid}/stat`
    let reads = 0
    const zombie = `${dead.pid} (node) Z 1 ${dead.pid} ${'0 '.repeat(14)}2 0 ${dead.start} 0 0\n`
    const readFile = (file) => {
      if (file === path && (reads += 1) <= 4) return Buffer.from(zombie, 'latin1')
      // while it is ending, its status file is still there
      if (file === `/proc/${dead.pid}/status` && reads <= 4) return Buffer.from(`Uid:\t${dead.uid}\t${dead.uid}\t${dead.uid}\t${dead.uid}\n`, 'latin1')
      return api.SYSTEM.readFile(file)
    }
    const stopped = await inProcess(lab, ['stop', '--run', id], { readFile })
    expect(reads, 'the runner was read as ending first').toBeGreaterThan(4)
    expect(stopped.stdout).not.toMatch(/still running/)
    expect(stopped.status, stopped.stdout).toBe(0)
  }, 60_000)
})

describe('stays in its window', () => {
  it.skipIf(!LINUX)('[real] on Linux, the runner, the check and its child have start’s cgroup', async () => {
    const lab = new Lab()
    lab.settings({}, lab.check({ life: 2500, child: lab.plan({ life: 2000 }) }))
    const own = readFileSync('/proc/self/cgroup', 'utf8')
    expect(lab.run(['start']).status).toBe(0)
    const [{ pid: runner }] = readJsonLines(join(lab.dir, 'runners.jsonl'))
    const runnerGroup = readFileSync(`/proc/${runner}/cgroup`, 'utf8')
    const reports = await lab.reported(2)
    expect(reports).toHaveLength(2)
    expect(runnerGroup).toBe(own)
    for (const report of reports) expect(report.cgroup).toBe(own)
    expect(word(lab.run(['wait']))).toBe('passed')
  }, 60_000)
})

describe('names, N5 and progress (story 106.7)', () => {
  /** The broker settings of a lab whose final lease must be granted on any machine (as OWN_ROOM above). */
  const ROOM = { reserveCpu: 0, reserveMemGb: 0, caps: 'off' }
  /** broker.mjs in this process, on the lab's state folder, with a computer of 32 CPUs and room to spare. */
  const brokerOf = async (lab) => {
    const broker = await import(/* @vite-ignore */ pathToFileURL(join(SCRIPT, '..', 'broker.mjs')).href)
    const lines = []
    const view = { ...broker.SYSTEM, cwd: () => lab.repo, stateDir: () => lab.state, cpus: () => 32, loadavg: () => [0, 0, 0], busyCores: () => null, memory: () => ({ total: 64 * GIB, available: 48 * GIB }), memoryUse: () => 0, err: (text) => lines.push(text) }
    view.settings = () => ({ ok: true, errors: [], settings: { workers: { max: 4, maxLoad: 0.5 }, broker: ROOM } })
    /** A builder lease with these names; `ms`: give up waiting after that long (a rejection). */
    const builder = (what, names, ms) => broker.acquire({ class: 'builder', what, names, ...(ms ? { abort: AbortSignal.timeout(ms) } : {}) }, view)
    return { broker, view, builder, lines }
  }
  /** A lab whose check writes $SAEN_PROGRESS_FILE and what that file holds when the check starts, then runs the stand-in. */
  const progressLab = (life, settings = { fullCheck: { memoryMaxGb: 1 }, broker: ROOM }) => {
    const lab = new Lab(settings)
    const [path, seen] = [join(lab.dir, 'progress-path.txt'), join(lab.dir, 'progress-seen.txt')]
    lab.settings(settings, `printf '%s' "$SAEN_PROGRESS_FILE" > '${path}'; cat "$SAEN_PROGRESS_FILE" > '${seen}' 2>/dev/null; ${lab.check({ life })}`)
    return { lab, path: () => readFileSync(path, 'utf8'), seen: () => readFileSync(seen, 'utf8') }
  }

  it('[real] DW-1: start --needs stack holds stack in its final lease for the whole check: a --needs stack builder waits while it runs', async () => {
    const settings = { fullCheck: { memoryMaxGb: 1 }, broker: ROOM }
    const lab = labWith({ life: 4000 }, settings)
    const started = lab.run(['start', '--needs', 'stack'])
    expect(started.status, started.stderr).toBe(0)
    expect(started.stdout).toMatch(/^started: /m)
    await lab.reported(1)
    const [final] = leasesOf(lab)
    expect(final).toMatchObject({ class: 'final', what: runIdOf(started), needs: ['stack'] })
    expect(lab.one().files.started).toMatchObject({ lease: final.id, names: { needs: ['stack'] } })
    const { builder, lines } = await brokerOf(lab)
    await expect(builder('needs-stack', { needs: 'stack' }, 1500)).rejects.toThrow('stopped while it waited')
    expect(lines.join('')).toContain(`stack held by final '${runIdOf(started)}'`)
    expect(word(lab.run(['wait']))).toBe('passed')
    expect(leasesOf(lab)).toEqual([])
  }, 60_000)

  it('[real] DW-1 break-it: --needs twice, or a bad name, exits 2 and writes nothing; --needs a,a is held once', async () => {
    const lab = labWith({ life: 300 }, { fullCheck: { memoryMaxGb: 1 }, broker: ROOM })
    for (const args of [['--needs', 'stack', '--needs', 'stack'], ['--needs', 'Stack!'], ['--quiet', 'docker', '--changes', 'docker'], ['--needs', '']]) {
      const ran = lab.run(['start', ...args])
      expect(ran.status, args.join(' ')).toBe(2)
      expect(ran.stderr).toMatch(/^full-check: the arguments are missing, unknown or badly shaped\nusage: /)
    }
    expect(lab.runs()).toEqual([])
    const started = lab.run(['start', '--needs', 'a,a'])
    expect(started.status, started.stderr).toBe(0)
    await lab.reported(1)
    expect(leasesOf(lab)).toMatchObject([{ class: 'final', needs: ['a'] }])
    expect(word(lab.run(['wait']))).toBe('passed')
  }, 60_000)

  it('[real] DW-2: a final lease blocked by stack: start prints queued with the reason and exits 0 at once; status shows the same reason', async () => {
    const lab = labWith({ life: 300 }, { fullCheck: { memoryMaxGb: 1 }, broker: ROOM })
    const { broker, view, builder } = await brokerOf(lab)
    const holder = await builder('holder', { needs: 'stack' })
    let id
    try {
      const t0 = Date.now()
      const started = lab.run(['start', '--needs', 'stack'])
      expect(started.status, started.stderr).toBe(0)
      expect(Date.now() - t0, 'at once, not after 30 seconds').toBeLessThan(15_000)
      id = runIdOf(started)
      expect(started.stdout).toMatch(new RegExp(`^queued: ${id} waits for the broker \\(stack held by builder 'holder'\\) \\(queue 1\\)$`, 'm'))
      const shown = lab.run(['status'])
      expect([word(shown), shown.status]).toEqual(['queued', 4])
      expect(shown.stdout).toMatch(/^waits for the broker \(stack held by builder 'holder'\) \(queue 1\)$/m)
    } finally {
      await broker.release(holder.id, view)
    }
    expect(word(lab.run(['wait']))).toBe('passed')
    expect(lab.one().files.queued).toMatchObject({ id, queue: 1, why: "stack held by builder 'holder'" })
  }, 60_000)

  it('[real] DW-2 break-it: --changes docker while a quiet run lives is queued with the reason, not an error', async () => {
    const lab = labWith({ life: 300 }, { fullCheck: { memoryMaxGb: 1 }, broker: ROOM })
    const { broker, view, builder } = await brokerOf(lab)
    const quiet = await builder('quiet-run', { quiet: 'docker' })
    try {
      const started = lab.run(['start', '--changes', 'docker'])
      expect(started.status, started.stderr).toBe(0)
      expect(started.stdout).toMatch(/^queued: \S+ waits for the broker \(docker held by builder 'quiet-run'\) \(queue 1\)$/m)
    } finally {
      await broker.release(quiet.id, view)
    }
    expect(word(lab.run(['wait']))).toBe('passed')
  }, 60_000)

  it('[fixture] DW-2 break-it: a queued run whose runner is gone is no longer queued: incomplete', async () => {
    const lab = new Lab()
    forge(lab, { record: recordOf(lab, deadIdentity()), queued: { at: Date.now(), queue: 1, why: "stack held by builder 'x'" } })
    const shown = await inProcess(lab, ['status'])
    expect([word(shown), shown.status]).toEqual(['incomplete', 1])
  })

  it('[real] DW-3: inside a live lease that does not hold a name, start refuses with exit 3 and writes nothing', async () => {
    const lab = labWith({ life: 300 }, { fullCheck: { memoryMaxGb: 1 }, broker: ROOM })
    const { broker, view, builder } = await brokerOf(lab)
    const outer = await builder('outer', {})
    try {
      const ran = lab.run(['start', '--needs', 'stack'], { SAEN_LEASE: outer.id })
      expect(ran.status, ran.stderr).toBe(3)
      expect(ran.stderr).toBe(`${TOOLS}full-check: refused: inside lease ${outer.id}, which does not hold --needs stack: pass the names to the outer run\n`)
      expect(lab.runs()).toEqual([])
      expect(lab.reports()).toEqual([])
    } finally {
      await broker.release(outer.id, view)
    }
  }, 60_000)

  it('[real] DW-3: SAEN_BROKER=off says in one stderr line which names it does not hold, and the check runs', async () => {
    const lab = labWith({ life: 300 }, { fullCheck: { memoryMaxGb: 1 } })
    const started = lab.run(['start', '--needs', 'stack', '--quiet', 'docker'], { SAEN_BROKER: 'off' })
    expect(started.status, started.stderr).toBe(0)
    expect(started.stderr).toBe(`${TOOLS}full-check: off (SAEN_BROKER=off), no lease; not held: --needs stack, --quiet docker\n`)
    expect(word(lab.run(['wait']))).toBe('passed')
    expect(leasesOf(lab)).toEqual([])
  }, 60_000)

  it('[real] DW-4: with --quiet docker, the runner starts the docker watch for its lease once and stops it at the end (a stub docker)', async () => {
    const lab = labWith({ life: 2000 }, { fullCheck: { memoryMaxGb: 1 }, broker: ROOM })
    const bin = join(lab.dir, 'bin')
    mkdirSync(bin)
    const [calls, ended] = [join(lab.dir, 'docker-calls.txt'), join(lab.dir, 'docker-ended.txt')]
    const event = JSON.stringify({ Type: 'container', Action: 'start', Actor: { Attributes: { name: 'other' } }, time: 1 })
    // the stub ends by itself after 30 s; the watch's stop() ends it sooner (SIGTERM)
    writeFileSync(join(bin, 'docker'), [
      '#!/bin/sh',
      `echo "$1" >> '${calls}'`,
      'if [ "$1" = version ]; then echo 27.0; exit 0; fi',
      `trap 'echo stopped > "${ended}"; exit 0' TERM`,
      `echo '${event}'`,
      'i=0; while [ $i -lt 300 ]; do sleep 0.1; i=$((i+1)); done',
    ].join('\n'), { mode: 0o755 })
    const started = lab.run(['start', '--quiet', 'docker'], { PATH: `${bin}:${ENV.PATH}` })
    expect(started.status, started.stderr).toBe(0)
    await lab.reported(1)
    const [final] = leasesOf(lab)
    expect(final).toMatchObject({ class: 'final', quiet: ['docker'] })
    expect(word(lab.run(['wait']))).toBe('passed')
    const end = Date.now() + 5000
    while (!existsSync(ended) && Date.now() < end) await sleep(50)
    expect(readFileSync(calls, 'utf8').split('\n').filter(Boolean).sort()).toEqual(['events', 'version'])
    expect(readFileSync(ended, 'utf8')).toBe('stopped\n')
    expect(readJsonLines(join(lab.state, 'quiet', `${final.id}.jsonl`))).toMatchObject([{ type: 'container', action: 'start', name: 'other' }])
  }, 60_000)

  it('[fixture] DW-5 N5: within a lease, one failed grantOf read goes on; two, one second apart, mean it ended', async () => {
    const lab = new Lab()
    const { broker, view, builder } = await brokerOf(lab)
    const outer = await builder('outer', {})
    const file = join(lab.state, 'leases', `${outer.id}.json`)
    const aside = `${file}.aside`
    const sleeps = []
    const system = { ...api.SYSTEM, cwd: () => lab.repo, stateDir: () => lab.state, sleep: async (ms) => { sleeps.push(ms); if (existsSync(aside)) renameSync(aside, file) } }
    try {
      expect(await api.outerEnded(outer.id, system), 'a good read').toBe(false)
      expect(sleeps).toEqual([])
      renameSync(file, aside) // one failed read (a read race); the file is back for the second
      expect(await api.outerEnded(outer.id, system), 'one failed read').toBe(false)
      expect(sleeps).toEqual([1000])
      const gone = { ...system, sleep: async (ms) => { sleeps.push(ms) } }
      renameSync(file, aside) // two failed reads
      expect(await api.outerEnded(outer.id, gone), 'two failed reads').toBe(true)
      expect(sleeps).toEqual([1000, 1000])
      renameSync(aside, file)
    } finally {
      await broker.release(outer.id, view)
    }
  })

  it('[real] DW-6: 4 CPUs and 8 GB with the default reserve: the final lease asks 1-3 CPUs (classRange) and 2-4 GB, which the room allows', async () => {
    const files = { '/proc/meminfo': `MemTotal:       ${8 * 1024 * 1024} kB\n`, '/proc/self/cgroup': '0::/kit-test\n', '/sys/fs/cgroup/kit-test/memory.max': 'max\n' }
    const lab = labWith({ life: 300 }, {}, { cpus: 4, loadavg: [0, 0, 0], memory: { totalGb: 8, availableGb: 8 }, files })
    const started = lab.run(['start'])
    expect(started.status, started.stderr).toBe(0)
    expect(started.stdout).toMatch(/^started: /m)
    expect(started.stderr).toBe(TOOLS)
    const lease = lab.one().files.started.lease
    expect(lease).toMatch(/^[0-9a-f-]{36}$/)
    expect(leasesOf(lab).find((one) => one.id === lease)).toMatchObject({ cpu: { min: 1, max: 3 }, mem: { min: 2, max: 4 } })
    expect(word(lab.run(['wait']))).toBe('passed')
  }, 60_000)

  it('[real] DW-7: the check gets SAEN_PROGRESS_FILE of its lease; the runner writes running, then the result, and never on a timer', async () => {
    const { lab, path, seen } = progressLab(4000)
    const started = lab.run(['start'])
    expect(started.status, started.stderr).toBe(0)
    const id = runIdOf(started)
    await lab.reported(1)
    const lease = lab.one().files.started.lease
    const file = join(lab.state, 'progress', `${lease}.txt`)
    expect(path()).toBe(file)
    expect(seen()).toBe(`full check ${id}: running\n`)
    // a check that does nothing for a while: its progress line stops changing (106.3 sees it idle)
    const before = statSync(file).mtimeMs
    await sleep(2500)
    expect(statSync(file).mtimeMs).toBe(before)
    expect(readFileSync(file, 'utf8')).toBe(`full check ${id}: running\n`)
    expect(word(lab.run(['wait']))).toBe('passed')
    expect(readFileSync(file, 'utf8')).toBe(`full check ${id}: passed\n`)
    expect(statSync(file).mode & 0o777).toBe(0o600)
  }, 60_000)

  it('[real] DW-7: a queued run writes queued to the progress file of its place in the line, once', async () => {
    const lab = labWith({ life: 300 }, { fullCheck: { memoryMaxGb: 1 }, broker: ROOM })
    const { broker, view, builder } = await brokerOf(lab)
    const holder = await builder('holder', { needs: 'stack' })
    try {
      const started = lab.run(['start', '--needs', 'stack'])
      expect(started.status, started.stderr).toBe(0)
      const [wait] = readdirSync(join(lab.state, 'leases')).filter((name) => name.endsWith('.wait'))
      const file = join(lab.state, 'progress', wait.replace(/\.wait$/, '.txt'))
      expect(readFileSync(file, 'utf8')).toBe(`full check ${runIdOf(started)}: queued\n`)
    } finally {
      await broker.release(holder.id, view)
    }
    expect(word(lab.run(['wait']))).toBe('passed')
  }, 60_000)
})

describe('the temp folder on disk (story 107.8 DW-2; ruling R18: the cache folder, never the state folder)', () => {
  // with no XDG_CACHE_HOME, the cache folder is $HOME/.cache; HOME is this file's own temp folder
  const CACHE_TMP = join(HOME, '.cache', 'saen-kit', 'tmp')

  it('[real] a temp folder on tmpfs: TMPDIR is <cache>/saen-kit/tmp/<run id>, made before, removed after', async () => {
    const lab = labWith({ life: 200 }, {}, { inMemory: [ENV.TMPDIR] })
    const { started, waited } = startAndWait(lab)
    expect(word(waited)).toBe('passed')
    const id = runIdOf(started)
    const moved = join(CACHE_TMP, id)
    const [report] = lab.reports()
    expect(report.tmpdir).toBe(moved)
    expect(report.tmpReady, 'the folder is there while the check runs').toBe(true)
    expect(existsSync(moved), 'the folder is removed after the run').toBe(false)
    expect(lab.one().files.started.tmp).toBe(moved)
    expect(existsSync(join(lab.state, 'tmp')), 'nothing is made in the state folder').toBe(false)
  }, 60_000)

  it('[real] a temp folder on disk: TMPDIR is left as it was, and nothing is made', async () => {
    const lab = labWith({ life: 200 }, {}, { inMemory: [] })
    const { started, waited } = startAndWait(lab)
    expect(word(waited)).toBe('passed')
    const [report] = lab.reports()
    expect(report.tmpdir).toBe(ENV.TMPDIR)
    expect(existsSync(join(lab.state, 'tmp'))).toBe(false)
    expect(existsSync(join(CACHE_TMP, runIdOf(started)))).toBe(false)
    expect(lab.one().files.started.tmp).toBeUndefined()
  }, 60_000)

  it('[real] the cache folder on tmpfs too: TMPDIR is kept, and `started` says why', async () => {
    const lab = new Lab({}, null, {})
    lab.settings({}, lab.check({ life: 200 }))
    const cachePlaces = [HOME, join(HOME, '.cache'), join(HOME, '.cache', 'saen-kit'), CACHE_TMP]
    lab.config({ inMemory: [ENV.TMPDIR, ...cachePlaces] })
    const { waited } = startAndWait(lab)
    expect(word(waited)).toBe('passed')
    expect(lab.reports()[0].tmpdir).toBe(ENV.TMPDIR)
    expect(lab.one().files.started.tmpKept).toBe('the cache folder is not known to be on disk')
  }, 60_000)

  it('[fixture] diskTemp: no TMPDIR means /tmp; XDG_CACHE_HOME, else HOME/.cache; a parent not this user\'s own keeps it', () => {
    const [home, stateDir] = [temp(), temp()]
    const state = { path: stateDir, uid: nodeProcess.getuid() }
    const asked = []
    const system = { inMemory: (path) => (asked.push(path), path === '/tmp') }
    const moved = api.diskTemp(state, 'run-a', { HOME: home }, system)
    expect(asked[0]).toBe('/tmp')
    const parent = join(home, '.cache', 'saen-kit', 'tmp')
    expect(moved).toEqual({ path: join(parent, 'run-a') })
    expect(statSync(moved.path).mode & 0o777).toBe(0o700)
    expect(api.diskTemp(state, 'run-b', { HOME: home, TMPDIR: '/disk' }, system)).toEqual({})
    const xdg = join(temp(), 'cache')
    expect(api.diskTemp(state, 'run-x', { HOME: home, XDG_CACHE_HOME: xdg }, system)).toEqual({ path: join(xdg, 'saen-kit', 'tmp', 'run-x') })
    const relative = api.diskTemp(state, 'run-r', { HOME: home, XDG_CACHE_HOME: 'cache' }, system)
    expect(relative, 'an XDG_CACHE_HOME that is not a full path is ignored').toEqual({ path: join(parent, 'run-r') })
    const unknown = { inMemory: (path) => (path === '/tmp' ? true : null) }
    expect(api.diskTemp(state, 'run-c', { HOME: home }, unknown)).toEqual({ kept: 'the cache folder is not known to be on disk' })
    expect(api.diskTemp(state, 'run-n', {}, system)).toEqual({ kept: 'the cache folder is not known (no XDG_CACHE_HOME or HOME)' })
    chmodSync(parent, 0o755)
    const loose = { kept: `${parent} is not this user's own folder` }
    expect(api.diskTemp(state, 'run-d', { HOME: home }, system)).toEqual(loose)
    expect(existsSync(join(parent, 'run-d'))).toBe(false)
    expect(existsSync(join(stateDir, 'tmp')), 'nothing is made in the state folder').toBe(false)
  })

  it('[fixture] R18: the chosen folder is never inside the kit\'s state folder, also through a link', () => {
    const home = temp()
    const stateDir = join(home, '.saen-kit')
    mkdirSync(stateDir, { mode: 0o700 })
    const state = { path: stateDir, uid: nodeProcess.getuid() }
    const system = { inMemory: (path) => path === '/tmp' }
    const link = join(temp(), 'cache-link')
    symlinkSync(stateDir, link)
    const envs = [
      { HOME: home },
      { HOME: stateDir },
      { HOME: home, XDG_CACHE_HOME: stateDir },
      { HOME: home, XDG_CACHE_HOME: join(stateDir, 'cache') },
      { HOME: home, XDG_CACHE_HOME: link },
      { HOME: home, XDG_CACHE_HOME: `${stateDir}/` },
    ]
    envs.forEach((env, n) => {
      const got = api.diskTemp(state, `run-${n}`, env, system)
      if (got.path !== undefined) {
        expect(api.insideFolder(got.path, stateDir), JSON.stringify(env)).toBe(false)
        expect(got.path.startsWith(`${stateDir}/`), JSON.stringify(env)).toBe(false)
      } else expect(got.kept, JSON.stringify(env)).toMatch(/is inside the kit's state folder$/)
    })
    // the first env (HOME's own .cache) moved the folder: the cache folder, outside the state folder
    expect(api.diskTemp(state, 'run-z', { HOME: home }, system)).toEqual({ path: join(home, '.cache', 'saen-kit', 'tmp', 'run-z') })
    expect(readdirSync(stateDir), 'nothing is made in the state folder').toEqual([])
    expect(api.insideFolder(join(home, '.cache'), stateDir)).toBe(false)
    expect(api.insideFolder(`${stateDir}-other`, stateDir), 'a sibling with the same start is not inside').toBe(false)
  })
})

// ── story 110.4: the start rule, and the signal of a stopped run's record ────

/**
 * The 1.8.3 reader: the base commit's (c8355bf) check-records.mjs isRecord. CI clones with depth 1, so the base commit
 * cannot be read in a test: the kit's own copy is used, whose isRecord this story does not change, and its signal
 * rule is also checked against the base's pattern, copied here (check-records.mjs at c8355bf: `const SIGNAL`).
 */
const BASE_SIGNAL = /^SIG[A-Z0-9]{1,12}$/
async function baseIsRecord() {
  const { isRecord } = await import(/* @vite-ignore */ pathToFileURL(join(REPO, 'kit', 'core', '.saen', 'check-records.mjs')).href)
  return (record) => isRecord(record) && (record.signal === null || BASE_SIGNAL.test(record.signal))
}
const fullRunRecords = (lab) => readJsonLines(join(lab.dir, 'full-run-records.jsonl'))
const BOTH_OFF = /refused: optIn\.agentLimits is off in HEAD and checks\.pr is off on the default branch/

describe('story 110.4 DW-1 to DW-3: start runs when checks.pr is on for the default branch', () => {
  const OFF = { optIn: { agentLimits: false } }
  const refusedNothingWritten = (run, lab, why) => {
    expect(run.stderr).toMatch(why)
    expect(run.status).toBe(3)
    expect(run.runners).toEqual([])
    expect(existsSync(lab.state), 'nothing is written').toBe(false)
  }

  it('[real] DW-1: on a story branch too, the default branch\'s checks.pr decides: the run starts and passes', async () => {
    const lab = new Lab({ ...OFF, checks: { pr: true } })
    git(lab.repo, 'checkout', '-q', '-b', 'story/1.1')
    expect(word(startAndWait(lab).waited)).toBe('passed')
  }, 60_000)

  it('[real] DW-1: agentLimits off and checks.pr on: the run passes and writes its full-run record', async () => {
    const lab = new Lab({ ...OFF, checks: { pr: true } })
    const { waited } = startAndWait(lab, ['--epic', '12-twelve'])
    expect(word(waited)).toBe('passed')
    expect(fullRunRecords(lab)).toMatchObject([{ kind: 'full-run', epic: '12-twelve', what: 'pass', exit: 0, signal: null }])
  }, 60_000)

  it('[real] DW-2: agentLimits on and checks.pr off starts and passes as today', async () => {
    const on = new Lab({ checks: { pr: false } })
    expect(word(startAndWait(on).waited)).toBe('passed')
  }, 60_000)

  it('[fixture] DW-2: both off is refused, exit 3, with a line naming both settings', async () => {
    const off = new Lab({ ...OFF, checks: { pr: false } })
    refusedNothingWritten(await inProcess(off, ['start']), off, BOTH_OFF)
    const none = new Lab(OFF) // no checks settings at all
    refusedNothingWritten(await inProcess(none, ['start']), none, BOTH_OFF)
  })

  it('[fixture] DW-3: checks.pr on only in a branch or the work tree does not start it', async () => {
    const lab = new Lab(OFF)
    git(lab.repo, 'checkout', '-q', '-b', 'story/1.1')
    lab.settings({ ...OFF, checks: { pr: true } }, lab.check({ life: 300 })) // committed on the branch, not on main
    refusedNothingWritten(await inProcess(lab, ['start']), lab, BOTH_OFF)
    const tree = new Lab(OFF)
    const settings = JSON.parse(readFileSync(join(tree.repo, '.saen', 'process.json'), 'utf8'))
    writeFileSync(join(tree.repo, '.saen', 'process.json'), JSON.stringify({ ...settings, checks: { pr: true } }))
    git(tree.repo, 'update-index', '--assume-unchanged', '.saen/process.json') // so the clean check is not the one that refuses
    const run = await inProcess(tree, ['start'])
    expect(run.stderr).toMatch(/refused: (optIn\.agentLimits is off in HEAD and checks\.pr is off|the work tree is not clean)/)
    expect(run.status).toBe(3)
    expect(existsSync(tree.state)).toBe(false)
  })

  it('[fixture] DW-3: the default branch\'s settings in error, or none to read with checks on in the work tree: exit 3', async () => {
    const lab = new Lab({ ...OFF, checks: { pr: 'yes' } }) // main's copy is in error
    git(lab.repo, 'checkout', '-q', '-b', 'story/1.1')
    lab.settings(OFF, lab.check({ life: 300 }))
    refusedNothingWritten(await inProcess(lab, ['start']), lab, /refused: the default branch's settings are in error: /)
    const lone = new Lab({ ...OFF, checks: { pr: true } })
    git(lone.repo, 'branch', '-q', '-m', 'main', 'work') // no main, no master, no remote: no default branch
    refusedNothingWritten(await inProcess(lone, ['start']), lone, /refused: the default branch's settings are in error: no default branch/)
  })
})

describe('story 110.4 DW-4: a stopped run is recorded with the signal that stopped it', () => {
  const EPIC = ['--epic', '12-twelve']
  const QUIET = { minuteMs: 1000, cpus: 4, loadavg: [0, 0, 0] }
  let isRecord
  beforeAll(async () => {
    isRecord = await baseIsRecord()
  })
  const checked = (lab, what) => {
    const records = fullRunRecords(lab)
    expect(records).toHaveLength(1)
    for (const record of records) expect(isRecord(record), `the base commit's isRecord takes ${JSON.stringify(record)}`).toBe(true)
    expect(records[0]).toMatchObject({ kind: 'full-run', epic: '12-twelve', what })
    return records[0]
  }

  it('[real] cancelled by stop: what fail, signal SIGTERM, though the check exited with a plain code', async () => {
    const lab = labWith({ life: 20_000 })
    expect(lab.run(['start', ...EPIC]).status).toBe(0)
    await lab.reported(1)
    expect(lab.run(['stop']).status).toBe(0)
    expect(word(lab.run(['wait']))).toBe('cancelled')
    expect(await ended(lab, lab.reports()[0].pid)).toBe('term') // the stand-in exits 143 on SIGTERM: no signal of its own
    expect(checked(lab, 'fail')).toMatchObject({ signal: 'SIGTERM', exit: 143 })
  }, 60_000)

  it('[real] timed out: what fail, signal SIGTERM', async () => {
    const lab = labWith({ life: 20_000 }, { fullCheck: { timeoutMinutes: 2 } }, QUIET)
    const { waited } = startAndWait(lab, EPIC)
    expect(word(waited)).toBe('timed-out')
    expect(checked(lab, 'fail')).toMatchObject({ signal: 'SIGTERM', exit: 143 })
  }, 60_000)

  it('[real] stopped for memory: what fail, signal SIGKILL, though the check ended on SIGTERM with a plain code', async () => {
    const limit = { fullCheck: { memoryMaxGb: 100 } }
    const lab = new Lab(limit, null, { gib: MIB })
    lab.settings(limit, lab.check({ life: 20_000, grow: 300, step: 32 }))
    const { waited } = startAndWait(lab, EPIC)
    expect(word(waited)).toBe('over-memory')
    expect(checked(lab, 'fail')).toMatchObject({ signal: 'SIGKILL', exit: 143 })
  }, 60_000)

  it('[real] a run that ended red on its own: what fail, its exit code, no signal', async () => {
    const lab = labWith({ life: 100, exit: 3 })
    const { waited } = startAndWait(lab, EPIC)
    expect(word(waited)).toBe('failed')
    expect(checked(lab, 'fail')).toMatchObject({ signal: null, exit: 3 })
  }, 60_000)

  it('[fixture] the three signal names pass the base commit\'s isRecord; another word does not', () => {
    const record = { v: 1, time: '2026-12-11T00:00:00.000Z', kind: 'full-run', story: null, epic: '12-twelve', commit: 'a'.repeat(40), clean: true, files: [], exit: 1, signal: null, ranS: 1, lease: null, what: 'fail', argv: 'b'.repeat(64) }
    for (const signal of ['SIGTERM', 'SIGKILL', null]) expect(isRecord({ ...record, signal }), String(signal)).toBe(true)
    for (const signal of ['timed-out', 'memory', 'SIGTERMINATEDNOW']) expect(isRecord({ ...record, signal }), signal).toBe(false)
  })
})

// ── story 110.12: the final class's CPUs, test ports and skipped tests ──────────

describe('story 110.12: the final lease, its ports and the skip check', () => {
  const MEMORY = { '/proc/meminfo': `MemTotal:       ${64 * 1024 * 1024} kB\n`, '/proc/self/cgroup': '0::/kit-test\n', '/sys/fs/cgroup/kit-test/memory.max': 'max\n' }
  const COMPUTER = { cpus: 32, loadavg: [0, 0, 0], memory: { totalGb: 64, availableGb: 64 }, files: MEMORY }
  const LIST = 'cat "$SAEN_REPORT_DIR/skips.txt"'
  /** A lab whose check runs `before` in bash, then the stand-in; `commands` adds to commands.verifyPr. */
  const shellLab = (before, { settings = {}, commands = {}, config = {}, life = 300 } = {}) => {
    const lab = new Lab(settings, null, config)
    const verifyPr = `${before}; ${lab.check({ life })}`
    lab.settings({ ...settings, commands: { verifyPr, ...commands } }, verifyPr)
    return lab
  }
  const out = (run) => run.stdout.split('\n')

  it('[real] DW-12: a broker.classCpu.final value changes the final lease as it changes broker.mjs run', async () => {
    const classCpu = { final: '6-10', release: 'half-3/4' }
    const lab = labWith({ life: 300 }, { fullCheck: { memoryMaxGb: 1 }, broker: { classCpu } }, COMPUTER)
    const started = lab.run(['start'])
    expect(started.status, started.stderr).toBe(0)
    const caps = await import(/* @vite-ignore */ pathToFileURL(join(SCRIPT, '..', 'broker-caps.mjs')).href)
    expect(caps.classRange('final', { broker: { classCpu } }, 32)).toEqual({ min: 6, max: 10 })
    expect(leasesOf(lab).find((one) => one.class === 'final')).toMatchObject({ cpu: { min: 6, max: 10, grant: 10 } })
    expect(word(lab.run(['wait']))).toBe('passed')
  }, 60_000)

  it('[real] DW-13: start --ports 2 holds two ports for the whole check; the command gets SAEN_PORTS and SAEN_PORT', async () => {
    const lab = shellLab(`printf '%s %s' "$SAEN_PORTS" "$SAEN_PORT" > "$KIT_PORTS_FILE"`, { settings: { fullCheck: { memoryMaxGb: 1 } }, config: COMPUTER, life: 3000 })
    const file = join(lab.dir, 'ports.txt')
    const started = lab.run(['start', '--ports', '2'], { KIT_PORTS_FILE: file })
    expect(started.status, started.stderr).toBe(0)
    await lab.reported(1)
    const lease = leasesOf(lab).find((one) => one.class === 'final')
    expect(lease.ports).toHaveLength(2)
    expect(readFileSync(file, 'utf8')).toBe(`${lease.ports.join(',')} ${lease.ports[0]}`)
    expect(word(lab.run(['wait']))).toBe('passed')
    expect(leasesOf(lab)).toEqual([]) // the ports are free when the lease is
  }, 60_000)

  it('fix pass A (review L2): start --ports over what broker.ports holds is refused before any wait or run', () => {
    const lab = shellLab('true', { settings: { fullCheck: { memoryMaxGb: 1 }, broker: { ports: '40000-40003' } }, config: COMPUTER })
    const started = lab.run(['start', '--ports', '8'])
    expect(started.status).toBe(3)
    expect(started.stderr).toContain('--ports 8 is more than broker.ports holds (4)')
    expect(leasesOf(lab)).toEqual([])
  }, 60_000)

  it('story 113.7 (review 113.7b): start --ports block takes the block before any wait; a block over broker.ports or a count over the block is refused', () => {
    const small = shellLab('true', { settings: { fullCheck: { memoryMaxGb: 1 }, broker: { ports: '40000-40003' } }, config: COMPUTER })
    const block = small.run(['start', '--ports', 'block'])
    expect(block.status).toBe(3)
    expect(block.stderr).toContain('--ports 64 is more than broker.ports holds (4)')
    const over = shellLab('true', { settings: { fullCheck: { memoryMaxGb: 1 }, broker: { portBlock: 3 } }, config: COMPUTER })
    const count = over.run(['start', '--ports', '4'])
    expect(count.status).toBe(3)
    expect(count.stderr).toContain('--ports must be 1 to 3 (broker.portBlock, at most 64) or block')
    expect([...leasesOf(small), ...leasesOf(over)]).toEqual([])
  }, 60_000)

  it('[real] story 113.7 (review 113.7b): start --ports block holds broker.portBlock ports for the whole check', async () => {
    const lab = shellLab(`printf '%s' "$SAEN_PORTS" > "$KIT_PORTS_FILE"`, { settings: { fullCheck: { memoryMaxGb: 1 }, broker: { portBlock: 3 } }, config: COMPUTER, life: 3000 })
    const file = join(lab.dir, 'ports.txt')
    const started = lab.run(['start', '--ports', 'block'], { KIT_PORTS_FILE: file })
    expect(started.status, started.stderr).toBe(0)
    await lab.reported(1)
    const lease = leasesOf(lab).find((one) => one.class === 'final')
    expect(lease.ports).toHaveLength(3)
    expect(readFileSync(file, 'utf8')).toBe(lease.ports.join(','))
    expect(word(lab.run(['wait']))).toBe('passed')
  }, 60_000)

  it('[real] DW-13: two full checks of two worktrees at once get different ports', async () => {
    const settings = { fullCheck: { memoryMaxGb: 1 }, broker: { reserveCpu: 0, reserveMemGb: 0, caps: 'off', classCpu: { final: '1-1', release: 'half-3/4' } } }
    const lab = shellLab('printf "%s" "$SAEN_PORTS" > "$KIT_PORTS_FILE.$$"', { settings, config: COMPUTER, life: 4000 })
    const other = join(lab.dir, 'other')
    git(lab.repo, 'worktree', 'add', '-q', '-b', 'other', other)
    const first = lab.run(['start', '--ports', '2'], { KIT_PORTS_FILE: join(lab.dir, 'ports') })
    const second = lab.run(['start', '--ports', '2'], { KIT_PORTS_FILE: join(lab.dir, 'ports') }, other)
    expect([first.status, second.status], first.stderr + second.stderr).toEqual([0, 0])
    await lab.reported(2)
    const held = leasesOf(lab).filter((one) => one.class === 'final').map((one) => one.ports)
    expect(held).toHaveLength(2)
    expect(new Set(held.flat()).size).toBe(4)
    const seen = readdirSync(lab.dir).filter((name) => name.startsWith('ports.')).map((name) => readFileSync(join(lab.dir, name), 'utf8'))
    expect(seen.sort()).toEqual(held.map((ports) => ports.join(',')).sort())
    expect(word(lab.run(['wait']))).toBe('passed')
    expect(word(lab.run(['wait'], {}, other))).toBe('passed')
  }, 90_000)

  it('[real] DW-4 and DW-8: with commands.skipList the check gets SAEN_REPORT_DIR; with none, no folder, and a pass says so in one line in wait and status', async () => {
    const report = (seen) => `stat -c %a "$SAEN_REPORT_DIR" > '${seen}' 2>/dev/null || stat -f %Lp "$SAEN_REPORT_DIR" > '${seen}'; printf '%s' "$SAEN_REPORT_DIR" >> '${seen}'`
    const listed = join(tmpdir(), `kit-full-check-report-${randomUUID()}`)
    scratch.push(listed)
    const withList = startAndWait(shellLab(report(listed), { commands: { skipList: 'true' }, config: COMPUTER }))
    expect(word(withList.waited)).toBe('passed')
    const [mode, dir] = readFileSync(listed, 'utf8').split('\n')
    expect(mode).toBe('700')
    expect(existsSync(dir), 'removed after the skip check').toBe(false)
    // dry-run finding F8: with no commands.skipList, no folder is made (nothing can fail for it)
    const seen = join(tmpdir(), `kit-full-check-report-${randomUUID()}`)
    scratch.push(seen)
    const lab = shellLab(`printf '%s' "$SAEN_REPORT_DIR" > '${seen}'`, { config: COMPUTER })
    const { waited } = startAndWait(lab)
    expect(word(waited)).toBe('passed')
    expect(readFileSync(seen, 'utf8'), 'no SAEN_REPORT_DIR').toBe('')
    const line = 'skipped tests: not checked (commands.skipList is not set)'
    for (const run of [waited, lab.run(['status'])]) {
      expect(run.status).toBe(0)
      expect(out(run).filter((one) => one.startsWith('skipped tests'))).toEqual([line])
    }
  }, 60_000)

  it('[real] DW-6: a skip that is not in skips-allowed.json: the result is failed, the record\'s what is fail, the name has its line', async () => {
    const lab = shellLab(`printf 'unit\\tone\\nunit\\ttwo\\n' > "$SAEN_REPORT_DIR/skips.txt"`, { commands: { skipList: LIST }, config: COMPUTER })
    const { waited } = startAndWait(lab, ['--epic', '12-x'])
    expect(word(waited)).toBe('failed')
    expect(waited.status).toBe(1)
    expect(waited.stdout).toContain('exit code: 0\n')
    expect(waited.stdout).toContain('skipped tests: 2, 2 not in skips-allowed.json\n')
    expect(waited.stdout).toContain('skipped: unit one is not in skips-allowed.json\nskipped: unit two is not in skips-allowed.json\n')
    expect(lab.one().files.result).toMatchObject({ state: 'failed', exitCode: 0 })
    expect(readJsonLines(join(lab.dir, 'full-run-records.jsonl'))).toEqual([expect.objectContaining({ kind: 'full-run', epic: '12-x', what: 'fail', exit: 1 })])
  }, 60_000)

  it('[real] DW-5: every skip allowed: the check passes, and says so in one line', async () => {
    const lab = shellLab(`printf 'unit\\tone\\n' > "$SAEN_REPORT_DIR/skips.txt"`, { commands: { skipList: LIST }, config: COMPUTER })
    mkdirSync(join(lab.repo, 'docs', 'epics', '12-x'), { recursive: true })
    writeFileSync(join(lab.repo, 'docs', 'epics', '12-x', 'skips-allowed.json'), JSON.stringify({ v: 1, allowed: [{ check: 'unit', test: 'one', reason: 'waits for its fix story, 12.9' }] }))
    git(lab.repo, 'add', '-A')
    git(lab.repo, 'commit', '-qm', 'allowed')
    const { waited } = startAndWait(lab, ['--epic', '12-x'])
    expect(word(waited)).toBe('passed')
    expect(out(waited).filter((one) => one.startsWith('skipped'))).toEqual(['skipped tests: 1, all allowed'])
    expect(readJsonLines(join(lab.dir, 'full-run-records.jsonl'))).toEqual([expect.objectContaining({ what: 'pass', exit: 0 })])
  }, 60_000)
})

describe('story 114.3: the memory limit follows the outer lease', () => {
  const G = 1024 ** 3
  // no reserve and no live caps, so a real `broker.mjs run` gets its lease on any machine (as OWN_ROOM above)
  const ROOM = { reserveCpu: 0, reserveMemGb: 0, caps: 'off' }
  // test data: a 64 GB computer in a cgroup of 1.2 GB (half 0.60 GB, three quarters 0.90 GB)
  const CGROUP = Math.floor(1.2 * G)
  const files = {
    '/proc/meminfo': `MemTotal:       ${64 * 1024 * 1024} kB\n`,
    '/proc/self/cgroup': '0::/kit-test/inner\n',
    '/sys/fs/cgroup/kit-test/memory.max': `${CGROUP}\n`,
    '/sys/fs/cgroup/kit-test/inner/memory.max': 'max\n',
  }
  const limitLines = (run) => run.stdout.split('\n').filter((line) => line.startsWith('memory limit'))

  /** A real `broker.mjs run` (with `mem`, the --mem option or none) that holds its lease until `go`: { lease, go }. */
  const outerLease = async (lab, mem) => {
    const go = join(lab.dir, `outer-go-${randomUUID()}`)
    const child = spawn(process.execPath, [join(SCRIPT, '..', 'broker.mjs'), 'run', '--class', 'builder', '--cpu', '1-2', ...mem, '--what', 'outer', '--', '/bin/sh', '-c', `while [ ! -e '${go}' ]; do sleep 0.1; done`], {
      cwd: lab.repo,
      env: { ...ENV, SAEN_STATE_DIR: lab.state },
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    let stderr = ''
    child.stderr.on('data', (data) => (stderr += data))
    const done = new Promise((resolve) => child.on('exit', (code) => resolve({ code, stderr })))
    const end = Date.now() + 30_000
    while (!leasesOf(lab).some((one) => one.what === 'outer') && Date.now() < end) await sleep(50)
    const lease = leasesOf(lab).find((one) => one.what === 'outer')
    expect(lease, stderr).toMatchObject({ class: 'builder', what: 'outer' })
    return { lease, go: async () => { writeFileSync(go, ''); const ended = await done; expect(ended.code, ended.stderr).toBe(0) } }
  }

  it('[fixture] DW-1, DW-2: the grant less the larger of 1 GB and 10%, capped by 3/4 of the computer and the cgroup; it only raises', () => {
    const entry = (grant, more = {}) => ({ id: 'L', mem: { min: grant, max: grant, grant }, ...more })
    const base = (computer, cgroup) => ({ ...api.memoryLimit(null, computer, cgroup), from: 'half' })
    // the story's case: a 12 GB grant in a 15 GB cgroup gives 10.8 GB, not 7.5
    expect(base(64 * G, 15 * G).bytes).toBe(7.5 * G)
    expect(api.leaseLimit(base(64 * G, 15 * G), entry(12), 64 * G, 15 * G)).toEqual({ bytes: Math.floor(10.8 * G), lowered: false, from: 'lease grant (12 GB of lease L)' })
    // the larger of 1 GB and 10%: 5 GB less 1 GB
    expect(api.leaseLimit(base(64 * G, 6 * G), entry(5), 64 * G, 6 * G).bytes).toBe(4 * G)
    // never above three quarters of the computer, and always at least 1 GB under the cgroup's memory.max (L4)
    expect(api.leaseLimit(base(12 * G, Infinity), entry(12), 12 * G, Infinity).bytes).toBe(9 * G)
    expect(api.leaseLimit(base(64 * G, 10 * G), entry(12), 64 * G, 10 * G).bytes).toBe(9 * G) // dfa6d69: 10 GB, the whole memory.max
    expect(api.leaseLimit(base(64 * G, 11.5 * G), entry(12), 64 * G, 11.5 * G).bytes).toBe(10.5 * G)
    // a small grant: the 1.9.2 figure, unchanged
    const big = base(64 * G, Infinity)
    expect(api.leaseLimit(big, entry(4), 64 * G, Infinity)).toBe(big)
    // no --mem (the 1-4 GB default, no memCap): the 1.9.2 figure even where the grant would raise it
    const small = base(4 * G, Infinity)
    const fallback = { id: 'L', mem: { min: 1, max: 4, grant: 4 } }
    expect(api.leaseLimit(small, fallback, 4 * G, Infinity)).toBe(small)
    expect(api.leaseLimit(small, { ...fallback, memCap: true }, 4 * G, Infinity).bytes).toBe(3 * G)
    // no outer lease
    expect(api.leaseLimit(small, null, 4 * G, Infinity)).toBe(small)
  })

  it('[fixture] DW-4: memoryLimit keeps its exported signature, and nightly.mjs still imports it', () => {
    expect(api.memoryLimit.length).toBe(3) // (gb, computer, cgroup, gib = GIB)
    expect(api.memoryLimit(null, 8 * G, 4 * G)).toEqual({ bytes: 2 * G, lowered: false })
    expect(api.memoryLimit(100, 8 * G, Infinity, MIB)).toEqual({ bytes: 100 * MIB, lowered: false })
    expect(readFileSync(join(SCRIPT, '..', 'nightly.mjs'), 'utf8')).toMatch(/import \{[^}]*\bmemoryLimit\b[^}]*\} from '\.\/full-check\.mjs'/)
  })

  it.skipIf(!LINUX)('[real] DW-1, DW-3, DW-5: inside a --mem 3-3G lease the limit is 2 GB from the grant, start says so, the check is not refused by it, and the total counts it', async () => {
    // a cgroup of 3 GB (half 1.50 GB, three quarters 2.25 GB): the grant less 1 GB stays 1 GB under its memory.max (L4)
    const roomy = { ...files, '/sys/fs/cgroup/kit-test/memory.max': `${3 * G}\n` }
    const a = labWith({ life: 8000 }, { broker: ROOM }, { files: roomy })
    const outer = await outerLease(a, ['--mem', '3-3G']) // a minimum alone would range up to 4 GB
    expect(outer.lease.mem).toMatchObject({ min: 3, max: 3, grant: 3 })
    try {
      const started = a.run(['start'], { SAEN_LEASE: outer.lease.id })
      expect(started.status, started.stderr).toBe(0)
      expect(limitLines(started)).toEqual(['memory limit: 2.00 GB', `memory limit from: lease grant (3 GB of lease ${outer.lease.id})`])
      expect(a.one().files.record).toMatchObject({ memoryLimit: 2 * G, memoryFrom: `lease grant (3 GB of lease ${outer.lease.id})` })
      expect(a.one().files.started).toMatchObject({ within: outer.lease.id, memGb: 2 })
      await a.reported(1)
      // another repo's check of 300 MB: with the 1.9.2 figure (1.50 GB) both fit 2.25 GB; with the record's 2 GB not
      const b = labWith({ life: 100 }, { fullCheck: { memoryMaxGb: 300 } }, { files: roomy, gib: MIB })
      b.state = a.state
      const refused = b.run(['start'])
      expect(refused.status, refused.stderr).toBe(3)
      expect(refused.stderr).toMatch(/refused: the total memory limit would be too high/)
      expect(word(a.run(['wait']))).toBe('passed')
    } finally {
      await outer.go()
    }
  }, 90_000)

  it.skipIf(!LINUX)('[real] DW-2, DW-5: no --mem, memoryMaxGb set, the check\'s own lease and SAEN_BROKER=off keep the 1.9.2 figure and name its source', async () => {
    const lab = labWith({ life: 300 }, { broker: ROOM }, { files })
    const plain = await outerLease(lab, [])
    try {
      expect(plain.lease.mem).toMatchObject({ min: 1, max: 4 })
      const { started } = startAndWait(lab)
      expect(limitLines(started), 'own lease').toEqual(['memory limit: 0.60 GB', 'memory limit from: half the cgroup'])
      const inside = lab.run(['start'], { SAEN_LEASE: plain.lease.id })
      expect(inside.status, inside.stderr).toBe(0)
      expect(limitLines(inside), 'no --mem').toEqual(['memory limit: 0.60 GB', 'memory limit from: half the cgroup'])
      expect(word(lab.run(['wait']))).toBe('passed')
    } finally {
      await plain.go()
    }
    const set = labWith({ life: 300 }, { broker: ROOM, fullCheck: { memoryMaxGb: 1 } }, { files })
    const off = labWith({ life: 300 }, { broker: ROOM }, { files })
    const outer = await outerLease(set, ['--mem', '2-2G'])
    try {
      const started = set.run(['start'], { SAEN_LEASE: outer.lease.id })
      expect(started.status, started.stderr).toBe(0)
      expect(limitLines(started), 'memoryMaxGb set').toEqual(['memory limit: 0.90 GB (memory limit lowered)', 'memory limit from: setting'])
      expect(word(set.run(['wait']))).toBe('passed')
      off.state = set.state
      const bypass = off.run(['start'], { SAEN_LEASE: outer.lease.id, SAEN_BROKER: 'off' })
      expect(bypass.status, bypass.stderr).toBe(0)
      expect(limitLines(bypass), 'SAEN_BROKER=off').toEqual(['memory limit: 0.60 GB', 'memory limit from: half the cgroup'])
      expect(word(off.run(['wait']))).toBe('passed')
    } finally {
      await outer.go()
    }
  }, 120_000)

  it('[real] DW-6: a check stopped over its limit says the booking behind the limit and the free memory then', async () => {
    const LIMIT = { fullCheck: { memoryMaxGb: 100 }, broker: ROOM } // 100 MB in the test's unit
    const grow = { life: 20_000, grow: 300, step: 32 }
    const config = { gib: MIB, memory: { totalGb: 8, availableGb: 5 } }
    const lab = labWith(grow, LIMIT, config)
    const outer = await outerLease(lab, ['--mem', '2-2G'])
    try {
      expect(lab.run(['start'], { SAEN_LEASE: outer.lease.id }).status).toBe(0)
      expect(word(lab.run(['wait']))).toBe('over-memory')
      expect(lab.one().files.result.why).toMatch(new RegExp(`^over the memory limit of 0\\.10 GB \\(setting\\); booking: lease ${outer.lease.id}, 2 GB; free memory: 5\\.00 GB(;|$)`))
    } finally {
      await outer.go()
    }
    const none = labWith(grow, LIMIT, config)
    expect(none.run(['start'], { SAEN_BROKER: 'off' }).status).toBe(0)
    expect(word(none.run(['wait']))).toBe('over-memory')
    expect(none.one().files.result.why).toMatch(/^over the memory limit of 0\.10 GB \(setting\); booking: none; free memory: 5\.00 GB(;|$)/)
  }, 120_000)
})
