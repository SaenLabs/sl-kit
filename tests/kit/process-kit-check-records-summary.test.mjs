/**
 * process-kit-check-records-summary.test.mjs — story 112.17: the record kinds and optional keys of check-records.mjs
 * (DW-7, DW-14), the log code of test-summary.mjs (DW-8) and the `--record` capture in broker-run.mjs (DW-6, each
 * case a real broker.mjs run). KIT_CHECK_RECORDS_SCRIPT and KIT_TEST_SUMMARY_SCRIPT name other copies of the scripts,
 * KIT_BROKER_SCRIPT another broker.mjs (to show these tests failing on the base).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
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

  it('a not-checked record is never green: no exit 0 for a reader to count', () => {
    const one = recordOf({ result: 'not-checked', exit: 2 })
    expect(r.isRecord(one)).toBe(true)
    expect(one.exit === 0 && one.result !== 'not-checked').toBe(false)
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

  it('a log over 64 MiB is cut, with a line saying so', () => {
    const folder = temp()
    const path = s.writeLog(folder, 'big000000001', Buffer.alloc(64 * 1024 * 1024 + 10, 'a').toString())
    const size = statSync(path).size
    expect(size).toBeLessThan(64 * 1024 * 1024 + 100)
    expect(size).toBeGreaterThan(64 * 1024 * 1024)
    const tail = readFileSync(path).subarray(-60).toString()
    expect(tail).toContain('log cut at 64 MiB')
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
      ids[key] = `20261210T030000000Z-${key}`
      r.append(recordId0({ ...more, log: join(state, 'check-records', 'logs', `${ids[key]}.log`), summary: null }), system)
    }
    const keep = r.logKeeper(system)
    expect(keep(ids.redLive)).toBe(true)
    expect(keep(ids.redGone)).toBe(false)
    expect(keep(ids.green)).toBe(false)
    expect(keep('a-log-of-another-repo')).toBe(true)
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
    const records = () => readdirSync(folder).filter((n) => n.endsWith('.jsonl'))
      .flatMap((n) => readFileSync(join(folder, n), 'utf8').trim().split('\n'))
    return { state, folder, run, records }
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
    const record = JSON.parse(line)
    expect(record.log).toMatch(/check-records\/logs\/\d{8}T\d{9}Z-[0-9a-f]{8}\.log$/)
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
    expect(readFileSync(JSON.parse(l.records()[0]).log, 'utf8')).toContain('# pass 1')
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
