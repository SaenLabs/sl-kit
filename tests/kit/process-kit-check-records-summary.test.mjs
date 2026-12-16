/**
 * process-kit-check-records-summary.test.mjs — story 112.17: the record kinds and optional keys of check-records.mjs
 * (DW-7, DW-14), the log code of test-summary.mjs (DW-8) and the `--record` capture in broker-run.mjs (DW-6, each
 * case a real broker.mjs run). KIT_CHECK_RECORDS_SCRIPT and KIT_TEST_SUMMARY_SCRIPT name other copies of the scripts,
 * KIT_BROKER_SCRIPT another broker.mjs (to show these tests failing on the base).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const RECORDS = process.env.KIT_CHECK_RECORDS_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'check-records.mjs')
const SUMMARY = process.env.KIT_TEST_SUMMARY_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'test-summary.mjs')
const BROKER = process.env.KIT_BROKER_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'broker.mjs')
const REPO_ID = 'fixture-0123456789ab'
const sha = (text) => createHash('sha256').update(text).digest('hex')

let r
let s
const scratch = []
beforeAll(async () => {
  r = await import(pathToFileURL(RECORDS).href)
  s = await import(pathToFileURL(SUMMARY).href)
})
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-recsum-')))
  scratch.push(d)
  return d
}
const recordOf = (more = {}) => ({
  v: 1, time: '2026-12-10T03:00:00.000Z', kind: 'own-tests', story: '12.1', epic: '12-records', commit: 'a'.repeat(40),
  clean: true, files: [{ path: 'a.test.mjs', sha256: sha('x') }], exit: 0, signal: null, ranS: 3, lease: null,
  what: 'own tests', argv: sha('argv'), ...more,
})

describe('DW-14: the kinds rule-units and merge-readers, and the not-checked shape', () => {
  it('KINDS holds both new kinds, and --record asks accept them with an epic', () => {
    expect(r.KINDS).toEqual(expect.arrayContaining(['rule-units', 'merge-readers']))
    expect(r.ALL_KINDS).toEqual(expect.arrayContaining(['rule-units', 'merge-readers', 'full-run']))
    for (const record of ['rule-units', 'merge-readers']) {
      expect(r.askProblem({ record, epic: '12-records' })).toBeNull()
      expect(r.askProblem({ record })).toBe(`--record ${record} needs --epic`)
      expect(r.isRecord(recordOf({ kind: record, story: null }))).toBe(true)
    }
  })

  it('a not-checked record carries files and a non-zero exit; without files or with exit 0 it is refused', () => {
    expect(r.isRecord(recordOf({ kind: 'merge-readers', result: 'not-checked', exit: 1 }))).toBe(true)
    expect(r.isRecord(recordOf({ result: 'not-checked', exit: 0 }))).toBe(false)
    expect(r.isRecord(recordOf({ result: 'not-checked', exit: 1, files: [] }))).toBe(false)
    expect(r.isRecord(recordOf({ result: 'checked', exit: 1 }))).toBe(false)
  })

  it('no reader of an older kind can meet a not-checked record, and the fail-before reader refuses one', async () => {
    for (const kind of ['own-tests', 'light-check', 'fail-before', 'cut-rerun', 'live-call']) {
      expect(r.isRecord(recordOf({ kind, result: 'not-checked', exit: 1 })), kind).toBe(false)
    }
    const { perFileLines } = await import(pathToFileURL(join(REPO, 'kit', 'core', '.saen', 'check-chain.mjs')).href)
    const lines = (more) => perFileLines({ records: [recordOf({ kind: 'fail-before', what: 'fail-before probed', exit: 1, ...more })],
      tests: ['a.test.mjs'], sums: new Map([['a.test.mjs', sha('x')]]), epic: '12-records', patterns: [] })
    expect(lines({})).toEqual([])
    expect(lines({ result: 'not-checked' })[0]).toContain('not proven')
    const system = stores()
    r.append(recordOf({ kind: 'merge-readers', result: 'not-checked', exit: 1 }), system)
    for (const kind of ['own-tests', 'fail-before']) expect(r.read({ kind }, system)).toEqual([])
    expect(r.read({ kind: 'merge-readers' }, system)).toMatchObject([{ result: 'not-checked', exit: 1 }])
  })
})

/** A repo and a state folder of its own, for the store. */
function stores() {
  const [dir, state] = [temp(), temp()]
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir })
  return { ...r.SYSTEM, cwd: () => dir, stateDir: () => state, repo: () => ({ repo: REPO_ID }), err: () => {} }
}

describe('R88: the store 1.8.7 reads keeps its keys and kinds', () => {
  it('1.8.7 reads the shared folder with 1.9.0 records in it as an intact chain; 1.9.0 reads both stores', async () => {
    const old = temp()
    cpSync(join(REPO, 'kit', 'core', '.saen'), old, { recursive: true })
    // The 1.8.7 file (13e4d49), committed as a fixture: CI checks out one commit, so git history is not there.
    writeFileSync(join(old, 'check-records.mjs'), readFileSync(join(REPO, 'tests', 'fixtures', 'kit-1.8.7', 'check-records.mjs'), 'utf8'))
    const before = await import(pathToFileURL(join(old, 'check-records.mjs')).href)
    const system = stores()
    const counts = { pass: 1, fail: 0, skip: 0 }
    before.append(recordOf(), system)
    r.append(recordOf({ log: '/x/a.log', summary: counts }), system)
    r.append(recordOf({ kind: 'rule-units', story: null }), system)
    r.append(recordOf({ kind: 'merge-readers', result: 'not-checked', exit: 1 }), system)
    before.append(recordOf({ kind: 'light-check' }), system)
    expect(before.read({}, system).map((one) => one.kind)).toEqual(['own-tests', 'own-tests', 'light-check'])
    const now = r.read({}, system)
    expect(now.map((one) => one.kind)).toEqual(['own-tests', 'own-tests', 'light-check', 'rule-units', 'merge-readers'])
    expect(now[1]).toMatchObject({ log: '/x/a.log', summary: counts })
  })
})

describe('DW-7: the optional keys log and summary', () => {
  it('a record with log and summary is valid; a 1.8.8 record without them reads as before', () => {
    expect(r.isRecord(recordOf())).toBe(true)
    expect(r.isRecord(recordOf({ log: '/state/check-records/logs/abc123def456.log', summary: { pass: 3, fail: 0, skip: 1 } }))).toBe(true)
    expect(r.isRecord(recordOf({ summary: null }))).toBe(true)
  })

  it('bad values and unknown keys are refused', () => {
    for (const bad of [{ log: 5 }, { log: 'a\nb' }, { log: 'x'.repeat(5000) }, { summary: { pass: 1 } },
      { summary: { pass: -1, fail: 0, skip: 0 } }, { summary: 'ok' }, { extra: 1 }]) {
      expect(r.isRecord(recordOf(bad)), JSON.stringify(bad)).toBe(false)
    }
  })

  it('recordId is the first 12 hex of the line hash', () => {
    expect(r.recordId('abc')).toBe(sha('abc').slice(0, 12))
  })
})

describe('DW-8: log files: mode, size, keeping', () => {
  it('writeLog makes a 0600 file in a 0700 folder and never overwrites', () => {
    const folder = join(temp(), 'logs')
    const path = s.writeLog(folder, 'abc123def456', 'hello\n')
    expect(path).toBe(join(folder, 'abc123def456.log'))
    expect(readFileSync(path, 'utf8')).toBe('hello\n')
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(statSync(folder).mode & 0o777).toBe(0o700)
    expect(() => s.writeLog(folder, 'abc123def456', 'again')).toThrow()
    expect(() => s.writeLog(folder, '../evil', 'x')).toThrow()
  })

  it('a log over 64 MiB keeps its start and its end, so the counts are still read', () => {
    const folder = temp()
    const log = s.openLog(folder, 'big000000001')
    log.write('first line\n')
    const block = Buffer.alloc(1024 * 1024, `${'a'.repeat(1023)}\n`)
    for (let n = 0; n < 70; n += 1) log.write(block)
    log.write('TAP version 13\nok 1 - a\n# tests 1\n# pass 1\n# fail 0\n')
    log.close()
    const size = statSync(log.path).size
    expect(size).toBeLessThan(64 * 1024 * 1024 + 100)
    expect(size).toBeGreaterThan(64 * 1024 * 1024)
    const all = readFileSync(log.path, 'utf8')
    expect(all.startsWith('first line\n')).toBe(true)
    expect(all).toContain('log cut at 64 MiB')
    expect(s.summarize(s.readLog(log.path)).counts).toEqual({ pass: 1, fail: 0, skip: 0 })
  })

  it('pruneLogs removes old logs of green records, keeps new ones and kept ids, and leaves links alone', () => {
    const folder = temp()
    const now = Date.parse('2026-12-16T00:00:00Z')
    const make = (id, days) => {
      const p = join(folder, `${id}.log`)
      writeFileSync(p, 'x')
      const at = new Date(now - days * 86400000)
      utimesSync(p, at, at)
      return p
    }
    make('oldgreen00001', 8)
    make('oldred0000002', 30)
    make('newgreen00003', 2)
    writeFileSync(join(folder, 'target.txt'), 'keep me')
    symlinkSync(join(folder, 'target.txt'), join(folder, 'oldlink00004.log'))
    const removed = s.pruneLogs(folder, { now, keep: (id) => id === 'oldred0000002' })
    expect(removed).toEqual(['oldgreen00001'])
    expect(existsSync(join(folder, 'oldred0000002.log'))).toBe(true)
    expect(existsSync(join(folder, 'newgreen00003.log'))).toBe(true)
    expect(existsSync(join(folder, 'target.txt'))).toBe(true)
    expect(s.pruneLogs(join(folder, 'missing'), { now })).toEqual([])
  })

  it('logKeeper keeps the log of a red record of an epic whose integration branch exists', () => {
    const dir = temp()
    const git = (...a) => spawnSync('git', ['-c', 'user.name=k', '-c', 'user.email=k@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' })
    git('init', '-q', '-b', 'main')
    git('commit', '-q', '--allow-empty', '-m', 'one')
    git('branch', 'feature/epic-12-records')
    const state = temp()
    const system = { ...r.SYSTEM, cwd: () => dir, stateDir: () => state, repo: () => ({ repo: REPO_ID }) }
    const ids = {}
    for (const [key, more] of Object.entries({
      redLive: { exit: 1 }, redGone: { exit: 1, epic: '13-gone' }, green: { exit: 0 },
    })) {
      ids[key] = `${r.logName(system)}20261210T030000000Z-${key}`
      r.append(recordId0({ ...more, log: join(state, 'check-records', 'logs', `${ids[key]}.log`), summary: null }), system)
    }
    const keep = r.logKeeper(system)
    expect(keep(ids.redLive)).toBe(true)
    expect(keep(ids.redGone)).toBe(false)
    expect(keep(ids.green)).toBe(false)
    expect(keep('a-log-of-another-repo')).toBe(true)
    expect(keep(`${r.logName(system)}20261210T030000000Z-unnamed`)).toBe(false)
  })

  it('M15: logKeeper finds the integration branch by the committed integrationBranch setting', () => {
    const dir = temp()
    const git = (...a) => spawnSync('git', ['-c', 'user.name=k', '-c', 'user.email=k@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' })
    git('init', '-q', '-b', 'main')
    mkdirSync(join(dir, '.saen'))
    writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify({ integrationBranch: 'int/{NN}-{slug}' }))
    git('add', '-A')
    git('commit', '-q', '-m', 'one')
    git('branch', 'int/12-records')
    const state = temp()
    const system = { ...r.SYSTEM, cwd: () => dir, stateDir: () => state, repo: () => ({ repo: REPO_ID }) }
    const id = `${r.logName(system)}20261210T030000000Z-redLive`
    r.append(recordId0({ exit: 1, log: join(state, 'check-records', 'logs', `${id}.log`), summary: null }), system)
    expect(r.logKeeper(system)(id)).toBe(true)
  })
})

let seq = 0
function recordId0(more) {
  return recordOf({ time: new Date(Date.parse('2026-12-10T03:00:00.000Z') + (++seq) * 1000).toISOString(), ...more })
}

describe('DW-6: broker.mjs run --record keeps the output in a log and prints its summary', () => {
  const env = { PATH: process.env.PATH ?? '', TMPDIR: tmpdir(), LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
  /** A committed repo holding `script` as run.mjs, and a state folder; run(args) is one real broker.mjs run. */
  function lab(script) {
    const [dir, state] = [temp(), temp()]
    const git = (...a) => spawnSync('git', ['-c', 'user.name=k', '-c', 'user.email=k@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: dir, env, encoding: 'utf8' })
    git('init', '-q', '-b', 'main')
    writeFileSync(join(dir, 'run.mjs'), script)
    mkdirSync(join(dir, '.saen'))
    writeFileSync(join(dir, '.saen', 'process.json'), '{}\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'one')
    const run = (args, more = {}) => spawnSync(process.execPath, [BROKER, 'run', ...args, '--', 'node', 'run.mjs'],
      { cwd: dir, env: { ...env, HOME: temp(), SAEN_STATE_DIR: state, SAEN_BROKER: 'off', ...more }, encoding: 'utf8', timeout: 30_000 })
    const folder = join(state, 'check-records')
    const lines = (name) => readFileSync(join(folder, name), 'utf8').trim().split('\n')
    const main = () => readdirSync(folder).find((n) => /^[^.]+\.jsonl$/.test(n))
    const records = () => lines(main())
    /** The record of the main store's first line with what the second store adds to it. */
    const whole = () => {
      const side = lines(main().replace('.jsonl', '.v19.jsonl')).map((line) => JSON.parse(line))
        .find((one) => one.of === sha(records()[0]))
      return { ...JSON.parse(records()[0]), log: side.log, summary: side.summary }
    }
    return { dir, state, folder, run, records, whole }
  }
  const RECORD = ['--record', 'own-tests', '--story', '12.1']
  const TAP = "console.log('TAP version 13\\nok 1 - fine\\n# tests 1\\n# pass 1\\n# fail 0\\n# skipped 0')\n" +
    "console.error('a line on stderr')\n"

  it('prints the summary in place of the output; the record holds the log, the counts and the exit code', () => {
    const l = lab(TAP)
    const done = l.run(RECORD)
    expect(done.status).toBe(0)
    expect(done.stdout).toBe('test-summary: tap: 1 passed, 0 failed, 0 skipped\n')
    expect(done.stderr).not.toContain('a line on stderr')
    const [line] = l.records()
    const record = l.whole()
    expect(record.log).toMatch(/check-records\/logs\/[0-9a-f]{12}-\d{8}T\d{9}Z-[0-9a-f]{8}\.log$/)
    expect(record.summary).toEqual({ pass: 1, fail: 0, skip: 0 })
    expect(record.exit).toBe(0)
    expect(statSync(record.log).mode & 0o777).toBe(0o600)
    const logged = readFileSync(record.log, 'utf8')
    expect(logged).toContain('# pass 1')
    expect(logged).toContain('a line on stderr')
    expect(done.stderr).toContain(`broker: record ${sha(line).slice(0, 12)}\n`)
  })

  it('a summary that reads 0 failed beside a non-zero exit prints both, and the record keeps the exit code', () => {
    const l = lab(`${TAP}process.exitCode = 3\n`)
    const done = l.run(RECORD)
    expect(done.status).toBe(3)
    expect(done.stdout).toContain('0 failed')
    expect(done.stdout).toContain('test-summary: the command exited 3, so this run is not a pass')
    expect(JSON.parse(l.records()[0]).exit).toBe(3)
  })

  it('under a lease the command still runs, is captured and keeps its code', () => {
    const l = lab(`${TAP}process.exitCode = 2\n`)
    const done = l.run([...RECORD, '--cpu', '1', '--mem', '1G'], { SAEN_BROKER: '' })
    expect(done.status, done.stderr).toBe(2)
    expect(done.stdout).toContain('1 passed')
    expect(readFileSync(l.whole().log, 'utf8')).toContain('# pass 1')
  })

  it('SIGTERM to a captured run ends the command: exit 143, in the record too', async () => {
    const l = lab("import { writeFileSync } from 'node:fs'\nconsole.log('started')\n" +
      "writeFileSync(process.env.UP, 'x')\nsetTimeout(() => {}, 20000)\n")
    const up = join(temp(), 'up')
    const child = spawn(process.execPath, [BROKER, 'run', ...RECORD, '--', 'node', 'run.mjs'],
      { cwd: l.dir, env: { ...env, HOME: temp(), SAEN_STATE_DIR: l.state, SAEN_BROKER: 'off', UP: up }, stdio: 'ignore' })
    const ended = new Promise((done) => child.once('close', done))
    for (let n = 0; n < 1000 && !existsSync(up); n += 1) await new Promise((done) => setTimeout(done, 10))
    child.kill('SIGTERM')
    expect(await ended).toBe(143)
    expect(l.whole().exit).toBe(143)
    expect(readFileSync(l.whole().log, 'utf8')).toContain('started')
  })

  it('a command that exits 0 while its log counts failures is told', () => {
    const l = lab("console.log('TAP version 13\\nnot ok 1 - x\\n# tests 1\\n# pass 0\\n# fail 1')\n")
    expect(l.run(RECORD).stdout).toContain('exited 0, but the log counts 1 failed')
  })

  it('a process left holding the pipe does not hold the run', () => {
    const l = lab("import { spawn } from 'node:child_process'\n" +
      "spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'inherit', detached: true }).unref()\n")
    const from = Date.now()
    expect(l.run(RECORD).status).toBe(0)
    expect(Date.now() - from).toBeLessThan(15_000)
  })

  it('two runs make two logs; a run with no --record prints the output itself and makes none', () => {
    const l = lab(TAP)
    l.run(RECORD)
    l.run(RECORD)
    expect(readdirSync(join(l.folder, 'logs'))).toHaveLength(2)
    const plain = l.run([])
    expect(plain.stdout).toContain('# pass 1')
    expect(plain.stderr).toContain('a line on stderr')
    expect(readdirSync(join(l.folder, 'logs'))).toHaveLength(2)
  })
})
