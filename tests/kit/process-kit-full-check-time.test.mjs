/**
 * process-kit-full-check-time.test.mjs — story 108.2: the full run's time limit follows the load and the grant at its
 * start, and the runner names the files a time limit cut (`kit/core/.saen/full-check-time.mjs`, `full-check.mjs`).
 *
 * Two kinds of test:
 * - pure: scaleOf, limitOf, timeEnv, readCut and the others, called in this process.
 * - real: full-check.mjs runs through a small runner beside the test repo that imports its main and passes a system
 *   with a short minute (minuteMs), the load and CPU count the test gives, and the fullCheck time settings
 *   (fullCheckTime, until opt-in.mjs validates them). SAEN_BROKER=off, so no lease: the grant part of the scale is 1.
 *   The check is `probe.cjs`, which writes its SAEN_* environment and its cut file's state to a report, may write to
 *   the cut file or put a link in its place, then ends by itself within 40 seconds.
 *
 * KIT_FULL_CHECK_SCRIPT can name another copy of full-check.mjs (to show these tests failing on the old one).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { checkFiles } from '../../scripts/check-public-safe.mjs'

const REPO = join(__dirname, '..', '..')
const KIT_SAEN = join(REPO, 'kit', 'core', '.saen')
const SCRIPT = process.env.KIT_FULL_CHECK_SCRIPT ?? join(KIT_SAEN, 'full-check.mjs')
const TIME = join(KIT_SAEN, 'full-check-time.mjs')
const MIB = 1024 * 1024

const scratch = []
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true })
})
function temp(prefix = 'kit-full-check-time-') {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(dir)
  return dir
}
const HOME = temp('kit-full-check-time-home-')
const ENV = { PATH: process.env.PATH ?? '', HOME, XDG_CONFIG_HOME: HOME, TMPDIR: tmpdir(), LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', SAEN_BROKER: 'off' }

let time
beforeAll(async () => {
  time = await import(/* @vite-ignore */ pathToFileURL(TIME).href)
})

function git(dir, ...args) {
  const ran = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8', env: ENV })
  if (ran.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${ran.stderr}`)
  return ran.stdout.trim()
}

const RUNNER = `
import { spawn } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const [script, configPath, ...args] = process.argv.slice(2)
const config = JSON.parse(readFileSync(configPath, 'utf8'))
const { main, SYSTEM } = await import(pathToFileURL(script).href)
const self = fileURLToPath(import.meta.url)
const system = {
  ...SYSTEM,
  minuteMs: config.minuteMs,
  loadavg: () => config.loadavg,
  busyCores: () => null, // the machine as given: not this machine's busy cores
  cpus: () => config.cpus,
  fullCheckTime: config.fullCheckTime ?? null,
  // the check-record store stands in as records.jsonl beside the config (the merge brings check-records' full-run kind)
  appendRecord: (record) => {
    if (config.recordFails) throw new Error('the store is a link')
    appendFileSync(join(dirname(configPath), 'records.jsonl'), JSON.stringify(record) + String.fromCharCode(10))
  },
  startRunner: (list, cwd) => {
    const child = spawn(process.execPath, [self, script, configPath, '_runner', ...list], { cwd, detached: true, stdio: 'ignore' })
    child.on('error', () => {})
    child.unref()
    return child.pid
  },
}
process.exit(await main(args, system))
`

const PROBE = `'use strict'
const fs = require('node:fs')
setTimeout(() => process.exit(0), 40_000).unref()
const plan = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
const seen = { now: Date.now() }
for (const [key, value] of Object.entries(process.env)) if (key.startsWith('SAEN_')) seen[key] = value
const file = process.env.SAEN_CUT_FILE
try {
  const stat = fs.lstatSync(file)
  Object.assign(seen, { cutMode: (stat.mode & 0o777).toString(8), cutSize: stat.size, cutIsFile: stat.isFile() })
} catch {}
fs.writeFileSync(plan.report, JSON.stringify(seen))
if (plan.cut !== undefined) fs.appendFileSync(file, plan.cut)
if (plan.touch !== undefined) fs.writeFileSync(plan.touch, 'changed by the check')
if (plan.link) {
  fs.unlinkSync(file)
  fs.symlinkSync('/etc/passwd', file)
}
setTimeout(() => process.exit(plan.exit ?? 0), plan.life ?? 0)
`

/** stdout's lines without the state folder line, and the first without its `(state folder overridden)` mark. */
const linesOf = (stdout) =>
  stdout
    .split('\n')
    .filter((line) => line !== '' && !line.startsWith('state folder: '))
    .map((line, i) => (i === 0 ? line.replace(/ \(state folder overridden\)$/, '') : line))

/** One repo whose commands.verifyPr runs the probe with a plan; the test's state folder and config beside it. */
class Lab {
  dir = temp()
  repo = join(this.dir, 'repo')
  state = join(this.dir, 'state')
  report = join(this.dir, 'report.json')
  #config = join(this.dir, 'config.json')
  #runner = join(this.dir, 'runner.mjs')

  constructor(plan = {}, config = {}, fullCheck = { timeoutMinutes: 1 }) {
    mkdirSync(join(this.repo, '.saen'), { recursive: true })
    writeFileSync(this.#runner, RUNNER)
    writeFileSync(join(this.dir, 'probe.cjs'), PROBE)
    writeFileSync(join(this.dir, 'plan.json'), JSON.stringify({ report: this.report, ...plan }))
    writeFileSync(this.#config, JSON.stringify({ minuteMs: 4000, loadavg: [0, 0, 0], cpus: 4, ...config }))
    const verifyPr = `node '${this.dir}/probe.cjs' '${this.dir}/plan.json'`
    writeFileSync(join(this.repo, '.saen', 'process.json'), JSON.stringify({ optIn: { agentLimits: true }, commands: { verifyPr }, fullCheck }))
    git(this.repo, 'init', '-q', '-b', 'main')
    git(this.repo, 'add', '-A')
    git(this.repo, 'commit', '-qm', 'settings')
  }

  run(args, { env = {}, cwd = this.repo } = {}) {
    const ran = spawnSync(process.execPath, [this.#runner, SCRIPT, this.#config, ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...ENV, ...env, SAEN_STATE_DIR: this.state },
      timeout: 90_000,
    })
    expect(ran.error, 'the command ended on its own').toBeUndefined()
    expect(ran.stderr, 'no stack trace').not.toMatch(/\n {4}at |ERR_/)
    return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr, lines: linesOf(ran.stdout) }
  }

  /** start, then wait: { started, waited, id }. */
  startAndWait(env = {}) {
    const started = this.run(['start'], { env })
    expect(started.status, started.stderr).toBe(0)
    const id = /started: (\S+)/.exec(started.stdout)?.[1]
    expect(id).toMatch(/^w[0-9a-f]{12}-/)
    return { started, waited: this.run(['wait']), id }
  }

  /** A file of the run's folder, parsed. */
  file(id, name) {
    const checks = join(this.state, 'checks')
    const [repoId] = readdirSync(checks)
    return JSON.parse(readFileSync(join(checks, repoId, id, name), 'utf8'))
  }

  seen = () => JSON.parse(readFileSync(this.report, 'utf8'))
  /** The full-run records the runner appended (the stub store). */
  records = () => (existsSync(join(this.dir, 'records.jsonl')) ? readFileSync(join(this.dir, 'records.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  commit = () => git(this.repo, 'rev-parse', 'HEAD')
}

// ── DW-1: the scale ─────────────────────────────────────────────────────────

describe('DW-1: scaleOf gives the contract value', () => {
  const base = { load: 0, cpus: 8, maxLoad: 0.5 }
  const cases = [
    ['a quiet machine and a full grant', { ...base, asked: 6, granted: 6 }, 1],
    ['load at twice workers.maxLoad', { ...base, load: 8 }, 2],
    ['a grant of half the asked CPUs', { ...base, asked: 6, granted: 3 }, 2],
    ['both: 4, capped to maxScale 3', { ...base, load: 8, asked: 6, granted: 3 }, 3],
    ['both with maxScale 4: 4', { ...base, load: 8, asked: 6, granted: 3, maxScale: 4 }, 4],
    ['timeScale fixed', { ...base, load: 8, asked: 6, granted: 3, timeScale: 'fixed' }, 1],
    ['load under the limit counts as 1, never less', { ...base, load: 1 }, 1],
    ['two decimals: 1.5 load per CPU over 0.7', { load: 3, cpus: 2, maxLoad: 0.7 }, 2.14],
    ['no lease: the grant part is 1', { ...base, load: 6 }, 1.5],
  ]
  for (const [title, facts, scale] of cases) {
    it(`${title}: ${scale}`, () => {
      expect(time.scaleOf(facts)).toEqual({ scale, why: null })
    })
  }

  it('break-it: a load that cannot be read, or 0 CPUs: that part is 1, and why says so', () => {
    expect(time.scaleOf({ load: null, cpus: 8, maxLoad: 0.5 })).toEqual({ scale: 1, why: 'the load cannot be read' })
    expect(time.scaleOf({ load: Number.NaN, cpus: 8, maxLoad: 0.5, asked: 4, granted: 2 })).toEqual({ scale: 2, why: 'the load cannot be read' })
    expect(time.scaleOf({ load: 4, cpus: 0, maxLoad: 0.5 })).toEqual({ scale: 1, why: 'no CPUs reported' })
    expect(time.scaleOf({ load: 4, cpus: 4, maxLoad: 0.5, asked: 4, granted: 0 })).toEqual({ scale: 2, why: 'the lease grant cannot be read' })
  })

  it('timeSettingsOf: a test value, else the settings, else load and 3; a bad value is the default', () => {
    expect(time.timeSettingsOf({ timeoutMinutes: 240 })).toEqual({ timeScale: 'load', maxScale: 3 })
    expect(time.timeSettingsOf({ timeScale: 'fixed', maxScale: 2.5 })).toEqual({ timeScale: 'fixed', maxScale: 2.5 })
    expect(time.timeSettingsOf({ timeScale: 'fixed' }, { timeScale: 'load', maxScale: 4 })).toEqual({ timeScale: 'load', maxScale: 4 })
    expect(time.timeSettingsOf({ timeScale: 'other', maxScale: 9 })).toEqual({ timeScale: 'load', maxScale: 3 })
  })

  it('limitOf: min(720, ceil(timeoutMinutes x scale))', () => {
    expect(time.limitOf(1, 2)).toBe(2)
    expect(time.limitOf(1, 1.5)).toBe(2)
    expect(time.limitOf(10, 1.1)).toBe(11)
    expect(time.limitOf(240, 3)).toBe(720)
    expect(time.limitOf(720, 1.01)).toBe(720)
    expect(time.limitOf(240, 1)).toBe(240)
  })
})

// ── DW-2 and DW-3: the limit and the environment, in a real run ─────────────

describe('DW-2: the runner deadline is the limit (real runs, a minute of 4 seconds)', () => {
  // load 4 on 4 CPUs is 1 per CPU, twice workers.maxLoad 0.5: scale 2, limit 2 minutes = 8 s
  const LOADED = { loadavg: [4, 4, 4], cpus: 4 }

  it('scale 2, timeoutMinutes 1: not timed out at 1.5 minutes; started records the scale', () => {
    const lab = new Lab({ life: 6000 }, LOADED)
    const { waited, id } = lab.startAndWait()
    expect(waited.lines[0], waited.stdout).toBe('passed')
    expect(waited.status).toBe(0)
    expect(lab.file(id, 'started')).toMatchObject({ scale: 2, limitMinutes: 2, load: 4, grantCpus: null })
    expect(lab.file(id, 'started').scaleWhy).toBeUndefined()
  }, 60_000)

  it('scale 2, timeoutMinutes 1: timed out at 2 minutes', () => {
    const lab = new Lab({ life: 30_000 }, LOADED)
    const { waited, id } = lab.startAndWait()
    expect(waited.lines[0]).toBe('timed-out')
    const { seconds } = lab.file(id, 'result')
    expect(seconds).toBeGreaterThanOrEqual(7.9)
    expect(seconds).toBeLessThan(20)
  }, 60_000)

  it('the same load with timeScale fixed: scale 1, timed out at 1 minute (as kit 1.8.1)', () => {
    const lab = new Lab({ life: 6000 }, { ...LOADED, fullCheckTime: { timeScale: 'fixed' } })
    const { waited, id } = lab.startAndWait()
    expect(waited.lines[0]).toBe('timed-out')
    expect(lab.file(id, 'started')).toMatchObject({ scale: 1, limitMinutes: 1 })
    expect(lab.file(id, 'result').seconds).toBeLessThan(6)
  }, 60_000)
})

describe('DW-3: the command gets the time and the cut file', () => {
  it('scale 2: SAEN_TIME_SCALE, SAEN_DEADLINE, an empty 0600 SAEN_CUT_FILE in the run folder, SAEN_LOADED=1', () => {
    const lab = new Lab({}, { loadavg: [4, 4, 4], cpus: 4 })
    const { id } = lab.startAndWait()
    const seen = lab.seen()
    expect(seen.SAEN_TIME_SCALE).toBe('2')
    expect(seen.SAEN_LOADED).toBe('1')
    const deadline = Number(seen.SAEN_DEADLINE)
    expect(deadline - seen.now).toBeGreaterThan(6000)
    expect(deadline - seen.now).toBeLessThanOrEqual(8000)
    expect(seen.SAEN_CUT_FILE).toMatch(new RegExp(`/checks/[0-9a-f]{64}/${id}/cut\\.txt$`))
    expect(seen.SAEN_CUT_FILE.startsWith(`${lab.state}/`)).toBe(true)
    expect(seen).toMatchObject({ cutMode: '600', cutSize: 0, cutIsFile: true })
  }, 60_000)

  it('break-it: scale 1 with SAEN_LOADED=1 from the caller: the runner removes it; scale 1.2 is not loaded', () => {
    const lab = new Lab({}, { loadavg: [2.4, 2.4, 2.4], cpus: 4 }) // 0.6 per CPU over 0.5: 1.2
    lab.startAndWait({ SAEN_LOADED: '1', SAEN_CUT_FILE: '/tmp/not-this', SAEN_TIME_SCALE: '9' })
    const seen = lab.seen()
    expect(seen.SAEN_TIME_SCALE).toBe('1.2')
    expect(seen.SAEN_LOADED).toBeUndefined()
    expect(seen.SAEN_CUT_FILE).not.toBe('/tmp/not-this')
  }, 60_000)

  it('timeEnv: SAEN_LOADED only over 1.2, a caller value replaced or removed', () => {
    const at = { deadline: 1_700_000_000_000, cutFile: '/x/cut.txt' }
    expect(time.timeEnv({ A: 'b', SAEN_LOADED: '1' }, { ...at, scale: 1.2 })).toEqual({ A: 'b', SAEN_TIME_SCALE: '1.2', SAEN_DEADLINE: '1700000000000', SAEN_CUT_FILE: '/x/cut.txt' })
    expect(time.timeEnv({ SAEN_LOADED: '0' }, { ...at, scale: 1.21 }).SAEN_LOADED).toBe('1')
  })

  it('116.3: the command gets SAEN_LIMIT_SECONDS, the run\'s limit (limitMinutes x 60), not the caller\'s', () => {
    const lab = new Lab({}, { loadavg: [4, 4, 4], cpus: 4 }, { timeoutMinutes: 3 }) // scale 2: 6 minutes
    const { id } = lab.startAndWait({ SAEN_LIMIT_SECONDS: '5' })
    const { limitMinutes } = lab.file(id, 'started')
    expect(limitMinutes).toBe(6)
    expect(lab.seen().SAEN_LIMIT_SECONDS).toBe(String(limitMinutes * 60))
    expect(lab.seen().SAEN_DEADLINE).toMatch(/^[1-9][0-9]+$/) // as it was
  }, 60_000)

  it('116.3 timeEnv: SAEN_LIMIT_SECONDS from limitMinutes; without it a caller\'s is removed; undefined keys go', () => {
    const at = { deadline: 1_700_000_000_000, cutFile: '/x/cut.txt', scale: 1 }
    const env = time.timeEnv({ SAEN_LIMIT_SECONDS: '5' }, { ...at, limitMinutes: 240, load: 0, grantCpus: 4 })
    expect(env).toEqual({ SAEN_TIME_SCALE: '1', SAEN_DEADLINE: '1700000000000', SAEN_CUT_FILE: '/x/cut.txt',
      SAEN_LIMIT_SECONDS: '14400' })
    expect(Object.keys(time.timeEnv({ SAEN_LIMIT_SECONDS: '5' }, at))).not.toContain('SAEN_LIMIT_SECONDS')
    const gone = time.timeEnv({ SAEN_MAP_DIR: undefined, SAEN_SHARDS: undefined, A: 'b' }, at)
    expect(Object.keys(gone)).not.toContain('SAEN_MAP_DIR')
    expect(Object.keys(gone)).not.toContain('SAEN_SHARDS')
    expect(gone.A).toBe('b')
  })
})

// ── DW-4, DW-5, DW-6: the cut list ──────────────────────────────────────────

describe('DW-4: a run that cut files is result cut, never passed', () => {
  it('exit 0 with two cut paths: cut; wait and status exit 1 and name the cut command', () => {
    const lab = new Lab({ cut: 'src/a.test.js\ngroup:unit\n' })
    const { waited, id } = lab.startAndWait()
    expect(waited.status).toBe(1)
    expect(waited.lines[0]).toBe('cut')
    expect(waited.lines).toContain(`cut: 2 files (node .saen/full-check.mjs cut --run ${id})`)
    const status = lab.run(['status'])
    expect(status.status).toBe(1)
    expect(status.lines[0]).toBe('cut')
    expect(status.lines).toContain(`cut: 2 files (node .saen/full-check.mjs cut --run ${id})`)
    expect(lab.file(id, 'result')).toMatchObject({ state: 'cut', exitCode: 0, cut: ['src/a.test.js', 'group:unit'] })
  }, 60_000)

  it('break-it: a failed command with cut lines stays failed, the lines still listed', () => {
    const lab = new Lab({ cut: 'src/a.test.js\n', exit: 1 })
    const { waited, id } = lab.startAndWait()
    expect(waited.lines[0]).toBe('failed')
    expect(lab.file(id, 'result')).toMatchObject({ state: 'failed', cut: ['src/a.test.js'] })
    expect(lab.run(['cut']).lines).toEqual(['src/a.test.js', `cut: 1 files on ${lab.commit().slice(0, 12)}`])
  }, 60_000)

  it('decide (R13 M1): cut only where the run would otherwise pass; incomplete and changed win over it', () => {
    return import(/* @vite-ignore */ pathToFileURL(SCRIPT).href).then((api) => {
      const ok = { refused: false, stop: null, exit: { code: 0, signal: null, error: false }, left: [], gitFailed: false, same: true }
      expect(api.decide({ ...ok, cut: ['a'] })).toBe('cut')
      expect(api.decide({ ...ok, cut: [] })).toBe('passed')
      expect(api.decide({ ...ok, cut: null })).toBe('incomplete')
      expect(api.decide({ ...ok, cut: ['a'], left: null })).toBe('incomplete')
      expect(api.decide({ ...ok, cut: ['a'], left: [{ pid: 1 }] })).toBe('incomplete')
      expect(api.decide({ ...ok, cut: ['a'], gitFailed: true, same: false })).toBe('incomplete')
      expect(api.decide({ ...ok, cut: ['a'], same: false })).toBe('changed')
      expect(api.decide({ ...ok, cut: ['a'], exit: { code: 1, signal: null, error: false } })).toBe('failed')
      expect(api.decide({ ...ok, cut: ['a'], stop: 'timed-out' })).toBe('timed-out')
    })
  })
})

describe('DW-5: a bad cut file makes the result incomplete', () => {
  it('a line ../../x: incomplete, the line named escaped', () => {
    const lab = new Lab({ cut: 'ok/file.js\n../../x\n' })
    const { waited, id } = lab.startAndWait()
    expect(waited.lines[0]).toBe('incomplete')
    const result = lab.file(id, 'result')
    expect(result).toMatchObject({ state: 'incomplete', cut: null })
    expect(result.why).toContain('cut line 2 is not a safe relative path or group:<name>: "../../x"')
    const cut = lab.run(['cut'])
    expect(cut.status).toBe(1)
    expect(cut.stderr).toMatch(/^full-check: the run's cut file was bad: cut line 2 /)
  }, 60_000)

  it('break-it: the cut file replaced by a link to /etc/passwd: incomplete, the link not followed', () => {
    const lab = new Lab({ link: true })
    const { waited, id } = lab.startAndWait()
    expect(waited.lines[0]).toBe('incomplete')
    expect(lab.file(id, 'result')).toMatchObject({ cut: null, why: 'the cut file was replaced by a link' })
  }, 60_000)

  it('break-it: 10,001 lines: incomplete', () => {
    const lab = new Lab({ cut: 'a\n'.repeat(10_001) })
    const { waited, id } = lab.startAndWait()
    expect(waited.lines[0]).toBe('incomplete')
    expect(lab.file(id, 'result').why).toBe('the cut file has over 10000 lines')
  }, 60_000)

  describe('readCut', () => {
    const write = (content) => {
      const file = join(temp(), 'cut.txt')
      writeFileSync(file, content, { mode: 0o600 })
      return file
    }
    const bad = (content) => time.readCut(write(content)).bad

    it('good lines, each once, in order; group lines; an empty file', () => {
      expect(time.readCut(write('src/a.test.js\ngroup:unit-1\nsrc/a.test.js\ndir with space/ü.spec.ts\n'))).toEqual({
        lines: ['src/a.test.js', 'group:unit-1', 'dir with space/ü.spec.ts'],
      })
      expect(time.readCut(write(''))).toEqual({ lines: [] })
      expect(time.readCut(write('a'))).toEqual({ lines: ['a'] })
      expect(time.readCut(write('a\n'.repeat(10_000))).lines).toEqual(['a'])
    })

    it('break-it: ../../x, /abs/path, a 5000-character path, control characters, . and empty parts, bad groups', () => {
      expect(bad('../../x\n')).toBe('cut line 1 is not a safe relative path or group:<name>: "../../x"')
      expect(bad('a\n/abs/path\n')).toMatch(/^cut line 2 .*"\/abs\/path"$/)
      expect(bad(`${'p'.repeat(5000)}\n`)).toMatch(/^cut line 1 .*: "p{80}"$/)
      expect(bad('a\u001b[31mb\n')).toBe('cut line 1 is not a safe relative path or group:<name>: "a\\u001b[31mb"')
      expect(bad('a\u0085b\n')).toContain('"a\\u0085b"')
      expect(bad('a\rb\n')).toContain('"a\\rb"')
      for (const line of ['a/./b', 'a//b', 'a/..', '.', 'x\\y', 'group:', 'group:a b', `group:${'g'.repeat(65)}`]) {
        expect(bad(`${line}\n`), line).toMatch(/^cut line 1 /)
      }
      expect(bad('a\n\nb\n')).toMatch(/^cut line 2 /)
    })

    it('break-it: over 1 MiB or 10,000 lines, not UTF-8, a link, gone, a folder', () => {
      expect(bad('a'.repeat(MIB + 1))).toBe(`the cut file is over ${MIB} bytes`)
      expect(bad('a\n'.repeat(10_001))).toBe('the cut file has over 10000 lines')
      expect(bad(Buffer.from([0x61, 0xff, 0x0a]))).toBe('the cut file is not UTF-8')
      const dir = temp()
      symlinkSync('/etc/passwd', join(dir, 'cut.txt'))
      expect(time.readCut(join(dir, 'cut.txt'))).toEqual({ bad: 'the cut file was replaced by a link' })
      expect(time.readCut(join(dir, 'none.txt'))).toEqual({ bad: 'the cut file is gone' })
      expect(time.readCut(dir).bad).toMatch(/^the cut file (?:is not a regular file|cannot be read)/)
      expect(time.readCut(write('a\n'), process.getuid() + 1)).toEqual({ bad: "the cut file is not this user's" })
    })

    it('makeCut makes an empty 0600 file and never replaces one or follows a link', () => {
      const dir = temp()
      time.makeCut(join(dir, 'cut.txt'))
      expect(readFileSync(join(dir, 'cut.txt'), 'utf8')).toBe('')
      expect(spawnSync('stat', process.platform === 'darwin' ? ['-f', '%Lp', join(dir, 'cut.txt')] : ['-c', '%a', join(dir, 'cut.txt')], { encoding: 'utf8' }).stdout.trim()).toBe('600')
      expect(() => time.makeCut(join(dir, 'cut.txt'))).toThrow()
      symlinkSync(join(dir, 'target'), join(dir, 'link.txt'))
      expect(() => time.makeCut(join(dir, 'link.txt'))).toThrow()
      expect(existsSync(join(dir, 'target'))).toBe(false)
    })
  })
})

describe('DW-6: full-check.mjs cut lists the cut lines', () => {
  it('a cut run: each line, then the count and commit; exit 1; with --run too; the result holds the list', () => {
    const lab = new Lab({ cut: 'src/a.test.js\ngroup:unit\n' })
    const { id } = lab.startAndWait()
    const short = lab.commit().slice(0, 12)
    const cut = lab.run(['cut'])
    expect(cut.status).toBe(1)
    expect(cut.lines).toEqual(['src/a.test.js', 'group:unit', `cut: 2 files on ${short}`])
    expect(lab.run(['cut', '--run', id]).lines).toEqual(cut.lines)
    expect(lab.file(id, 'result').cut).toEqual(['src/a.test.js', 'group:unit'])

    // another worktree of the same repo: one line, exit 1
    const other = join(lab.dir, 'other')
    git(lab.repo, 'worktree', 'add', '-q', '-b', 'other', other)
    const there = lab.run(['cut', '--run', id], { cwd: other })
    expect(there.status).toBe(1)
    expect(there.lines).toEqual([])
    expect(there.stderr).toBe("full-check: the run is another worktree's: run cut in that worktree\n")
  }, 60_000)

  it('a passed run: cut: 0 files, exit 0; the saved result holds an empty list', () => {
    const lab = new Lab({})
    const { waited, id } = lab.startAndWait()
    expect(waited.lines[0]).toBe('passed')
    expect(waited.lines.some((line) => line.startsWith('cut:'))).toBe(false)
    const cut = lab.run(['cut'])
    expect(cut.status).toBe(0)
    expect(cut.lines).toEqual([`cut: 0 files on ${lab.commit().slice(0, 12)}`])
    expect(lab.file(id, 'result').cut).toEqual([])
  }, 60_000)

  it('no run: exit 3, one line; a bad argument: exit 2', () => {
    const lab = new Lab({})
    const none = lab.run(['cut'])
    expect(none.status).toBe(3)
    expect(none.stderr).toBe('full-check: there is no run to use\n')
    expect(lab.run(['cut', '--story', 'x']).status).toBe(2)
  })
})

// ── DW-7 helpers (the parallel-suite side is in process-kit-parallel-suite.test.mjs) ──

describe('DW-7: the runner side of the cut file', () => {
  it('deadlineDelay: null without SAEN_CUT_FILE or with a bad SAEN_DEADLINE; else the ms to margin before it', () => {
    expect(time.deadlineDelay({ SAEN_DEADLINE: '5000' }, 1000)).toBeNull()
    expect(time.deadlineDelay({ SAEN_CUT_FILE: '/c', SAEN_DEADLINE: 'soon' }, 1000)).toBeNull()
    expect(time.deadlineDelay({ SAEN_CUT_FILE: '/c', SAEN_DEADLINE: '5000' }, 1000)).toBe(4000)
    expect(time.deadlineDelay({ SAEN_CUT_FILE: '/c', SAEN_DEADLINE: '5000' }, 1000, 3000)).toBe(1000)
    expect(time.deadlineDelay({ SAEN_CUT_FILE: '/c', SAEN_DEADLINE: '5000' }, 9000)).toBe(0)
    expect(time.deadlineDelay({ SAEN_CUT_FILE: '/c', SAEN_DEADLINE: String(2 ** 40) }, 0)).toBeNull()
  })

  it('writeCut adds lines in one write; never through a link', () => {
    const dir = temp()
    const file = join(dir, 'cut.txt')
    time.makeCut(file)
    expect(time.writeCut(file, ['group:a', 'group:b'])).toBe(true)
    expect(time.writeCut(file, ['x.js'])).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe('group:a\ngroup:b\nx.js\n')
    writeFileSync(join(dir, 'target'), '')
    symlinkSync(join(dir, 'target'), join(dir, 'link'))
    expect(time.writeCut(join(dir, 'link'), ['a'])).toBe(false)
    expect(readFileSync(join(dir, 'target'), 'utf8')).toBe('')
    expect(time.writeCut(join(dir, 'missing'), ['a'])).toBe(false)
  })
})

// ── DW-9: the size and the names ────────────────────────────────────────────

describe('DW-9: full-check-time.mjs within the new-file limits, no product name; parallel-suite.mjs grows by 20 at most', () => {
  it('full-check-time.mjs: at most 500 lines, 40,960 bytes and 120 characters a line; public-safe', () => {
    const text = readFileSync(TIME, 'utf8')
    expect(text.split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40_960)
    expect(text.split('\n').filter((line) => line.length > 120)).toEqual([])
    expect(checkFiles([{ path: 'core/.saen/full-check-time.mjs', content: Buffer.from(text) }])).toEqual([])
  })

  it('parallel-suite.mjs: at most 520 lines (500 at kit 1.8.1)', () => {
    const text = readFileSync(join(KIT_SAEN, 'parallel-suite.mjs'), 'utf8')
    expect(text.split('\n').length - 1).toBeLessThanOrEqual(520)
  })
})

// ── R14 M2 (writer) and R13 M1: the full run's record in the check-record store ──────────────────────────────

describe('R14 M2: after a full run, its result is appended to the check-record store', () => {
  const sha = (text) => createHash('sha256').update(text).digest('hex')
  /** A lab on the integration branch of epic 12-recs, with a committed test file the run cuts. */
  const onEpic = (plan, config = {}) => {
    const lab = new Lab(plan, config)
    git(lab.repo, 'checkout', '-qb', 'feature/epic-12-recs')
    mkdirSync(join(lab.repo, 'src'), { recursive: true })
    writeFileSync(join(lab.repo, 'src', 'a.test.js'), 'test body\n')
    git(lab.repo, 'add', '-A')
    git(lab.repo, 'commit', '-qm', 'a test')
    return lab
  }

  it('a cut run on the integration branch: one full-run record, epic from the branch, cut files with their sha256', () => {
    const lab = onEpic({ cut: 'src/a.test.js\ngroup:unit\n' })
    const { waited } = lab.startAndWait()
    expect(waited.lines[0]).toBe('cut')
    const [record, ...more] = lab.records()
    expect(more).toEqual([])
    expect(record).toEqual({
      v: 1, time: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/), kind: 'full-run', story: null,
      epic: '12-recs', commit: lab.commit(), clean: true,
      files: [{ path: 'group:unit', sha256: sha('group:unit') }, { path: 'src/a.test.js', sha256: sha('test body\n') }],
      exit: 0, signal: null, ranS: expect.any(Number), lease: null, what: 'cut', argv: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
  }, 60_000)

  it('a passed run with --epic: what pass, the epic given; a failed run: what fail, its exit code', () => {
    const lab = new Lab()
    expect(lab.run(['start', '--epic', '7-given']).status).toBe(0)
    expect(lab.run(['wait']).lines[0]).toBe('passed')
    expect(lab.records()).toMatchObject([{ kind: 'full-run', epic: '7-given', what: 'pass', exit: 0, clean: true, files: [] }])
    const failed = onEpic({ exit: 3 })
    expect(failed.startAndWait().waited.lines[0]).toBe('failed')
    expect(failed.records()).toMatchObject([{ epic: '12-recs', what: 'fail', exit: 3 }])
  }, 60_000)

  it('R13 M1: a cut run whose tree changed is changed, never cut, and its record says so (clean false)', () => {
    const lab = onEpic({ cut: 'src/a.test.js\n' })
    writeFileSync(join(lab.dir, 'plan.json'), JSON.stringify({ report: lab.report, cut: 'src/a.test.js\n', touch: join(lab.repo, 'stray.txt') }))
    const { waited, id } = lab.startAndWait()
    expect(waited.lines[0]).toBe('changed')
    expect(lab.file(id, 'result')).toMatchObject({ state: 'changed', cut: ['src/a.test.js'] })
    expect(lab.records()).toMatchObject([{ what: 'changed', clean: false }])
  }, 60_000)

  it('break-it: no --epic on a branch that names none, or a store that refuses: no record, the result says why', () => {
    const lab = new Lab()
    const { id } = lab.startAndWait()
    expect(lab.records()).toEqual([])
    const none = "no epic: pass --epic <folder> to start, or run it on the epic's integration branch"
    expect(lab.file(id, 'result')).toMatchObject({ state: 'passed', recordNotWritten: none })
    expect(lab.run(['status']).lines).toContain(`check record: not written (${none})`)
    const refused = onEpic({}, { recordFails: true })
    const run = refused.startAndWait()
    expect(refused.file(run.id, 'result')).toMatchObject({ state: 'passed', recordNotWritten: 'the store is a link' })
    expect(run.waited.lines).toContain('check record: not written (the store is a link)')
    expect(lab.run(['start', '--epic', '../x']).status).toBe(2)
  }, 60_000)
})
