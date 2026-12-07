/**
 * process-kit-turn.test.mjs — story 100.13: a fair turn for a shared test database, `kit/core/.saen/turn.mjs`.
 *
 * Each test makes its own git repo in a temporary folder, with an empty temporary home folder, and runs the script
 * with node in it, as a person runs it. The command each turn runs is JOB, a small node program that adds
 * `start <label> <ms> <pid>` and `end <label> <ms> <pid>` lines to a log shared by the test's runs, so a test sees the
 * order of the holds and that no two overlap. The gaps are short (0 or 1 s) and every wait has a generous limit, so
 * the tests hold under load: a run that must wait behind a holder is started only once the holder holds (it has
 * logged `start`), each later run only once the one before it has its own ticket (found by its PID), and the first
 * holder holds for HOLD. A test signals only the processes it started itself, by their exact PID.
 *
 * STUB is loaded with node's --import before the script, in the few tests that need the system to misbehave: it
 * leaves this run's ticket out of a listing, changes a doorway file while the script reads it, or reads the
 * processes as macOS does (a /bin/ps and a sysctl made from Linux's /proc, so a test can count the /bin/ps runs).
 *
 * KIT_TURN_SCRIPT can name another copy of the script (to show these tests failing on a broken or missing one).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { identity } from '../../kit/core/.saen/run-ledger.mjs'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_TURN_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'turn.mjs')
const LONG = 90_000 // the limit of each test: far above what it needs, for a machine under load
const HOLD = 8_000 // the first holder's hold, while the runs behind it take their tickets
const TICKET = /^\d{12}-\d+$/

// ── helpers ──────────────────────────────────────────────────────────────────

const scratch = []
const started = [] // every child process a test started, to end those still running (by their own PID)
afterAll(() => {
  for (const child of started) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-turn-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}

const HOME = temp('kit-turn-home-')
// story 102.4: a run that holds the turn writes a machine-wide hold into run-ledger.mjs's state folder: never the real one
const STATE = temp('kit-turn-state-')
const ENV = { PATH: process.env.PATH ?? '', HOME, XDG_CONFIG_HOME: HOME, TMPDIR: tmpdir(), LC_ALL: 'C', SAEN_STATE_DIR: STATE }

/** The program a turn runs: `node job.mjs <log> <label> <ms> <exit code> [int]`. */
const JOB = `import { appendFileSync } from 'node:fs'
const [log, label, ms, code, mode] = process.argv.slice(2)
const say = (word) => appendFileSync(log, word + ' ' + label + ' ' + Date.now() + ' ' + process.pid + '\\n')
if (mode === 'int') process.on('SIGINT', () => { say('int'); process.exit(5) })
say('start')
setTimeout(() => { say('end'); process.exit(Number(code)) }, Number(ms))
`
/** Writes its arguments, as it got them, to the file named first. */
const ARGS = `import { writeFileSync } from 'node:fs'
writeFileSync(process.argv[2], JSON.stringify(process.argv.slice(3)))
`

/** What --import loads before the script when a test sets TURN_STUB (see the top of this file). */
const STUB = `import cp from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
const modes = (process.env.TURN_STUB ?? '').split(',')
const folder = process.env.TURN_STUB_FOLDER
const note = (line) => fs.appendFileSync(process.env.TURN_STUB_LOG, line + '\\n')
const realReaddir = fs.readdirSync
if (modes.includes('miss')) {
  // the first two listings of the turn folder that hold this run's ticket leave it out: both listings of one check
  const own = new RegExp('^\\\\d{12}-' + process.pid + '$')
  let left = 2
  fs.readdirSync = function (path, options) {
    const entries = realReaddir.call(this, path, options)
    if (left === 0 || String(path) !== folder) return entries
    const kept = entries.filter((entry) => !own.test(typeof entry === 'string' ? entry : entry.name))
    if (kept.length === entries.length) return entries
    left -= 1
    note('missed')
    return kept
  }
}
if (modes.includes('doorway')) {
  // a dead process's doorway file with this run's PID, changed (still a dead one's) the first time it is read
  const file = join(folder, 'doorway-' + process.pid)
  const text = (start) => JSON.stringify({ pid: process.pid, bootId: 'x', start, created: 'x' }) + '\\n'
  fs.writeFileSync(file, text('first'), { mode: 0o600 })
  const ino = fs.statSync(file).ino
  const realRead = fs.readFileSync
  let changed = false
  fs.readFileSync = function (what, options) {
    const bytes = realRead.call(this, what, options)
    if (typeof what === 'number' && fs.fstatSync(what).ino === ino) {
      let start = 'other'
      try {
        start = JSON.parse(String(bytes)).start
      } catch {
        // another file that got the same inode number later
      }
      note('read ' + start)
      if (!changed) fs.writeFileSync(file, text('second'))
      changed = true
    }
    return bytes
  }
}
if (modes.includes('mac')) {
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  const listing = fs.readdirSync
  fs.readdirSync = function (path, options) {
    if (String(path) === folder) note('list')
    return listing.call(this, path, options)
  }
  const bootId = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'latin1')
  const btime = Number(/^btime (\\d+)$/m.exec(fs.readFileSync('/proc/stat', 'latin1'))[1])
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const two = (n) => String(n).padStart(2, '0')
  const lstart = (ticks) => {
    const d = new Date((btime + Math.floor(Number(ticks) / 100)) * 1000)
    const day = String(d.getUTCDate()).padStart(2, ' ')
    return days[d.getUTCDay()] + ' ' + months[d.getUTCMonth()] + ' ' + day + ' ' + two(d.getUTCHours()) + ':' + two(d.getUTCMinutes()) + ':' + two(d.getUTCSeconds()) + ' ' + d.getUTCFullYear()
  }
  const table = () => {
    const rows = []
    for (const name of realReaddir('/proc')) {
      if (!/^[1-9]\\d*$/.test(name)) continue
      try {
        const stat = /^(\\d+) \\([^]*\\) (\\S) (\\d+) (-?\\d+) (?:-?\\d+ ){14}\\d+ -?\\d+ (\\d+) /.exec(fs.readFileSync('/proc/' + name + '/stat', 'latin1'))
        const uid = /^Uid:\\t(\\d+)\\t(\\d+)\\t/m.exec(fs.readFileSync('/proc/' + name + '/status', 'latin1'))
        if (stat === null || uid === null) continue
        rows.push([stat[1], stat[3], stat[4], uid[2], uid[1], stat[2] === 'Z' ? 'Z' : 'S', lstart(stat[5])].join(' '))
      } catch {
        // it has ended
      }
    }
    return rows.join('\\n') + '\\n'
  }
  const realSpawnSync = cp.spawnSync
  cp.spawnSync = function (file, ...rest) {
    if (file === '/bin/ps') {
      note('ps')
      return { pid: 0, status: 0, signal: null, stdout: table(), stderr: '' }
    }
    if (file === '/usr/sbin/sysctl') return { pid: 0, status: 0, signal: null, stdout: bootId, stderr: '' }
    return realSpawnSync.call(this, file, ...rest)
  }
}
syncBuiltinESMExports()
`

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
async function waitFor(what, test, limit = 30_000) {
  const until = Date.now() + limit
  for (;;) {
    if (test()) return
    if (Date.now() > until) throw new Error(`waited ${limit} ms for ${what}`)
    await sleep(50)
  }
}

class Lab {
  constructor() {
    this.dir = temp()
    this.repo = join(this.dir, 'repo')
    this.log = join(this.dir, 'turns.log')
    this.job = join(this.dir, 'job.mjs')
    mkdirSync(this.repo)
    spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: this.repo, env: ENV })
    this.stubLog = join(this.dir, 'stub.log')
    writeFileSync(this.job, JOB)
    writeFileSync(join(this.dir, 'args.mjs'), ARGS)
    writeFileSync(join(this.dir, 'stub.mjs'), STUB)
  }

  /** Makes the turn folder (and the folder of all turns) as the script makes them. */
  makeFolder(name = 'db') {
    mkdirSync(this.folder(name), { recursive: true, mode: 0o700 })
    chmodSync(join(this.repo, '.git', 'saen-turns'), 0o700)
  }

  folder(name = 'db') {
    return join(this.repo, '.git', 'saen-turns', name)
  }

  tickets(name = 'db') {
    try {
      return readdirSync(this.folder(name)).filter((file) => TICKET.test(file))
    } catch {
      return []
    }
  }

  /** The tickets of the run with this PID, in queue order. */
  ticketsOf(pid, name = 'db') {
    return this.tickets(name)
      .filter((file) => file.endsWith(`-${pid}`))
      .sort()
  }

  /** Waits until the run `run` (what start gave) has a ticket. */
  async ticketOf(run, label, name = 'db') {
    await waitFor(`${label}'s ticket`, () => this.ticketsOf(run.child.pid, name).length > 0)
    return this.ticketsOf(run.child.pid, name)[0]
  }

  /** The lines STUB wrote. */
  stubbed() {
    return existsSync(this.stubLog) ? readFileSync(this.stubLog, 'utf8').split('\n').filter(Boolean) : []
  }

  /**
   * Starts `turn.mjs <args>` in the repo: { child, done }, where done gives { code, signal, stdout, stderr }. With
   * `stub` (TURN_STUB's value), STUB is loaded first. `env` is added to the environment (story 102.4: its own state folder).
   */
  start(args, { stub, env: extra = {} } = {}) {
    const preload = stub ? ['--import', pathToFileURL(join(this.dir, 'stub.mjs')).href] : []
    const env = { ...(stub ? { ...ENV, TURN_STUB: stub, TURN_STUB_FOLDER: this.folder(), TURN_STUB_LOG: this.stubLog } : ENV), ...extra }
    const child = spawn(process.execPath, [...preload, SCRIPT, ...args], { cwd: this.repo, env, stdio: ['ignore', 'pipe', 'pipe'] })
    started.push(child)
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    const done = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr })))
    return { child, done }
  }

  /** Starts a turn that runs JOB with this label. */
  turn(label, { name = 'db', gap = '1', ms = 400, code = 0, mode, stub, env } = {}) {
    const job = [process.execPath, this.job, this.log, label, String(ms), String(code), ...(mode ? [mode] : [])]
    return this.start(['run', name, '--gap', gap, '--', ...job], { stub, env })
  }

  /** Runs `turn.mjs <args>` and waits for it. */
  run(args) {
    return this.start(args).done
  }

  /** The log as { word, label, at, pid } lines. */
  lines() {
    if (!existsSync(this.log)) return []
    return readFileSync(this.log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => {
        const [word, label, at, pid] = line.split(' ')
        return { word, label, at: Number(at), pid: Number(pid) }
      })
  }

  /** Each label's hold, { label, start, end }, in the order they started. */
  holds() {
    const all = this.lines()
    return all
      .filter((line) => line.word === 'start')
      .map((line) => ({ label: line.label, start: line.at, end: all.find((one) => one.word === 'end' && one.label === line.label)?.at }))
  }

  has(word, label) {
    return this.lines().some((line) => line.word === word && line.label === label)
  }
}

/** No two holds overlap, and each starts at least `gapMs` after the one before it ended. */
function expectInTurn(holds, gapMs) {
  for (let i = 1; i < holds.length; i += 1) {
    expect(holds[i - 1].end, `${holds[i - 1].label} ended`).toBeTypeOf('number')
    expect(holds[i].start - holds[i - 1].end, `${holds[i].label} starts ${gapMs} ms after ${holds[i - 1].label} ends`).toBeGreaterThanOrEqual(gapMs)
  }
}

/** A ticket file as the script writes one. */
function ticketText(pid, bootId, start) {
  return `${JSON.stringify({ pid, bootId, start, created: new Date().toISOString() })}\n`
}

/** Starts a process that only sleeps, and waits until its start time can be read. */
async function startSleeper() {
  const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
  started.push(sleeper)
  await waitFor('the sleeper to be readable', () => identity(sleeper.pid).is === 'running')
  return sleeper
}

/** A ticket or doorway file for a live process, as the script writes one. */
function liveText(child) {
  const live = identity(child.pid)
  return ticketText(child.pid, live.bootId, live.start)
}

// ── DW-1: order and gap ──────────────────────────────────────────────────────

describe('DW-1: runs in the order asked, one at a time, with the gap', () => {
  it('A, B and C asked in that order run in that order, never two at once, each 1 s after the last ended', async () => {
    const lab = new Lab()
    const a = lab.turn('A', { ms: HOLD })
    await waitFor('A to start', () => lab.has('start', 'A'))
    const b = lab.turn('B')
    await lab.ticketOf(b, 'B')
    const c = lab.turn('C')
    await lab.ticketOf(c, 'C')
    const results = await Promise.all([a.done, b.done, c.done])
    expect(results.map((r) => r.code)).toEqual([0, 0, 0])
    const holds = lab.holds()
    expect(holds.map((h) => h.label)).toEqual(['A', 'B', 'C'])
    expectInTurn(holds, 1000)
    expect(lab.tickets()).toEqual([])
    expect(results[1].stderr).toMatch(/waiting for the turn db: 1 ahead/)
  }, LONG)

  it('tickets with the same number: the lower PID goes first, also when its name sorts after (fewer digits)', async () => {
    const lab = new Lab()
    lab.makeFolder()
    const low = await startSleeper()
    const doorway = join(lab.folder(), `doorway-${low.pid}`)
    writeFileSync(doorway, liveText(low), { mode: 0o600 }) // holds T back while the test writes the tickets
    const t = lab.turn('T', { gap: '0' })
    expect(await lab.ticketOf(t, 'T')).toBe(`000000000001-${t.child.pid}`)
    const high = await startSleeper()
    expect(low.pid < t.child.pid && t.child.pid < high.pid, 'the PIDs follow the order the processes started in').toBe(true)
    const ahead = [low.pid]
    // A live process whose PID is lower than T's but whose ticket's name sorts after T's (`…-500` after `…-4005`):
    // a listing comes back sorted by name, so only the PID decides here. The smallest such PID: one that lasts.
    const pids = spawnSync('ps', ['-A', '-o', 'pid='], { encoding: 'utf8' }).stdout.split('\n').map(Number)
    const other = pids
      .filter((pid) => pid > 1 && pid < t.child.pid && String(pid) > String(t.child.pid) && identity(pid).is === 'running')
      .sort((x, y) => x - y)[0]
    const planted = [high.pid, low.pid]
    if (other !== undefined) {
      ahead.push(other)
      planted.push(other)
    }
    for (const pid of planted) {
      const live = identity(pid)
      writeFileSync(join(lab.folder(), `000000000001-${pid}`), ticketText(pid, live.bootId, live.start), { mode: 0o600 })
    }
    rmSync(doorway)
    await sleep(2000)
    expect(lab.has('start', 'T'), 'T waits behind the tickets of the same number and a lower PID').toBe(false)
    const shown = await lab.run(['status', 'db'])
    const order = [...ahead.sort((x, y) => x - y), t.child.pid, high.pid]
    expect(shown.stdout).toContain(`holder: none\nwaiting: ${order.length}\n`)
    expect(shown.stdout.match(/^  \d+\. pid \d+/gm)).toEqual(order.map((pid, i) => `  ${i + 1}. pid ${pid}`))
    low.kill('SIGTERM') // the sleeper the test started, by its PID
    if (other !== undefined) rmSync(join(lab.folder(), `000000000001-${other}`)) // a process the test does not signal
    const r = await t.done
    expect(r.code, 'T runs while the ticket of the higher PID still waits').toBe(0)
    expect(identity(high.pid).is).toBe('running')
    high.kill('SIGTERM') // the sleeper the test started, by its PID
  }, LONG)

  it('a ticket deleted while its run waits: the run takes a new one, at the back of the queue', async () => {
    const lab = new Lab()
    const a = lab.turn('A', { ms: HOLD })
    await waitFor('A to start', () => lab.has('start', 'A'))
    const b = lab.turn('B')
    const first = await lab.ticketOf(b, 'B')
    const c = lab.turn('C')
    const cTicket = await lab.ticketOf(c, 'C')
    rmSync(join(lab.folder(), first))
    await waitFor("B's new ticket", () => lab.ticketsOf(b.child.pid).length > 0)
    expect(lab.ticketsOf(b.child.pid)[0] > cTicket, "B's new ticket is behind C's").toBe(true)
    const results = await Promise.all([a.done, b.done, c.done])
    expect(results.map((r) => r.code)).toEqual([0, 0, 0])
    expect(lab.holds().map((h) => h.label)).toEqual(['A', 'C', 'B'])
    expectInTurn(lab.holds(), 1000)
    expect(results[1].stderr).toContain('the ticket for db is gone')
    expect(lab.tickets()).toEqual([])
  }, LONG)

  it('a run whose ticket one listing leaves out keeps it and waits; it takes no second ticket', async () => {
    const lab = new Lab()
    lab.makeFolder()
    const t = lab.turn('T', { gap: '0', stub: 'miss' })
    const r = await Promise.race([t.done, sleep(20_000).then(() => null)])
    if (r === null) process.kill(t.child.pid, 'SIGKILL') // the turn process the test started, by its PID
    expect(r, 'T ran: it did not wait behind its own first ticket').not.toBeNull()
    expect(r.code).toBe(0)
    expect(lab.stubbed()).toEqual(['missed', 'missed'])
    expect(r.stderr).toContain('its ticket was left out of a listing')
    expect(r.stderr).not.toContain('is gone')
    expect(lab.has('end', 'T')).toBe(true)
    expect(lab.tickets()).toEqual([])
  }, LONG)

  it('a run that is first still waits for the gap after the last hold', async () => {
    const lab = new Lab()
    expect((await lab.turn('A', { gap: '0' }).done).code).toBe(0)
    expect((await lab.turn('B', { gap: '2' }).done).code).toBe(0)
    expectInTurn(lab.holds(), 2000)
  }, LONG)

  it('--gap must be a whole number from 0 to 3600', async () => {
    const lab = new Lab()
    for (const gap of ['3601', '-1', 'x', '1.5', '']) {
      const r = await lab.run(['run', 'db', '--gap', gap, '--', process.execPath, lab.job, lab.log, 'A', '0', '0'])
      expect(r.code, `--gap ${gap}`).toBe(2)
    }
    const r = await lab.run(['run', 'db', '--', process.execPath]) // no gap given: 30 s, and nothing waits
    expect(r.code).toBe(0)
    expect(lab.lines()).toEqual([])
  }, LONG)
})

// ── DW-2: back of the queue ──────────────────────────────────────────────────

describe('DW-2: a holder that asks again joins the back of the queue', () => {
  it('A asks again while it holds and B waits: A, B, then A again', async () => {
    const lab = new Lab()
    const a1 = lab.turn('A1', { ms: HOLD })
    await waitFor('A1 to start', () => lab.has('start', 'A1'))
    const b = lab.turn('B')
    await lab.ticketOf(b, 'B')
    const a2 = lab.turn('A2')
    await lab.ticketOf(a2, 'A2')
    const results = await Promise.all([a1.done, b.done, a2.done])
    expect(results.map((r) => r.code)).toEqual([0, 0, 0])
    const holds = lab.holds()
    expect(holds.map((h) => h.label)).toEqual(['A1', 'B', 'A2'])
    expectInTurn(holds, 1000)
  }, LONG)
})

// ── DW-3: stale tickets ──────────────────────────────────────────────────────

describe('DW-3: a dead holder or a dead ticket never blocks the queue', () => {
  it('a holder killed with SIGKILL: its ticket is dropped and the next runs', async () => {
    const lab = new Lab()
    const a = lab.turn('A', { ms: HOLD }) // its job outlives it, and ends by itself
    await waitFor('A to start', () => lab.has('start', 'A'))
    const b = lab.turn('B', { gap: '0' })
    await lab.ticketOf(b, 'B')
    const killed = Date.now()
    process.kill(a.child.pid, 'SIGKILL') // the turn process the test started, by its PID
    expect((await a.done).signal).toBe('SIGKILL')
    expect((await b.done).code).toBe(0)
    const bStart = lab.holds().find((h) => h.label === 'B').start
    expect(bStart - killed, 'B starts once the dead ticket is dropped, not after A\'s job').toBeLessThan(6000)
    expect(lab.tickets()).toEqual([])
    await waitFor("A's job to end by itself", () => lab.has('end', 'A'), 30_000)
  }, LONG)

  it('a ticket of a dead process, and one whose PID is now another process, are removed; nothing waits for them', async () => {
    const lab = new Lab()
    mkdirSync(lab.folder(), { recursive: true, mode: 0o700 })
    chmodSync(join(lab.repo, '.git', 'saen-turns'), 0o700)
    const dead = spawnSync(process.execPath, ['-e', '']).pid // has ended
    const me = identity(process.pid)
    expect(me.is).toBe('running')
    writeFileSync(join(lab.folder(), `000000000001-${dead}`), ticketText(dead, me.bootId, '1'), { mode: 0o600 })
    // this live process's PID, with another start time: the PID was used again
    writeFileSync(join(lab.folder(), `000000000002-${process.pid}`), ticketText(process.pid, me.bootId, 'another'), { mode: 0o600 })
    const r = await lab.turn('A', { gap: '0' }).done
    expect(r.code).toBe(0)
    expect(lab.has('end', 'A')).toBe(true)
    expect(lab.tickets()).toEqual([])
  }, LONG)

  it('a live ticket ahead is never removed: the run waits until it is gone', async () => {
    const lab = new Lab()
    mkdirSync(lab.folder(), { recursive: true, mode: 0o700 })
    chmodSync(join(lab.repo, '.git', 'saen-turns'), 0o700)
    const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
    started.push(sleeper)
    await waitFor('the sleeper to be readable', () => identity(sleeper.pid).is === 'running')
    const live = identity(sleeper.pid)
    const file = join(lab.folder(), `000000000001-${sleeper.pid}`)
    writeFileSync(file, ticketText(sleeper.pid, live.bootId, live.start), { mode: 0o600 })
    const a = lab.turn('A', { gap: '0' })
    await waitFor("A's ticket", () => lab.tickets().length === 2)
    await sleep(2000)
    expect(lab.has('start', 'A'), 'A waits behind the live ticket').toBe(false)
    expect(existsSync(file)).toBe(true)
    const shown = await lab.run(['status', 'db'])
    expect(shown.code).toBe(0)
    expect(shown.stdout).toContain(`1. pid ${sleeper.pid}`)
    rmSync(file)
    expect((await a.done).code).toBe(0)
    sleeper.kill('SIGTERM') // the sleeper the test started, by its PID
  }, LONG)
})

// ── DW-4: exit codes and giving the turn up ──────────────────────────────────

describe('DW-4: the exit code is passed through, and the turn is given up after a failure or a signal', () => {
  it("the command's exit code is the run's; after a failure the next runs", async () => {
    const lab = new Lab()
    const a = lab.turn('A', { code: 7 })
    await waitFor('A to start', () => lab.has('start', 'A'))
    const b = lab.turn('B')
    expect((await a.done).code).toBe(7)
    expect((await b.done).code).toBe(0)
    expect(lab.holds().map((h) => h.label)).toEqual(['A', 'B'])
    expectInTurn(lab.holds(), 1000)
    expect(lab.tickets()).toEqual([])
  }, LONG)

  it('a command that cannot be found exits 127 and gives the turn up', async () => {
    const lab = new Lab()
    const r = await lab.run(['run', 'db', '--gap', '0', '--', join(lab.dir, 'no-such-program')])
    expect(r.code).toBe(127)
    expect(r.stderr).toContain('could not be found')
    expect(r.stderr).not.toContain('no-such-program') // the command's text is never printed
    expect(lab.tickets()).toEqual([])
  }, LONG)

  it('SIGTERM while the command runs: sent on to it, the run exits 143, the turn is given up and the next runs', async () => {
    const lab = new Lab()
    const a = lab.turn('A', { ms: 30_000 })
    await waitFor('A to start', () => lab.has('start', 'A'))
    const b = lab.turn('B')
    await lab.ticketOf(b, 'B')
    process.kill(a.child.pid, 'SIGTERM') // the turn process the test started, by its PID
    const r = await a.done
    expect(r.code).toBe(143)
    expect(lab.has('end', 'A'), "A's job ended by the signal, not by itself").toBe(false)
    const jobPid = lab.lines().find((line) => line.word === 'start' && line.label === 'A').pid
    expect(identity(jobPid).is, "A's job is gone").toBe('gone')
    expect((await b.done).code).toBe(0)
    expect(lab.holds().map((h) => h.label)).toEqual(['A', 'B'])
    expect(lab.tickets()).toEqual([])
  }, LONG)

  it("SIGINT while the command runs: sent on to it, and the command's own exit code is the run's", async () => {
    const lab = new Lab()
    const a = lab.turn('A', { ms: 30_000, mode: 'int' })
    await waitFor('A to start', () => lab.has('start', 'A'))
    process.kill(a.child.pid, 'SIGINT')
    expect((await a.done).code).toBe(5)
    expect(lab.has('int', 'A')).toBe(true)
    expect(lab.tickets()).toEqual([])
  }, LONG)

  it('SIGTERM while waiting: the ticket is given up, nothing runs, and the run exits 143', async () => {
    const lab = new Lab()
    const a = lab.turn('A', { ms: HOLD })
    await waitFor('A to start', () => lab.has('start', 'A'))
    const b = lab.turn('B')
    await lab.ticketOf(b, 'B')
    process.kill(b.child.pid, 'SIGTERM') // the turn process the test started, by its PID
    const r = await b.done
    expect(r.code).toBe(143)
    expect(lab.ticketsOf(b.child.pid), "B's ticket is given up").toEqual([])
    expect(lab.tickets().every((file) => file.endsWith(`-${a.child.pid}`)), "only A's ticket can be left").toBe(true)
    expect((await a.done).code).toBe(0)
    expect(lab.has('start', 'B')).toBe(false)
    expect(lab.tickets()).toEqual([])
  }, LONG)
})

// ── DW-5: refused before anything runs ───────────────────────────────────────

describe('DW-5: bad names and a ticket folder that is a link are refused, and nothing runs', () => {
  it('bad names are refused (exit 2) and nothing is made or run', async () => {
    const lab = new Lab()
    for (const name of ['../x', '', 'a'.repeat(65), '.', '..', 'a/b', 'a b', 'é']) {
      const r = await lab.run(['run', name, '--gap', '0', '--', process.execPath, lab.job, lab.log, 'A', '0', '0'])
      expect(r.code, JSON.stringify(name)).toBe(2)
      expect((await lab.run(['status', name])).code).toBe(2)
    }
    expect(lab.lines()).toEqual([])
    expect(existsSync(join(lab.repo, '.git', 'saen-turns'))).toBe(false)
    expect((await lab.turn('A', { name: 'a'.repeat(64), gap: '0' }).done).code).toBe(0) // 64 is allowed
  }, LONG)

  it('a turn folder, or the folder of all turns, that is a link is refused (exit 1) and nothing runs', async () => {
    const lab = new Lab()
    const elsewhere = temp('kit-turn-elsewhere-')
    chmodSync(elsewhere, 0o700)
    mkdirSync(join(lab.repo, '.git', 'saen-turns'), { mode: 0o700 })
    symlinkSync(elsewhere, lab.folder())
    const r = await lab.turn('A', { gap: '0' }).done
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('is a symbolic link')
    expect((await lab.run(['status', 'db'])).code).toBe(1)
    rmSync(join(lab.repo, '.git', 'saen-turns'), { recursive: true })
    symlinkSync(elsewhere, join(lab.repo, '.git', 'saen-turns'))
    const r2 = await lab.turn('A', { gap: '0' }).done
    expect(r2.code).toBe(1)
    expect(r2.stderr).toContain('is a symbolic link')
    expect(lab.lines()).toEqual([])
    expect(readdirSync(elsewhere)).toEqual([])
  }, LONG)

  it('a ticket that is a link, or a folder others can use, is refused and nothing runs', async () => {
    const lab = new Lab()
    mkdirSync(lab.folder(), { recursive: true, mode: 0o700 })
    chmodSync(join(lab.repo, '.git', 'saen-turns'), 0o700)
    symlinkSync(join(lab.dir, 'elsewhere'), join(lab.folder(), `000000000001-${process.pid}`))
    const r = await lab.turn('A', { gap: '0' }).done
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('is a symbolic link')
    rmSync(lab.folder(), { recursive: true })
    mkdirSync(lab.folder(), { mode: 0o700 })
    chmodSync(lab.folder(), 0o755)
    const r2 = await lab.turn('A', { gap: '0' }).done
    expect(r2.code).toBe(1)
    expect(r2.stderr).toContain('can be used by group or others')
    expect(lab.lines()).toEqual([])
  }, LONG)

  it('the folders are made 0700 and the files 0600', async () => {
    const lab = new Lab()
    const a = lab.turn('A', { ms: 1500 })
    await waitFor('A to start', () => lab.has('start', 'A'))
    const mode = (path) => spawnSync('stat', [process.platform === 'darwin' ? '-f' : '-c', process.platform === 'darwin' ? '%Lp' : '%a', path], { encoding: 'utf8' }).stdout.trim()
    expect(mode(join(lab.repo, '.git', 'saen-turns'))).toBe('700')
    expect(mode(lab.folder())).toBe('700')
    expect(mode(join(lab.folder(), lab.tickets()[0]))).toBe('600')
    expect((await a.done).code).toBe(0)
    expect(mode(join(lab.folder(), 'released'))).toBe('600')
  }, LONG)
})

// ── the break-it list and status ─────────────────────────────────────────────

describe('break-it', () => {
  it('six runs asked at the same moment each get their own place and never overlap', async () => {
    const lab = new Lab()
    const labels = ['P1', 'P2', 'P3', 'P4', 'P5', 'P6']
    const runs = labels.map((label) => lab.turn(label, { gap: '0', ms: 150 }))
    const results = await Promise.all(runs.map((r) => r.done))
    expect(results.map((r) => r.code)).toEqual([0, 0, 0, 0, 0, 0])
    const holds = lab.holds().sort((x, y) => x.start - y.start)
    expect(holds.map((h) => h.label).sort()).toEqual(labels)
    expectInTurn(holds, 0)
    expect(lab.tickets()).toEqual([])
  }, LONG)

  it('a live process choosing a number (its doorway file) holds every run back; a dead one does not', async () => {
    const lab = new Lab()
    mkdirSync(lab.folder(), { recursive: true, mode: 0o700 })
    chmodSync(join(lab.repo, '.git', 'saen-turns'), 0o700)
    const dead = spawnSync(process.execPath, ['-e', '']).pid
    const me = identity(process.pid)
    writeFileSync(join(lab.folder(), `doorway-${dead}`), ticketText(dead, me.bootId, '1'), { mode: 0o600 })
    const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
    started.push(sleeper)
    await waitFor('the sleeper to be readable', () => identity(sleeper.pid).is === 'running')
    const live = identity(sleeper.pid)
    const doorway = join(lab.folder(), `doorway-${sleeper.pid}`)
    writeFileSync(doorway, ticketText(sleeper.pid, live.bootId, live.start), { mode: 0o600 })
    const a = lab.turn('A', { gap: '0' })
    await waitFor("A's ticket", () => lab.tickets().length === 1)
    await sleep(2000)
    expect(lab.has('start', 'A'), 'A waits while a live process chooses').toBe(false)
    expect(existsSync(join(lab.folder(), `doorway-${dead}`)), "the dead process's doorway file is removed").toBe(false)
    rmSync(doorway)
    const r = await a.done
    expect(r.code).toBe(0)
    expect(r.stderr).toContain('one is choosing a number')
    sleeper.kill('SIGTERM') // the sleeper the test started, by its PID
  }, LONG)

  it("a dead process's doorway file with the run's own PID is read again, and removed only when unchanged", async () => {
    const lab = new Lab()
    lab.makeFolder()
    const r = await lab.turn('T', { gap: '0', stub: 'doorway' }).done
    expect(r.code, r.stderr).toBe(0)
    expect(lab.has('end', 'T')).toBe(true)
    // the file changed after the first read: it was read again, and only the unchanged file was removed
    expect(lab.stubbed().slice(0, 2)).toEqual(['read first', 'read second'])
    expect(readdirSync(lab.folder()).filter((file) => file.startsWith('doorway-'))).toEqual([])
  }, LONG)

  it('one check reads the process table once, however many tickets are ahead (macOS: one /bin/ps a check)', async () => {
    const lab = new Lab()
    lab.makeFolder()
    const sleepers = [await startSleeper(), await startSleeper(), await startSleeper()]
    const planted = sleepers.map((one, i) => join(lab.folder(), `00000000000${i + 1}-${one.pid}`))
    // being written, as far as the script can tell: judged by the PID in the name, so live
    planted.forEach((file) => writeFileSync(file, 'x\n', { mode: 0o600 }))
    const t = lab.turn('T', { gap: '0', stub: 'mac' })
    await lab.ticketOf(t, 'T')
    await sleep(3000)
    expect(lab.has('start', 'T'), 'T waits behind the three live tickets').toBe(false)
    planted.forEach((file) => rmSync(file))
    const r = await t.done
    expect(r.code, r.stderr).toBe(0)
    const lines = lab.stubbed()
    const checks = Math.ceil(lines.filter((line) => line === 'list').length / 2) // two listings a check
    const ps = lines.filter((line) => line === 'ps').length
    expect(checks, 'T checked several times while it waited').toBeGreaterThanOrEqual(4)
    expect(ps, `${ps} /bin/ps runs for ${checks} checks`).toBeLessThanOrEqual(checks + 2) // + its own identity
    for (const one of sleepers) one.kill('SIGTERM') // the sleepers the test started, by their PID
  }, LONG)

  it('a command that names a shell with text is run as given, as a list of arguments', async () => {
    const lab = new Lab()
    const out = join(lab.dir, 'args.json')
    const texts = ['a; touch pwned', '$(touch pwned2)', '`touch pwned3`', '$HOME', "'quoted'"]
    const r = await lab.run(['run', 'db', '--gap', '0', '--', process.execPath, join(lab.dir, 'args.mjs'), out, ...texts])
    expect(r.code).toBe(0)
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual(texts)
    for (const file of ['pwned', 'pwned2', 'pwned3']) expect(existsSync(join(lab.repo, file))).toBe(false)
    expect(r.stderr).not.toContain('touch')
  }, LONG)

  it('the turn folder deleted while a holder runs: the holder finishes, and the next ticket is made fresh', async () => {
    const lab = new Lab()
    const a = lab.turn('A', { ms: 1500 })
    await waitFor('A to start', () => lab.has('start', 'A'))
    rmSync(lab.folder(), { recursive: true })
    expect((await a.done).code).toBe(0)
    expect(existsSync(join(lab.folder(), 'released'))).toBe(true)
    expect((await lab.turn('B').done).code).toBe(0)
    expectInTurn(lab.holds(), 1000)
  }, LONG)

  it('status names the holder and the queue in order, with how long each has waited', async () => {
    const lab = new Lab()
    const empty = await lab.run(['status', 'db'])
    expect(empty.code).toBe(0)
    expect(empty.stdout).toBe('turn: db\nholder: none\nwaiting: 0\n')
    expect(existsSync(join(lab.repo, '.git', 'saen-turns')), 'status makes nothing').toBe(false)
    const a = lab.turn('A', { ms: HOLD })
    await waitFor('A to start', () => lab.has('start', 'A'))
    const b = lab.turn('B')
    await lab.ticketOf(b, 'B')
    const c = lab.turn('C')
    await lab.ticketOf(c, 'C')
    const r = await lab.run(['status', 'db'])
    expect(r.code).toBe(0)
    expect(r.stdout).toMatch(new RegExp(`^turn: db\\nholder: pid ${a.child.pid}, holding for \\d+ s \\(waited \\d+ s\\)\\nwaiting: 2\\n  1\\. pid ${b.child.pid}, waited \\d+ s\\n  2\\. pid ${c.child.pid}, waited \\d+ s\\n$`))
    await Promise.all([a.done, b.done, c.done])
  }, LONG)

  it('outside a git repo it is refused and nothing runs', async () => {
    const lab = new Lab()
    const outside = temp('kit-turn-outside-')
    const child = spawn(process.execPath, [SCRIPT, 'run', 'db', '--gap', '0', '--', process.execPath, lab.job, lab.log, 'A', '0', '0'], {
      cwd: outside,
      env: ENV,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    started.push(child)
    let stderr = ''
    child.stderr.on('data', (chunk) => (stderr += chunk))
    const code = await new Promise((resolve) => child.on('close', resolve))
    expect(code).toBe(1)
    expect(stderr).toMatch(/^turn: refused: cannot read the repo's path/)
    expect(lab.lines()).toEqual([])
  }, LONG)
})

// ── story 102.4: the machine-wide hold ───────────────────────────────────────

describe('story 102.4, DW-6: the hold and release lines turn.mjs writes', () => {
  const holdLines = (state) => {
    const file = join(state, 'holds.jsonl')
    return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
  }

  it('a run that holds the turn writes a hold `turn <name>` for its own process, and its release when it gives the turn up', async () => {
    const lab = new Lab()
    const state = temp('kit-turn-state-')
    const marker = `marker-${Date.now()}`
    const a = lab.turn(marker, { name: 'db', gap: '0', ms: HOLD, env: { SAEN_STATE_DIR: state } })
    await waitFor('the hold line and the command', () => holdLines(state).length === 1 && lab.has('start', marker))
    const [hold] = holdLines(state)
    const me = identity(a.child.pid)
    expect(hold).toEqual({ hold: expect.stringMatching(/^[0-9a-f-]{36}$/), pid: a.child.pid, bootId: me.bootId, start: me.start, what: 'turn db', since: expect.any(Number) })
    const r = await a.done
    expect(r.code).toBe(0)
    expect(holdLines(state)).toEqual([hold, { released: hold.hold }])
    expect(readFileSync(join(state, 'holds.jsonl'), 'utf8')).not.toContain(marker) // never a command's argument
  }, LONG)

  it('a run that waits holds nothing; it writes its hold only once it holds the turn', async () => {
    const lab = new Lab()
    const state = temp('kit-turn-state-')
    const env = { SAEN_STATE_DIR: state }
    const a = lab.turn('A', { gap: '0', ms: HOLD, env })
    await waitFor('A holds', () => lab.has('start', 'A'))
    const b = lab.turn('B', { gap: '0', ms: 0, env })
    await lab.ticketOf(b, 'B')
    expect(holdLines(state).map((line) => line.pid ?? 'released')).toEqual([a.child.pid])
    await Promise.all([a.done, b.done])
    const lines = holdLines(state)
    expect(lines.filter((line) => line.hold).map((line) => line.pid)).toEqual([a.child.pid, b.child.pid])
    expect(lines.filter((line) => line.released)).toHaveLength(2)
  }, LONG)

  it('a state folder it cannot write: the turn still runs, and one line on stderr says so', async () => {
    const lab = new Lab()
    const state = temp('kit-turn-state-')
    chmodSync(state, 0o500)
    try {
      const r = await lab.turn('A', { gap: '0', ms: 0, code: 3, env: { SAEN_STATE_DIR: state } }).done
      expect(r.code).toBe(3)
      expect(lab.has('start', 'A') && lab.has('end', 'A')).toBe(true)
      expect(r.stderr.match(/^turn: the machine-wide hold could not be written: .+$/gm)).toHaveLength(1)
    } finally {
      chmodSync(state, 0o700)
    }
  }, LONG)
})
