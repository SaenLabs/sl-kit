/**
 * process-kit-run-ledger.test.mjs — story 99.2: the run ledger, `kit/core/.saen/run-ledger.mjs`.
 *
 * There are eight kinds of test, and they never mix:
 *
 * - `[fixture]` tests import the script and hand its functions a made-up system as an argument (`World`):
 *   invented processes, a clock that does not wait, and a `signal` that only writes down what would have been
 *   sent. Every reused PID, edited ledger line and other user's process is here. No real process is read,
 *   started or signalled, so these are the only tests a deliberately broken copy of the script may run.
 *   The script takes a system only as a function argument: no option, variable or setting can swap it.
 * - The `[blocked]` tests are about the script's own `signal` and `start`. One calls `signal` with node's
 *   `process.kill` replaced, so nothing is sent. The other only reads the script's text. Broken copies never run them.
 * - `[writers]` tests start only the small program WRITER, which adds to or reads its own test's state folder. It
 *   signals nothing, starts nothing and ends by itself, and no one signals it. Like `[fixture]` tests, they may
 *   run on a broken copy of the script, once its `signal` and `start` throw. Two of them start the small program
 *   DELETED instead, in the same way. It deletes only an empty folder that it has just made. It calls `repoPath`,
 *   which starts only git, and `main`, with a system whose `start` and `signal` only write down the call.
 * - `[umask]` tests start only the small program UMASK, in the same way. It sets the umask in its own process only. It
 *   also calls `main`, with a system whose `start` and `signal` only write down the call. So the one thing that
 *   runs there is `main`'s own `git rev-parse`. They may run on a broken copy like `[writers]` tests.
 * - `[start]` tests start only node, through `cli`, in the ways that can start or import the script. The only command
 *   is `finish`, on a state folder that does not exist yet, so there is no entry and nothing to signal. Like
 *   `[fixture]` tests, they may run on a broken copy of the script, once its `signal` and `start` throw.
 * - The `[timeout]` test lets node's time limit end a made-up git, which the script started itself. That is a real
 *   child, so it is not a fixture, and broken copies never run it (L9).
 * - `[helper]` tests check `Real` (below), the safety rules for real processes. Their stand-ins are real, but end by
 *   themselves, and their signals are only written down. The last one sends one real SIGTERM to one stand-in. Until
 *   all its refusal tests have passed in the same run, `Real` sends no real signal and runs no real command.
 *   Broken copies never run these.
 * - `[real]` tests run the script with node, or its functions with `Real`'s checked system, on processes the test
 *   itself started. That is always through `Real`: it checks every process again before each signal that goes
 *   through it, and checks the ledger before each `finish` that node runs.
 *   Broken copies never run these. To run only one of them, its pattern must also match every `[helper]` test:
 *   `T -t '\[helper\]|a part of its name'`. Without them it fails at `new Real()`, before anything is started.
 *
 * Every real child ends by itself after a minute, so a test that fails leaves nothing behind for long.
 *
 * Exit 1 is also how node ends when a script crashes, so each test that expects it also checks a message
 * that only that case prints, and `cli` fails any run that prints a stack trace.
 */
import { describe, it, expect, afterAll, afterEach, beforeAll, beforeEach, onTestFinished } from 'vitest'
import nodeFs, {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir, userInfo } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import nodeProcess from 'node:process'
import { pathToFileURL } from 'node:url'
import { REAL_STATE, tracesOf } from '../fixtures/kit/real-state.mjs'
import {
  createSourceFile,
  forEachChild,
  isArrowFunction,
  isBlock,
  isCallExpression,
  isIdentifier,
  isIfStatement,
  isImportDeclaration,
  isJSDoc,
  isObjectLiteralExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isThrowStatement,
  isTryStatement,
  isVariableStatement,
  ScriptTarget,
} from 'typescript'

const REPO = join(__dirname, '..', '..')
const SCRIPT = join(REPO, 'kit', 'core', '.saen', 'run-ledger.mjs')
const LEDGER = 'run-ledger.jsonl'
const USAGE = /^run-ledger: .+\nusage: node \.saen\/run-ledger\.mjs run --story S /


/** What the script asks of the system it runs on. A fixture is always a whole one: nothing real is left in it. */

// ── the rules for every test (suite "safety") ────────────────────────────────

/** Does each step in turn, even when one before it failed. vitest runs hooks at once, and can skip one after a failure. */
async function each(steps) {
  const errors = []
  for (const step of steps) {
    try {
      await step()
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length > 0) throw new Error(errors.map((error) => (error instanceof Error ? error.message : String(error))).join('\n'))
}
/** What is done after every test, and once at the end. Nothing else here cleans up what a test started. */
const afterOne = []
const atEnd = []
afterEach(() => each(afterOne), 60_000)
afterAll(() => each(atEnd), 60_000)

/**
 * Throws unless nothing in the state folder `dir` names a folder of this file: a ledger line, or a file under checks/
 * (tests/fixtures/kit/real-state.mjs). The real one (REAL_STATE, from the system's user record, as the script finds
 * it) is the user's own and can change while the tests run, so it is never compared whole. It is only ever read,
 * and the error names places only, never what is in them.
 */
function checkTraces(dir) {
  const found = tracesOf(dir, [...new Set([...scratch, ...madeFor.keys()])])
  if (found.length > 0) throw new Error(`the state folder holds what this file wrote: ${found.join(', ')}`)
}
atEnd.push(() => checkTraces(REAL_STATE))

/** Each folder made for a test, and that test: null for one made outside a test. */
const madeFor = new Map()
const thisTest = () => expect.getState().currentTestName ?? null

/** Where a path really leads, also when its end is missing. A link to nothing is an error. */
function leadsTo(path) {
  if (lstatSync(path, { throwIfNoEntry: false }) !== undefined || dirname(path) === path) return realpathSync(path)
  return join(leadsTo(dirname(path)), basename(path))
}
/** Throws unless `state` is in a folder that this test made in the temp folder, and is clear of the real one. */
function checkState(state, real = REAL_STATE) {
  const refuse = (why) => {
    throw new Error(`refused: SAEN_STATE_DIR ${why}`)
  }
  if (typeof state !== 'string' || state === '') return refuse('is missing')
  if (!isAbsolute(state)) return refuse('is not a full path')
  let paths
  let reals
  try {
    paths = [resolve(state), leadsTo(resolve(state))]
    reals = [resolve(real), leadsTo(resolve(real))]
  } catch {
    return refuse('cannot be followed')
  }
  const within = (path, dir) => path === dir || path.startsWith(dir === '/' ? dir : `${dir}/`)
  if (paths.some((path) => reals.some((one) => within(path, one) || within(one, path)))) return refuse('leads to the real one')
  const test = thisTest()
  const own = [...madeFor].some(([dir, name]) => name === test && dirname(dir) === realpathSync(tmpdir()) && paths.every((path) => path !== dir && within(path, dir)))
  if (test === null || !own) refuse("is not in this test's own temporary folder")
}

// ── real processes: the only code here that may signal one ───────────────────

const UID = process.getuid?.() ?? -1
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

/** How long a stand-in may run, with everything it starts. Nothing can make it longer. */
const LIFE_MS = 50_000
/** What a stand-in that `retitles` changes its title to. */
const TITLE = 'kit-test-title'
/** What a stand-in that `speaks` writes: its line to stdout, then its line to stderr. Both are fixed in STAND_IN. */
const SAID = 'kit-test: to stdout\nkit-test: to stderr\n'

/**
 * The only program the helper starts, saved in the test's own folder. It ends by itself: the first line sees to
 * that, whatever happens to its parent and whatever signal it ignores. `until` is the same for all it starts.
 * Its arguments are the test's token and its own name; what it does is in the file `<name>.json` beside it.
 * Once it handles SIGTERM it says so in `report-<pid>`. On SIGTERM, one with a `late` child starts it, and stays
 * until the helper has recorded that child. One that `retitles` changes its title, and so its command line, only
 * after the helper has recorded it. One that `listens` does so on 127.0.0.1 only, on a port that the system
 * chooses. It saves that port in `port-<pid>` before it reports. One that `speaks` writes one fixed line to stdout
 * and then one to stderr. Each write ends before the next begins, and both before it reports. It writes nothing else.
 */
const STAND_IN = `
setTimeout(() => process.exit(), ${LIFE_MS})
const { spawn } = require('node:child_process')
const { existsSync, readFileSync, renameSync, writeFileSync } = require('node:fs')
const { createServer } = require('node:net')
const { join } = require('node:path')
const [token, name] = process.argv.slice(2)
const { until, life, ignores, child, late, retitles, listens, speaks } = JSON.parse(readFileSync(join(__dirname, name + '.json'), 'utf8'))
setTimeout(() => process.exit(), Math.max(0, Math.min(life, until - Date.now())))
const start = (other) => spawn(process.execPath, [__filename, token, other], { env: {}, stdio: 'ignore' }).pid
let told = false
process.on('SIGTERM', () => {
  if (ignores || told) return
  told = true
  if (!late) process.exit()
  const known = join(__dirname, 'known-' + start(late))
  setInterval(() => existsSync(known) && process.exit(), 20)
})
if (child) start(child)
if (retitles) {
  const known = join(__dirname, 'known-' + process.pid)
  const wait = setInterval(() => {
    if (!existsSync(known)) return
    clearInterval(wait)
    process.title = '${TITLE}'
  }, 20)
}
const save = (what, more) => {
  const file = join(__dirname, what + '-' + process.pid)
  writeFileSync(file + '.new', JSON.stringify({ token, name, pid: process.pid, ...more }), { flag: 'wx', mode: 0o600 })
  renameSync(file + '.new', file)
}
if (speaks) {
  writeFileSync(1, 'kit-test: to stdout\\n')
  writeFileSync(2, 'kit-test: to stderr\\n')
}
if (!listens) save('report')
else {
  const server = createServer((socket) => socket.destroy())
  server.listen(0, '127.0.0.1', () => {
    save('port', { port: server.address().port })
    save('report')
  })
}
`
/** The name of the program that `runMissing` gives the real `run`. Nothing is ever made with this name, except by a refusal test. */
const MISSING = 'kit-test-missing'
/** What a refusal test of `runMissing` may replace: the path, once its folder is made, and how it looks at both. */
/** The only text that the helper gives a shell. The shell becomes the program that follows, at once. */
const EXEC = 'exec "$0" "$@"'

/** What a stand-in does. `life` is in ms, and is never longer than LIFE_MS. */

/** A process as the helper reads it, without the code under test. uid is -1 when its two users differ. */

/** /bin/ps, for the helper only: its output, '' when there is no such process, or null. */
function macLook(pid, ...columns) {
  const args = ['-ww', '-p', String(pid), ...columns.flatMap((column) => ['-o', `${column}=`])]
  const ran = spawnSync('/bin/ps', args, { env: { LC_ALL: 'C', TZ: 'UTC' }, encoding: 'utf8', timeout: 10_000 })
  if (ran.error || ran.stderr !== '') return null
  if (ran.status === 1 && ran.stdout === '') return ''
  return ran.status === 0 ? ran.stdout.trimEnd() : null
}

/** The helper's own reading of a process: 'ended' when it is gone or a zombie, null when it cannot be read. */
function look(pid) {
  let fields // the state, then the numbers: parent, group, real user, effective user
  let start
  if (process.platform === 'darwin') {
    const text = macLook(pid, 'state', 'ppid', 'pgid', 'ruid', 'uid', 'lstart')
    if (text === '') return 'ended'
    if (text === null) return null
    const words = text.trim().split(/\s+/)
    fields = words.slice(0, 5)
    start = words.slice(5).join(' ')
    if (words.length !== 10 && !fields[0].startsWith('Z')) return null
  } else {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'latin1')
      const after = stat.slice(stat.lastIndexOf(') ') + 2).split(' ')
      const users = readFileSync(`/proc/${pid}/status`, 'latin1').split('\n').find((line) => line.startsWith('Uid:')) ?? ''
      if (parseInt(stat, 10) !== pid) return null
      if (after[0] === 'Z' && after[17] !== '1') return null // its other threads may still run
      fields = [...after.slice(0, 3), ...users.split('\t').slice(1, 3)]
      start = after[19] ?? ''
    } catch (error) {
      return ['ENOENT', 'ESRCH'].includes((error).code ?? '') ? 'ended' : null
    }
  }
  if (/^[ZXx]/.test(fields[0] ?? '')) return 'ended'
  if (fields.length !== 5 || start === '' || !fields.slice(1).every((field) => /^\d+$/.test(field))) return null
  const [parent, group, real, effective] = fields.slice(1).map(Number)
  return { pid, parent, group, start, uid: real === effective ? real : -1 }
}

/** The helper's own reading of a command line, with one space between its parts, or null. */
function lookCommand(pid) {
  if (process.platform === 'darwin') return macLook(pid, 'command')
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').slice(0, -1).join(' ')
  } catch {
    return null
  }
}

/** The helper's own reading of the boot id, or null. */
function lookBoot() {
  try {
    if (process.platform !== 'darwin') return readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()
    const ran = spawnSync('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], { env: {}, encoding: 'utf8', timeout: 10_000 })
    return ran.status === 0 ? ran.stdout.trim() : null
  } catch {
    return null
  }
}

/** This process and its parents, or null when one cannot be read. */
function lookParents() {
  const found = []
  for (let pid = process.pid; pid !== 0; ) {
    const seen = look(pid)
    if (seen === null || seen === 'ended' || found.includes(pid)) return null
    found.push(pid)
    pid = seen.parent
  }
  return found
}


/** The refusal tests that have passed. Until all have, no helper may send a real signal or run the real command. */
const proven = new Set()
const TO_PROVE = 13

/**
 * Starts stand-ins, records them by its own readings, and signals only those. See the top of this file.
 *
 * Each check that fails sends nothing and is written down in `problems`, and after each test `closeAll` fails on
 * it: the script catches what `signal` throws, so an error alone would not be seen.
 *
 * Between the check of a ledger and the real `finish`'s own checks there is a short gap. It is safe, because that
 * command checks each identity again itself, and it only ever has this test's own ledger to act on.
 */
class Real {
  /** Only this class can reach it, and only `deliver` calls it: the rest of the file has `blockedKill`. */
  static #kill = nodeProcess.kill.bind(nodeProcess)
  static open = []
  static all = [] // every process that was ever recorded

  dir
  state
  problems = []
  #records = new Map()
  allowKill = false // a test that needs SIGKILL sets it
  patience = 10_000 // how long it waits for stand-ins to report, and then to end
  #token = randomUUID()
  #script
  #plans = new Map() // a name, and the names of all it starts before it is told to end
  #listening = new Set()
  #execs = new Set()
  #expected = new Set()
  #send
  #command
  #replaced
  #usedMissing = false

  /**
   * The refusal tests give `send` and `command`, as functions that only write down what they are called with. Only
   * with both may they replace something.
   */
  constructor(given) {
    const real = given?.send === undefined || given.command === undefined || given.command === cli
    if (given?.replaced !== undefined && real) throw new Error('only a helper with nothing real may have something replaced')
    if (!given && proven.size !== TO_PROVE) throw new Error('the refusal tests have not all passed, so nothing real is done')
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-run-ledger-real-')))
    madeFor.set(this.dir, thisTest())
    this.state = join(this.dir, 'state')
    this.#script = join(this.dir, 'stand-in.cjs')
    this.#send = given?.send ?? Real.#kill
    this.#command = given?.command ?? cli
    this.#replaced = given?.replaced ?? {}
    writeFileSync(this.#script, STAND_IN, { flag: 'wx', mode: 0o600 })
    Real.open.push(this)
  }

  /** The records. A helper that can send a real signal gives only a copy, so that no test can add to them. */
  get records() {
    if (this.#send !== Real.#kill) return this.#records
    return new Map([...this.#records].map(([pid, one]) => [pid, { ...one }]))
  }

  #refuse(what) {
    this.problems.push(what)
    throw new Error(what)
  }

  /** Throws unless `speaks` is exactly true or absent, and absent in the plan of all that a stand-in starts. */
  #checkSpeaks(plan, first = true) {
    if ('speaks' in plan && !(first && plan.speaks === true)) {
      this.#refuse('plan refused: speaks may only be true, and not for what a stand-in starts')
    }
    for (const other of [plan.child, plan.late]) if (other) this.#checkSpeaks(other, false)
  }

  /** The program and arguments of a new stand-in, which may be started once. */
  program(plan = {}) {
    this.#checkSpeaks(plan) // before anything is saved
    const until = Date.now() + LIFE_MS
    const save = (one) => {
      const name = `s${this.#plans.size + 1}`
      this.#plans.set(name, [])
      const child = one.child && save(one.child)
      const late = one.late && save(one.late)
      if (child) this.#plans.set(name, [child, ...(this.#plans.get(child) ?? [])])
      if (one.listens) this.#listening.add(name)
      const { life = LIFE_MS, ignores, retitles, listens, speaks } = one
      const text = JSON.stringify({ until, life, ignores: ignores === true, child, late, retitles, listens, speaks })
      writeFileSync(join(this.dir, `${name}.json`), text, { flag: 'wx', mode: 0o600 })
      return name
    }
    const name = save(plan)
    const args = [this.#script, this.#token, name]
    if (!plan.execs) return [process.execPath, args]
    this.#execs.add(name)
    return ['/bin/sh', ['-c', EXEC, process.execPath, ...args]]
  }

  /**
   * Throws unless it is a stand-in of this helper that was not started yet. Then it must report. One made with
   * `execs` must have exactly the shell's form around the rest, and no other may have it.
   */
  #expect(asked, given) {
    const shell = asked === '/bin/sh' && given.length === 6 && given[0] === '-c' && given[1] === EXEC
    const [program, args] = shell ? [given[2], given.slice(3)] : [asked, given]
    const [script, token, name] = args
    const ours = program === process.execPath && args.length === 3 && script === this.#script && token === this.#token
    const starts = this.#plans.get(name)
    if (this.#execs.has(name) !== shell) this.#refuse('start refused: not a new stand-in of this test')
    if (!ours || starts === undefined || this.#expected.has(name)) this.#refuse('start refused: not a new stand-in of this test')
    for (const one of [name, ...starts]) this.#expected.add(one)
    return name
  }

  /** The `start` of the checked system. It is not the script's, so a fault there cannot fool it. */
  start = (program, args, output = 'ignore', cwd = this.dir) => {
    const name = this.#expect(program, args)
    const child = spawn(program, args, { cwd, env: {}, detached: true, shell: false, stdio: ['ignore', output, output] })
    child.on('error', () => {})
    child.unref()
    const { pid } = child
    const seen = pid === undefined ? null : look(pid)
    if (pid === undefined || seen === null || seen === 'ended' || seen.parent !== process.pid || seen.group !== pid || seen.uid !== UID) {
      return this.#refuse(`a stand-in (${String(pid)}) could not be recorded: it was sent nothing, and ends by itself`)
    }
    this.#record(seen, name, false)
    return pid
  }

  #record(seen, name, reported) {
    this.#records.set(seen.pid, { ...seen, name, reported })
    Real.all.push(seen)
  }

  /** Whether a recorded process is still the same one, in the same group and with the same user. */
  #still(one) {
    const seen = look(one.pid)
    return seen !== null && seen !== 'ended' && seen.start === one.start && seen.group === one.group && seen.uid === one.uid
  }

  /**
   * Records a process that says it is a stand-in, once the helper's own readings agree: its command line is that
   * stand-in's, with this test's token, and its identity is the same before and after that was read. It must also
   * be in the group of a recorded process, or have one as its parent, that still runs. `runs` is for the program
   * that a real `run` started, whose parent has ended: instead it must lead its own group and be the PID that
   * `run` printed. Returns whether it is recorded.
   */
  #confirm(pid, name, runs = false) {
    const seen = look(pid)
    if (seen === null || seen === 'ended' || seen.uid !== UID) return false
    if (lookCommand(pid) !== [process.execPath, this.#script, this.#token, name].join(' ') || !this.#still(seen)) return false
    const known = this.#records.get(pid)
    if (known) return known.name === name && this.#still(known) && (known.reported = true)
    const related = [...this.#records.values()].some((one) => (one.group === seen.group || one.pid === seen.parent) && this.#still(one))
    if (runs ? seen.group !== pid : !related) return false
    this.#record(seen, name, true)
    return true
  }

  /** What has been reported: [pid, name]. A report that is not this test's is a problem. */
  #reports() {
    const files = readdirSync(this.dir).filter((file) => /^report-\d+$/.test(file))
    return files.flatMap((file) => {
      try {
        const { token, name, pid } = JSON.parse(readFileSync(join(this.dir, file), 'utf8'))
        if (token === this.#token && typeof name === 'string' && this.#plans.has(name) && file === `report-${String(pid)}`) return [[Number(pid), name]]
      } catch {
        // it is a problem, like any other bad report
      }
      const what = `${file} is not a report of this test: it was not used`
      if (!this.problems.includes(what)) this.problems.push(what)
      return []
    })
  }

  /** Records each reported process that can be confirmed, and tells its parent so. `ran` is what `run` printed. */
  adopt(ran) {
    for (const [pid, name] of this.#reports()) {
      if (this.#records.get(pid)?.reported) continue
      if (this.#confirm(pid, name, pid === ran)) writeFileSync(join(this.dir, `known-${pid}`), '', { mode: 0o600 })
    }
  }

  /** Waits until everything that was started has reported and is recorded. Returns the PIDs, by name. */
  async ready(ran) {
    const end = performance.now() + this.patience
    for (;;) {
      this.adopt(ran)
      const reported = [...this.#records.values()].filter((one) => one.reported)
      const missing = [...this.#expected].filter((name) => !reported.some((one) => one.name === name))
      if (missing.length === 0) return reported.map((one) => one.pid)
      if (performance.now() >= end) this.#refuse(`never recorded: ${missing.join(', ')}. It ends by itself`)
      await sleep(20)
    }
  }

  /** The port that a recorded stand-in says it listens on. It is only read and checked: nothing connects to it. */
  port(pid) {
    const one = this.#records.get(pid)
    if (one?.reported && this.#listening.has(one.name) && this.#still(one)) {
      try {
        const said = JSON.parse(readFileSync(join(this.dir, `port-${pid}`), 'utf8'))
        const { token, name, port } = said
        const own = token === this.#token && name === one.name && said.pid === pid
        // the system never chooses one of the first 1024
        if (own && typeof port === 'number' && Number.isInteger(port) && port >= 1024 && port <= 65_535) return port
      } catch {
        // it is refused, like any other bad file
      }
    }
    return this.#refuse(`port refused: ${pid} is not a stand-in with a valid port`)
  }

  /** Why this process may not get this signal, or null when it may. */
  #why(pid, name) {
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid < 2) return 'not a PID'
    if (name !== 'SIGTERM' && !(name === 'SIGKILL' && this.allowKill)) return 'the test did not ask for this signal'
    const parents = lookParents()
    if (parents === null || parents.includes(pid)) return 'the test itself, one of its parents, or they cannot be read'
    const one = this.#records.get(pid)
    if (one === undefined || one.pid !== pid) return 'this helper did not record it'
    if (this.#execs.has(one.name) && !one.reported) return 'its exec is not confirmed'
    const seen = look(pid)
    if (seen === null) return 'it cannot be read'
    if (seen === 'ended') return 'it has ended'
    if (seen.start !== one.start) return 'another start time'
    if (seen.group !== one.group) return 'another group'
    return seen.uid === one.uid && seen.uid === UID ? null : 'another user'
  }

  /** The only way to a signal, for the script and for the helper's own cleanup. Returns why it sent nothing. */
  #deliver(pid, name) {
    const why = this.#why(pid, name)
    if (why === null) this.#send(pid, name)
    return why
  }

  /** The `signal` of the checked system. A child that has just been started is recorded first. */
  signal = (pid, name) => {
    this.adopt()
    const why = this.#deliver(pid, name)
    if (why !== null) this.#refuse(`signal refused: ${String(name)} to ${typeof pid} ${String(pid)}: ${why}`)
  }

  /** The real system, except that it can start and signal only stand-ins and has this test's own folders. */
  system(cwd) {
    const { start, signal, state } = this
    const made = { ...api.SYSTEM, start, signal, stateDir: () => state, cwd: () => cwd, text: '' }
    made.out = made.err = (text) => void (made.text += text)
    return made
  }

  #checkFolders(cwd) {
    const own = this.state === join(this.dir, 'state') && this.state !== join(userInfo().homedir, '.saen-kit')
    if (!own || !scratch.includes(cwd)) this.#refuse("command refused: not this test's own state folder and repo")
  }

  /** A copy of these options, which may only be `run`'s own, each with a value. So none can end them, as `--` does. */
  #checkOptions(options, what) {
    const asked = [...options]
    const known = ['--story', '--kind', '--port', '--log']
    const ok = asked.every((one, i) =>
      i % 2 === 0 ? known.includes(one) : typeof one === 'string' && one !== '' && !one.startsWith('-'))
    if (!ok || asked.length % 2 !== 0) this.#refuse(`${what} refused: its options are not only those of run`)
    return asked
  }

  /** Runs the real `run` on a new stand-in, and records that. Its options are only those of `run`. */
  async run(cwd, options, plan) {
    this.#checkFolders(cwd)
    if (plan?.execs) this.#refuse('command refused: an exec is only for start') // nothing is recorded before it
    const asked = this.#checkOptions(options, 'command')
    const [program, args] = this.program(plan)
    this.#expect(program, args)
    const ran = this.#command(cwd, this.state, ['run', ...asked, '--', program, ...args])
    const pid = /^state folder: .+\n(\d+)\n$/.exec(ran.stdout)?.[1]
    return { ran, pids: await this.ready(Number(pid)) }
  }

  /**
   * Runs the real `run` on a program that can't start: a fixed name, without arguments, in a new folder that is made
   * only for this, once. The path is never the test's, and its options are only those of `run`. The last check comes
   * just before the command, and the same one again right after it, also when the command fails.
   */
  runMissing(cwd, options) {
    this.#checkFolders(cwd)
    const asked = this.#checkOptions(options, 'missing program')
    if (this.#usedMissing) this.#refuse('missing program refused: it was used before')
    this.#usedMissing = true
    const folder = realpathSync(mkdtempSync(join(this.dir, 'missing-')))
    const path = this.#replaced.path?.(folder) ?? join(folder, MISSING)
    const before = this.#whyNotMissing(folder, path)
    if (before !== null) this.#refuse(`missing program refused: ${before}`)
    try {
      return this.#command(cwd, this.state, ['run', ...asked, '--', path])
    } finally {
      const after = this.#whyNotMissing(folder, path)
      if (after !== null) this.#refuse(`missing program refused: after the command, ${after}`)
    }
  }

  /** Why `path` is not a missing program in its own empty folder, or null when it is. Only ENOENT means missing. */
  #whyNotMissing(folder, path) {
    const lstat = this.#replaced.lstat ?? ((one) => lstatSync(one))
    if (!isAbsolute(path)) return 'its path is not a full one'
    try {
      if (realpathSync(dirname(path)) !== folder || dirname(folder) !== this.dir) return 'it is not in its own folder'
    } catch {
      return 'it is not in its own folder'
    }
    if (path !== join(folder, MISSING)) return 'it does not have the fixed name'
    try {
      lstat(path)
      return 'it is there'
    } catch (error) {
      if ((error).code !== 'ENOENT') return 'it cannot be shown to be missing'
    }
    try {
      const stat = lstat(folder)
      const own = stat?.isDirectory() && stat.uid === UID && (stat.mode & 0o7777) === 0o700
      if (!own) return "its folder is not this user's alone"
      return readdirSync(folder).length === 0 ? null : 'its folder is not empty'
    } catch {
      return 'its folder cannot be read'
    }
  }

  /** Runs the real `finish`, only when every open entry of this test's ledger is one that may be acted on. */
  finish(cwd, story) {
    this.#checkFolders(cwd)
    const why = this.#checkLedger()
    if (why !== null) this.#refuse(`finish refused: ${why}`)
    return this.#command(cwd, this.state, ['finish', '--story', story])
  }

  /** Why the ledger may not be given to a real `finish`, or null. It is read here, not with the script's code. */
  #checkLedger() {
    const boot = lookBoot()
    const open = new Map()
    try {
      for (const line of readFileSync(join(this.state, LEDGER), 'utf8').trimEnd().split('\n')) {
        const value = JSON.parse(line)
        if (typeof value.closed === 'string' && open.delete(value.closed)) continue
        if (typeof value.id !== 'string' || value.closed !== undefined || open.has(value.id)) return 'a line is not an entry'
        open.set(value.id, value)
      }
    } catch {
      return 'the ledger cannot be read'
    }
    for (const { pid, group, bootId, start } of open.values()) {
      if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid < 2 || pid !== group) return 'an entry is not for a group leader'
      if (boot === null || bootId !== boot || typeof start !== 'string') return `${pid}: another boot id, or no start time`
      const seen = look(pid)
      if (seen === null) return `${pid} cannot be read`
      const one = this.#records.get(pid)
      if (one === undefined && seen !== 'ended') return `${pid} was not recorded by this helper`
      if (one !== undefined && start.replace(/ +/g, ' ') !== one.start) return `${pid} has another start time in the ledger`
      if (one !== undefined && seen !== 'ended' && !(this.#still(one) && one.group === pid && one.uid === UID)) return `${pid} is not what was recorded`
    }
    return null
  }

  /** What may still run: each is named, with the reason. */
  #left() {
    const recorded = [...this.#records.values()].flatMap((one) => {
      const seen = look(one.pid)
      if (seen === null) return [{ pid: one.pid, why: 'it cannot be read' }]
      return seen === 'ended' || seen.start !== one.start ? [] : [{ pid: one.pid, why: 'it still runs' }]
    })
    const others = this.#reports().filter(([pid]) => !this.#records.has(pid) && look(pid) !== 'ended')
    return [...recorded, ...others.map(([pid]) => ({ pid, why: 'it reported, but was not recorded' }))]
  }

  /**
   * Stops what is recorded, checks that nothing is left, and only then removes the folder. Returns the problems:
   * each refusal, and what is left. That was sent nothing that failed a check, and it ends by itself.
   */
  async close() {
    await this.ready().catch(() => {}) // a problem already
    const told = new Set()
    const begin = performance.now()
    for (;;) {
      this.adopt() // a child that was started during the stop
      const left = this.#left()
      if (left.length === 0) break
      const waited = performance.now() - begin
      if (waited >= this.patience) return [...this.problems, ...left.map(({ pid, why }) => `${pid} is left: ${why}`)]
      const name = this.allowKill && waited >= this.patience / 2 ? 'SIGKILL' : 'SIGTERM'
      for (const { pid } of left) {
        if (told.has(`${name} ${pid}`)) continue
        try {
          // what fails a check gets nothing: either it has ended by now, or it is named at the end
          if (this.#deliver(pid, name) === null) told.add(`${name} ${pid}`)
        } catch {
          // it has just ended
        }
      }
      await sleep(20)
    }
    rmSync(this.dir, { recursive: true })
    return this.problems
  }
}

/** After each test: nothing was refused, and nothing is left. */
async function closeAll() {
  const problems = []
  for (const real of Real.open.splice(0)) problems.push(...(await real.close().catch((error) => [String(error)])))
  expect(problems, 'the helper refused nothing, and nothing is left').toEqual([])
}
afterOne.push(() => closeAll()) // also when the test itself failed
atEnd.unshift(() => {
  const left = Real.all.filter(({ pid, start }) => {
    const seen = look(pid)
    return seen === null || (seen !== 'ended' && seen.start === start)
  })
  // so that this can also be checked from outside, by PID and start time
  console.info(`recorded stand-ins: ${Real.all.map(({ pid, start }) => `${pid}@${start}`).join(' ')}`)
  expect(left, 'no stand-in of this file still runs').toEqual([])
})

// No code in this test process but `Real` can signal anything, not even by mistake: a function called without its `World`
// would use the real system. A blocked call is also counted, because the script may catch the error.
const kills = []
const blockedKill = (...args) => {
  kills.push(args)
  throw new Error('process.kill is blocked in these tests')
}
nodeProcess.kill = blockedKill
const noKills = () => expect(kills.splice(0), 'no test reaches process.kill by mistake').toEqual([])
afterOne.push(noKills)
beforeEach(() => expect(process.kill, 'process.kill is blocked in every test').toBe(blockedKill))

let api
let killAtLoad
beforeAll(async () => {
  expect(process.kill).toBe(blockedKill)
  killAtLoad = process.kill
  api = (await import(/* @vite-ignore */ pathToFileURL(SCRIPT).href))
})

// ── folders and repos ────────────────────────────────────────────────────────

const scratch = []
atEnd.push(() => each(scratch.map((dir) => () => rmSync(dir, { recursive: true, force: true }))))
function temp(prefix = 'kit-run-ledger-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  madeFor.set(d, thisTest())
  return d
}

const HOME = temp('kit-run-ledger-home-')
const ENV = { PATH: process.env.PATH ?? '', HOME, XDG_CONFIG_HOME: HOME, TMPDIR: tmpdir() }

function git(dir, ...args) {
  const r = spawnSync(
    'git',
    ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: dir, encoding: 'utf8', env: { ...ENV, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } },
  )
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

/** A git repo with the given settings; by default the switch is on. */
function repo(settings = {}, dir = temp()) {
  git(dir, 'init', '-q', '-b', 'main')
  mkdirSync(join(dir, '.saen'))
  const text = typeof settings === 'string' ? settings : JSON.stringify({ optIn: { runLedger: true }, ...settings })
  writeFileSync(join(dir, '.saen', 'process.json'), text)
  return dir
}

/** Runs `act` while the only `git` on PATH is a made-up one: this node code. With null there is none. */
async function withGit(code, act) {
  const dir = temp()
  if (code !== null) {
    // cp writes it: a child forked by another test thread while this process had it open to write keeps that fd until its exec (ETXTBSY)
    const source = join(temp(), 'git')
    writeFileSync(source, `#!${process.execPath}\n${code}\n`, { flag: 'wx', mode: 0o600 })
    const copied = spawnSync('/bin/cp', [source, join(dir, 'git')], { encoding: 'utf8' })
    if (copied.status !== 0) throw new Error(`cp failed: ${copied.error ?? copied.stderr}`)
    chmodSync(join(dir, 'git'), 0o700)
  }
  const before = process.env.PATH
  process.env.PATH = dir
  try {
    return await act()
  } finally {
    if (before === undefined) delete process.env.PATH
    else process.env.PATH = before
  }
}

/** The place for a state folder that does not exist yet. Each test has its own. */
/** Runs `act` while the first `fstatSync` of this file gives a made-up size: nothing large is ever written. */
async function withSize(path, size, act) {
  const real = nodeFs.fstatSync
  const { ino } = lstatSync(path)
  let used = false
  const change = (to) => {
    Object.assign(nodeFs, { fstatSync: to })
    syncBuiltinESMExports() // the script's own import changes too
  }
  change((fd) => {
    const stat = real(fd)
    if (used || stat.ino !== ino) return stat
    used = true
    return Object.assign(stat, { size })
  })
  try {
    return await act()
  } finally {
    change(real)
    if (!used) throw new Error('nothing asked for the size of the file')
  }
}
const newState = () => join(temp(), 'state')
/**
 * A folder and everything below it, without following a link: each name with its type, mode, owner, number of names,
 * times, and where a link points or the hash of a file's bytes. Only reading changes the time it leaves out.
 */
function picture(dir) {
  return ['', ...readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()].map((name) => {
    const path = join(dir, name)
    const stat = lstatSync(path, { bigint: true })
    const bytes = stat.isFile() ? createHash('sha256').update(readFileSync(path)).digest('hex') : ''
    const what = stat.isSymbolicLink() ? readlinkSync(path) : bytes
    return [name, stat.mode.toString(8), stat.uid, stat.nlink, stat.size, stat.mtimeNs, stat.ctimeNs, what].join(' ')
  })
}
/** Makes a test's own folders removable again: a failed umask test can leave some that can't be read. */
function unlock(dir) {
  if (!scratch.some((own) => dir.startsWith(`${own}/`)) || !lstatSync(dir).isDirectory()) return
  chmodSync(dir, 0o700)
  for (const name of readdirSync(dir)) unlock(join(dir, name))
}
const modeOf = (path) => lstatSync(path).mode & 0o777


/**
 * `finish` prints one line about containers (story 104.5): the two labels a container must carry when docker answers,
 * or that docker is not available. It is tested in process-kit-story-db.test.mjs; here its shape is checked, and it
 * is taken out, so these tests read as before whether or not this computer has docker.
 */
const CONTAINERS_LINE = /^containers: (?:label saen\.repo=[A-Za-z0-9._-]+ and saen\.story=[A-Za-z0-9._-]+|docker not available(?: \([^)\n]*\))?)\n/m
const withoutContainers = (text) => text.replace(CONTAINERS_LINE, '') // only finish prints it
/** Runs the script with node, only after `checkState`, so the real state folder is never used. */
function cli(dir, state, args, env = {}, begin = spawnSync) {
  checkState(state)
  const r = begin(process.execPath, [SCRIPT, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...ENV, ...env, SAEN_STATE_DIR: state },
    timeout: 40_000,
  })
  expect(r.error, 'the process ended on its own').toBeUndefined()
  expect(r.stderr, 'the script loads, and no error is left uncaught').not.toMatch(/ERR_|SyntaxError|\n {4}at /)
  return { status: r.status, stdout: withoutContainers(r.stdout), stderr: r.stderr }
}

// ── the writers: many processes that use one state folder at once ────────────

/**
 * Saved in the test's own state folder, and the only program that `writers` starts. It ends within 15 seconds,
 * whatever happens. `state.uid` is first read inside a call of the script, before the call opens or makes a file.
 * `inside` uses that: the call goes on only when all the others it must meet are inside theirs. So they overlap,
 * however slow the system is. If they don't all come, it fails.
 */
const WRITER = `
import { existsSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appendLine, openState, saveOnce } from ${JSON.stringify(pathToFileURL(SCRIPT).href)}
setTimeout(() => process.exit(8), 15_000)
process.kill = () => { throw new Error('a writer signals nothing') }
const [what, group, me, count, rounds] = process.argv.slice(2)
const dir = dirname(fileURLToPath(import.meta.url))
const state = openState()
if (!state.overridden || state.path !== dir) throw new Error("not this test's state folder")
const end = Date.now() + 10_000
const marked = (name) => existsSync(join(dir, 'sync', name))
const mark = (name) => writeFileSync(join(dir, 'sync', name), '', { flag: 'wx', mode: 0o600 })
const wait = (names) => {
  while (!names.every(marked)) if (Date.now() > end) throw new Error('not all of them came: ' + names)
}
const inside = (act) => {
  let first = true
  return { ...state, get uid() { if (first) { first = false; act() } return state.uid } }
}
const meet = (round) => inside(() => {
  mark([group, round, me].join('-'))
  wait(Array.from({ length: Number(count) }, (_, i) => [group, round, i].join('-')))
})
const said = []
for (let round = 0; round < Number(rounds); round += 1) {
  const name = 'one-' + round
  const text = (me + ' ').repeat(what === 'save' ? 50_000 : 1_000_000) + 'end'
  if (what === 'save') said.push(saveOnce(meet(round), name, text))
  if (what === 'umask') {
    process.umask(parseInt(group, 8))
    const fresh = { ...state, path: join(dir, 'new') }
    appendLine(fresh, 'run-ledger.jsonl', {})
    said.push(saveOnce(fresh, 'checks/repo/record.json', 'x'))
  }
  if (what === 'append') {
    const long = (Number(me) + round) % 2 === 0
    appendLine(meet(round), 'run-ledger.jsonl', { group, me, round, text: 'x'.repeat(long ? 300_000 : 3) })
  }
  if (what === 'slow-save') {
    said.push(saveOnce(inside(() => { mark('saving-' + round); wait(['reading-' + round]) }), name, text))
    mark('saved-' + round)
  }
  if (what === 'read') {
    const seen = { nothing: 0, whole: 0, other: 0 }
    const whole = ('0 ').repeat(1_000_000) + 'end'
    const look = () => {
      const found = state.read(name)
      const is = found === null ? 'nothing' : found.toString() === whole ? 'whole' : 'other'
      seen[is === 'nothing' && seen.whole > 0 ? 'other' : is] += 1
    }
    wait(['saving-' + round])
    look() // the save has begun, and waits for this
    mark('reading-' + round)
    while (!marked('saved-' + round) && Date.now() < end) look()
    look()
    said.push(seen)
  }
}
console.log(JSON.stringify(said))
process.exit() // not after its time limit
`
/**
 * Like WRITER, but it sets its own umask. With a good umask, and then with the bad one, it calls the script on
 * folders below its own. It prints what each call gave. `start` and `signal` only write down that they were called.
 */
const UMASK = `
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appendLine, main, openState, saveOnce, SYSTEM } from ${JSON.stringify(pathToFileURL(SCRIPT).href)}
setTimeout(() => process.exit(8), 15_000)
process.kill = () => { throw new Error('nothing is signalled here') }
const [mask, repo, path, ...good] = process.argv.slice(2)
process.env.PATH = path // for git
const dir = dirname(fileURLToPath(import.meta.url))
const state = openState()
if (!state.overridden || state.path !== dir) throw new Error("not this test's state folder")
const at = (name) => openState({ ...SYSTEM, stateDir: () => join(dir, name) })
const attempt = (act) => { try { return act() } catch (error) { return error.message } }
const bad = () => void process.umask(parseInt(mask, 8))
/** The exit code, the calls of start and signal, and the errors. With late, the umask is bad once there is a ledger. */
const run = async (name, log, late = false) => {
  const calls = []
  let errors = ''
  const cwd = () => {
    if (late && existsSync(join(dir, name, 'run-ledger.jsonl'))) bad()
    return repo
  }
  const system = {
    ...SYSTEM, cwd, stateDir: () => join(dir, name), out: () => {}, err: (text) => void (errors += text),
    start: () => void calls.push('start'), signal: () => void calls.push('signal'),
  }
  const options = ['run', '--story', '99.2', '--kind', 'server', ...(log ? ['--log', join(dir, log)] : [])]
  return [await main([...options, '--', 'never-started'], system), calls, errors]
}
const said = { good: [], late: [], writes: [], runs: [], reads: [] }
for (const one of good) {
  process.umask(parseInt(one, 8))
  said.good.push(await run('good-' + one, 'good-' + one + '.log'))
}
for (const log of ['kept/new.log', 'kept/old.log']) {
  process.umask(0o022)
  said.late.push(await run('late-' + said.late.length, log, true))
}
bad()
for (const name of ['kept/missing', 'kept/safe']) {
  const one = at(name)
  said.writes.push(attempt(() => appendLine(one, 'run-ledger.jsonl', {})))
  for (const file of ['one', 'new', 'checks/repo/record.json', 'more/new']) said.writes.push(attempt(() => saveOnce(one, file, 'y')))
  for (const log of [null, 'kept/new.log', 'kept/old.log']) said.runs.push(await run(name, log))
  for (const file of ['run-ledger.jsonl', 'one', 'checks/repo/record.json', 'new']) said.reads.push(attempt(() => one.read(file)?.toString() ?? null))
}
console.log(JSON.stringify(said))
process.exit()
`

/**
 * Like WRITER, but it calls the script in a working folder that it has deleted. It makes that folder itself, in its
 * state folder. node remembers its working folder until chdir is called, so `cwd` shows that it can't be read there.
 */
const DELETED = `
import { existsSync, mkdirSync, rmdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { main, openState, repoPath, SYSTEM } from ${JSON.stringify(pathToFileURL(SCRIPT).href)}
setTimeout(() => process.exit(8), 15_000)
process.kill = () => { throw new Error('nothing is signalled here') }
const [repo, path, ...commands] = process.argv.slice(2)
process.env.PATH = path // for git
const dir = dirname(fileURLToPath(import.meta.url))
const state = openState()
if (!state.overridden || state.path !== dir) throw new Error("not this test's state folder")
const attempt = async (act) => { try { return await act() } catch (error) { return 'it threw: ' + error.message } }
process.chdir(repo)
const before = repoPath()
const gone = join(dir, 'gone')
mkdirSync(gone)
process.chdir(gone)
rmdirSync(gone)
const said = { before, cwd: await attempt(() => process.cwd()), repoPath: await attempt(() => repoPath()), main: [] }
for (const command of commands) {
  const calls = []
  let text = ''
  const write = (more) => void (text += more)
  const system = {
    ...SYSTEM, stateDir: () => join(dir, 'never'), out: write, err: write,
    start: () => void calls.push('start'), signal: () => void calls.push('signal'),
  }
  said.main.push([await attempt(() => main(JSON.parse(command), system)), calls, text, existsSync(join(dir, 'never'))])
}
console.log(JSON.stringify(said))
process.exit()
`
const allWriters = []
atEnd.unshift(() => {
  console.info(`writers: ${allWriters.map(({ pid, start }) => `${pid}@${start}`).join(' ')}`)
  const left = allWriters.filter(({ pid, start }) => {
    const seen = look(pid)
    return seen === null || (seen !== 'ended' && seen.start === start)
  })
  expect(left, 'no writer of this file still runs').toEqual([])
})

/** A new state folder with WRITER, UMASK or DELETED in it. Nothing else is started there. */
function writerState(program = WRITER) {
  const state = newState()
  mkdirSync(join(state, 'sync'), { recursive: true, mode: 0o700 })
  writeFileSync(join(state, 'writer.mjs'), program, { flag: 'wx', mode: 0o600 })
  return state
}

/** Runs writers at the same time and waits for each to end; gives what each printed. None is ever signalled. */
async function writers(state, runs, begin = spawn) {
  checkState(state)
  if (!scratch.includes(dirname(state))) throw new Error("a writer is only for its own test's state folder")
  const running = new Set()
  const ended = runs.map((args) => {
    const child = begin(process.execPath, [join(state, 'writer.mjs'), ...args], {
      cwd: state, env: { SAEN_STATE_DIR: state }, shell: false, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let text = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => void (text += String(data)))
    const { pid } = child
    const seen = pid === undefined ? null : look(pid)
    if (pid !== undefined) running.add(pid)
    if (seen !== null && seen !== 'ended') allWriters.push(seen)
    return new Promise((done) => {
      child.on('error', (error) => done([null, String(error)]))
      child.on('close', (code) => {
        if (pid !== undefined) running.delete(pid)
        done([code, text])
      })
    })
  })
  const all = await Promise.race([Promise.all(ended), sleep(20_000).then(() => null)])
  expect([...running], 'each writer (its PID) has ended in time; one that has not ends by itself').toEqual([])
  expect(all?.filter(([code]) => code !== 0), 'each writer ended well').toEqual([])
  return (all ?? []).map(([, text]) => JSON.parse(text))
}
const WRITERS = 20
const group = (what, name, rounds) =>
  Array.from({ length: WRITERS }, (_, i) => [what, name, String(i), String(WRITERS), String(rounds)])

// ── the made-up system ───────────────────────────────────────────────────────

const CALLER = 900
const PARENT = 800


const BOOT = '0f0e0d0c-1111-2222-3333-444455556666'
/** Start number n: ticks on Linux, a time on macOS. */
const startOf = (platform, n) =>
  platform === 'darwin' ? `Mon Nov 30 17:${String(Math.floor(n / 60) % 60).padStart(2, '0')}:${String(n % 60).padStart(2, '0')} 2026` : String(n)
const fsError = (code) => Object.assign(new Error(code), { code })
const hex = (port) => port.toString(16).toUpperCase().padStart(4, '0')

/**
 * A made-up system: its processes, written out as Linux's /proc files or as macOS's tools print them. It
 * stands in for every call the script can make, so nothing real is read, started or signalled. `signal`
 * writes down what would have been sent, then ends the made-up process unless it ignores the signal.
 */
class World {
  pid = CALLER
  uid = process.getuid?.() ?? -1 // the state folder is a real one, so its owner must be real too
  dir = '/'
  state = newState()
  clock = 0
  stdout = ''
  stderr = ''
  boot = BOOT
  signals = []
  started = []
  procs = new Map()
  /** Changes what one read gives: text, or an error to throw. undefined leaves it as it is. */
  patch = () => undefined
  onSignal = () => {}
  onSleep = () => {}
  onStart = () => {}

  constructor(platform) { this.platform = platform
    this.add({ pid: 1, parent: 0, uid: 0, name: 'init' })
    this.add({ pid: PARENT, parent: 1, name: 'shell' })
    this.add({ pid: CALLER, parent: PARENT, name: 'node' })
  }
  /** Adds a process. Its group is its own unless one is given. */
  add(p) {
    const start = startOf(this.platform, p.pid)
    const made = { parent: 1, group: p.pid, start, uid: this.uid, name: 'node', ignores: false, ended: false, threads: 1, ports: [], ...p }
    this.procs.set(p.pid, made)
    return made
  }
  get(pid) {
    const found = this.procs.get(pid)
    if (!found) throw new Error(`the fixture has no process ${pid}`)
    return found
  }
  /** The identity of one of these processes, as the script gives it. */
  id(pid) {
    const { start, group, uid } = this.get(pid)
    return { pid, bootId: this.boot ?? '', start, group, uid }
  }

  cwd = () => this.dir
  home = () => {
    throw new Error('the fixture has no home')
  }
  stateDir = () => {
    checkState(this.state)
    return this.state
  }
  now = () => this.clock
  sleep = async (ms) => {
    this.clock += ms
    if (this.clock > 120_000) throw new Error('the script has waited for more than two minutes')
    this.onSleep()
  }
  out = (text) => {
    this.stdout += text
  }
  err = (text) => {
    this.stderr += text
  }
  start = (program, args, output, cwd) => {
    this.started.push({ program, args, output, cwd })
    if (program === 'missing') return undefined
    this.add({ pid: 5000, parent: CALLER, name: program })
    this.onStart(5000)
    return 5000
  }
  signal = (pid, name) => {
    this.signals.push([pid, name])
    if (!this.procs.has(pid)) throw fsError('ESRCH')
    if (name === 'SIGKILL' || !this.get(pid).ignores) this.procs.delete(pid)
    this.onSignal(pid, name)
  }
  /** No container here is labelled with a story (story 104.5), and no repo here has a database hook. */
  docker = () => ({ status: 0, text: '' })
  hook = () => {
    throw new Error('the fixture runs no hook')
  }

  // Linux
  inode = (port) => 70000 + port
  readFile = (path) => {
    const patched = this.patch(path)
    if (patched instanceof Error) throw patched
    return Buffer.from(patched ?? this.linuxFile(path))
  }
  linuxFile(path) {
    if (path === '/proc/sys/kernel/random/boot_id' && this.boot !== null) return `${this.boot}\n`
    const [, pid, file] = /^\/proc\/(\d+)\/(.+)$/.exec(path) ?? []
    const p = this.procs.get(Number(pid))
    if (!p) throw fsError('ENOENT')
    if (file === 'stat') {
      const state = p.ended ? 'Z' : 'S'
      return `${p.pid} (${p.name}) ${state} ${p.parent} ${p.group} ${p.group} 0 -1 4194304 9 9 0 0 9 9 0 0 20 0 ${p.threads} 0 ${p.start} 999 99 1844\n`
    }
    if (file === 'status') return `Name:\t${p.name.replace(/\n/g, '\\n')}\nUmask:\t0002\nUid:\t${p.uid}\t${p.uid}\t${p.uid}\t${p.uid}\nGid:\t0\t0\t0\t0\n`
    if (file === 'net/tcp') {
      // every process's ports are listed, as on a real system, with one connection that is not a listener
      const all = [...this.procs.values()].flatMap((q) => q.ports ?? [])
      const row = (port, state, inode) =>
        `   0: 0100007F:${hex(port)} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1 0000 100 0 0 10 0`
      return ['  sl  local_address rem_address   st tx_queue rx_queue', ...all.map((port) => row(port, '0A', this.inode(port))), row(7777, '01', 99), ''].join('\n')
    }
    if (/^net\/(tcp6|udp|udp6)$/.test(file)) return '  sl  local_address rem_address   st tx_queue rx_queue\n'
    throw fsError('ENOENT')
  }
  fds(pid) {
    const { ports } = this.get(pid)
    if (ports === null) throw fsError('EACCES')
    return ['/dev/null', 'socket:[99]', ...ports.map((port) => `socket:[${this.inode(port)}]`)]
  }
  readDir = (path) => {
    const patched = this.patch(path)
    if (patched instanceof Error) throw patched
    if (path === '/proc') return ['self', 'cpuinfo', ...[...this.procs.keys()].map(String)]
    const pid = Number(/^\/proc\/(\d+)\/fd$/.exec(path)?.[1])
    if (!this.procs.has(pid)) throw fsError('ENOENT')
    return this.fds(pid).map((_, i) => String(i))
  }
  readLink = (path) => {
    const patched = this.patch(path)
    if (patched instanceof Error) throw patched
    if (path === '/proc/self') return patched ?? String(this.pid)
    const [, pid, fd] = /^\/proc\/(\d+)\/fd\/(\d+)$/.exec(path) ?? []
    if (!this.procs.has(Number(pid))) throw fsError('ENOENT')
    return this.fds(Number(pid))[Number(fd)]
  }

  // macOS. Each tool is a child of the caller, in the caller's group, and `ps` lists itself
  tool = (file, args) => {
    if (this.platform !== 'darwin') throw new Error('Linux facts come from /proc')
    const pid = 6000
    const patched = this.patch(`${file} ${args.join(' ')}`)
    if (patched instanceof Error) return null
    if (patched !== undefined) return { pid, text: patched }
    if (file === '/usr/sbin/sysctl') return this.boot === null ? null : { pid, text: `${this.boot}\n` }
    if (file === '/usr/sbin/lsof') {
      const of = this.procs.get(Number(args[args.indexOf('-p') + 1]))
      if (!of || of.ports === null) return null
      const listening = of.ports.map((port, i) => `f${i + 5}\ntIPv4\nPTCP\nn127.0.0.1:${port}\n`)
      return { pid, text: `p${of.pid}\nfcwd\ntDIR\nn/tmp\nf4\ntIPv4\nPTCP\nn192.0.2.1:7777->198.51.100.2:443\n${listening.join('')}` }
    }
    if (file !== '/bin/ps') throw new Error(`the script may not start ${file}`)
    if (args.includes('ucomm=')) {
      const of = this.procs.get(Number(args[args.indexOf('-p') + 1]))
      return of ? { pid, text: `${of.name}\n` } : null
    }
    const caller = this.procs.get(this.pid)
    const ps = { ...this.get(1), pid, parent: this.pid, group: caller?.group ?? 0, uid: this.uid }
    const rows = [...this.procs.values(), ps].map((p) => {
      const ids = [p.pid, p.parent, p.group, p.uid, p.uid].map((n) => String(n).padStart(5)).join(' ')
      return p.ended ? `${ids} Z+   -` : `${ids} Ss   ${p.start}    `
    })
    return { pid, text: `${rows.join('\n')}\n` }
  }
}

function world(change = {}, platform = 'linux') {
  return Object.assign(new World(platform), change)
}
const BOTH = [['linux'], ['darwin']]

// ── DW-1 ─────────────────────────────────────────────────────────────────────

const RUN = ['run', '--story', '99.2', '--kind', 'server']
const PROGRAM = ['--', 'true']

const until = async (done) => {
  for (const end = performance.now() + 10_000; !done(); await sleep(20)) if (performance.now() > end) throw new Error('it took too long')
}

const REAL_LIMIT = 45_000 // of a [real] test, in ms: less than its stand-ins may run
const NODE = basename(process.execPath)
/** The checked system, and each signal that went through its checks, with the time right after it was sent. */
function checked(real, dir) {
  const system = real.system(dir)
  const { signal } = system
  const sent = []
  system.signal = (pid, name) => {
    signal(pid, name)
    sent.push({ pid, name, at: performance.now() })
  }
  return { system, sent }
}
/** A process's name as the script prints it, read here. */
const lookName = (pid) =>
  process.platform === 'darwin' ? macLook(pid, 'ucomm') : readFileSync(`/proc/${pid}/comm`, 'utf8').trimEnd()
/** Makes the stand-in's own port the only standing one in this test's repo. The switch stays on. */
function makeStanding(dir, port) {
  const standingServices = [{ port, name: 'stand-in' }]
  writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify({ optIn: { runLedger: true }, standingServices }))
}
/** The PID that a real `run` printed. */
const printed = (ran) => Number(/\n(\d+)\n$/.exec(ran.stdout)?.[1])
const ledgerOf = (real) => readFileSync(join(real.state, LEDGER), 'utf8')
/** What a real `finish` gives when it ends well and has printed these lines. */
const finished = (real, ...printedLines) => ({
  status: 0,
  stdout: [`state folder: ${real.state}`, ...printedLines, '0 left running (state folder overridden)\n'].join('\n'),
  stderr: '',
})
/** The last line of a `finish` that exits 1, without its line break (L28): it never reads as a good end. */
const notDone = (left, overridden = true) =>
  `not done: see the errors above; left running: ${left}${overridden ? ' (state folder overridden)' : ''}`

// ── the helper's own tests ───────────────────────────────────────────────────

describe('safety', () => {
  const closed = []
  const recorder = (name, problem) =>
    Real.open.push({
      close: () => {
        closed.push(name)
        return problem ? Promise.reject(new Error(problem)) : Promise.resolve([])
      },
    })

  it.fails('[fixture] a test whose own body fails (this one always does) still has its helpers closed...', () => {
    recorder('failed')
    throw new Error('this body fails on purpose')
  })
  it('[fixture] ...before the next test, and one helper or step that fails never stops the others', async () => {
    expect(closed.splice(0)).toEqual(['failed'])
    recorder('first', 'it broke')
    recorder('second')
    await expect(closeAll()).rejects.toThrow('the helper refused nothing, and nothing is left')
    expect(closed.splice(0)).toEqual(['first', 'second'])

    const done = []
    const step = (name, fails = false) => async () => {
      done.push(name)
      if (fails) throw new Error(`${name} failed`)
    }
    await expect(each([step('a', true), step('b'), step('c', true), step('d')])).rejects.toThrow('a failed\nc failed')
    expect(done).toEqual(['a', 'b', 'c', 'd'])
  })

  it('[fixture] process.kill was blocked before the script was loaded, and a blocked call is counted', () => {
    expect([killAtLoad, process.kill]).toEqual([blockedKill, blockedKill])
    expect(() => blockedKill(2, 'SIGTERM')).toThrow('process.kill is blocked')
    expect(noKills).toThrow('no test reaches process.kill by mistake')
    expect(kills).toEqual([])
  })

  it('[fixture] a state folder fails the file only for what names a folder of this file, and nothing in it is shown', () => {
    const dir = join(temp(), '.saen-kit')
    checkTraces(dir) // missing
    mkdirSync(join(dir, 'checks', 'a'.repeat(64), 'run'), { recursive: true, mode: 0o700 })
    const secret = 'secret-name'
    writeFileSync(join(dir, LEDGER), `${JSON.stringify({ id: secret, repo: '/elsewhere/.git' })}\n`, { mode: 0o600 })
    writeFileSync(join(dir, 'checks', 'a'.repeat(64), 'run', 'record'), `${JSON.stringify({ top: '/elsewhere' })}\n`)
    checkTraces(dir) // another repo's, as a user's real folder holds
    const was = picture(dir)
    appendFileSync(join(dir, LEDGER), `${JSON.stringify({ closed: secret })}\n`)
    rmSync(join(dir, 'checks', 'a'.repeat(64)), { recursive: true })
    checkTraces(dir) // changed by another check while the tests run
    expect(picture(dir), 'control: it changed').not.toEqual(was)
    appendFileSync(join(dir, LEDGER), `${JSON.stringify({ id: secret, repo: join(temp(), 'repo', '.git') })}\n`)
    const before = picture(dir)
    expect(() => checkTraces(dir)).toThrow(/^the state folder holds what this file wrote: run-ledger\.jsonl line 3$/)
    expect(picture(dir), 'reading it changes nothing').toEqual(before)
  })

  let lastTest = '' // a folder that another test made
  it('[fixture] a state folder is refused before anything starts, unless it is clear of the real one', async () => {
    lastTest = temp()
    const real = join(temp(), '.saen-kit')
    const below = join(real, 'state')
    mkdirSync(below, { recursive: true })
    const links = temp()
    for (const [name, to] of [['real', real], ['below', below], ['above', dirname(real)], ['nothing', '/nowhere/at/all']]) symlinkSync(to, join(links, name))
    const leads = 'leads to the real one'
    const bad = [
      [undefined, 'is missing'],
      ['', 'is missing'],
      ['state', 'is not a full path'],
      ...[real, `${real}/`, below, dirname(real), '/', join(links, 'real'), join(links, 'real', 'new'), join(links, 'below')]
        .map((state) => [state, leads]),
      [join(links, 'above'), leads],
      [join(links, 'nothing'), 'cannot be followed'],
    ]
    for (const [state, why] of bad) expect(() => checkState(state, real), String(state)).toThrow(`refused: SAEN_STATE_DIR ${why}`)
    checkState(newState(), real)

    // the helpers ask before they start anything: here the real folder is the real one, and is only named
    const begun = []
    const begin = ((...args) => {
      begun.push(args)
      throw new Error('something was started')
    })
    const refused = [
      [undefined, 'is missing'],
      ['', 'is missing'],
      ['state', 'is not a full path'],
      ...[REAL_STATE, join(REAL_STATE, 'x'), userInfo().homedir, '/'].map((state) => [state, leads]),
      [tmpdir(), "is not in this test's own temporary folder"],
    ]
    for (const [state, why] of refused) {
      const said = `refused: SAEN_STATE_DIR ${why}`
      expect(() => cli('/', state, [], {}, begin), String(state)).toThrow(said)
      await expect(writers(state, [['x']], begin), String(state)).rejects.toThrow(said)
      expect(() => world({ state: state }).stateDir(), String(state)).toThrow(said)
    }
    expect(begun, 'nothing was started').toEqual([])
    expect(() => cli('/', newState(), [], {}, begin), 'a good one is').toThrow('something was started')
    expect(begun).toHaveLength(1)
  })
  it('[fixture] a folder that another test made, or that no test made, is refused', () => {
    const own = "refused: SAEN_STATE_DIR is not in this test's own temporary folder"
    expect(lastTest).not.toBe('')
    for (const dir of [lastTest, HOME]) expect(() => checkState(join(dir, 'state')), dir).toThrow(own)
    expect(() => checkState(temp()), 'the folder itself').toThrow(own)
    expect(dirname(dirname(newState()))).toBe(realpathSync(tmpdir()))
  })

  /** 'allowed', or why `checkState` refuses it. */
  const answer = (state) => {
    try {
      checkState(state)
      return 'allowed'
    } catch (error) {
      return (error).message
    }
  }
  const notOwn = "refused: SAEN_STATE_DIR is not in this test's own temporary folder"
  const whileLoading = answer(join(HOME, 'state')) // no test runs yet, as when HOME was made
  it('[fixture] while no test runs, a folder that was made outside a test is refused too', () => {
    expect(madeFor.get(HOME), 'it was made outside a test').toBeNull()
    expect(whileLoading).toBe(notOwn)
  })

  /** The answer for `state` while these are the only folders that count as made for this test. All are made up. */
  const answerWith = (dirs, state) => {
    const before = [...madeFor]
    const set = (all) => (madeFor.clear(), all.forEach(([dir, name]) => madeFor.set(dir, name)))
    set(dirs.map((dir) => [dir, thisTest()]))
    try {
      return answer(state)
    } finally {
      set(before)
    }
  }
  // each gives the test's folder, another real folder that isn't the test's, and the state folder
  it.each([
    ['a link that leads outside', notOwn, (own, other) => (symlinkSync(other, join(own, 'link')), join(own, 'link'))],
    ['a missing folder below a link that leads outside', notOwn, (own, other) => (symlinkSync(other, join(own, 'link')), join(own, 'link', 'new'))],
    ['a link outside that leads into it', notOwn, (own, other) => (mkdirSync(join(own, 'in')), symlinkSync(join(own, 'in'), join(other, 'link')), join(other, 'link'))],
    ['a link in it that leads to the folder itself', notOwn, (own) => (symlinkSync(own, join(own, 'link')), join(own, 'link'))],
    ['a real folder outside', notOwn, (_own, other) => (mkdirSync(join(other, 'state')), join(other, 'state'))],
    ['a folder whose name only starts the same way', notOwn, (own) => join(temp(`${basename(own)}-`), 'state')],
    ['a link in it to another folder in it', 'allowed', (own) => (mkdirSync(join(own, 'in')), symlinkSync(join(own, 'in'), join(own, 'link')), join(own, 'link'))],
    ['a folder deeper in it', 'allowed', (own) => join(own, 'a', 'b')],
  ])("[fixture] the test's own folder, clear of the real one: %s", (_what, expected, make) => {
    const own = temp()
    expect(answerWith([own], make(own, temp()))).toBe(expected)
  })
  it.each([
    ['a nested folder', (outer) => join(outer, 'nested')],
    ["one in a folder with the temp folder's name", (outer) => join(outer, basename(realpathSync(tmpdir())), 'made')],
    ["one in a folder whose name only starts with the temp folder's", (outer) => join(outer, `${basename(realpathSync(tmpdir()))}-other`, 'made')],
  ])('[fixture] a folder that counts as made for this test, but is not directly in the temp folder, is refused: %s', (_what, make) => {
    const dir = make(temp())
    mkdirSync(dir, { recursive: true })
    expect(answerWith([dir], join(dir, 'state'))).toBe(notOwn)
  })

  it('[fixture] writers asks checkState first, also for a folder that another test made', async () => {
    expect(scratch, "its own check alone would allow the other test's folder").toContain(lastTest)
    const begun = []
    const begin = ((...args) => {
      begun.push(args)
      throw new Error('something was started')
    })
    const said = await writers(join(lastTest, 'state'), [['x']], begin).catch((error) => error.message)
    expect({ begun: begun.length, said }).toEqual({ begun: 0, said: notOwn })
  })
})

describe('the Real helper', () => {
  const LIVES = 5_000 // these stand-ins get no real signal, so each test waits until they end by themselves
  const LIMIT = 40_000

  /** A helper that can send no signal and run no command: both are only written down. `during` is told of a command. */
  function recording(replaced, during = (_program) => {}) {
    const sent = []
    const commands = []
    const command = (...args) => {
      commands.push(args)
      during(args[2][args[2].length - 1])
      return { status: 0, stdout: '', stderr: '' }
    }
    const real = new Real({ send: (...args) => sent.push(args), command, replaced })
    return { real, sent, commands }
  }
  /** Calls it as the script does: the error is caught. */
  function quietly(act) {
    let threw = false
    try {
      act()
    } catch {
      threw = true
    }
    expect(threw).toBe(true)
  }
  /** Although every error was caught, what runs after each test fails. Only then is the refusal proved. */
  async function fails(what, real, problems) {
    expect(real.problems).toEqual(problems)
    await expect(closeAll()).rejects.toThrow('the helper refused nothing, and nothing is left')
    proven.add(what)
  }
  const get = (real, pid) => {
    const one = real.records.get(pid)
    if (!one) throw new Error('not recorded')
    return one
  }

  it('[helper] nothing real is done before the refusal tests have passed; a bad PID is refused, even when recorded', async () => {
    expect(() => new Real()).toThrow('the refusal tests have not all passed')
    const { real, sent } = recording()
    const bad = [0, 1, -1, -process.pid, 2.5, String(process.pid), NaN, undefined]
    for (const pid of bad) {
      real.records.set(pid, { ...(look(process.pid)), pid, name: 's1', reported: true })
      quietly(() => real.signal(pid, 'SIGTERM'))
    }
    real.records.clear()
    expect(sent).toEqual([])
    await fails('bad PIDs', real, bad.map((pid) => `signal refused: SIGTERM to ${typeof pid} ${String(pid)}: not a PID`))
  })

  it('[helper] the test runner and each of its parents are refused, even when recorded', async () => {
    const { real, sent } = recording()
    const parents = (lookParents() ?? []).filter((pid) => pid > 1)
    expect(parents.slice(0, 2)).toEqual([process.pid, process.ppid])
    for (const pid of parents) {
      real.records.set(pid, { ...(look(pid)), name: 's1', reported: true })
      quietly(() => real.signal(pid, 'SIGTERM'))
    }
    real.records.clear()
    expect(sent).toEqual([])
    const why = 'the test itself, one of its parents, or they cannot be read'
    await fails('parents', real, parents.map((pid) => `signal refused: SIGTERM to number ${pid}: ${why}`))
  })

  it('[helper] what it did not record itself is refused, and so is what has ended', async () => {
    const { real, sent } = recording()
    const other = recording()
    const pid = other.real.start(...other.real.program({ life: LIVES }))
    await other.real.ready()
    quietly(() => real.signal(pid, 'SIGTERM'))
    const gone = 2 ** 30
    real.records.set(gone, { ...get(other.real, pid), pid: gone })
    quietly(() => real.signal(gone, 'SIGTERM'))
    expect([...sent, ...other.sent]).toEqual([])
    await fails('not recorded', real, [
      `signal refused: SIGTERM to number ${pid}: this helper did not record it`,
      `signal refused: SIGTERM to number ${gone}: it has ended`,
    ])
  }, LIMIT)

  it('[helper] another start time, group or user, and a signal the test did not ask for, are refused', async () => {
    const { real, sent } = recording()
    const pid = real.start(...real.program({ life: LIVES }))
    await real.ready()
    const good = { ...get(real, pid) }
    expect(good).toMatchObject({ pid, group: pid, parent: process.pid, uid: UID })
    for (const change of [{ start: `${good.start}0` }, { group: pid + 1 }, { uid: UID + 1 }]) {
      real.records.set(pid, { ...good, ...change })
      quietly(() => real.signal(pid, 'SIGTERM'))
    }
    real.records.set(pid, good)
    const others = ['SIGKILL', 'SIGHUP', 'SIGSTOP', 'sigterm', 9, 0, undefined]
    for (const name of others) quietly(() => real.signal(pid, name))
    expect(sent).toEqual([])

    real.signal(pid, 'SIGTERM')
    real.allowKill = true
    real.signal(pid, 'SIGKILL')
    expect(sent, 'the others are refused for the reason given, and for no other').toEqual([[pid, 'SIGTERM'], [pid, 'SIGKILL']])
    await fails('identity and signal', real, [
      ...['another start time', 'another group', 'another user'].map((why) => `signal refused: SIGTERM to number ${pid}: ${why}`),
      ...others.map((name) => `signal refused: ${String(name)} to number ${pid}: the test did not ask for this signal`),
    ])
  }, LIMIT)

  it('[helper] start takes only a new stand-in of this test, once', async () => {
    const { real } = recording()
    const other = recording()
    const [node, args] = real.program({ life: LIVES })
    const [script, token, name] = args
    const [, others] = other.real.program()
    const bad = [
      ['true', []],
      ['/bin/sh', args],
      [node, others],
      [node, [others[0], token, name]],
      [node, [script, others[1], name]],
      [node, [script, token, 's2']],
      [node, [...args, 'more']],
    ]
    for (const [program, given] of bad) quietly(() => real.start(program, given))
    expect(real.records.size).toBe(0)
    real.start(node, args)
    quietly(() => real.start(node, args))
    expect(real.records.size).toBe(1)
    await fails('start', real, Array.from({ length: bad.length + 1 }, () => 'start refused: not a new stand-in of this test'))
  }, LIMIT)

  it('[helper] a process is recorded only when it says so itself, and is related to one that is recorded', async () => {
    const { real, sent } = recording()
    const [node, args] = real.program({ life: LIVES, child: { life: LIVES } })
    const leader = real.start(node, args)
    const child = (await real.ready()).find((pid) => pid !== leader) ?? 0
    expect(get(real, child)).toMatchObject({ group: leader, parent: leader, uid: UID, name: 's2' })

    // it says so, but neither its group nor its parent is recorded
    real.records.clear()
    real.adopt()
    real.adopt(child) // and it leads no group, so `run` did not start it
    expect([...real.records.keys()]).toEqual([])
    // the parent is recorded, but is another process by now
    real.records.set(leader, { ...(look(leader)), start: '1', name: 's1', reported: true })
    real.adopt()
    expect([...real.records.keys()]).toEqual([leader])
    real.records.clear()
    // what `run` printed leads its own group, and then its child is related to it
    real.adopt(leader)
    expect([...real.records.keys()].sort()).toEqual([leader, child].sort())

    // good reports, but the command line is another: nothing is recorded
    const { pid } = process
    writeFileSync(join(real.dir, `report-${pid}`), JSON.stringify({ token: args[1], name: 's1', pid }))
    real.adopt()
    real.adopt(pid)
    expect(real.records.has(pid)).toBe(false)
    rmSync(join(real.dir, `report-${pid}`))
    // a report without this test's token
    writeFileSync(join(real.dir, 'report-2'), JSON.stringify({ token: 'another', name: 's1', pid: 2 }))
    real.adopt()
    expect(real.records.has(2)).toBe(false)
    expect(sent).toEqual([])
    await fails('reports', real, ['report-2 is not a report of this test: it was not used'])
  }, LIMIT)

  it('[helper] a real command is refused for another state folder or repo, and finish for a ledger that does not match', async () => {
    const { real, commands } = recording()
    const dir = repo()
    const own = real.state
    const pid = real.start(...real.program({ life: LIVES }))
    await real.ready()
    const where = "command refused: not this test's own state folder and repo"
    const wrong = [join(userInfo().homedir, '.saen-kit'), newState()]
    for (const state of wrong) {
      real.state = state
      quietly(() => real.finish(dir, '99.2'))
      await expect(real.run(dir, RUN.slice(1))).rejects.toThrow(where)
    }
    real.state = own
    quietly(() => real.finish(REPO, '99.2'))
    await expect(real.run(REPO, RUN.slice(1))).rejects.toThrow(where)

    const good = { ...get(real, pid) }
    const entry = { id: 'e1', pid, group: pid, bootId: lookBoot(), start: good.start }
    mkdirSync(own, { mode: 0o700 })
    const finish = (...lines) => {
      writeFileSync(join(own, LEDGER), lines.map((line) => `${typeof line === 'string' ? line : JSON.stringify(line)}\n`).join(''))
      return real.finish(dir, '99.2')
    }
    quietly(() => real.finish(dir, '99.2')) // there is no ledger yet
    const bad = [
      ['{"id":', 'the ledger cannot be read'],
      [{ closed: 'e9' }, 'a line is not an entry'],
      [{ ...entry, pid: 1, group: 1 }, 'an entry is not for a group leader'],
      [{ ...entry, pid: -pid, group: -pid }, 'an entry is not for a group leader'],
      [{ ...entry, pid: String(pid), group: String(pid) }, 'an entry is not for a group leader'],
      [{ ...entry, group: pid + 1 }, 'an entry is not for a group leader'],
      [{ ...entry, pid: process.pid, group: process.pid }, `${process.pid} was not recorded by this helper`],
      [{ ...entry, bootId: BOOT }, `${pid}: another boot id, or no start time`],
      [{ ...entry, start: Number(good.start) }, `${pid}: another boot id, or no start time`],
      [{ ...entry, start: `${good.start}0` }, `${pid} has another start time in the ledger`],
    ]
    for (const [line] of bad) quietly(() => finish({ ...entry, id: 'e0' }, line))
    for (const change of [{ group: pid + 1 }, { uid: UID + 1 }]) {
      real.records.set(pid, { ...good, ...change })
      quietly(() => finish(entry))
    }
    real.records.set(pid, good)
    expect(commands).toEqual([])

    // a matching entry, a closed one that is not checked, and one whose process is gone
    finish({ ...entry, id: 'e0', pid: 1, group: 1 }, { closed: 'e0' }, entry, { ...entry, id: 'e2', pid: 2 ** 30, group: 2 ** 30 })
    expect(commands).toEqual([[dir, own, ['finish', '--story', '99.2']]])
    await fails('commands', real, [
      ...Array.from({ length: 2 * wrong.length + 2 }, () => where),
      'finish refused: the ledger cannot be read',
      ...bad.map(([, why]) => `finish refused: ${why}`),
      ...[0, 1].map(() => `finish refused: ${pid} is not what was recorded`),
    ])
  }, LIMIT)

  it('[helper] what is left is named, and its folder stays until it has ended', async () => {
    const { real, sent } = recording()
    const pid = real.start(...real.program({ life: LIVES }))
    await real.ready()
    real.patience = 200
    const good = { ...get(real, pid) }
    real.records.set(pid, { ...good, group: pid + 1 }) // it fails a check, so cleanup does not signal it
    expect(await real.close()).toEqual([`${pid} is left: it still runs`])
    real.records.delete(pid)
    expect(await real.close()).toEqual(['never recorded: s1. It ends by itself', `${pid} is left: it reported, but was not recorded`])
    expect([sent, existsSync(real.dir)]).toEqual([[], true])
    await until(() => look(pid) === 'ended')
    expect(existsSync(real.dir)).toBe(true)
    await fails('left', real, ['never recorded: s1. It ends by itself'])
    expect(existsSync(real.dir)).toBe(false)
  }, LIMIT)

  it('[helper] a stand-in changes its title only once it is recorded, and after that it cannot be recorded', async () => {
    const { real, sent } = recording()
    const [node, args] = real.program({ life: LIVES, retitles: true })
    const own = [node, ...args].join(' ')
    const pid = real.start(node, args)
    await until(() => existsSync(join(real.dir, `report-${pid}`)))
    await sleep(300)
    expect(lookCommand(pid), 'it has reported, but is not confirmed yet').toBe(own)
    const before = look(pid)
    real.adopt()
    const good = { ...get(real, pid) }
    expect(good).toMatchObject({ ...before, reported: true })
    await until(() => lookCommand(pid)?.startsWith(TITLE) === true)
    expect(look(pid)).toEqual(before)

    // by now its command line says nothing, so it is neither recorded nor confirmed
    real.records.clear()
    real.adopt()
    real.adopt(pid)
    expect([...real.records.keys()]).toEqual([])
    real.records.set(pid, { ...good, reported: false })
    real.adopt()
    expect(get(real, pid).reported).toBe(false)

    for (const change of [{ start: `${good.start}0` }, { group: pid + 1 }, { uid: UID + 1 }]) {
      real.records.set(pid, { ...good, ...change })
      quietly(() => real.signal(pid, 'SIGTERM'))
    }
    real.records.set(pid, good)
    expect(sent).toEqual([])
    real.signal(pid, 'SIGTERM')
    expect(sent).toEqual([[pid, 'SIGTERM']])
    const whys = ['another start time', 'another group', 'another user']
    await fails('title', real, whys.map((why) => `signal refused: SIGTERM to number ${pid}: ${why}`))
  }, LIMIT)

  it('[helper] a port is taken only from a recorded stand-in that listens, and only when it is a valid one', async () => {
    const { real, sent } = recording()
    const [node, args] = real.program({ life: LIVES, listens: true })
    const pid = real.start(node, args)
    const plain = real.start(...real.program({ life: LIVES }))
    await real.ready()
    const port = real.port(pid)
    expect(api.listeners(pid)).toEqual({ is: 'read', ports: [port] })
    if (process.platform === 'linux') {
      const hex = port.toString(16).toUpperCase().padStart(4, '0')
      const rows = ['tcp', 'tcp6'].flatMap((file) => readFileSync(`/proc/${pid}/net/${file}`, 'latin1').split('\n'))
      const local = rows.map((row) => row.trim().split(/\s+/)).filter((row) => row[3] === '0A' && row[1].endsWith(`:${hex}`))
      expect(local.map((row) => row[1]), 'only on 127.0.0.1').toEqual([`0100007F:${hex}`])
    }

    const good = { ...get(real, pid) }
    const refused = []
    const refuse = (one) => {
      quietly(() => real.port(one))
      refused.push(one)
    }
    for (const one of [plain, process.pid, 2 ** 30]) refuse(one)
    for (const change of [{ start: `${good.start}0` }, { reported: false }, { name: 's2' }]) {
      real.records.set(pid, { ...good, ...change })
      refuse(pid)
    }
    real.records.set(pid, good)
    const file = join(real.dir, `port-${pid}`)
    const report = { token: args[1], name: 's1', pid, port }
    const bad = [
      ...[0, -1, 80, 65_536, 1.5, String(port), null, undefined].map((other) => JSON.stringify({ ...report, port: other })),
      ...[{ token: 'another' }, { name: 's2' }, { pid: plain }].map((change) => JSON.stringify({ ...report, ...change })),
      '{"port":',
      'null',
    ]
    for (const text of bad) {
      writeFileSync(file, text)
      refuse(pid)
    }
    rmSync(file)
    refuse(pid)
    writeFileSync(file, JSON.stringify(report))
    expect(real.port(pid), 'the others are refused for what was changed').toBe(port)
    expect(sent).toEqual([])
    await fails('port', real, refused.map((one) => `port refused: ${one} is not a stand-in with a valid port`))
  }, LIMIT)

  it('[helper] an exec has one exact form, only for start, and gets no signal until it is confirmed', async () => {
    const { real, sent, commands } = recording()
    const other = recording()
    const [sh, args] = real.program({ life: LIVES, execs: true })
    const own = args.slice(3)
    expect([sh, ...args.slice(0, 3)]).toEqual(['/bin/sh', '-c', 'exec "$0" "$@"', process.execPath])
    const [node, plain] = real.program({ life: LIVES })
    const [, others] = other.real.program({ execs: true })
    const bad = [
      ['sh', args],
      ['/usr/bin/true', args],
      [sh, ['-ec', ...args.slice(1)]],
      [sh, ['-c', 'exec "$0" "$@" ', ...args.slice(2)]],
      [sh, ['-c', 'true', ...args.slice(2)]],
      [sh, ['-c', args[1], '/usr/bin/true', ...own]],
      [sh, args.slice(0, 5)],
      [sh, [...args, 'more']],
      [sh, others],
      [sh, [...args.slice(0, 3), others[3], own[1], own[2]]],
      [sh, [...args.slice(0, 3), own[0], others[4], own[2]]],
      [sh, [...args.slice(0, 5), 's3']],
      [node, own], // made for an exec, but without one
      [sh, [...args.slice(0, 3), ...plain]], // an exec, but not made for one
    ]
    for (const [program, given] of bad) quietly(() => real.start(program, given))
    expect(real.records.size).toBe(0)
    const command = 'command refused: an exec is only for start'
    await expect(real.run(repo(), RUN.slice(1), { execs: true })).rejects.toThrow(command)
    expect(commands).toEqual([])

    const pid = real.start(sh, args)
    const before = { ...get(real, pid) }
    expect(before).toMatchObject({ pid, group: pid, name: own[2], reported: false })
    expect(await real.ready()).toEqual([pid])
    const good = { ...get(real, pid) }
    expect(good, 'the same process, before and after the exec').toEqual({ ...before, reported: true })
    expect(lookCommand(pid)).toBe([node, ...own].join(' '))

    // not the same start time, group or user as before the exec: it is never confirmed
    for (const change of [{ start: `${good.start}0` }, { group: pid + 1 }, { uid: UID + 1 }]) {
      real.records.set(pid, { ...good, ...change, reported: false })
      quietly(() => real.signal(pid, 'SIGTERM'))
      expect(get(real, pid).reported).toBe(false)
    }
    // the same, but it has not reported
    const report = join(real.dir, `report-${pid}`)
    const text = readFileSync(report)
    rmSync(report)
    real.records.set(pid, { ...good, reported: false })
    quietly(() => real.signal(pid, 'SIGTERM'))
    expect(sent).toEqual([])
    writeFileSync(report, text)
    real.signal(pid, 'SIGTERM')
    expect(sent, 'the report was all that it waited for').toEqual([[pid, 'SIGTERM']])
    await fails('exec', real, [
      ...bad.map(() => 'start refused: not a new stand-in of this test'),
      command,
      ...[0, 1, 2, 3].map(() => `signal refused: SIGTERM to number ${pid}: its exec is not confirmed`),
    ])
  }, LIMIT)

  it('[helper] a stand-in writes only its two fixed lines, and no other plan may ask for them', async () => {
    const { real, sent, commands } = recording()
    const why = 'plan refused: speaks may only be true, and not for what a stand-in starts'
    const bad = [
      ...['true', 'a line', '', 1, 0, {}, { line: 'x' }, [true], false, null, undefined].map((speaks) => ({ speaks })),
      ...[true, false, 'x'].flatMap((speaks) => [{ child: { speaks } }, { late: { speaks } }, { child: { late: { speaks } } }]),
      { speaks: true, child: { speaks: true } },
      { speaks: true, child: {}, late: { child: { speaks: true } } },
    ]
    const dir = repo()
    for (const plan of bad) {
      quietly(() => real.program(plan))
      await expect(real.run(dir, RUN.slice(1), plan)).rejects.toThrow(why)
    }
    expect(readdirSync(real.dir), 'nothing was saved for them').toEqual(['stand-in.cjs'])
    expect([commands, real.records.size]).toEqual([[], 0])

    // the plan of one that does not speak is as it was before, and it writes nothing
    const folder = temp()
    const begin = (plan, log) => {
      const fd = openSync(join(folder, log), 'a', 0o600)
      try {
        return real.start(...real.program({ life: LIVES, ...plan }), fd)
      } finally {
        closeSync(fd)
      }
    }
    const plain = begin({}, 'plain')
    expect(Object.keys(JSON.parse(readFileSync(join(real.dir, 's1.json'), 'utf8')))).toEqual(['until', 'life', 'ignores'])
    const speaker = begin({ speaks: true, child: { life: LIVES } }, 'speaks')
    const read = () => ['plain', 'speaks'].map((log) => readFileSync(join(folder, log), 'utf8'))
    const pids = await real.ready()
    expect(read(), 'written before it reports').toEqual(['', SAID])
    expect(pids).toHaveLength(3)
    expect(pids).toEqual(expect.arrayContaining([plain, speaker]))
    await until(() => pids.every((pid) => look(pid) === 'ended'))
    expect(read(), 'and nothing more until they all ended').toEqual(['', SAID])
    expect(sent).toEqual([])
    await fails('speaks', real, bad.flatMap(() => [why, why]))
  }, LIMIT)

  it('[helper] a missing program has one fixed path, in a new empty folder, and is given to run once; a command takes only the options of run', async () => {
    const dir = repo()
    const options = [...RUN.slice(1), '--port', '3000', '--log', join(dir, 'out.log')]
    const at = (folder) => join(folder, MISSING)
    const outside = temp()
    const there = (make) => ({ path: (folder) => (make(at(folder)), at(folder)) })
    const fault = (error) => ({
      lstat: (path) => {
        if (basename(path) === MISSING) throw error
        return lstatSync(path)
      },
    })
    const cases = [
      ['its path is not a full one', { path: () => MISSING }],
      ['its path is not a full one', { path: (folder) => join('..', basename(folder), MISSING) }],
      ...[at(outside), join(outside, 'no', MISSING)].map((path) => ['it is not in its own folder', { path: () => path }]),
      ['it is not in its own folder', { path: (folder) => at(dirname(folder)) }],
      ['it is not in its own folder', { path: (folder) => (mkdirSync(join(folder, 'in')), at(join(folder, 'in'))) }],
      ['it is not in its own folder', { path: (folder) => (renameSync(folder, `${folder}-2`), symlinkSync(`${folder}-2`, folder), at(folder)) }],
      ['it is not in its own folder', { path: (folder) => (rmdirSync(folder), at(folder)) }],
      ['it does not have the fixed name', { path: (folder) => join(folder, 'true') }],
      ['it does not have the fixed name', { path: (folder) => `${folder}/./${MISSING}` }],
      ['it is there', there((path) => writeFileSync(path, ''))],
      ['it is there', there((path) => writeFileSync(path, '', { mode: 0o700 }))],
      ['it is there', there((path) => mkdirSync(path))],
      ['it is there', there((path) => symlinkSync(join(outside, 'a file'), path))],
      ['it is there', there((path) => symlinkSync('/nowhere/at/all', path))],
      ['it is there', { lstat: (path) => (basename(path) === MISSING ? undefined : lstatSync(path)) }],
      ...['EACCES', 'ENOTDIR', 'ELOOP', 'EIO', 'enoent', undefined].map((code) => [
        'it cannot be shown to be missing', fault(Object.assign(new Error('ENOENT'), { code })),
      ]),
      ['it cannot be shown to be missing', fault('ENOENT')],
      ...[0o750, 0o705, 0o701, 0o1700, 0o500].map((mode) => [
        "its folder is not this user's alone", there((path) => chmodSync(dirname(path), mode)),
      ]),
      ["its folder is not this user's alone", {
        lstat: (path) => (basename(path) === MISSING ? lstatSync(path) : Object.assign(lstatSync(path), { uid: UID + 1 })),
      }],
      ['its folder cannot be read', { lstat: (path) => (basename(path) === MISSING ? lstatSync(path) : lstatSync(`${path}-2`)) }],
      ['its folder is not empty', there((path) => writeFileSync(`${path}-2`, ''))],
      ['its folder is not empty', there((path) => symlinkSync('/nowhere/at/all', `${path}-2`))],
    ]
    writeFileSync(join(outside, 'a file'), '')
    for (const [why, replaced] of cases) {
      const one = recording(replaced)
      quietly(() => one.real.runMissing(dir, options))
      expect([one.real.problems, one.commands], String(replaced.path ?? replaced.lstat)).toEqual([[`missing program refused: ${why}`], []])
    }

    // the same checks after the command, also when the command itself fails
    const made = [
      ['it is there', (path) => symlinkSync('/nowhere/at/all', path)],
      ['its folder is not empty', (path) => writeFileSync(`${path}-2`, '')],
      ['its folder is not empty', (path) => (writeFileSync(`${path}-2`, ''), expect.fail('the command failed'))],
    ]
    for (const [why, make] of made) {
      const one = recording(undefined, make)
      quietly(() => one.real.runMissing(dir, options))
      expect([one.real.problems, one.commands.length]).toEqual([[`missing program refused: after the command, ${why}`], 1])
    }

    const { real, sent, commands } = recording()
    const own = real.state
    const where = "command refused: not this test's own state folder and repo"
    real.state = newState()
    quietly(() => real.runMissing(dir, options))
    real.state = own
    quietly(() => real.runMissing(REPO, options))
    const bad = [
      ['--'], ['--', 'true'], [...options, '--'], [...options, '--', 'true'], ['--', ...options], ['--log', '--'], ['--story', '--kind'],
      ['--story'], [...options, 'true'], ['true', 'x'], ['--other', 'x'], ['--story=99.2', 'x'], ['-c', 'x'], ['', 'x'],
      ['--log', ''], ['--log', '-x'], ['--port', 3000], ['toString', 'x'],
    ]
    const option = 'refused: its options are not only those of run'
    for (const given of bad) {
      quietly(() => real.runMissing(dir, given))
      await expect(real.run(dir, given), String(given)).rejects.toThrow(`command ${option}`)
    }
    expect([commands, readdirSync(real.dir)], 'no folder or stand-in was made').toEqual([[], ['stand-in.cjs']])

    real.runMissing(dir, options)
    const folder = dirname((commands[0]?.[2]).at(-1) ?? '')
    expect(commands).toEqual([[dir, own, ['run', ...options, '--', join(folder, MISSING)]]])
    expect([dirname(folder), modeOf(folder), readdirSync(folder), readdirSync(real.dir).length]).toEqual([real.dir, 0o700, [], 2])
    quietly(() => real.runMissing(dir, options))
    expect([commands.length, readdirSync(real.dir).length, sent]).toEqual([1, 2, []])

    // `cli`, with a recorder as its start, checks the state folder before anything is started
    const begun = []
    const begin = ((...args) => {
      begun.push(args)
      return { status: 1, stdout: '', stderr: '' }
    })
    const through = () => new Real({ send: () => undefined, command: (cwd, state, args) => cli(cwd, state, args, {}, begin) })
    const other = through()
    madeFor.set(other.dir, 'another test')
    expect(() => other.runMissing(dir, options)).toThrow("refused: SAEN_STATE_DIR is not in this test's own temporary folder")
    expect(begun).toEqual([])
    const good = through()
    expect(good.runMissing(dir, options)).toEqual({ status: 1, stdout: '', stderr: '' })
    const started = [SCRIPT, 'run', ...options, '--', expect.stringMatching(/\/missing-[^/]+\/kit-test-missing$/)]
    expect(begun).toEqual([[process.execPath, started, expect.objectContaining({ cwd: dir, env: { ...ENV, SAEN_STATE_DIR: good.state } })]])

    // a helper with anything real takes no replacement. Each is refused before its folder is made
    const open = Real.open.length
    const send = () => undefined
    const command = () => ({ status: 0, stdout: '', stderr: '' })
    for (const given of [{ send, command: cli }, { send }, { command }, {}]) {
      for (const replaced of [{}, { lstat: () => undefined }]) {
        expect(() => new Real({ ...given, replaced })).toThrow('only a helper with nothing real may have something replaced')
      }
    }
    expect(Real.open).toHaveLength(open)

    const twice = 'missing program refused: it was used before'
    await fails('missing', real, [where, where, ...bad.flatMap(() => [`missing program ${option}`, `command ${option}`]), twice])
  }, LIMIT)

  it('[helper] each stand-in ends by itself, also when its parent has ended and no signal comes', async () => {
    const { real, sent } = recording()
    const parent = real.start(...real.program({ life: 3_000, child: { life: LIVES, ignores: true } }))
    const child = (await real.ready()).find((pid) => pid !== parent) ?? 0
    await until(() => look(parent) === 'ended')
    expect(look(child), 'it outlives its parent').toMatchObject({ group: parent })
    await until(() => look(child) === 'ended')
    expect(sent).toEqual([])
  }, LIMIT)

  // This sends the first real signal in this file, and only after every refusal test above has passed.
  it('[helper] one real SIGTERM reaches one stand-in, which it started itself', async () => {
    expect([...proven]).toHaveLength(TO_PROVE)
    const real = new Real()
    const pid = real.start(...real.program())
    await real.ready()
    get(real, pid).start = 'changed'
    real.records.clear()
    expect(real.records, 'no test can change what may be signalled').toEqual(new Map([[pid, expect.objectContaining(look(pid))]]))
    real.signal(pid, 'SIGTERM')
    await until(() => look(pid) === 'ended')
    expect(real.problems).toEqual([])
  }, LIMIT)
})

describe('usage', () => {
  const BAD = [
    ['no command', []],
    ['an unknown command', ['stop', '--story', '99.2']],
    ['run without a story', ['run', '--kind', 'server', ...PROGRAM]],
    ['run without a kind', ['run', '--story', '99.2', ...PROGRAM]],
    ['run without --', [...RUN]],
    ['run without a program', [...RUN, '--']],
    ['run with an empty program', [...RUN, '--', '']],
    ['an unknown option', [...RUN, '--pid', '5', ...PROGRAM]],
    ['a word that is not an option', [...RUN, 'server', ...PROGRAM]],
    ['an option without a value', ['run', '--kind', 'server', '--story', ...PROGRAM]],
    ['a story given twice', [...RUN, '--story', '99.2', ...PROGRAM]],
    ['a kind given twice', [...RUN, '--kind', 'server', ...PROGRAM]],
    ['a log given twice', [...RUN, '--log', 'a', '--log', 'b', ...PROGRAM]],
    ['an empty log', [...RUN, '--log', '', ...PROGRAM]],
    ['a badly shaped kind', ['run', '--story', '99.2', '--kind', 'a b', ...PROGRAM]],
    ...['0', '65536', '-1', '+80', '080', '80.0', '8e1', '0x50', ' 80', '80\n', ''].map(
      (port) => [`port ${JSON.stringify(port)}`, [...RUN, '--port', port, ...PROGRAM]],
    ),
    ['finish without a story', ['finish']],
    ['finish with a kind', ['finish', '--story', '99.2', '--kind', 'server']],
    ['finish with a port', ['finish', '--story', '99.2', '--port', '80']],
    ['finish with a program', ['finish', '--story', '99.2', ...PROGRAM]],
    ['finish with --force', ['finish', '--story', '99.2', '--force']],
    ['run with a program but without --', [...RUN, 'true']],
    ['finish with -- and nothing after it', ['finish', '--story', '99.2', '--']],
    ['finish with -- and a word before its story', ['finish', '--', 'true', '--story', '99.2']],
    ['finish with -- as its story', ['finish', '--story', '--']],
  ]
  it.each(BAD)('[fixture] %s: exit 2, a usage line, nothing written', async (_name, args) => {
    const w = world({ dir: repo() })
    expect(await api.main(args, w)).toBe(2)
    expect(w.stderr).toMatch(USAGE)
    expect(w.stdout).toBe('')
    expect(existsSync(w.state)).toBe(false)
  })

  const BAD_IDS = [
    '', '-x', '.x', '_x', 'a;b', '$(id)', '`id`', "a'b", 'a"b', 'a|b', 'a\nb', 'a\n', ' a', 'a b', 'a/b', '../a', 'é', 'a'.repeat(65),
  ]
  it.each(BAD_IDS.map((id) => [JSON.stringify(id).slice(0, 20), id]))('[fixture] story id %s is refused', async (_name, id) => {
    for (const args of [['finish', '--story', id], ['run', '--story', id, '--kind', 'server', ...PROGRAM]]) {
      const w = world({ dir: repo() })
      expect(await api.main(args, w)).toBe(2)
      expect(w.stderr).toMatch(USAGE)
      expect(w.stderr, 'a bad value is never printed').toMatch(/^run-ledger: the arguments are missing, unknown or badly shaped\n/)
      expect(existsSync(w.state)).toBe(false)
    }
  })

  it.each([['99.2'], ['A'], ['0'], ['a_b.c-d'], ['a'.repeat(64)]])('[fixture] story id %s is good', async (id) => {
    const w = world({ dir: repo({ optIn: { runLedger: false } }) })
    expect(await api.main(['finish', '--story', id], w)).toBe(3) // past the arguments, stopped by the switch
    expect(w.stderr).toBe('run-ledger: optIn.runLedger is off, so nothing was done\n')
  })

  const COMMANDS = [['finish', '--story', '99.2'], [...RUN, ...PROGRAM]]
  const OFF = [
    ['the switch is off', { optIn: { runLedger: false } }, /^run-ledger: optIn\.runLedger is off, so nothing was done\n$/],
    ['the switch is missing', '{}', /^run-ledger: optIn\.runLedger is off, so nothing was done\n$/],
    [
      'another setting is in error',
      { standingServices: [{ port: 0, name: 'db' }] },
      /^run-ledger: standingServices\[0\]\.port: .+\nrun-ledger: the settings are in error, so nothing was done\n$/,
    ],
    ['the settings are not JSON', '{"optIn":{"runLedger":true}', /the settings are in error, so nothing was done\n$/],
  ]
  it.each(OFF)('[fixture] %s: both commands exit 3 and write nothing', async (_name, settings, message) => {
    for (const args of COMMANDS) {
      const w = world({ dir: repo(settings) })
      expect(await api.main(args, w)).toBe(3)
      expect(w.stderr).toMatch(message)
      expect(w.stdout).toBe('')
      expect(existsSync(w.state)).toBe(false)
    }
  })

  it.each([['win32'], ['freebsd']])('[fixture] on %s both commands exit 3 and write nothing', async (platform) => {
    for (const args of COMMANDS) {
      const w = world({ dir: repo(), platform })
      expect(await api.main(args, w)).toBe(3)
      expect(w.stderr).toBe(`run-ledger: not supported on ${platform}\n`)
      expect(existsSync(w.state)).toBe(false)
    }
  })

  it('[real] started by node: the same exit codes, and nothing written', () => {
    const state = newState()
    expect(cli(repo(), state, ['finish', '--story', 'a;b'])).toMatchObject({ status: 2, stdout: '' })
    const off = cli(repo({ optIn: { runLedger: false } }), state, ['finish', '--story', '99.2'])
    expect(off).toEqual({ status: 3, stdout: '', stderr: 'run-ledger: optIn.runLedger is off, so nothing was done\n' })
    expect(existsSync(state)).toBe(false)
  })
})

// ── DW-10 ────────────────────────────────────────────────────────────────────

describe('safe files', () => {
  // B13. Both sides of the 64 MiB limit, each for reading and for adding a line
  const LIMIT = 64 * 1024 * 1024
  const sized = () => {
    const state = api.openState(world())
    api.appendLine(state, 'sized', { n: 1 })
    return { state, path: join(state.path, 'sized') }
  }
  it('[fixture] a file of exactly 64 MiB is read and added to', async () => {
    const { state, path } = sized()
    expect(String(await withSize(path, LIMIT, () => state.read('sized')))).toBe('{"n":1}\n')
    await withSize(path, LIMIT, () => api.appendLine(state, 'sized', { n: 2 }))
    expect(readFileSync(path, 'utf8')).toBe('{"n":1}\n{"n":2}\n')
  })
  it('[fixture] a file of 64 MiB and one byte is not read', async () => {
    const { state, path } = sized()
    await expect(withSize(path, LIMIT + 1, () => state.read('sized'))).rejects.toThrow(`${path} is larger than 67108864 bytes`)
  })
  it('[fixture] nothing is added to a file of 64 MiB and one byte', async () => {
    const { state, path } = sized()
    await expect(withSize(path, LIMIT + 1, () => api.appendLine(state, 'sized', { n: 2 }))).rejects.toThrow(`${path} is larger than 67108864 bytes`)
    expect(readFileSync(path, 'utf8')).toBe('{"n":1}\n')
  })

  const line = { hello: 'world' }
  const RECORD = 'checks/repo/record.json'

  it('[fixture] new folders are 0700 and files 0600, and openState alone makes nothing', () => {
    const w = world()
    const state = api.openState(w)
    expect(state).toMatchObject({ path: w.state, overridden: true })
    expect(state.read(LEDGER)).toBeNull()
    expect(existsSync(w.state)).toBe(false)
    api.appendLine(state, LEDGER, line)
    expect(api.saveOnce(state, 'checks/repo/record.json', 'x')).toBe(true)
    for (const folder of ['', 'checks', 'checks/repo']) expect(modeOf(join(w.state, folder)), folder).toBe(0o700)
    for (const file of [LEDGER, 'checks/repo/record.json']) expect(modeOf(join(w.state, file)), file).toBe(0o600)
    expect(readdirSync(join(w.state, 'checks', 'repo')), 'no temporary file is left').toEqual(['record.json'])
  })


  /** Where the links of one test point to. */
  const targets = []
  afterEach(() => void targets.splice(0))

  // each case spoils a good state folder that holds a ledger and checks/repo/record.json
  const SPOIL = [
    ['the state folder is a link', (s) => swapForLink(s), 'ledger', /is not a folder/],
    ['a folder below it is a link', (s) => swapForLink(join(s, 'checks')), 'record', /is not a folder/],
    ['the last folder is a link', (s) => swapForLink(join(s, 'checks', 'repo')), 'record', /is not a folder/],
    ['the ledger is a link', (s) => swapForLink(join(s, LEDGER)), 'ledger', /is a symbolic link/],
    ['a record is a link', (s) => swapForLink(join(s, 'checks', 'repo', 'record.json')), 'record', /is a symbolic link/],
    ['the state folder is open to its group', (s) => chmodSync(s, 0o710), 'ledger', /has a looser mode than 700/],
    ['the state folder is open to others', (s) => chmodSync(s, 0o701), 'ledger', /has a looser mode than 700/],
    ['a folder below it is open to its group', (s) => chmodSync(join(s, 'checks'), 0o740), 'record', /has a looser mode than 700/],
    ['the ledger is open to its group', (s) => chmodSync(join(s, LEDGER), 0o640), 'ledger', /has a looser mode than 600/],
    ['the ledger is open to others', (s) => chmodSync(join(s, LEDGER), 0o604), 'ledger', /has a looser mode than 600/],
    ['the ledger can be run', (s) => chmodSync(join(s, LEDGER), 0o700), 'ledger', /has a looser mode than 600/],
    ['the ledger has a second name', (s) => linkSync(join(s, LEDGER), join(s, 'again')), 'ledger', /has more than one name/],
    ['a record has a second name', (s) => linkSync(join(s, RECORD), join(s, 'again')), 'record', /has more than one name/],
    ['a record is open to its group', (s) => chmodSync(join(s, RECORD), 0o640), 'record', /has a looser mode than 600/],
    ['the last folder is open to others', (s) => chmodSync(join(s, 'checks', 'repo'), 0o705), 'record', /has a looser mode than 700/],
    ['the state folder is a link to nothing', (s) => toNothing(s), 'ledger', /is not a folder/],
    ['a folder below it is a link to nothing', (s) => toNothing(join(s, 'checks')), 'record', /is not a folder/],
    ['the ledger is a link to nothing', (s) => toNothing(join(s, LEDGER)), 'ledger', /is a symbolic link/],
    ['the ledger is a folder', (s) => (rmSync(join(s, LEDGER)), mkdirSync(join(s, LEDGER))), 'ledger', /./],
    ['the ledger is a pipe', (s) => (rmSync(join(s, LEDGER)), spawnSync('mkfifo', ['-m', '600', join(s, LEDGER)])), 'ledger', /./],
  ]
  function toNothing(path) {
    targets.push(temp())
    rmSync(path, { recursive: true })
    symlinkSync(join(targets[0], 'nothing'), path)
  }
  function swapForLink(path) {
    targets.push(temp())
    const real = join(targets[0], 'real')
    const moved = spawnSync('mv', [path, real])
    expect(moved.status).toBe(0)
    symlinkSync(real, path)
  }

  it.each(SPOIL)('[fixture] refused, with nothing changed: %s', async (_name, spoil, where, why) => {
    const w = world({ dir: repo() })
    const good = api.openState(w)
    api.appendLine(good, LEDGER, line)
    api.saveOnce(good, 'checks/repo/record.json', 'x')
    spoil(w.state)
    w.stateDir = () => w.state // made bad on purpose, in this test's own folder: the script itself must refuse it
    const all = () => [join(w.state, '..'), ...targets].map(picture)
    const before = all()
    const name = where === 'ledger' ? LEDGER : RECORD
    expect(() => api.openState(w).read(name)).toThrow(why)
    expect(() => api.appendLine(good, name, line)).toThrow(why)
    if (where === 'ledger') {
      for (const args of [['finish', '--story', '99.2'], [...RUN, ...PROGRAM]]) {
        w.stderr = ''
        expect(await api.main(args, w)).toBe(1)
        expect(w.stderr).toMatch(/^run-ledger: .+\n$/)
        expect(w.stderr).toMatch(why)
        expect([w.started, w.signals], 'nothing was started or signalled').toEqual([[], []])
      }
    } else if (!/record/.test(_name)) {
      expect(() => api.saveOnce(good, 'checks/repo/new.json', 'x')).toThrow(why)
    }
    expect(all(), 'names, modes, times and bytes, also where a link points').toEqual(before)
  })

  it.each([[1, ''], [2, 'checks'], [3, 'checks/repo'], [4, RECORD]])(
    '[fixture] refused, with nothing changed: level %i of 4 (%j) belongs to another user',
    (level, at) => {
      const w = world()
      const good = api.openState(w)
      api.appendLine(good, RECORD, line)
      const before = picture(w.state)
      const acts = [(state) => api.appendLine(state, RECORD, line)]
      if (level < 4) acts.push((state) => api.saveOnce(state, 'checks/repo/new.json', 'x'))
      for (const act of acts) {
        let reads = 0 // the owner is asked for once at each level
        const state = { ...good, get uid() { return w.uid + ((reads += 1) === level ? 1 : 0) } }
        expect(() => act(state)).toThrow(`${join(w.state, at)} belongs to another user`)
      }
      expect(picture(w.state)).toEqual(before)
    },
  )

  // The umask is set only in the process of the writer, or of UMASK.
  it.each([['0000'], ['0022'], ['0077']])('[writers] with umask %s, each new folder is 0700 and each new file 0600', async (mask) => {
    const state = writerState()
    expect(await writers(state, [['umask', mask, '0', '1', '1']])).toEqual([[true]])
    const made = join(state, 'new')
    for (const folder of ['', 'checks', 'checks/repo']) expect(modeOf(join(made, folder)), folder).toBe(0o700)
    for (const file of [LEDGER, RECORD]) expect(modeOf(join(made, file)), file).toBe(0o600)
  })

  it.each([['0177'], ['0277'], ['0400'], ['0700'], ['0777']])(
    '[umask] with umask %s nothing is made, changed or started, and what is there is still read (L8)',
    async (mask) => {
      const dir = writerState(UMASK)
      onTestFinished(() => unlock(dir))
      const kept = join(dir, 'kept')
      mkdirSync(kept, { mode: 0o700 })
      const safe = api.openState(world({ state: join(kept, 'safe') }))
      api.appendLine(safe, LEDGER, line)
      for (const name of ['one', RECORD]) api.saveOnce(safe, name, 'x')
      writeFileSync(join(kept, 'old.log'), 'old', { mode: 0o600 })
      const before = picture(kept)
      const good = ['0000', '0022', '0077']

      const why = `the umask is ${mask}, which takes away this user's own access, so no folder or file can be made safely`
      const refused = [1, [], `run-ledger: ${why}\n`]
      const [said] = await writers(dir, [[mask, repo(), ENV.PATH, ...good]])
      expect(said).toEqual({
        good: good.map(() => [1, ['start'], 'run-ledger: the program could not be started\n']),
        late: [refused, refused], // the ledger could be made, but the log could not be opened
        writes: Array.from({ length: 10 }, () => why),
        runs: Array.from({ length: 6 }, () => refused),
        reads: [null, null, null, null, `${JSON.stringify(line)}\n`, 'x', 'x', null],
      })
      const made = ['missing', 'new.log', 'safe/more', 'safe/new'].filter((name) => existsSync(join(kept, name)))
      expect(made, 'nothing was made').toEqual([])
      expect(picture(kept), 'nothing was changed').toEqual(before)
      for (const one of good) {
        const modes = [`good-${one}`, `good-${one}/${LEDGER}`, `good-${one}.log`].map((name) => modeOf(join(dir, name)))
        expect(modes, one).toEqual([0o700, 0o600, 0o600])
      }
    },
  )

  it('[fixture] both commands use .saen-kit in the home of the user record, do not name it, and leave any ~/.saen alone', async () => {
    for (const mode of [0o777, 0o700, 0o000]) {
      const home = temp()
      mkdirSync(join(home, '.saen'))
      chmodSync(join(home, '.saen'), mode)
      const saen = () => [lstatSync(join(home, '.saen')), modeOf(join(home, '.saen'))].map((one) => (typeof one === 'number' ? one : one.ctimeMs))
      const before = saen()
      const w = Object.assign(family(), { dir: repo(), stateDir: () => undefined, home: () => home })
      expect([await api.main([...RUN, '--', '/opt/server'], w), w.stdout]).toEqual([0, '5000\n'])
      w.stdout = ''
      expect([await api.main(['finish', '--story', '99.2'], w), withoutContainers(w.stdout)]).toEqual([0, 'server server 5000: stopped\n0 left running\n'])
      expect(readdirSync(join(home, '.saen-kit'))).toEqual([LEDGER])
      expect(saen()).toEqual(before)
      chmodSync(join(home, '.saen'), 0o700) // so that it can be removed
    }
  })

  it('[fixture] a folder and a file of another user are refused', () => {
    const w = world()
    api.appendLine(api.openState(w), LEDGER, line)
    const before = picture(w.state)
    const other = world({ state: w.state, uid: w.uid + 1 })
    expect(() => api.openState(other)).toThrow(/belongs to another user/)
    // the folder is this user's, the file is not: only the file check can refuse it
    const mixed = { ...api.openState(w), uid: w.uid + 1 }
    expect(() => api.appendLine(mixed, LEDGER, line)).toThrow(/belongs to another user/)
    expect(picture(w.state)).toEqual(before)
  })

  it('[fixture] a name cannot lead out of the state folder', () => {
    const w = world()
    const state = api.openState(w)
    const long = `a${'b'.repeat(200)}` // 201 characters: one past the limit
    for (const name of ['', '.', '..', '../x', '/x', 'a//b', 'a/', 'a/../b', '.hidden', 'a/.b', 'a\nb', 'a b', 'a\tb',
      'a\u0000b', 'a\u007fb', 'a‮b', `x/${long}`, long]) {
      expect(() => state.read(name), name).toThrow(/is not a name in the state folder/)
      expect(() => api.appendLine(state, name, line), name).toThrow(/is not a name in the state folder/)
      expect(() => api.saveOnce(state, name, 'x'), name).toThrow(/is not a name in the state folder/)
    }
    expect(existsSync(w.state)).toBe(false)
  })

  it('[fixture] story 113.10: every state name the kit makes fits, with a long epic folder name and repo id', () => {
    const repo = `demo-repo-${'x'.repeat(23)}` // 33 characters, as a real repo id
    const reported = '19-free-conversation' // the epic folder name of the report: 67 characters as an owed `.1`
    const long = `19-${'long-epic-name-'.repeat(7).slice(0, 97)}` // a 100-character epic folder name
    const widest = [`${'r'.repeat(64)}`, `9999-${'e'.repeat(100)}`] // the longest repo id and owed.mjs's longest epic
    expect([repo.length, long.length, widest[1].length]).toEqual([33, 100, 105])
    const uuid = '0123abcd-0123-4abc-8abc-0123456789ab'
    const names = []
    for (const [id, epic] of [[repo, reported], [repo, long], widest]) {
      for (const suffix of ['.jsonl', '.v19.jsonl', '.batches.jsonl', '.batches.v19.jsonl', `.owed-${epic}.jsonl`]) {
        for (const end of ['', '.1']) names.push(`check-records/${id}${suffix}${end}`)
        names.push(`check-records/${id}${suffix.replace(/\.jsonl$/, '.lock')}`)
      }
      names.push(`merge-check/${'0'.repeat(12)}-${epic}-113.10.pid`, `incidents/${id}.jsonl`, `checks/${id}/${uuid}/one`)
    }
    names.push(`leases/${uuid}.json`, `leases/${uuid}.wait`, `idle/${uuid}.json`, `idle/${uuid}.stopped`)
    expect(Math.max(...names.map((name) => Math.max(...name.split('/').map((part) => part.length))))).toBe(183)
    const w = world()
    const state = api.openState(w)
    for (const name of new Set(names)) { // two of the epics share a repo id, and so its names without an epic
      expect(state.read(name), name).toBe(null)
      expect(api.saveOnce(state, name, 'x'), name).toBe(true)
      expect(state.read(name)?.toString(), name).toBe('x')
      expect(() => api.appendLine(state, `${name}.log`, line), name).not.toThrow()
    }
  })

  it('[fixture] SAEN_STATE_DIR must be a full path, and a / at its end does not hide a link', () => {
    for (const state of ['', 'state', './state', '~/state']) {
      expect(() => api.openState(world({ stateDir: () => state })), state).toThrow(/SAEN_STATE_DIR must be a full path/)
    }
    const real = temp()
    const link = join(temp(), 'link')
    symlinkSync(real, link)
    for (const state of [link, `${link}/`, `${link}/.`]) expect(() => api.openState(world({ stateDir: () => state }))).toThrow(/is not a folder/)
  })

  it('[fixture] without SAEN_STATE_DIR the folder is .saen-kit in the home of the user record, whatever ~/.saen is', () => {
    const home = temp()
    mkdirSync(join(home, '.saen'), { mode: 0o777 })
    chmodSync(join(home, '.saen'), 0o777)
    const w = world({ stateDir: () => undefined, home: () => home })
    const state = api.openState(w)
    expect(state).toMatchObject({ path: join(home, '.saen-kit'), overridden: false })
    api.appendLine(state, LEDGER, line)
    expect(modeOf(join(home, '.saen-kit'))).toBe(0o700)
    expect(modeOf(join(home, '.saen'))).toBe(0o777)
    expect(readdirSync(join(home, '.saen'))).toEqual([])
  })

  it('[real] HOME does not move the state folder, and SAEN_STATE_DIR does', () => {
    const code = `import { SYSTEM } from ${JSON.stringify(pathToFileURL(SCRIPT).href)}
      console.log(JSON.stringify([SYSTEM.home(), SYSTEM.stateDir() ?? null]))`
    const ask = (env) =>
      JSON.parse(spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...ENV, ...env }, encoding: 'utf8' }).stdout)
    expect(ask({ HOME: '/nowhere' })).toEqual([userInfo().homedir, null])
    expect(ask({ SAEN_STATE_DIR: '/somewhere' })).toEqual([userInfo().homedir, '/somewhere'])
  })

  it('[fixture] an appended line is whole: after a broken last line it starts on a new one', () => {
    const w = world()
    const state = api.openState(w)
    api.appendLine(state, LEDGER, { a: 'x\ny' })
    appendFileSync(join(w.state, LEDGER), '{"cut of')
    api.appendLine(state, LEDGER, { b: 2 })
    expect(state.read(LEDGER)?.toString()).toBe('{"a":"x\\ny"}\n{"cut of\n{"b":2}\n')
  })

  it('[writers] 20 calls of saveOnce for one name, all at once: one wins, with its whole text, also after 20 more', async () => {
    const rounds = 5
    const state = writerState()
    const names = Array.from({ length: rounds }, (_, i) => `one-${i}`)
    const won = (await writers(state, group('save', 'a', rounds)))
    const files = () => names.map((name) => readFileSync(join(state, name), 'utf8'))
    const first = files()
    names.forEach((_name, round) => {
      const winners = won.flatMap((said, me) => (said[round] ? [me] : []))
      expect(winners, 'exactly one wins').toHaveLength(1)
      expect(first[round] === `${winners[0]} `.repeat(50_000) + 'end', "it holds the winner's whole text").toBe(true)
    })
    expect((await writers(state, group('save', 'b', rounds))).flat().every((one) => one === false)).toBe(true)
    expect(files().every((text, i) => text === first[i]), 'nothing changed it').toBe(true)
    expect(readdirSync(state).sort(), 'no draft is left').toEqual([...names, 'sync', 'writer.mjs'].sort())
    // each call waited inside saveOnce until all 20 were inside: every one of them came, in every round
    expect(readdirSync(join(state, 'sync'))).toHaveLength(2 * rounds * WRITERS)
  }, 45_000)

  it('[writers] reading again and again during a saveOnce gives nothing or the whole file, and never fails', async () => {
    const rounds = 10
    const state = writerState()
    const [saved, seen] = await writers(state, ['slow-save', 'read'].map((what) => [what, 'a', '0', '2', String(rounds)]))
    expect(saved).toEqual(Array.from({ length: rounds }, () => true))
    for (const round of seen) {
      // the first read came after the save had begun, and the save waited for it; the last came after the save
      expect(round.other, 'never a part, and never nothing after the whole file').toBe(0)
      expect([round.nothing > 0, round.whole > 0]).toEqual([true, true])
    }
    expect(seen).toHaveLength(rounds)
  }, 45_000)

  it('[fixture] a new file that has two names only for a moment is read whole; one that keeps them is refused', () => {
    const w = world()
    const state = api.openState(w)
    api.saveOnce(state, 'one', 'whole')
    const draft = join(w.state, '.draft')
    linkSync(join(w.state, 'one'), draft)
    expect(() => state.read('one')).toThrow(/has more than one name/)
    let reads = 0
    // `uid` is read once for the folder and then before each try: the draft goes away just before the second try
    Object.defineProperty(state, 'uid', { get: () => ((reads += 1) === 3 && rmSync(draft), w.uid) })
    let found
    expect(() => (found = state.read('one')?.toString())).not.toThrow()
    expect(found).toBe('whole')
    expect([reads, existsSync(draft)]).toEqual([3, false])
  })

  it.each([['an empty file', ''], ['a last line that was cut off', '{"cut of']])(
    '[writers] 20 calls of appendLine, all at once, after %s: each line is whole, and there once',
    async (_name, text) => {
      const rounds = 5
      const state = writerState()
      writeFileSync(join(state, LEDGER), text, { mode: 0o600 })
      await writers(state, group('append', 'a', rounds))
      const [first, ...rest] = readFileSync(join(state, LEDGER), 'utf8').split('\n')
      const added = (text === '' ? [first, ...rest] : rest).filter((line) => line !== '')
      if (text !== '') expect(first).toBe(text)
      const torn = added.filter((line) => !/^\{"group":"a","me":"\d+","round":\d,"text":"x+"\}$/.test(line))
      expect(torn.map((line) => line.slice(0, 80)), 'each line is one whole line').toEqual([])
      const keys = added.map((line) => {
        const { me, round, text: long } = JSON.parse(line)
        expect(long === 'x'.repeat((Number(me) + round) % 2 === 0 ? 300_000 : 3), 'whole').toBe(true)
        return `${me}-${round}`
      })
      const wanted = Array.from({ length: WRITERS * rounds }, (_, i) => `${i % WRITERS}-${Math.floor(i / WRITERS)}`)
      expect(keys.sort()).toEqual(wanted.sort())
      expect(rest[rest.length - 1], 'it ends with a line break').toBe('')
      expect(readdirSync(join(state, 'sync')), 'all 20 were inside appendLine at once, in every round').toHaveLength(rounds * WRITERS)
    },
    45_000,
  )

  it('[fixture] saveOnce never replaces anything, whatever is there', () => {
    const w = world()
    const state = api.openState(w)
    expect(api.saveOnce(state, 'one', 'first')).toBe(true)
    expect(api.saveOnce(state, 'one', 'second')).toBe(false)
    expect(state.read('one')?.toString()).toBe('first')
    mkdirSync(join(w.state, 'folder'), { mode: 0o700 })
    symlinkSync('/nowhere', join(w.state, 'link'))
    for (const name of ['folder', 'link']) expect(api.saveOnce(state, name, 'x'), name).toBe(false)
    expect(readdirSync(w.state).sort()).toEqual(['folder', 'link', 'one'])
  })
})

// ── DW-11: the facts, from Linux's files and macOS's tools ───────────────────

describe('facts', () => {
  it.each(BOTH)('[fixture] %s: identity, members, emptiness and ports of good processes', (platform) => {
    const w = world({}, platform)
    w.add({ pid: 100, ports: [5432, 8080] })
    w.add({ pid: 101, group: 100, parent: 100 })
    w.add({ pid: 102 })
    expect(api.identity(100, w)).toEqual({ is: 'running', ...w.id(100) })
    expect(api.identity(103, w)).toEqual({ is: 'gone' })
    expect(api.groupMembers(100, w)).toEqual({ is: 'read', members: [w.id(100), w.id(101)] })
    expect(api.groupMembers(103, w)).toEqual({ is: 'read', members: [] })
    expect(['yes', 'no']).toEqual([api.groupEmpty(103, w), api.groupEmpty(100, w)])
    expect(api.listeners(100, w)).toEqual({ is: 'read', ports: [5432, 8080] })
    expect(api.listeners(101, w), 'the port of another process and a connection do not count').toEqual({ is: 'read', ports: [] })
    expect(api.listeners(103, w)).toEqual({ is: 'gone' })
  })

  it.each(BOTH)('[fixture] %s: groupEmpty leaves the caller out, and any tool it started', (platform) => {
    const w = world({}, platform)
    expect(api.groupEmpty(CALLER, w)).toBe('yes')
    expect(api.groupMembers(CALLER, w)).toEqual({ is: 'read', members: [w.id(CALLER)] })
    w.add({ pid: 100, group: CALLER })
    expect(api.groupEmpty(CALLER, w)).toBe('no')
  })

  it.each(BOTH)('[fixture] %s: a zombie has ended', (platform) => {
    const w = world({}, platform)
    w.add({ pid: 100, ended: true })
    expect(api.identity(100, w)).toEqual({ is: 'gone' })
    expect(api.groupEmpty(100, w)).toBe('yes')
  })

  const NAMES = ['a b', 'a) S 1 1 1 (b', ') R 1 100 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 7 ', 'a\nb', '9 (x)\n 100     1   100', '((', '))', '']
  it.each(NAMES.map((name) => [JSON.stringify(name), name]))('[fixture] the name %s changes no fact', (_shown, name) => {
    for (const [platform] of BOTH) {
      const w = world({}, platform)
      w.add({ pid: 100, name })
      w.add({ pid: 101, group: 100, name })
      expect(api.identity(100, w)).toEqual({ is: 'running', ...w.id(100) })
      expect(api.groupMembers(100, w)).toEqual({ is: 'read', members: [w.id(100), w.id(101)] })
    }
  })

  it.each(BOTH)('[fixture] %s: a number that is not a PID is never read', (platform) => {
    const w = world({}, platform)
    for (const bad of [0, -1, -100, 1.5, NaN, Infinity, 2 ** 53, '100', null, undefined]) {
      expect(api.identity(bad, w).is, String(bad)).toBe('cannot read')
      expect(api.groupMembers(bad, w).is, String(bad)).toBe('cannot read')
      expect(api.groupEmpty(bad, w), String(bad)).toBe('cannot read')
      expect(api.listeners(bad, w).is, String(bad)).toBe('cannot read')
    }
  })

  /** Nothing about group 100 can be read, whatever is asked, and that is never "gone" or "empty". */
  function expectUnread(w, pid = 100) {
    expect(api.identity(pid, w).is).toBe('cannot read')
    expect(api.groupMembers(pid, w).is).toBe('cannot read')
    expect(api.groupEmpty(pid, w)).toBe('cannot read')
    expect(api.listeners(pid, w).is).toBe('cannot read')
  }
  const answers = (what, answer) => (asked) => (asked.includes(what) ? answer : undefined)

  it('[fixture] another system cannot be read', () => expectUnread(world({}, 'win32')))

  const LINUX = [
    ['the boot id is missing', 'boot_id', fsError('ENOENT')],
    ['the boot id is not one', 'boot_id', 'hello\n'],
    ['/proc/self is another process', '/proc/self', '901'],
    ['/proc/self is missing', '/proc/self', fsError('ENOENT')],
    ['process 1 is hidden', '/proc/1/stat', fsError('ENOENT')],
    ['a process is locked', '/proc/100/stat', fsError('EACCES')],
    ['a stat file is empty', '/proc/100/stat', ''],
    ['a stat file is of another process', '/proc/100/stat', '101 (x) S 1 100 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 7 0\n'],
    ['a stat file is cut short', '/proc/100/stat', '100 (x) S 1 100 1 0 -1 0 0\n'],
    ['a status file is locked', '/proc/100/status', fsError('EACCES')],
    ['a status file has no users', '/proc/100/status', 'Name:\tnode\n'],
    ['its first thread has ended and others run', '/proc/100/stat', '100 (x) Z 1 100 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 2 0 7 0\n'],
  ]
  it.each(LINUX)('[fixture] linux: %s: cannot read', (_name, what, answer) => {
    const w = world({ patch: answers(what, answer) })
    w.add({ pid: 100 })
    expectUnread(w)
  })

  // Only the stat file is changed here. `answers` would change the status file too, and then that one decides
  it.each([
    ['is of another process', '101 (x) S 1 100 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 7 0\n'],
    ['has a name like its line, and is cut short', '100 (x) S 1 100 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 7 0) S 1 100 1 0\n'],
  ])('[fixture] linux: only the stat file %s: cannot read', (_name, text) => {
    const w = world({ patch: (what) => (what === '/proc/100/stat' ? text : undefined) })
    w.add({ pid: 100 })
    expectUnread(w)
  })

  it('[fixture] linux: a process that ends during a listing is left out, and a group of none is read twice', () => {
    const w = world()
    for (const pid of [100, 101, 102, 103]) w.add({ pid, group: 100 })
    const reads = {
      '/proc/100/stat': fsError('ENOENT'),
      '/proc/101/stat': fsError('ESRCH'),
      '/proc/102/stat': '102 (x) X 0 -1 -1 0 -1 0 0 0 0 0 0 0 0 0 20 0 0 0 7 0\n',
      '/proc/103/status': fsError('ESRCH'),
    }
    w.patch = (what) => reads[what]
    expect(api.groupMembers(100, w)).toEqual({ is: 'read', members: [] })
    // a child can have a lower number than its parent: the first listing misses it when the parent ends first
    let listings = 0
    w.patch = (what) => {
      if (what === '/proc') listings += 1
      if (listings === 1 && /\/10\d\/stat$/.test(what)) return fsError('ENOENT')
      return undefined
    }
    expect(api.groupEmpty(100, w)).toBe('no')
    expect(listings).toBe(2)
  })

  it('[fixture] linux: a program that runs as another user has no user of its own', () => {
    const w = world({ patch: answers('/proc/100/status', 'Name:\tsudo\nUid:\t1000\t0\t0\t0\n') })
    w.add({ pid: 100 })
    expect(api.identity(100, w)).toMatchObject({ is: 'running', uid: -1 })
  })

  const HEAD = '  sl  local_address rem_address   st\n'
  const NET_ROW = (local, remote, state) =>
    `${HEAD}   1: ${local} ${remote} ${state} 00000000:00000000 00:00000000 00000000  1000        0 99 2 0000 0\n`
  const PORTS = [
    ['a TCP6 listener', 'net/tcp6', NET_ROW('00000000000000000000000000000000:1F90', '00000000000000000000000000000000:0000', '0A'), [8080]],
    ['a UDP socket without a peer', 'net/udp', NET_ROW('00000000:0035', '00000000:0000', '07'), [53]],
    ['a UDP6 socket without a peer', 'net/udp6', NET_ROW('00000000000000000000000000000000:0035', '00000000000000000000000000000000:0000', '07'), [53]],
    ['a UDP socket with a peer', 'net/udp', NET_ROW('0100007F:0035', '0100007F:0036', '01'), []],
  ]
  it.each(PORTS)('[fixture] linux: %s', (_name, file, text, ports) => {
    const w = world({ patch: answers(`/proc/100/${file}`, text) })
    // only net/tcp has its own row for socket 99; the others are matched whole
    if (file !== 'net/tcp') w.patch = (what) => (what === `/proc/100/${file}` ? text : undefined)
    w.add({ pid: 100 })
    expect(api.listeners(100, w)).toEqual({ is: 'read', ports })
  })

  const NO_PORTS_LINUX = [
    ['its open files are locked', '/proc/100/fd', fsError('EACCES')],
    ['the socket list is locked', '/proc/100/net/tcp', fsError('EACCES')],
    ['the socket list is missing', '/proc/100/net/tcp', fsError('ENOENT')],
    ['the socket list is empty', '/proc/100/net/tcp', ''],
    ['a row cannot be read', '/proc/100/net/tcp', `${HEAD}   1: what\n`],
    ['a row of the second list cannot be read', '/proc/100/net/udp6', `${HEAD}   1: what\n`],
  ]
  it.each(NO_PORTS_LINUX)('[fixture] linux: %s: its ports cannot be read', (_name, what, answer) => {
    const w = world({ patch: (asked) => (asked === what ? answer : undefined) })
    w.add({ pid: 100 })
    expect(api.identity(100, w).is).toBe('running')
    expect(api.listeners(100, w).is).toBe('cannot read')
  })

  it('[fixture] linux: a system without IPv6, and a file closed while it is read, are fine', () => {
    const w = world({ patch: (what) => (/6$|\/100\/fd\/0$/.test(what) ? fsError('ENOENT') : undefined) })
    w.add({ pid: 100, ports: [8080] })
    expect(api.listeners(100, w)).toEqual({ is: 'read', ports: [8080] })
  })

  it.each(BOTH)('[fixture] %s: a process that ends while its ports are read is gone', (platform) => {
    for (const replace of [false, true]) {
      const w = world({}, platform)
      w.add({ pid: 100, ports: [8080] })
      w.patch = (what) => {
        if (what !== '/proc/100/net/udp6' && !what.startsWith('/usr/sbin/lsof')) return undefined
        if (replace) w.add({ pid: 100, start: startOf(platform, 999) })
        else w.procs.delete(100)
        return undefined
      }
      expect(api.listeners(100, w), String(replace)).toEqual({ is: 'gone' })
    }
  })

  const PS = '/bin/ps -A'
  const GOOD_PS = `    1     0     1     0     0 Ss   Mon Nov 30 17:00:01 2026\n  900   800   900  1000  1000 S+   Mon Nov  2 17:15:00 2026\n`
  const ROW_100 = '  100     1   100  1000  1000 S    Mon Nov 30 17:01:40 2026\n'
  const MAC = [
    ['sysctl fails', '/usr/sbin/sysctl', new Error()],
    ['sysctl prints something else', '/usr/sbin/sysctl', 'kern.bootsessionuuid: what\n'],
    ['ps fails, is missing or is slow', PS, new Error()],
    ['ps prints nothing', PS, ''],
    ['ps prints no process 1', PS, GOOD_PS.split('\n').slice(1).join('\n') + ROW_100],
    ['ps does not print the caller', PS, `${GOOD_PS.split('\n')[0]}\n${ROW_100}`],
    ['ps prints a message too', PS, `ps: warning\n${GOOD_PS}${ROW_100}`],
    ['ps prints a process twice', PS, GOOD_PS + ROW_100 + ROW_100],
    ['ps prints another date form', PS, `${GOOD_PS}  100     1   100  1000  1000 S    30 Nov 17:01:40 2026\n`],
    ['ps prints no date', PS, `${GOOD_PS}  100     1   100  1000  1000 S\n`],
    ['ps misses a column', PS, `${GOOD_PS}  100     1   100  1000 S    Mon Nov 30 17:01:40 2026\n`],
  ]
  it.each(MAC)('[fixture] macOS: %s: cannot read', (_name, what, answer) => {
    const w = world({ patch: answers(what, answer) }, 'darwin')
    w.add({ pid: 100 })
    expectUnread(w)
  })

  it('[fixture] macOS: the same two ps rows with a good third one are read', () => {
    const w = world({ patch: answers(PS, GOOD_PS + ROW_100) }, 'darwin')
    expect(api.identity(100, w)).toEqual({
      is: 'running', pid: 100, bootId: BOOT, start: 'Mon Nov 30 17:01:40 2026', group: 100, uid: 1000,
    })
  })

  const LSOF = (rest) => `p100\nfcwd\ntDIR\nn/tmp\n${rest}`
  const MAC_PORTS = [
    ['IPv4, IPv6 and every address', LSOF('f5\ntIPv4\nPTCP\nn*:80\nf6\ntIPv6\nPTCP\nn[::1]:8080\nf7\ntIPv4\nPUDP\nn*:53\n'), [80, 8080, 53]],
    ['connections and unbound sockets', LSOF('f5\ntIPv6\nPTCP\nn[::1]:80->[::1]:99\nf6\ntIPv4\nPUDP\nn*:*\n'), []],
    ['a file whose name looks like a port', LSOF('f5\ntREG\nn/tmp/x:80\n'), []],
    ['a port it cannot read', LSOF('f5\ntIPv4\nPTCP\nn*:http\n'), null],
    ['a socket without a protocol', LSOF('f5\ntIPv4\nn*:80\n'), null],
    ['a socket without a name', LSOF('f5\ntIPv4\nPTCP\n'), null],
    ['another process', LSOF('').replace('p100', 'p101'), null],
    ['two processes', `${LSOF('')}p101\nfcwd\n`, null],
    ['no working folder', 'p100\nf5\ntIPv4\nPTCP\nn*:80\n', null],
    ['files it could not list', LSOF('fNOFD\nn/proc/100/fd\n'), null],
    ['an unknown field', LSOF('zwhat\n'), null],
    ['nothing', '', null],
  ]
  it.each(MAC_PORTS)('[fixture] macOS: lsof prints %s', (_name, text, ports) => {
    const w = world({ patch: answers('/usr/sbin/lsof', text) }, 'darwin')
    w.add({ pid: 100 })
    expect(api.listeners(100, w)).toMatchObject(ports === null ? { is: 'cannot read' } : { is: 'read', ports })
  })

  it('[real] a tool gets a fixed environment and no shell; a missing, failing or slow one gives nothing', () => {
    const { tool } = api.SYSTEM
    const node = process.execPath
    const ran = tool(node, ['-p', 'JSON.stringify([process.env.LC_ALL, process.env.TZ, process.env.HOME, process.argv[1]])', '$(id);'])
    expect(JSON.parse(ran?.text ?? '')).toEqual(['C', 'UTC', null, '$(id);'])
    expect(tool('/nowhere/ps', [])).toBeNull()
    expect(tool(node, ['-e', 'console.log(1); process.exit(1)'])).toBeNull()
    expect(tool(node, ['-e', 'console.log(1); setTimeout(() => {}, 20000)'], 1000)).toBeNull()
  })

  it('[real] on this system, this process is read with its group, and a PID past the limit is gone', () => {
    const me = api.identity(process.pid)
    expect(me).toMatchObject({ is: 'running', pid: process.pid, uid: process.getuid?.() })
    const members = api.groupMembers(me.group).members ?? []
    expect(members.find((m) => m.pid === process.pid)).toMatchObject({ start: me.start, group: me.group })
    expect(api.listeners(process.pid).is).toBe('read')
    expect(api.identity(2 ** 30)).toEqual({ is: 'gone' })
    expect(api.groupEmpty(2 ** 30)).toBe('yes')
  })
})

// ── the stop rule: DW-4 to DW-7 ──────────────────────────────────────────────

const TERM = (...pids) => pids.map((pid) => [pid, 'SIGTERM'])
const KILL = (...pids) => pids.map((pid) => [pid, 'SIGKILL'])
const STANDING = { standingServices: [{ port: 5432, name: 'db' }] }
const FORCE = { standingServices: [], force: true }

/** stopMembers on a made-up system: it is always passed, so the real one is never used. */
function stop(w, leader = w.id(100), options = { standingServices: [] }) {
  if (!(w instanceof World)) throw new Error('a fixture test needs its World')
  return api.stopMembers(leader, options, w)
}

/** Group 100: its leader, and its child 101. 200 is another group. */
function family(platform = 'linux') {
  const w = world({}, platform)
  w.add({ pid: 100, name: 'server' })
  w.add({ pid: 101, parent: 100, group: 100, name: 'worker' })
  w.add({ pid: 200 })
  return w
}
/** Runs `act` just before the nth listing of all processes (on macOS, the nth `ps`, which also gives identities). */
function beforeListing(w, nth, act) {
  let count = 0
  w.patch = (what) => {
    if ((what === '/proc' || what.startsWith('/bin/ps -A')) && ++count === nth) act()
    return undefined
  }
}
/** Runs `act` once, at the first sleep after the clock reaches `ms`. */
function atTime(w, ms, act) {
  let done = false
  w.onSleep = () => {
    if (done || w.clock < ms) return
    done = true
    act()
  }
}
const pids = (stopped) => stopped.left?.map((member) => member.pid)

describe('identity', () => {
  it.each(BOTH)('[fixture] %s: a program that changed its name or title is still stopped', async (platform) => {
    const w = family(platform)
    const leader = w.id(100)
    w.get(100).name = 'another program'
    expect(await stop(w, leader)).toMatchObject({ is: 'stopped', left: [] })
    expect(w.signals).toEqual(TERM(100, 101))
  })

  it.each(BOTH)('[fixture] %s: another start time is "pid reused", another boot id "already gone": no signal', async (platform) => {
    const w = family(platform)
    expect(await stop(w, { ...w.id(100), start: startOf(platform, 7) })).toEqual({ is: 'pid reused', left: [] })
    const otherBoot = { ...w.id(100), bootId: BOOT.replace('0', '9') }
    expect(await stop(w, otherBoot)).toEqual({ is: 'already gone', left: [] })
    expect(await stop(w, { ...otherBoot, start: '7' }), 'the boot id comes first').toEqual({ is: 'already gone', left: [] })
    expect(w.signals).toEqual([])
  })

  it.each(BOTH)('[fixture] %s: a leader of another user, or now in another group, is refused: no signal', async (platform) => {
    const other = family(platform)
    other.get(100).uid += 1
    expect(await stop(other)).toMatchObject({ is: 'refused', why: 'it belongs to another user' })
    const moved = family(platform)
    const leader = moved.id(100)
    moved.get(100).group = 200
    expect(await stop(moved, leader)).toMatchObject({ is: 'refused', why: 'it is in another group now' })
    expect([...other.signals, ...moved.signals]).toEqual([])
    // another start time means another process, so whose it is does not matter
    expect(await stop(other, { ...other.id(100), start: startOf(platform, 7) })).toMatchObject({ is: 'pid reused' })
  })

  const good = { pid: 100, group: 100, bootId: BOOT, start: '100' }
  const BAD_LEADERS = [
    ['nothing', undefined],
    ['null', null],
    ['a PID alone', 100],
    ...[0, 1, -1, -100, 1.5, NaN, '100'].map((pid) => [`PID ${String(pid)} (${typeof pid})`, { ...good, pid, group: pid }]),
    ['a member that is not the leader', { ...good, pid: 101 }],
    ['no boot id', { ...good, bootId: undefined }],
    ['an empty boot id', { ...good, bootId: '' }],
    ['a start time that is a number', { ...good, start: 100 }],
    ['an empty start time', { ...good, start: '' }],
  ]
  it.each(BAD_LEADERS)('[fixture] the leader is %s: refused before anything is read', async (_name, leader) => {
    const w = family()
    let reads = 0
    w.patch = () => void (reads += 1)
    const refused = await api.stopMembers(leader, { standingServices: [] }, w)
    expect(refused).toEqual({ is: 'refused', why: 'this is not a group leader that can be stopped', left: null })
    expect([w.signals, reads]).toEqual([[], 0])
  })

  const BAD_OPTIONS = [undefined, null, {}, { force: true }, ...[null, {}, 5432, '5432', [5432], [null], [{ port: '5432' }], [{ port: 0 }]].map((standingServices) => ({ standingServices }))]
  it.each(BAD_OPTIONS.map((options) => [JSON.stringify(options) ?? 'undefined', options]))(
    '[fixture] the options are %s: refused, never read as an empty list',
    async (_name, options) => {
      const w = family()
      const refused = await api.stopMembers(w.id(100), options, w)
      expect(refused).toEqual({ is: 'refused', why: 'the list of standing services is missing or bad', left: null })
      expect(w.signals).toEqual([])
    },
  )

  it.each([
    ['changes its title', { retitles: true }],
    ['calls exec', { execs: true }],
  ])('[real] a program that %s is still recognised and stopped', async (_, plan) => {
    const real = new Real()
    const { system, sent } = checked(real, repo())
    const [program, args] = real.program(plan)
    expect(await api.main([...RUN, '--', program, ...args], system)).toBe(0)
    const [pid, ...more] = await real.ready()
    expect([system.text, more]).toEqual([`state folder: ${real.state}\n${pid}\n`, []])
    const name = basename(program)
    expect(JSON.parse(ledgerOf(real))).toMatchObject({ pid, group: pid, program: name })
    expect(name, 'what run started').toBe(plan.execs ? 'sh' : NODE)
    if (plan.retitles) await until(() => lookCommand(pid)?.startsWith(TITLE) === true)
    else expect(lookCommand(pid), 'what the shell became').toBe([process.execPath, ...args.slice(3)].join(' '))

    system.text = ''
    expect(await api.main(['finish', '--story', '99.2'], system)).toBe(0)
    expect(withoutContainers(system.text)).toBe(finished(real, `server ${name} ${pid}: stopped`).stdout)
    expect(sent).toEqual([{ pid, name: 'SIGTERM', at: expect.any(Number) }])
    expect(look(pid)).toBe('ended')
  }, REAL_LIMIT)
})

describe('groups', () => {
  it.each(BOTH)('[fixture] %s: the leader and its child each get one SIGTERM, and no one else gets any', async (platform) => {
    const w = family(platform)
    expect(await stop(w)).toMatchObject({ is: 'stopped', left: [] })
    expect(w.signals).toEqual(TERM(100, 101))
    expect([...w.procs.keys()]).toEqual([1, PARENT, CALLER, 200])
  })

  it.each(BOTH)('[fixture] %s: what ignores SIGTERM is named after 10 seconds, with one SIGTERM and no SIGKILL', async (platform) => {
    const w = family(platform)
    w.get(101).ignores = true
    const worker = { ...w.id(101), name: 'worker' }
    expect(await stop(w)).toMatchObject({ is: 'still running', left: [worker] })
    expect(w.signals).toEqual(TERM(100, 101))
    expect(w.clock).toBeGreaterThanOrEqual(10_000)
    expect(w.clock).toBeLessThan(10_500)
  })

  it('[fixture] what takes a while to end is waited for, and no longer than that', async () => {
    const w = family()
    w.get(100).ignores = true
    atTime(w, 5_000, () => w.procs.delete(100))
    expect(await stop(w)).toMatchObject({ is: 'stopped', left: [] })
    expect(w.signals).toEqual(TERM(100, 101))
    expect(w.clock).toBeLessThan(5_500)
  })

  it.each(BOTH)('[fixture] %s: a child started during the stop is stopped while an earlier member is listed', async (platform) => {
    const w = family(platform)
    w.get(101).ignores = true
    // 102 is listed with 101, and 103 only with 102, which was itself found late
    w.onSignal = (pid) => {
      if (pid === 100) w.add({ pid: 102, group: 100, ignores: true })
    }
    atTime(w, 3_000, () => {
      w.procs.delete(101)
      w.add({ pid: 103, group: 100 })
    })
    expect(pids(await stop(w))).toEqual([102])
    expect(w.signals).toEqual(TERM(100, 101, 102, 103))
  })

  it.each(BOTH)('[fixture] %s: a new member listed with no earlier one gets no signal, then or later', async (platform) => {
    const w = family(platform)
    const leader = { ...w.get(100) }
    w.onSignal = (pid) => {
      if (pid === 101) w.add({ pid: 150, group: 100 })
    }
    // even when an earlier identity is listed again
    atTime(w, 2_000, () => void (w.add(leader), w.add({ pid: 151, group: 100 })))
    const stopped = await stop(w)
    expect(stopped.is).toBe('still running')
    expect(pids(stopped)?.sort()).toEqual([100, 150, 151])
    expect(w.signals).toEqual(TERM(100, 101))
  })

  it('[fixture] an empty listing ends it: nothing that takes the number afterwards is signalled', async () => {
    const w = family()
    w.get(101).ignores = true
    atTime(w, 1_000, () => {
      w.procs.delete(101)
      // "none" is listed twice: the second listing holds a stranger
      beforeListing(w, 2, () => w.add({ pid: 160, group: 100 }))
    })
    expect(await stop(w)).toMatchObject({ is: 'still running', left: [{ pid: 160 }] })
    expect(w.signals).toEqual(TERM(100, 101))
  })

  it.each(BOTH)('[fixture] %s: the leader is gone, or a zombie: its child is named and gets no signal', async (platform) => {
    for (const lose of [(w) => void w.procs.delete(100), (w) => void (w.get(100).ended = true)]) {
      const w = family(platform)
      const leader = w.id(100)
      lose(w)
      expect(await stop(w, leader, FORCE)).toMatchObject({ is: 'leader gone', left: [{ pid: 101, name: 'worker' }] })
      w.procs.delete(101)
      expect(await stop(w, leader)).toEqual({ is: 'already gone', left: [] })
      expect([w.signals, w.clock]).toEqual([[], 0])
    }
  })

  it('[fixture] the leader ends just before the first listing: its child gets no signal', async () => {
    const w = family()
    beforeListing(w, 1, () => w.procs.delete(100))
    expect(await stop(w)).toMatchObject({ is: 'leader gone', left: [{ pid: 101 }] })
    expect(w.signals).toEqual([])
  })

  // each happens after the listing and before that member's own signal
  const CHANGES = [
    ['its PID is used again', (w) => void (w.get(101).start = startOf(w.platform, 7))],
    ['it is in another group', (w) => void (w.get(101).group = 200)],
    ['it has another user', (w) => void (w.get(101).uid += 1)],
    ['it is a zombie', (w) => void (w.get(101).ended = true)],
    ['it cannot be read', (w) => void (w.patch = (what) => (/^\/proc\/101\/|^\/bin\/ps -A/.test(what) ? fsError('EACCES') : undefined))],
  ]
  const CASES = CHANGES.flatMap(([name, change]) => BOTH.map(([platform]) => [platform, name, change]))
  it.each(CASES)('[fixture] %s: checked again before its SIGTERM: %s', async (platform, _name, change) => {
    const w = family(platform)
    w.onSignal = (pid) => void (pid === 100 && change(w))
    await stop(w)
    expect(w.signals).toEqual(TERM(100))
  })
  it.each(CASES)('[fixture] %s: checked again before its SIGKILL: %s', async (platform, _name, change) => {
    const w = family(platform)
    w.get(100).ignores = w.get(101).ignores = true
    w.onSignal = (pid, name) => void (pid === 100 && name === 'SIGKILL' && change(w))
    await stop(w, w.id(100), FORCE)
    expect(w.signals).toEqual([...TERM(100, 101), [100, 'SIGKILL']])
  })

  it('[fixture] a member of another user is named and gets no signal, not even with force', async () => {
    const w = family()
    w.get(101).uid += 1
    expect(await stop(w, w.id(100), FORCE)).toMatchObject({ is: 'still running', left: [{ pid: 101 }] })
    expect(w.signals).toEqual(TERM(100))
  })

  const UNREAD = [
    ['linux', 'the boot id', /boot_id$/],
    ['linux', 'the leader', /^\/proc\/100\/stat$/],
    ['linux', 'another process, which may be a member', /^\/proc\/200\/stat$/],
    ['linux', 'the list of processes', /^\/proc$/],
    ['linux', "the caller's parent", /^\/proc\/800\/status$/],
    ['darwin', 'the boot id', /sysctl/],
    ['darwin', 'the processes', /^\/bin\/ps -A/],
  ]
  it.each(UNREAD)('[fixture] %s: %s cannot be read: no signal, and it is never gone or stopped', async (platform, _name, what) => {
    const w = family(platform)
    w.patch = (read) => (what.test(read) ? fsError('EACCES') : undefined)
    expect(await stop(w, w.id(100), FORCE)).toMatchObject({ is: 'cannot read', left: null })
    const leader = w.id(100)
    w.procs.delete(100)
    if (!/leader/.test(_name)) expect(await stop(w, leader, FORCE)).toMatchObject({ is: 'cannot read', left: null })
    expect(w.signals).toEqual([])
  })

  const TOOLS = [
    ['sysctl', 'cannot read', /^\/usr\/sbin\/sysctl /],
    ['ps', 'cannot read', /^\/bin\/ps -A /],
    ['lsof', 'cannot check ports', /^\/usr\/sbin\/lsof /],
  ]
  const ODD = [['missing, slow or failing', new Error()], ['silent', ''], ['odd', 'what?\n\n']]
  it.each(TOOLS.flatMap(([tool, is, what]) => ODD.map(([how, text]) => [tool, how, is, what, text])))(
    '[fixture] macOS: %s is %s: "%s", and no signal, not even with force',
    async (_tool, _how, is, what, text) => {
      const w = family('darwin')
      w.patch = (call) => (what.test(call) ? text : undefined)
      expect((await stop(w, w.id(100), { ...STANDING, force: true })).is).toBe(is)
      expect(w.signals).toEqual([])
    },
  )

  it.each(ODD)('[fixture] macOS: the ps that gives a name is %s: only the name changes', async (_how, text) => {
    const w = family('darwin')
    w.get(101).ignores = true
    w.patch = (call) => (call.includes('ucomm=') ? text : undefined)
    const stopped = await stop(w)
    expect([stopped.is, stopped.left?.map(({ pid, name }) => [pid, name])]).toEqual(['still running', [[101, text === 'what?\n\n' ? 'what?' : '']]])
    expect(w.signals).toEqual(TERM(100, 101))
  })

  it('[fixture] a leader that cannot be read is never gone, even when its group is then empty', async () => {
    const w = family()
    const leader = w.id(100)
    w.patch = (what) => {
      if (what !== '/proc/100/stat') return undefined
      w.procs.delete(100)
      w.procs.delete(101)
      return fsError('EIO')
    }
    expect(await stop(w, leader)).toEqual({ is: 'cannot read', why: 'process 100', left: null })
    expect(w.signals).toEqual([])
  })

  it.each(BOTH)('[fixture] %s: the members can no longer be read: no more signals, and never "stopped"', async (platform) => {
    const w = family(platform)
    w.onSignal = (pid) => {
      if (pid === 101) w.patch = (what) => (/^\/proc$|^\/bin\/ps -A/.test(what) ? fsError('EACCES') : undefined)
    }
    expect(await stop(w, w.id(100), FORCE)).toMatchObject({ is: 'cannot read', left: null })
    expect(w.signals).toEqual(TERM(100, 101))
  })

  it('[fixture] one listing that cannot be read is neither empty nor the end', async () => {
    const w = family()
    w.get(101).ignores = true
    let blind = false
    w.patch = (what) => (blind && what === '/proc' ? fsError('EIO') : undefined)
    w.onSleep = () => {
      blind = w.clock <= 1_000
      if (w.clock === 1_100) w.add({ pid: 102, group: 100 })
    }
    expect(pids(await stop(w))).toEqual([101])
    expect(w.signals).toEqual(TERM(100, 101, 102))
  })

  it('[fixture] a signal that fails is not sent again, and the others still get theirs', async () => {
    const w = family()
    const send = w.signal
    w.signal = (pid, name) => {
      if (pid !== 100) return send(pid, name)
      w.signals.push([pid, name])
      throw fsError('EPERM')
    }
    expect(await stop(w)).toMatchObject({ is: 'still running', left: [{ pid: 100 }] })
    expect(w.signals).toEqual(TERM(100, 101))
  })

  // Nothing here depends on timing. The leader gets the only signal of the first round. Then it starts its child, and
  // stays until the helper has recorded it. `sleep` only waits for the child's report and records nothing, so the
  // next listing holds both. The checked `signal` then records the child before it checks and sends its SIGTERM.
  // If `sleep` recorded it, the leader could end before that listing, and the child would rightly get no signal.
  it('[real] a child that the program starts during the stop is stopped too', async () => {
    const real = new Real()
    const { system, sent } = checked(real, repo())
    const [program, args] = real.program({ late: {} })
    expect(await api.main([...RUN, '--', program, ...args], system)).toBe(0)
    const [pid, ...more] = await real.ready()
    expect([more, real.records.size]).toEqual([[], 1])
    const { sleep: wait } = system
    system.sleep = async (ms) => {
      await until(() => readdirSync(real.dir).filter((file) => /^report-\d+$/.test(file)).length === 2)
      await wait(ms)
    }

    system.text = ''
    expect(await api.main(['finish', '--story', '99.2'], system)).toBe(0)
    expect(withoutContainers(system.text)).toBe(finished(real, `server ${NODE} ${pid}: stopped`).stdout)
    const [late, ...others] = [...real.records.values()].filter((one) => one.pid !== pid)
    expect([late, others]).toEqual([expect.objectContaining({ group: pid, parent: pid, name: 's2' }), []])
    expect(sent.map((one) => [one.pid, one.name])).toEqual([[pid, 'SIGTERM'], [late.pid, 'SIGTERM']])
    expect([look(pid), look(late.pid)]).toEqual(['ended', 'ended'])
  }, REAL_LIMIT)
})

describe('standing services', () => {
  // E1. The open file that can't be read (number 2 here) can be the standing port's own socket, so it is never "no ports".
  // A file that was closed just now (ENOENT) is another answer: see the suite "facts". Each check is a test of its own
  // (L18), so a broken copy must fail each one by itself.
  const LOCKED = ['EACCES', 'EPERM', 'EIO'].flatMap((code) => [0, 1, 2].map((fd) => [code, fd]))
  const locked = (code, fd) => {
    const w = inRepo('linux', STANDING)
    w.get(101).ports = [5432]
    expect(w.readLink('/proc/101/fd/2')).toBe('socket:[75432]')
    w.patch = (what) => (what === `/proc/101/fd/${fd}` ? fsError(code) : undefined)
    return w
  }
  const finishLocked = async (code, fd) => {
    const w = locked(code, fd)
    const { bootId, start } = w.id(100)
    const entry = { id: 'one', repo: join(w.dir, '.git'), story: '99.2', kind: 'server', pid: 100, group: 100, bootId, start }
    api.appendLine(api.openState(w), LEDGER, { ...entry, program: 'prog', ports: [], stack: null, at: 'now' })
    return { w, ...(await command(w, FINISH)) }
  }

  it.each(LOCKED.flatMap(([code, fd]) => [false, true].map((force) => [code, fd, force])))(
    '[fixture] linux: %s for open file %i alone: stopMembers leaves its group alone (force: %s)',
    async (code, fd, force) => {
      const w = locked(code, fd)
      const { is, why } = await stop(w, w.id(100), { ...STANDING, force })
      expect([is, why, w.signals]).toEqual(['cannot check ports', 'the ports of process 101', []])
    },
  )

  it.each(LOCKED)('[fixture] linux: %s for open file %i alone: listeners cannot read its ports', (code, fd) => {
    expect(api.listeners(101, locked(code, fd))).toEqual({ is: 'cannot read', why: 'the ports of process 101' })
  })

  it.each(LOCKED)('[fixture] linux: %s for open file %i alone: finish names its group, counts it and exits 1', async (code, fd) => {
    const { w, status, stdout } = await finishLocked(code, fd)
    expect([status, w.signals], stdout).toEqual([1, []])
    expect(stdout).toContain('skipped: cannot check ports (the ports of process 101)')
    expect(stdout).toContain(`\n${notDone(1)}\n`)
  })

  // For files 0 and 1 the broken script still reads the standing port, and "standing service" keeps the entry open too
  it.each(LOCKED)('[fixture] linux: %s for open file %i alone: the entry stays open after finish', async (code, fd) => {
    const { w } = await finishLocked(code, fd)
    expect(lines(w), 'the entry stays open').toHaveLength(1)
  })

  it.each(BOTH.flatMap(([platform]) => [100, 101].map((pid) => [platform, pid])))(
    '[fixture] %s: process %i listens on a standing port: the whole group is left alone, with or without its leader',
    async (platform, pid) => {
      const w = family(platform)
      w.get(pid).ports = [8080, 5432]
      const leader = w.id(100)
      const stopped = await stop(w, leader, { ...STANDING, force: true })
      expect(stopped.is).toBe('standing service')
      expect(pids(stopped)).toEqual([100, 101])
      if (pid === 101) {
        w.procs.delete(100)
        expect(await stop(w, leader, STANDING)).toMatchObject({ is: 'standing service', left: [{ pid: 101 }] })
      }
      expect([w.signals, w.clock]).toEqual([[], 0])
    },
  )

  it.each(BOTH)('[fixture] %s: other ports do not protect a group', async (platform) => {
    const w = family(platform)
    w.get(100).ports = [5433]
    w.get(200).ports = [5432]
    expect(await stop(w, w.id(100), STANDING)).toMatchObject({ is: 'stopped' })
  })

  it('[fixture] a UDP socket with no peer on a standing port protects its group (L2)', async () => {
    const w = family()
    w.patch = (what) =>
      what === '/proc/101/net/udp'
        ? `  sl  local_address rem_address   st\n   1: 00000000:${hex(5432)} 00000000:0000 07 00000000:00000000 00:00000000 00000000  1000        0 99 2 0000 0\n`
        : undefined
    expect(await stop(w, w.id(100), STANDING)).toMatchObject({ is: 'standing service' })
    expect(w.signals).toEqual([])
  })

  it.each(BOTH)('[fixture] %s: sockets that cannot be read: "cannot check ports", but with an empty list none are read', async (platform) => {
    const w = family(platform)
    w.get(101).ports = null
    const stopped = await stop(w, w.id(100), { ...STANDING, force: true })
    expect(stopped.is).toBe('cannot check ports')
    expect(pids(stopped)).toEqual([100, 101])
    expect(w.signals).toEqual([])
    w.get(100).ports = [5432]
    expect((await stop(w, w.id(100), STANDING)).is, 'a port that can be read still counts').toBe('standing service')
    const read = []
    w.patch = (what) => void (/\/fd|\/net\/|lsof/.test(what) && read.push(what))
    expect(await stop(w)).toMatchObject({ is: 'stopped' })
    expect(read).toEqual([])
  })

  it('[fixture] a member that appears while the ports are read is checked too', async () => {
    const w = family()
    let added = false
    w.patch = (what) => {
      if (what !== '/proc/101/fd' || added) return undefined
      added = true
      w.add({ pid: 102, group: 100, ports: [5432] })
      return undefined
    }
    expect(await stop(w, w.id(100), STANDING)).toMatchObject({ is: 'standing service' })
    expect(w.signals).toEqual([])
  })

  it('[fixture] members that keep changing: "cannot check ports"', async () => {
    const w = family()
    let next = 300
    w.patch = (what) => void (what === '/proc' && w.add({ pid: next++, group: 100 }))
    expect(await stop(w, w.id(100), STANDING)).toMatchObject({ is: 'cannot check ports', why: 'its members keep changing' })
    expect(w.signals).toEqual([])
  })

  it.each(BOTH)('[fixture] %s: the ports are checked before each round, and before SIGKILL', async (platform) => {
    const late = family(platform)
    late.get(100).ignores = true
    late.onSignal = (pid) => void (pid === 101 && late.add({ pid: 102, group: 100, ports: [5432] }))
    expect(await stop(late, late.id(100), STANDING)).toMatchObject({ is: 'standing service' })
    expect(late.signals).toEqual(TERM(100, 101))

    for (const ports of [[5432], null]) {
      const w = family(platform)
      w.get(100).ignores = true
      const server = w.get(100)
      w.onSleep = () => void (w.clock >= 10_000 && (server.ports = ports))
      const stopped = await stop(w, w.id(100), { ...STANDING, force: true })
      expect(stopped).toMatchObject({ is: ports ? 'standing service' : 'cannot check ports', left: [{ pid: 100 }] })
      expect(w.signals).toEqual(TERM(100, 101))
    }
  })

  it('[real] finish leaves a whole group alone when a child in it listens on a standing port', async () => {
    const real = new Real()
    const dir = repo()
    const { system, sent } = checked(real, dir)
    const [program, args] = real.program({ child: { listens: true } })
    expect(await api.main([...RUN, '--', program, ...args], system)).toBe(0)
    const pids = await real.ready()
    const [child, ...more] = pids.filter((one) => real.records.get(one)?.name === 's2')
    const [pid] = pids.filter((one) => one !== child)
    expect([pids.length, more]).toEqual([2, []])
    makeStanding(dir, real.port(child))
    const before = [look(pid), look(child)]
    expect(before).toMatchObject([{ pid, group: pid }, { pid: child, group: pid }])
    const text = ledgerOf(real)

    system.text = ''
    expect(await api.main(['finish', '--story', '99.2'], system)).toBe(0)
    const names = [pid, child].map((one) => `${one} ${lookName(one)}`)
    const line = (...left) => `server ${NODE} ${pid}: skipped: standing service; still there: ${left.join(', ')}`
    expect([names, [...names].reverse()].map((left) => finished(real, line(...left)).stdout)).toContain(withoutContainers(system.text))
    expect([look(pid), look(child)]).toEqual(before)
    expect([sent, ledgerOf(real)], 'nothing is sent, and the entry stays open').toEqual([[], text])

    await closeAll() // only the helper stops them
    expect([look(pid), look(child)]).toEqual(['ended', 'ended'])
  }, REAL_LIMIT)
})

describe('exports', () => {
  /** The caller leads group 900, with 901 in it. */
  function ownGroup(platform) {
    const w = world({}, platform)
    w.add({ pid: 901, parent: CALLER, group: CALLER })
    return w
  }
  it.each(BOTH)('[fixture] %s: stopMembers never signals its caller, even when the caller is the leader', async (platform) => {
    const w = ownGroup(platform)
    const caller = w.id(CALLER)
    const first = await stop(w, caller)
    expect(w.signals).toEqual(TERM(901))
    expect(first).toEqual({ is: 'stopped', left: [] })
    expect(await stop(w, caller), 'nothing but the caller').toEqual({ is: 'already gone', left: [] })
    expect(w.signals).toEqual(TERM(901))

    const forced = ownGroup(platform)
    forced.get(901).ignores = true
    expect(await stop(forced, forced.id(CALLER), FORCE)).toEqual({ is: 'stopped', left: [] })
    expect(forced.signals).toEqual([...TERM(901), [901, 'SIGKILL']])

    const member = family(platform)
    member.get(CALLER).group = 100
    expect(await stop(member, member.id(100), FORCE)).toEqual({ is: 'stopped', left: [] })
    expect(member.signals).toEqual(TERM(100, 101))
  })

  it.each(BOTH)("[fixture] %s: a group that holds one of the caller's parents is refused", async (platform) => {
    for (const ownToo of [false, true]) {
      const w = family(platform)
      w.get(PARENT).group = 100
      if (ownToo) w.get(CALLER).group = 100
      expect(await stop(w, w.id(100), FORCE)).toMatchObject({ is: 'refused', why: 'the group holds this script or one of its parents' })
      expect(w.signals).toEqual([])
    }
    const leads = family(platform)
    expect(await stop(leads, leads.id(PARENT), FORCE)).toMatchObject({ is: 'refused' })
    expect(leads.signals).toEqual([])
  })

  it.each(BOTH)('[fixture] %s: with force, what ignores SIGTERM gets one SIGKILL after 10 seconds', async (platform) => {
    const w = family(platform)
    w.get(101).ignores = true
    let when = 0
    w.onSignal = (_pid, name) => void (name === 'SIGKILL' && (when = w.clock))
    expect(await stop(w, w.id(100), FORCE)).toEqual({ is: 'stopped', left: [] })
    expect(w.signals).toEqual([...TERM(100, 101), [101, 'SIGKILL']])
    expect(when).toBeGreaterThanOrEqual(10_000)
  })

  it.each([[undefined], [false], [1], ['true'], [{}]])('[fixture] force given as %j sends no SIGKILL', async (force) => {
    const w = family()
    w.get(101).ignores = true
    expect(await stop(w, w.id(100), { standingServices: [], force })).toMatchObject({ is: 'still running', left: [{ pid: 101 }] })
    expect(w.signals).toEqual(TERM(100, 101))
  })

  it('[fixture] with force, there is one round of SIGKILL, and what is left 5 seconds later is named', async () => {
    const w = family()
    w.get(101).ignores = true
    const worker = { ...w.get(101) }
    w.onSignal = (_pid, name) => {
      if (name !== 'SIGKILL') return
      w.add(worker) // the kernel has not ended it yet
      w.add({ pid: 102, group: 100 }) // and it has just started this
    }
    expect(pids(await stop(w, w.id(100), FORCE))).toEqual([101, 102])
    expect(w.signals).toEqual([...TERM(100, 101), [101, 'SIGKILL']])
    expect(w.clock).toBeGreaterThanOrEqual(15_000)
    expect(w.clock).toBeLessThan(15_500)
  })

  it('[fixture] with force, a new member listed with no earlier one gets no SIGKILL', async () => {
    const w = family()
    w.onSignal = (pid) => void (pid === 101 && w.add({ pid: 150, group: 100, ignores: true }))
    expect(pids(await stop(w, w.id(100), FORCE))).toEqual([150])
    expect(w.signals).toEqual(TERM(100, 101))
  })

  // L3: SIGKILL is only for what was sent SIGTERM at least 10 seconds earlier
  it.each(BOTH)('[fixture] %s: L3: found at 9 seconds, at 10, or after the SIGKILL: none, and the others are not kept waiting', async (platform) => {
    const w = family(platform)
    w.get(100).ignores = w.get(101).ignores = true
    w.onSleep = () => {
      const late = { 9_000: 102, 10_000: 103, 10_100: 104 }[w.clock]
      if (late !== undefined) w.add({ pid: late, group: 100, ignores: true })
    }
    const when = []
    w.onSignal = () => void when.push(w.clock)
    const stopped = await stop(w, w.id(100), FORCE)
    expect(stopped.is).toBe('still running')
    expect(pids(stopped)).toEqual([102, 103, 104])
    // 103 still gets its SIGTERM, before the SIGKILLs; nothing is signalled after them
    expect(w.signals).toEqual([...TERM(100, 101, 102, 103), ...KILL(100, 101)])
    expect(when).toEqual([0, 0, 9_000, 10_000, 10_000, 10_000])
    expect(w.clock).toBe(15_000)
  })

  it.each([
    ['exactly 10 seconds', 10_001, 0, true],
    ['1 ms less', 10_000, 0, false],
    ['1 ms less, counted from the end of a slow SIGTERM call', 10_001, 1, false],
  ])('[fixture] L3: %s since its own SIGTERM', async (_name, killAt, callTakes, killed) => {
    const w = family()
    w.get(100).ignores = true
    let started = false
    w.onSleep = () => {
      if (!started) {
        started = true
        w.clock = 1
        w.add({ pid: 102, group: 100, ignores: true })
      }
      if (w.clock >= 10_000 && w.clock < 10_100) w.clock = killAt
    }
    w.onSignal = (pid, name) => void (pid === 102 && name === 'SIGTERM' && (w.clock += callTakes))
    expect(pids(await stop(w, w.id(100), FORCE))).toEqual(killed ? [] : [102])
    expect(w.signals).toEqual([...TERM(100, 101, 102), ...KILL(100, ...(killed ? [102] : []))])
  })

  it('[fixture] L3: the first SIGTERMs take long: the 10 seconds count from the last of them, and there is one round', async () => {
    const w = family()
    w.get(100).ignores = w.get(101).ignores = true
    const when = []
    w.onSignal = (_pid, name) => {
      when.push(w.clock)
      if (name === 'SIGTERM') w.clock += 1_000
    }
    expect(await stop(w, w.id(100), FORCE)).toEqual({ is: 'stopped', left: [] })
    expect(w.signals).toEqual([...TERM(100, 101), ...KILL(100, 101)])
    expect(when).toEqual([0, 1_000, 12_000, 12_000])
  })

  it.each([['EPERM'], ['ESRCH']])('[fixture] L3: a SIGTERM call that threw %s is not a SIGTERM: no SIGKILL, and it is named', async (code) => {
    const w = family()
    w.get(100).ignores = true
    const send = w.signal
    w.signal = (pid, name) => {
      if (pid !== 101 || name !== 'SIGTERM') return send(pid, name)
      w.signals.push([pid, name])
      throw fsError(code)
    }
    expect(await stop(w, w.id(100), FORCE)).toMatchObject({ is: 'still running', left: [{ pid: 101 }] })
    expect(w.signals).toEqual([...TERM(100, 101), ...KILL(100)])
    expect(w.clock).toBe(15_000)
  })

  it.each(BOTH.flatMap(([platform]) => [5_000, 10_000].map((ms) => [platform, ms])))(
    '[fixture] %s: L3: its PID is used again at %i ms, in the same group: that is a new member',
    async (platform, ms) => {
      const w = family(platform)
      w.get(100).ignores = w.get(101).ignores = true
      atTime(w, ms, () => void (w.get(101).start = startOf(platform, 777)))
      expect(await stop(w, w.id(100), FORCE)).toMatchObject({ is: 'still running', left: [{ pid: 101, start: startOf(platform, 777) }] })
      expect(w.signals).toEqual([...TERM(100, 101, 101), ...KILL(100)])
    },
  )

  it.each(BOTH)('[fixture] %s: L3: the caller gets no signal, and what it leads is judged the same way', async (platform) => {
    const own = ownGroup(platform)
    own.get(901).ignores = true
    atTime(own, 9_000, () => own.add({ pid: 902, group: CALLER, ignores: true }))
    expect(pids(await stop(own, own.id(CALLER), FORCE))).toEqual([902])
    expect(own.signals).toEqual([...TERM(901, 902), ...KILL(901)])
  })

  it.each(BOTH)('[fixture] %s: L3: just before SIGKILL the group is lost, a member leaves it, or a standing service appears', async (platform) => {
    const at10 = [
      ['still running', [150], (w) => void (w.procs.delete(100), w.procs.delete(101), w.add({ pid: 150, group: 100 }))],
      ['standing service', [100, 101, 102], (w) => void w.add({ pid: 102, group: 100, ports: [5432] })],
      ['cannot check ports', [100, 101, 102], (w) => void w.add({ pid: 102, group: 100, ports: null })],
    ]
    for (const [is, left, change] of at10) {
      const w = family(platform)
      w.get(100).ignores = w.get(101).ignores = true
      atTime(w, 10_000, () => change(w))
      const stopped = await stop(w, w.id(100), { ...STANDING, force: true })
      expect([stopped.is, pids(stopped)]).toEqual([is, left])
      expect(w.signals).toEqual(TERM(100, 101))
    }

    const moved = family(platform)
    moved.get(100).ignores = moved.get(101).ignores = true
    atTime(moved, 10_000, () => void (moved.get(101).group = 200))
    expect(await stop(moved, moved.id(100), FORCE)).toEqual({ is: 'stopped', left: [] })
    expect(moved.signals).toEqual([...TERM(100, 101), ...KILL(100)])
  })

  it.each([[true], [false]])('[fixture] L3: new members keep appearing (force: %s): the time is bounded', async (force) => {
    const w = family()
    w.get(100).ignores = w.get(101).ignores = true
    let next = 1_000
    const told = []
    w.onSleep = () => {
      w.add({ pid: next, group: 100, ignores: true })
      // each is listed at this time, and signalled up to the round of SIGKILL
      if (w.clock < 10_000 || (force && w.clock === 10_000)) told.push(next)
      next += 1
    }
    const stopped = await stop(w, w.id(100), { standingServices: [], force })
    expect(stopped.is).toBe('still running')
    expect(stopped.left).toHaveLength(force ? 150 : 102)
    expect(w.signals).toEqual([...TERM(100, 101, ...told), ...(force ? KILL(100, 101) : [])])
    expect(w.clock).toBe(force ? 15_000 : 10_000)
  })

  it.each([[14_900, true], [60_000, false]])(
    '[fixture] L3: no listing passes the checks from 10 seconds to %i ms: 5 more seconds, and no longer',
    async (until, killed) => {
      const w = family()
      w.get(100).ignores = w.get(101).ignores = true
      let next = 1_000
      w.patch = (what) => {
        if (what === '/proc' && w.clock >= 10_000 && w.clock < until) w.add({ pid: next++, group: 100, ignores: true })
        return undefined
      }
      const worker = { ...w.get(101) }
      w.onSignal = (_pid, name) => void (name === 'SIGKILL' && w.add(worker)) // it takes a while to end
      const stopped = await stop(w, w.id(100), { ...STANDING, force: true })
      expect(stopped.is).toBe(killed ? 'still running' : 'cannot check ports')
      expect(w.signals.filter(([, name]) => name === 'SIGKILL')).toEqual(killed ? KILL(100, 101) : [])
      expect(w.clock).toBe(15_000)
    },
  )

  // Both waits are the script's own 10 seconds. The stand-in must outlive them by far, or its own end could look
  // like the end that SIGKILL makes.
  it('[real] a program that ignores SIGTERM is left by finish, and with force gets one SIGKILL 10 seconds after', async () => {
    const begin = performance.now()
    const real = new Real()
    const { system, sent } = checked(real, repo())
    const [program, args] = real.program({ ignores: true })
    expect(await api.main([...RUN, '--', program, ...args], system)).toBe(0)
    const [pid] = await real.ready()
    const leader = api.identity(pid, system)
    const before = look(pid)
    expect(before).toMatchObject({ pid, group: pid })

    system.text = ''
    expect(await api.main(['finish', '--story', '99.2'], system)).toBe(1)
    expect(performance.now() - sent[0].at).toBeGreaterThanOrEqual(10_000)
    expect(withoutContainers(system.text).split('\n')).toEqual([
      `state folder: ${real.state}`,
      `server ${NODE} ${pid}: skipped: still running; still there: ${pid} ${lookName(pid)}`,
      notDone(1),
      '',
    ])
    expect(look(pid)).toEqual(before)
    expect(sent.map((one) => [one.pid, one.name])).toEqual([[pid, 'SIGTERM']])

    let stopped
    real.allowKill = true // for this call only
    try {
      stopped = await api.stopMembers(leader, { standingServices: [], force: true }, system)
    } finally {
      real.allowKill = false
    }
    expect(stopped).toEqual({ is: 'stopped', left: [] })
    expect(look(pid)).toBe('ended')
    expect(performance.now() - begin, 'it had at least 20 seconds left').toBeLessThan(LIFE_MS - 20_000)
    expect(sent.map((one) => [one.pid, one.name])).toEqual([[pid, 'SIGTERM'], [pid, 'SIGTERM'], [pid, 'SIGKILL']])
    const gaps = sent.slice(1).map((one, i) => one.at - sent[i].at)
    expect(gaps[0]).toBeGreaterThanOrEqual(10_000)
    expect(gaps[1]).toBeGreaterThanOrEqual(10_000)
    expect(gaps[1]).toBeLessThan(15_000)
  }, REAL_LIMIT)

  it('[blocked] the real signal function passes on only a good PID with SIGTERM or SIGKILL', () => {
    const { signal } = api.SYSTEM
    // process.kill is blocked in this process. A PID past every limit proves it first
    expect(() => signal(2 ** 30, 'SIGTERM')).toThrow('process.kill is blocked in these tests')
    expect(kills.splice(0)).toEqual([[2 ** 30, 'SIGTERM']])
    for (const pid of [0, 1, -1, -100, 1.5, NaN, Infinity, 2 ** 60, '100', null, undefined]) {
      expect(() => signal(pid, 'SIGTERM'), String(pid)).toThrow('not a PID that may be signalled')
    }
    for (const name of ['SIGHUP', 'SIGSTOP', 'sigkill', '', 9, 0, undefined]) {
      expect(() => signal(2 ** 30, name), String(name)).toThrow('not a signal that may be sent')
    }
    expect(kills).toEqual([])
    expect(Object.isFrozen(api.SYSTEM)).toBe(true)
  })
})

// ── the commands: DW-1 to DW-3 ───────────────────────────────────────────────

const SECRET = 'tok-5ecret' // it stands for a token in the program's arguments: nothing may show it
const START = [...RUN, '--port', '3000', '--port', '3001', '--', '/opt/bin/server', '--token', SECRET]
const FINISH = ['finish', '--story', '99.2']

const ledgerText = (w) => readFileSync(join(w.state, LEDGER), 'utf8')
const lines = (w) => ledgerText(w).split('\n').slice(0, -1).map((text) => JSON.parse(text))

/** Runs a command on a made-up system: its exit code and what it printed, without the line that names the folder. */
async function command(w, args) {
  w.stdout = w.stderr = ''
  const status = await api.main(args, w)
  const first = `state folder: ${w.state}\n`
  expect(w.stdout.startsWith(first), 'the folder is named first').toBe(true)
  expect(w.stdout + w.stderr + ledgerText(w), 'no argument is ever shown').not.toContain(SECRET)
  return { status, stdout: withoutContainers(w.stdout.slice(first.length)), stderr: w.stderr }
}
/** A made-up system in a repo with these settings. */
const inRepo = (platform = 'linux', settings = {}) => Object.assign(family(platform), { dir: repo(settings) })

describe('recording', () => {
  it.each([[64 * 1024 * 1024 + 1], [2 ** 40]])('[fixture] --log has no size limit: %i bytes (L4)', async (size) => {
    const w = inRepo()
    const log = join(w.dir, 'big.log')
    writeFileSync(log, 'before\n', { mode: 0o600 })
    const ran = await withSize(log, size, () => command(w, [...RUN, '--log', log, '--', 'server']))
    expect(ran).toEqual({ status: 0, stdout: '5000\n', stderr: '' })
    expect([w.started.length, readFileSync(log, 'utf8')]).toEqual([1, 'before\n'])
  })

  // N2. A path that was given, and the name of a process that is left
  const ODD_NAME = 'a\u001b[2J\u202e\u2028é'
  const SHOWN = 'a\\x1b[2J\\u202e\\u2028é'
  it('[fixture] an error escapes the path of the log', async () => {
    const w = inRepo()
    writeFileSync(join(w.dir, ODD_NAME), '')
    chmodSync(join(w.dir, ODD_NAME), 0o644)
    const { status, stderr } = await command(w, [...RUN, '--log', ODD_NAME, '--', 'server'])
    expect([status, stderr]).toEqual([1, `run-ledger: ${w.dir}/${SHOWN} has a looser mode than 600\n`])
    expect(w.started).toEqual([])
  })
  it('[fixture] an error escapes the name of a process that is left', async () => {
    const w = inRepo()
    w.onStart = (pid) => {
      Object.assign(w.get(pid), { name: ODD_NAME, ignores: true })
      chmodSync(join(w.state, LEDGER), 0o640)
    }
    const { status, stderr } = await command(w, START)
    const said = `run-ledger: process 5000 could not be recorded: skipped: still running; still there: 5000 ${SHOWN}`
    expect([status, stderr.trimEnd().split('\n').at(-1)]).toEqual([1, said])
  })

  it.each(BOTH)('[fixture] %s: run starts the program, adds one line and prints the PID', async (platform) => {
    const w = inRepo(platform)
    let before = ''
    w.onStart = () => void (before = `${ledgerText(w)}${modeOf(join(w.state, LEDGER)).toString(8)}`)
    expect(await command(w, START)).toEqual({ status: 0, stdout: '5000\n', stderr: '' })
    expect(before, 'the ledger was opened first, and was empty').toBe('600')
    expect(w.started).toEqual([{ program: '/opt/bin/server', args: ['--token', SECRET], output: 'ignore', cwd: w.dir }])
    const [entry, ...more] = lines(w)
    expect(more).toEqual([])
    expect(Object.keys(entry)).toEqual(['id', 'repo', 'story', 'kind', 'pid', 'group', 'bootId', 'start', 'program', 'ports', 'stack', 'at'])
    expect(entry).toMatchObject({
      repo: join(w.dir, '.git'), story: '99.2', kind: 'server', pid: 5000, group: 5000, bootId: BOOT,
      start: startOf(platform, 5000), program: 'server', ports: [3000, 3001], stack: null,
    })
    expect(entry.id).toMatch(/^[0-9a-f]{8}-[0-9a-f-]{27}$/)
    expect(new Date(String(entry.at)).toISOString()).toBe(entry.at)
    expect(w.signals).toEqual([])
  })

  it('[fixture] arguments that a shell would act on reach the program as they are (L7)', async () => {
    const w = inRepo()
    const args = ['$(id)', '`id`', '; id', '| id', '> x', '&', '*', '~', "'", '"', '\\', 'a\nb', '', '--', '--story']
    expect((await command(w, [...RUN, '--', '/opt/a b;c', ...args])).status).toBe(0)
    expect(w.started).toEqual([{ program: '/opt/a b;c', args, output: 'ignore', cwd: w.dir }])
    expect(lines(w)[0].program).toBe('a b;c')
  })

  it('[blocked] the script starts only git, a tool and the program, each from a list of arguments and without a shell (L7)', () => {
    // only its text is read: nothing is started
    const code = readFileSync(SCRIPT, 'utf8')
    const calls = code.match(/(?<![.\w])(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\([^,)\n]*, [^,\n]/g) ?? []
    // story 104.5 adds the repo's own database hooks, run as every kit runner of commands.* runs them, and docker
    expect(calls.filter((call) => !call.startsWith("spawnSync('git', ["))).toEqual([
      'spawnSync(file, a', 'spawn(program, a', "spawnSync('/bin/bash', [", "spawnSync('docker', a",
    ])
    expect(code).toContain("spawn(program, args, { cwd, detached: true, shell: false, stdio: ['ignore', output, output] })")
    expect(code.match(/\bshell:.{6}/g)).toEqual(['shell: false'])
    expect(code.match(/from 'node:child_process'/g)).toHaveLength(1)
  })

  it.each(BOTH)('[fixture] %s: a program that has already ended is recorded, and finish says it is gone', async (platform) => {
    const w = inRepo(platform)
    w.onStart = (pid) => void (w.get(pid).ended = true)
    expect(await command(w, START)).toEqual({ status: 0, stdout: '5000\n', stderr: '' })
    w.add({ pid: 5001, group: 5000, name: 'child' })
    const left = 'skipped: leader gone; still there: 5001 child'
    expect(await command(w, FINISH)).toEqual({ status: 1, stdout: `server server 5000: ${left}\n${notDone(1)}\n`, stderr: '' })
    w.procs.delete(5000)
    w.procs.delete(5001)
    expect((await command(w, FINISH)).stdout).toBe('server server 5000: already gone\n0 left running (state folder overridden)\n')
    expect(w.signals).toEqual([])
  })

  it('[fixture] a program that cannot start records nothing', async () => {
    const w = inRepo()
    const run = await command(w, [...RUN, '--', 'missing', SECRET])
    expect(run).toEqual({ status: 1, stdout: '', stderr: 'run-ledger: the program could not be started\n' })
    expect(ledgerText(w)).toBe('')
  })

  it.each(BOTH)('[fixture] %s: nothing starts when this system cannot be read', async (platform) => {
    const w = inRepo(platform)
    w.patch = (what) => (/^\/proc\/900\/stat$|^\/bin\/ps/.test(what) ? fsError('EACCES') : undefined)
    const run = await command(w, START)
    expect(run).toEqual({ status: 1, stdout: '', stderr: 'run-ledger: cannot read process 900, so nothing was started\n' })
    expect([w.started, ledgerText(w)]).toEqual([[], ''])
  })

  const UNSURE = [
    ['cannot be read', (w) => void (w.patch = (what) => (/^\/proc\/5000\/|^\/bin\/ps/.test(what) ? fsError('EACCES') : undefined))],
    ['is already gone', (w) => void w.procs.delete(5000)],
    ['does not lead its own group', (w) => void (w.get(5000).group = CALLER)],
  ]
  it.each(UNSURE.flatMap(([name, spoil]) => BOTH.map(([platform]) => [platform, name, spoil])))(
    '[fixture] %s: the new process %s: it is named, not recorded and not signalled',
    async (platform, _name, spoil) => {
      const w = inRepo(platform)
      w.onStart = () => spoil(w)
      const run = await command(w, START)
      const why = 'run-ledger: process 5000 was started, but it could not be identified: it is not recorded, and was left as it is\n'
      expect(run).toEqual({ status: 1, stdout: '', stderr: why })
      expect([w.signals, ledgerText(w)]).toEqual([[], ''])
    },
  )

  const FAILED = 'has a looser mode than 600\nrun-ledger: process 5000 could not be recorded: '
  const APPEND = [
    ['ends', {}, [5000, 5001], 'stopped\n'],
    ['ignores SIGTERM', { ignores: true }, [5000, 5001], 'skipped: still running; still there: 5000 /opt/bin/server\n'],
    ['holds a standing port', { ports: [5432] }, [], 'skipped: standing service; still there: 5000 /opt/bin/server, 5001 child\n'],
    ['has sockets that cannot be read', { ports: null }, [], 'skipped: cannot check ports (the ports of process 5000); still there: 5000 /opt/bin/server, 5001 child\n'],
  ]
  it.each(APPEND)('[fixture] its line cannot be added: the group is stopped, or named when it %s', async (_name, change, signalled, said) => {
    const w = inRepo('linux', STANDING)
    w.onStart = (pid) => {
      Object.assign(w.get(pid), change)
      w.add({ pid: 5001, group: pid, name: 'child' })
      chmodSync(join(w.state, LEDGER), 0o640)
    }
    const run = await command(w, START)
    expect(run).toMatchObject({ status: 1, stdout: '' })
    expect(run.stderr.endsWith(FAILED + said), run.stderr).toBe(true)
    expect(w.signals, 'and never a SIGKILL').toEqual(TERM(...signalled))
    expect(ledgerText(w)).toBe('')
  })

  it('[fixture] a line that is too long is not added', () => {
    const w = world()
    const state = api.openState(w)
    expect(() => api.appendLine(state, LEDGER, { x: 'x'.repeat(2 ** 20) })).toThrow(/^the line is too long for run-ledger\.jsonl$/)
    api.appendLine(state, LEDGER, { x: 'x'.repeat(2 ** 20 - 20) })
    expect(lines(w)).toHaveLength(1)
  })

  it('[fixture] --log: the output is added to a 0600 file, found from the working folder', async () => {
    const w = inRepo()
    const log = join(w.dir, 'out.log')
    // L25: while it is open, the descriptor's file is noted. Vitest runs test files as threads of one process, so
    // afterwards its number may already be another file's: it is only looked at, never written to.
    const opened = []
    for (const text of ['one', 'two']) {
      w.onStart = () => {
        const output = w.started[w.started.length - 1].output
        const { dev, ino } = fstatSync(output)
        opened.push({ dev, ino })
        writeSync(output, text)
      }
      expect(await command(w, [...RUN, '--log', 'out.log', '--', 'server', SECRET])).toMatchObject({ status: 0, stderr: '' })
      w.procs.delete(5000)
    }
    expect(readFileSync(log, 'utf8')).toBe('onetwo')
    expect(modeOf(log)).toBe(0o600)
    const { dev, ino } = statSync(log)
    expect(opened, 'each start got the log itself').toEqual([{ dev, ino }, { dev, ino }])
    for (const { output } of w.started) {
      let now
      try {
        const seen = fstatSync(output)
        now = seen.dev === dev && seen.ino === ino ? 'the log' : 'another file'
      } catch (error) {
        now = (error).code ?? String(error)
      }
      expect(['EBADF', 'another file'], `descriptor ${String(output)} is closed again: ${now}`).toContain(now)
    }
  })

  const BAD_LOGS = [
    ['a symbolic link', (log) => symlinkSync(join(temp(), 'target'), log), /is a symbolic link/],
    ['a file with two names', (log) => (writeFileSync(log, '', { mode: 0o600 }), linkSync(log, `${log}.again`)), /has more than one name/],
    ['a file others can read', (log) => (writeFileSync(log, ''), chmodSync(log, 0o644)), /has a looser mode than 600/],
    ['a pipe', (log) => void spawnSync('mkfifo', ['-m', '600', log]), /ENXIO|is not a regular file/],
    ['a folder', (log) => mkdirSync(log), /EISDIR/],
    ['in a folder that is missing', (log) => rmSync(join(log, '..'), { recursive: true }), /the folder of the log is missing/],
  ]
  it.each(BAD_LOGS)('[fixture] --log is %s: nothing starts and nothing is recorded', async (_name, make, why) => {
    const w = inRepo()
    const folder = temp()
    const log = join(folder, 'out.log')
    make(log)
    const before = existsSync(folder) ? readdirSync(folder) : null
    const run = await command(w, [...RUN, '--log', log, '--', 'server', SECRET])
    expect(run).toMatchObject({ status: 1, stdout: '' })
    expect(run.stderr).toMatch(/^run-ledger: .+\n$/)
    expect(run.stderr).toMatch(why)
    expect([w.started, ledgerText(w)]).toEqual([[], ''])
    expect(existsSync(folder) ? readdirSync(folder) : null).toEqual(before)
  })

  // V1 (verifier, 2026-12-02): the program's output would be added to the ledger, or beside it, and a line of it could
  // add an entry for another of this user's processes, or close its own. Each case is tried with a state folder that
  // has an entry already, and the ones that can be, with one that does not exist yet.
  const IN_STATE = 'run-ledger: the log is the ledger or a file in the state folder, so nothing was started\n'
  const STATE_LOGS = [
    ['the ledger itself', (w) => join(w.state, LEDGER), true],
    ['another file in the state folder', (w) => join(w.state, 'out.log'), true],
    ['a file in a folder of the state folder', (w) => (mkdirSync(join(w.state, 'more'), { mode: 0o700 }), join(w.state, 'more', 'out.log')), false],
    ['a hard link to the ledger, from outside', (w) => {
      const link = join(temp(), 'out.log')
      linkSync(join(w.state, LEDGER), link)
      return link
    }, false],
    ['a symbolic link to the ledger, from outside', (w) => {
      const link = join(temp(), 'out.log')
      symlinkSync(join(w.state, LEDGER), link)
      return link
    }, false],
    ['the ledger, through a symbolic link to the state folder', (w) => {
      const link = join(temp(), 'linked')
      symlinkSync(w.state, link)
      return join(link, LEDGER)
    }, true],
    ['another file, through a symbolic link to a folder above the state folder', (w) => {
      const link = join(temp(), 'linked')
      symlinkSync(dirname(w.state), link)
      return join(link, basename(w.state), 'out.log')
    }, true],
  ]
  const stateCases = STATE_LOGS.flatMap(([name, make, fresh]) => [
    [name, 'has an entry', make, false],
    ...(fresh ? [[name, 'does not exist yet', make, true]] : []),
  ])
  it.each(stateCases)('[fixture] --log is %s, and the state folder %s: nothing starts and nothing is recorded (V1)', async (_name, _state, make, fresh) => {
    const w = inRepo()
    if (!fresh) {
      expect(await command(w, START)).toMatchObject({ status: 0, stdout: '5000\n' })
      w.procs.delete(5000)
      w.started = []
    }
    const log = make(w)
    const before = { ledger: fresh ? '' : ledgerText(w), files: existsSync(w.state) ? readdirSync(w.state).sort() : [LEDGER] }
    const run = await command(w, [...RUN, '--log', log, '--', 'server', SECRET])
    expect(run).toEqual({ status: 1, stdout: '', stderr: IN_STATE })
    expect([w.started, w.signals]).toEqual([[], []])
    expect({ ledger: ledgerText(w), files: readdirSync(w.state).sort() }, 'no line and no file was added').toEqual(before)
  })

  it('[fixture] --log beside the state folder, in one whose name begins with its name, is allowed (V1)', async () => {
    const w = inRepo()
    const beside = `${w.state}-more`
    mkdirSync(beside, { mode: 0o700 })
    expect(await command(w, [...RUN, '--log', join(beside, 'out.log'), '--', 'server'])).toEqual({ status: 0, stdout: '5000\n', stderr: '' })
    expect([w.started.length, modeOf(join(beside, 'out.log'))]).toEqual([1, 0o600])
  })

  it('[real] run starts a new group, which outlives the command, and records none of its arguments', async () => {
    const real = new Real()
    const dir = repo()
    const log = join(dir, 'server.log')
    const { ran, pids } = await real.run(dir, [...RUN.slice(1), '--log', log])
    expect(pids).toHaveLength(1)
    const [pid] = pids
    expect(ran).toEqual({ status: 0, stdout: `state folder: ${real.state}\n${pid}\n`, stderr: '' })
    const seen = look(pid) // the command has ended by now
    expect(seen).toMatchObject({ pid, group: pid, uid: UID })
    expect(seen.parent, 'its parent was the command').not.toBe(process.pid)
    expect(real.records.get(pid)).toMatchObject(seen)

    const text = ledgerOf(real)
    expect(text).toMatch(/^[^\n]+\n$/)
    const entry = JSON.parse(text)
    expect(entry).toEqual({
      id: expect.any(String), repo: join(dir, '.git'), story: '99.2', kind: 'server', pid, group: pid, bootId: lookBoot(),
      start: expect.any(String), program: NODE, ports: [], stack: null, at: expect.any(String),
    })
    expect(String(entry.start).replace(/ +/g, ' ')).toBe(seen.start)
    const { token } = JSON.parse(readFileSync(join(real.dir, `report-${pid}`), 'utf8'))
    expect(lookCommand(pid)).toContain(` ${join(real.dir, 'stand-in.cjs')} ${token} `)
    for (const argument of [token, real.dir, 'stand-in']) expect(text).not.toContain(argument)
    expect([modeOf(log), readFileSync(log, 'utf8')]).toEqual([0o600, ''])
  }, REAL_LIMIT)

  it('[real] --log gets all that a program prints, and a second run only adds to it', async () => {
    const real = new Real()
    const dir = repo()
    const log = join(dir, 'server.log')
    const files = []
    for (const runs of [1, 2]) {
      const { ran, pids } = await real.run(dir, [...RUN.slice(1), '--log', log], { speaks: true })
      expect(pids).toHaveLength(runs)
      const pid = printed(ran)
      expect(pids).toContain(pid)
      expect(ran, 'its output is only in the log').toEqual({ status: 0, stdout: `state folder: ${real.state}\n${pid}\n`, stderr: '' })

      // Both lines are there, because it reports only after both writes. Their order is certain: one thread writes
      // them, the second only once the first has ended, and each write adds to the end of the one open file that its
      // stdout and stderr share. The first stand-in wrote its lines before the second one was started.
      const text = readFileSync(log, 'utf8')
      expect(text).toBe(SAID.repeat(runs))
      const stat = lstatSync(log, { bigint: true })
      files.push(stat.ino)
      expect([stat.isFile(), modeOf(log), Number(stat.uid), Number(stat.nlink)]).toEqual([true, 0o600, UID, 1])

      const { token, name } = JSON.parse(readFileSync(join(real.dir, `report-${pid}`), 'utf8'))
      expect(lookCommand(pid)).toBe([process.execPath, join(real.dir, 'stand-in.cjs'), token, name].join(' '))
      for (const part of [token, name, real.dir, dir, process.execPath, 'stand-in', String(pid)]) expect(text).not.toContain(part)
    }
    expect(files[1], 'the same file').toBe(files[0])
    expect(ledgerOf(real).split('\n')).toHaveLength(3) // two entries
  }, REAL_LIMIT)

  it('[real] run of a program that is missing records nothing, and shows nothing of its path', () => {
    // That nothing started is shown only as far as it can be: the helper checks that nothing is at the program's path,
    // just before the command and right after it, and node can't start a file that isn't there.
    const real = new Real()
    const ran = real.runMissing(repo(), RUN.slice(1))
    // all of it, so no PID, path, name or argument, except the state folder, which is always printed when it is set
    expect(ran).toEqual({ status: 1, stdout: `state folder: ${real.state}\n`, stderr: 'run-ledger: the program could not be started\n' })
    const [folder, ...more] = readdirSync(real.dir).filter((name) => name.startsWith('missing-'))
    expect([more, readdirSync(join(real.dir, folder))]).toEqual([[], []])
    for (const part of [MISSING, folder]) expect(ran.stdout + ran.stderr).not.toContain(part)
    // the ledger is opened before the start, so it exists by now, but it is empty
    expect(readdirSync(real.state)).toEqual([LEDGER])
    expect([modeOf(join(real.state, LEDGER)), ledgerOf(real)]).toEqual([0o600, ''])
    expect([real.records.size, readdirSync(real.dir).sort()]).toEqual([0, [folder, 'stand-in.cjs', 'state']])
  }, REAL_LIMIT)
})

describe('finish', () => {
  let count = 0
  /** Adds an open entry for process `pid`: one that `run` would have added, with these changes. */
  function record(w, pid, change = {}) {
    const id = `entry-${(count += 1)}`
    const { bootId, start } = w.procs.has(pid) ? w.id(pid) : { bootId: BOOT, start: String(pid) }
    const entry = { id, repo: join(w.dir, '.git'), story: '99.2', kind: 'server', pid, group: pid, bootId, start, program: 'prog', ports: [], stack: null, at: 'x' }
    api.appendLine(api.openState(w), LEDGER, { ...entry, ...change })
    return id
  }
  const closed = (w) => ledgerText(w).split('\n').filter((text) => text.startsWith('{"closed":')).map((text) => JSON.parse(text).closed)
  const END = 'left running (state folder overridden)\n'

  it.each(BOTH)('[fixture] %s: it stops what was recorded, closes the entry, and leaves it alone the second time', async (platform) => {
    const w = inRepo(platform)
    await command(w, START)
    const id = lines(w)[0].id
    expect(await command(w, FINISH)).toEqual({ status: 0, stdout: `server server 5000: stopped\n0 ${END}`, stderr: '' })
    expect(w.signals).toEqual(TERM(5000))
    expect(lines(w).slice(1)).toEqual([{ closed: id }])
    w.add({ pid: 5000 })
    expect(await command(w, FINISH)).toEqual({ status: 0, stdout: `0 ${END}`, stderr: '' })
    expect(w.signals).toEqual(TERM(5000))
    expect(lines(w)).toHaveLength(2)
  })

  it('[fixture] with nothing recorded there is only the last line, and no file is made', async () => {
    const w = world({ dir: repo() })
    expect(await api.main(FINISH, w)).toBe(0)
    expect(withoutContainers(w.stdout)).toBe(`state folder: ${w.state}\n0 ${END}`)
    expect(existsSync(w.state)).toBe(false)
  })

  it('[fixture] the normal state folder is not named, and the last line does not say it was overridden', async () => {
    const home = temp()
    const w = inRepo()
    Object.assign(w, { home: () => home, stateDir: () => undefined })
    expect([await api.main(START, w), await api.main(FINISH, w)]).toEqual([0, 0])
    expect(withoutContainers(w.stdout)).toBe('5000\nserver server 5000: stopped\n0 left running\n')
    expect(existsSync(join(home, '.saen-kit', LEDGER))).toBe(true)
  })

  it('[fixture] only this story and this repo, from any of its worktrees', async () => {
    const w = inRepo()
    git(w.dir, 'add', '.')
    git(w.dir, 'commit', '-q', '-m', 'one')
    const tree = join(temp(), 'tree')
    git(w.dir, 'worktree', 'add', '-q', tree)
    w.add({ pid: 300 })
    record(w, 100)
    record(w, 200, { story: '99.20' })
    record(w, 300, { repo: join(repo(), '.git') })
    w.dir = tree
    expect(await command(w, FINISH)).toEqual({ status: 0, stdout: `server prog 100: stopped\n0 ${END}`, stderr: '' })
    expect(w.signals).toEqual(TERM(100, 101))
    expect(closed(w)).toHaveLength(1)
  })

  const RESULTS = [
    ['another start time', () => ({ start: '7' }), 'skipped: pid reused', 0, 0, true],
    ['another boot id', () => ({ bootId: BOOT.replace('0', '9') }), 'already gone', 0, 0, true],
    ['an empty group', (w) => void (w.procs.delete(100), w.procs.delete(101)), 'already gone', 0, 0, true],
    ['a standing service', (w) => void (w.get(101).ports = [5432]), 'skipped: standing service; still there: 100 server, 101 worker', 0, 0, false],
    ['sockets that cannot be read', (w) => void (w.get(101).ports = null), 'skipped: cannot check ports (the ports of process 101); still there: 100 server, 101 worker', 1, 1, false],
    ['a leader that is gone', (w) => void w.procs.delete(100), 'skipped: leader gone; still there: 101 worker', 1, 1, false],
    ['a member that ignores SIGTERM', (w) => (w.get(101).ignores = true, { force: true }), 'skipped: still running; still there: 101 worker', 1, 1, false],
    ['a process that cannot be read', (w) => void (w.patch = (what) => (what === '/proc/100/stat' ? fsError('EACCES') : undefined)), 'skipped: cannot read (process 100)', 1, 1, false],
    ['another user', (w) => void (w.get(100).uid += 1), 'skipped: refused (it belongs to another user)', 1, 1, false],
    ['this script in the group', (w) => void (w.get(CALLER).group = 100), 'skipped: refused (the group holds this script or one of its parents); still there: 100 server, 101 worker', 1, 1, false],
    ['a parent of it in the group', (w) => void (w.get(PARENT).group = 100), 'skipped: refused (the group holds this script or one of its parents); still there: 800 shell, 100 server, 101 worker', 1, 1, false],
  ]
  it.each(RESULTS)('[fixture] an entry with %s', async (_name, change, said, left, status, closes) => {
    const w = inRepo('linux', STANDING)
    const entry = record(w, 100)
    const changed = change(w)
    if (changed) {
      rmSync(join(w.state, LEDGER))
      record(w, 100, { id: entry, ...changed })
    }
    const last = status === 0 ? `${left} ${END}` : `${notDone(left)}\n`
    expect(await command(w, FINISH)).toEqual({ status, stdout: `server prog 100: ${said}\n${last}`, stderr: '' })
    expect(closed(w)).toEqual(closes ? [entry] : [])
    expect(w.signals, 'one SIGTERM each, and never a SIGKILL').toEqual(/still running/.test(said) ? TERM(100, 101) : [])
    if (closes) expect((await command(w, FINISH)).stdout).toBe(`0 ${END}`)
  })

  const EDITED = [0, 1, -1, -100, CALLER, PARENT]
  it.each(EDITED.map((pid) => [pid]))('[fixture] an entry edited to name PID %i is refused, and the next one is still handled', async (pid) => {
    const w = inRepo()
    record(w, pid)
    const next = record(w, 100)
    const { status, stdout, stderr } = await command(w, FINISH)
    expect([status, stderr]).toEqual([1, ''])
    const [first, second, end] = stdout.split('\n')
    expect(first).toMatch(new RegExp(`^server prog ${pid}: skipped: refused \\(`))
    expect([second, end]).toEqual(['server prog 100: stopped', notDone(pid > 1 ? 1 : 0)])
    expect(closed(w)).toEqual([next])
    expect(w.signals).toEqual(TERM(100, 101))
  })

  it('[fixture] a member whose group no longer matches its number is refused', async () => {
    const w = inRepo()
    record(w, 101, { group: 100 })
    const said = 'server prog 101: skipped: refused (this is not a group leader that can be stopped)'
    expect(await command(w, FINISH)).toEqual({ status: 1, stdout: `${said}\n${notDone(0)}\n`, stderr: '' })
    expect(w.signals).toEqual([])
  })

  it('[fixture] bad lines are counted and skipped; closing and "finishing" lines are not bad', async () => {
    const w = inRepo()
    const id = record(w, 100)
    const good = lines(w)[0]
    const wrong = [{ pid: '200' }, { group: null }, { bootId: 5 }, { start: 200 }, { ports: ['x'] }, { ports: 5 }, { stack: 'db' }, { kind: 'a b' }, { story: 5 }, { repo: null }, { program: null }, { at: 5 }, { id: '' }]
    const bad = [
      '', 'null', '5', '[]', '{}', '"x"', '{"closed":"unknown"}', '{"closed":5}', '{"finishing":5}', '\u0000', 'x'.repeat(10 * 2 ** 20),
      JSON.stringify({ ...good, pid: 200, group: 200, start: '200' }), // the id of an earlier entry
      JSON.stringify({ ...good, id: 'long', pid: 200, group: 200, start: '200', program: 'x'.repeat(10 * 2 ** 20) }),
      ...wrong.map((change, i) => JSON.stringify({ ...good, id: `bad-${i}`, pid: 200, group: 200, start: '200', ...change })),
    ]
    appendFileSync(join(w.state, LEDGER), `${bad.join('\n')}\n{"finishing":"${id}","pid":5,"bootId":"b","start":"5"}\n{"cut of`)
    expect(await command(w, FINISH)).toEqual({
      status: 0,
      stdout: `server prog 100: stopped\nbad lines skipped: ${bad.length - 1 + 1}\n0 ${END}`, // not the empty one, but the cut one
      stderr: '',
    })
    expect(w.signals).toEqual(TERM(100, 101))
    expect(ledgerText(w).endsWith(`\n{"closed":"${id}"}\n`)).toBe(true)
    expect((await command(w, FINISH)).stdout).toBe(`bad lines skipped: ${bad.length}\n0 ${END}`)
  })

  it('[fixture] a closing line that fails: the next entry is still handled, and the exit code is 1', async () => {
    const w = inRepo()
    record(w, 100)
    record(w, 200)
    w.onSignal = () => chmodSync(join(w.state, LEDGER), 0o640)
    const run = await command(w, FINISH)
    expect(run).toMatchObject({ status: 1, stdout: `server prog 100: stopped\nserver prog 200: stopped\n${notDone(0)}\n` })
    expect(run.stderr.match(/^run-ledger: the entry could not be closed: .+ has a looser mode than 600$/gm)).toHaveLength(2)
    expect(w.signals).toEqual(TERM(100, 101, 200))
    expect(closed(w)).toEqual([])
  })

  // L28: whatever makes finish exit 1, its last line says so, and no line reads as a good end
  const NOT_DONE = [
    ['an entry edited to name PID 0', (w) => void record(w, 0), 0],
    ['a closing line that fails', (w) => {
      record(w, 100)
      w.onSignal = () => chmodSync(join(w.state, LEDGER), 0o640)
    }, 0],
    ['a member that ignores SIGTERM', (w) => {
      record(w, 100)
      w.get(101).ignores = true
    }, 1],
  ]
  it.each(NOT_DONE)('[fixture] with %s, finish exits 1 and its last line says that the errors are above (L28)', async (_name, spoil, left) => {
    for (const overridden of [true, false]) {
      const w = inRepo()
      if (!overridden) {
        const home = temp()
        Object.assign(w, { home: () => home, stateDir: () => undefined, state: join(home, '.saen-kit') })
      }
      spoil(w)
      w.stdout = ''
      const status = await api.main(FINISH, w)
      const shown = w.stdout.split('\n')
      expect([status, shown.at(-1), shown.at(-2)]).toEqual([1, '', notDone(left, overridden)])
      expect(w.stdout, 'no line of a good end').not.toMatch(/^\d+ left running/m)
    }
  })

  it.each(BOTH)('[fixture] %s: names are printed escaped', async (platform) => {
    const w = inRepo(platform)
    record(w, 100, { program: 'a\nb‮' })
    Object.assign(w.get(101), { ignores: true, name: 'x\u001b[2J) é‮' })
    const said = 'skipped: still running; still there: 101 x\\x1b[2J) é\\u202e'
    if (platform === 'darwin') w.patch = (what) => (what.includes('ucomm=') ? Buffer.from(`${w.get(101).name}\n`).toString('latin1') : undefined)
    expect(await command(w, FINISH)).toEqual({ status: 1, stdout: `server a\\x0ab\\u202e 100: ${said}\n${notDone(1)}\n`, stderr: '' })
  })

  it('[real] finish stops the program that run started, and its child, and a second finish does nothing', async () => {
    const real = new Real()
    const dir = repo()
    const { ran, pids } = await real.run(dir, RUN.slice(1), { child: {} })
    const pid = printed(ran)
    const [child, ...more] = pids.filter((one) => one !== pid)
    expect([pids.includes(pid), more]).toEqual([true, []])
    expect([look(pid), look(child)]).toMatchObject([{ group: pid }, { group: pid, parent: pid }])

    expect(real.finish(dir, '99.2')).toEqual(finished(real, `server ${NODE} ${pid}: stopped`))
    expect([look(pid), look(child)]).toEqual(['ended', 'ended'])
    const text = ledgerOf(real)
    const [entry, closed, ...others] = text.trimEnd().split('\n').map((line) => JSON.parse(line))
    expect([closed, others]).toEqual([{ closed: entry.id }, []])
    expect(real.finish(dir, '99.2')).toEqual(finished(real))
    expect(ledgerOf(real)).toBe(text)
  }, REAL_LIMIT)
})

/**
 * The rules about who may be signalled, through every caller of the stop rule. Each caller is asked to stop group
 * 5000: 5000 leads it and 5001 is its child. `spoil` runs once the leader is known, just before the stop rule.
 */
describe('who may be signalled, through every caller', () => {
  const add = (w) => {
    if (!w.procs.has(5000)) w.add({ pid: 5000, name: 'prog' })
    w.add({ pid: 5001, parent: 5000, group: 5000, name: 'child' })
  }
  const member = (force) => async (w, spoil) => {
    add(w)
    const leader = w.id(5000)
    spoil(w)
    const { is, why } = await stop(w, leader, { standingServices: STANDING.standingServices, force })
    return `${is === 'stopped' ? is : `skipped: ${is}`}${why ? ` (${why})` : ''};`
  }
  const CALLERS = [
    { name: 'stopMembers', own: true, force: false, act: member(false) },
    { name: 'stopMembers with force', own: true, force: true, act: member(true) },
    {
      name: 'finish',
      own: false,
      force: false,
      act: async (w, spoil) => {
        add(w)
        const { bootId, start } = w.id(5000)
        const entry = { id: 'one', repo: join(w.dir, '.git'), story: '99.2', kind: 'server', pid: 5000, group: 5000, bootId, start }
        api.appendLine(api.openState(w), LEDGER, { ...entry, program: 'prog', ports: [], stack: null, at: 'now' })
        spoil(w)
        const { stdout, stderr } = await command(w, FINISH)
        expect(stderr).toBe('')
        return `${stdout.split('\n')[0]};`
      },
    },
    {
      name: 'run, when its line cannot be added',
      own: false,
      force: false,
      act: async (w, spoil) => {
        w.onStart = () => {
          add(w)
          chmodSync(join(w.state, LEDGER), 0o640)
        }
        const err = w.err
        // the first error is why the line was not added, and the stop rule runs right after it
        w.err = (text) => {
          err(text)
          w.err = err
          spoil(w)
        }
        const { stderr } = await command(w, START)
        expect(stderr).toContain('has a looser mode than 600\nrun-ledger: process 5000 could not be recorded: ')
        return `${stderr.trimEnd().split('\n').at(-1)};`
      },
    },
  ]
  const on = (platform) => inRepo(platform, STANDING)
  /** Each case, on both systems, through every caller, which is in the group and not in it. */
  const all =(cases) =>
    cases.flatMap(([name, one]) =>
      BOTH.flatMap(([platform]) =>
        CALLERS.flatMap((caller) =>
          [false, true].map((inside) => [
            platform, name, `${caller.name}, ${inside ? 'in the group' : 'not in it'}`, caller, inside, one,
          ]),
        ),
      ),
    )
  /** Puts the caller in the group. A caller that may not be in it is refused before anything else is decided. */
  const enter = (w, inside) => void (inside && (w.get(CALLER).group = 5000))
  const REFUSED = 'skipped: refused (the group holds this script or one of its parents)'

  // G12. When the caller may be in the group, the others are still stopped, so the test reaches the last check
  it.each(all([
    ['it and the others end', () => {}],
    ['they ignore SIGTERM', (w) => void (w.get(CALLER).ignores = w.get(5001).ignores = true)],
    ['only it ignores SIGTERM', (w) => void (w.get(CALLER).ignores = true)],
    ['a child joins during the stop', (w) => void (w.onSignal = (pid) => void (pid === 5000 && w.add({ pid: 5002, group: 5000 })))],
  ]))('[fixture] %s: the caller gets no signal: %s: %s', async (platform, _name, _who, caller, inside, spoil) => {
    const w = on(platform)
    const said = await caller.act(w, (one) => (enter(one, inside), spoil(one)))
    expect(w.signals.filter(([pid]) => pid === CALLER)).toEqual([])
    expect(w.procs.has(CALLER)).toBe(true)
    if (inside && !caller.own) expect([said.includes(REFUSED), w.signals], said).toEqual([true, []])
    else expect(w.signals.slice(0, 2), said).toEqual(TERM(5000, 5001))
  })

  // G12, for SIGKILL: it is checked before anything else, so a SIGKILL to the caller has its own failure
  it.each(
    BOTH.flatMap(([platform]) =>
      [[CALLER, 5000, 5001], [CALLER, 5000], [CALLER, 5001]].map((ignore) => [platform, ignore.join(', '), ignore]),
    ),
  )('[fixture] %s: the caller, in the group, gets no SIGKILL after the 10 seconds, when these ignore SIGTERM: %s', async (platform, _name, ignore) => {
    const w = on(platform)
    add(w)
    enter(w, true)
    for (const pid of ignore) w.get(pid).ignores = true
    const kills = []
    w.onSignal = (pid, name) => void (name === 'SIGKILL' && kills.push([pid, name, w.clock >= 10_000]))
    const { is, left } = await stop(w, w.id(5000), { standingServices: STANDING.standingServices, force: true })
    const others = ignore.filter((pid) => pid !== CALLER)
    expect(kills, 'the SIGKILLs').toEqual(others.map((pid) => [pid, 'SIGKILL', true]))
    expect(w.signals, 'all signals').toEqual([...TERM(5000, 5001), ...KILL(...others)])
    expect([is, left, w.procs.has(CALLER)]).toEqual(['stopped', [], true])
  })

  // G13. The first check says the leader is gone. That is final, even when the same identity is listed afterwards
  it.each(all([
    ['no process has its PID', [(w) => void w.procs.delete(5000), (w, leader) => void w.add(leader)]],
    ['it is a zombie', [(w) => void (w.get(5000).ended = true), (w) => void (w.get(5000).ended = false)]],
  ]))('[fixture] %s: the leader was gone, and is listed again: %s: %s', async (platform, _name, _who, caller, inside, [lose, back]) => {
    const w = on(platform)
    const said = await caller.act(w, (one) => {
      enter(one, inside)
      const leader = { ...one.get(5000) }
      lose(one)
      // on macOS the first ps is the leader's own check, and the listing comes later
      beforeListing(one, platform === 'darwin' ? 2 : 1, () => back(one, leader))
    })
    expect(w.signals, said).toEqual([])
    expect(w.procs.has(5000), 'it was listed again').toBe(true)
    expect(said).toContain(inside && !caller.own ? REFUSED : 'skipped: leader gone')
  })

  // G16. After the members that got a SIGTERM are gone, a stranger that takes the number is never a member
  it.each(all([
    ['one stranger stays', (w) => void w.add({ pid: 5050, group: 5000 })],
    ['another one joins it', (w) => {
      w.add({ pid: 5050, group: 5000 })
      atTime(w, 2_000, () => void w.add({ pid: 5051, group: 5000 }))
    }],
    ['another one takes its place', (w) => {
      w.add({ pid: 5050, group: 5000 })
      atTime(w, 2_000, () => void (w.procs.delete(5050), w.add({ pid: 5051, group: 5000 })))
    }],
  ]))('[fixture] %s: a stranger with the group\'s number gets no signal: %s: %s', async (platform, _name, _who, caller, inside, strangers) => {
    const w = on(platform)
    const said = await caller.act(w, (one) => {
      enter(one, inside)
      // a caller in the group leaves it then, so every listing after the last SIGTERM holds only strangers
      one.onSignal = (pid) => {
        if (pid !== 5001) return
        one.get(CALLER).group = CALLER
        strangers(one)
      }
    })
    if (inside && !caller.own) {
      expect([said.includes(REFUSED), w.signals], said).toEqual([true, []])
      return
    }
    expect(w.signals, said).toEqual(TERM(5000, 5001))
    expect(said).toContain('skipped: still running')
  })

  // G20. Every way a process can be unreadable when it is read again, just before its own signal
  const AGAIN = [
    ['linux', 'its stat file', /^\/proc\/5001\/stat$/],
    ['linux', 'its status file', /^\/proc\/5001\/status$/],
    ['linux', 'the boot id', /boot_id$/],
    ['linux', 'the first process', /^\/proc\/1\/stat$/],
    ['linux', 'this script', /^\/proc\/self$/],
    ['darwin', 'the boot id', /sysctl/],
    ['darwin', 'the processes', /^\/bin\/ps -A/],
  ]
  const KILLS = [['SIGTERM', false], ['SIGKILL', true]]
  const NEXT = AGAIN.flatMap(([platform, name, what]) =>
    KILLS.flatMap(([signal, force]) =>
      CALLERS.filter((caller) => !force || caller.force).flatMap((caller) =>
        [false, true].map((inside) => [
          platform, signal, name, `${caller.name}, ${inside ? 'in the group' : 'not in it'}`, caller, inside, what,
        ]),
      ),
    ),
  )
  it.each(NEXT)('[fixture] %s: no %s when it cannot be read again: %s: %s', async (platform, signal, _name, _who, caller, inside, what) => {
    const w = on(platform)
    const said = await caller.act(w, (one) => {
      enter(one, inside)
      if (signal === 'SIGKILL') one.get(5000).ignores = one.get(5001).ignores = true
      one.onSignal = (pid, name) => {
        if (pid !== 5000 || name !== signal) return
        one.patch = (read) => (new RegExp(what).test(read) ? fsError('EACCES') : undefined)
      }
    })
    if (inside && !caller.own) {
      expect([said.includes(REFUSED), w.signals], said).toEqual([true, []])
      return
    }
    expect(w.signals, said).toEqual(signal === 'SIGKILL' ? [...TERM(5000, 5001), [5000, 'SIGKILL']] : TERM(5000))
  })

  // L20. Every read is right but the last one before 5001's signal. Once, it gives the same facts for another PID.
  // Then 5001 ends, so no later round has a reason to signal it
  const OTHER_PID = BOTH.flatMap(([platform]) =>
    KILLS.flatMap(([signal, force]) =>
      CALLERS.filter((caller) => !force || caller.force).flatMap((caller) =>
        [false, true].map((inside) => [
          platform, signal, `${caller.name}, ${inside ? 'in the group' : 'not in it'}`, caller, inside,
        ]),
      ),
    ),
  )
  it.each(OTHER_PID)('[fixture] %s: no %s when only the last read before it is for another PID: %s', async (platform, signal, _who, caller, inside) => {
    const w = on(platform)
    let changed = 0
    const said = await caller.act(w, (one) => {
      enter(one, inside)
      if (signal === 'SIGKILL') one.get(5000).ignores = one.get(5001).ignores = true
      const lastRead = (read) => {
        const linux = read === '/proc/5001/stat'
        if (!linux && !read.startsWith('/bin/ps -A')) return undefined
        one.patch = () => undefined
        one.onSleep = () => void one.procs.delete(5001)
        const text = linux ? one.readFile(read).toString('latin1') : (one.tool('/bin/ps', ['-A'])?.text ?? '')
        const other = text.replace(/^( *)5001 /m, (_all, gap) => `${gap}5002 `)
        if (other !== text) changed += 1
        return other
      }
      one.onSignal = (pid, name) => void (pid === 5000 && name === signal && (one.patch = lastRead))
    })
    if (inside && !caller.own) {
      expect([said.includes(REFUSED), w.signals, changed], said).toEqual([true, [], 0])
      return
    }
    expect(w.signals, said).toEqual(signal === 'SIGKILL' ? [...TERM(5000, 5001), [5000, 'SIGKILL']] : TERM(5000))
    expect([changed, w.procs.has(5001)], 'that one read was changed').toEqual([1, false])
    expect(said).toMatch(/(^|: )stopped;/)
  })

  // G9. An empty list of parents, or one that is cut short, must never let the stop go on
  it.each(all([
    ['one is gone', (w) => void w.procs.delete(PARENT)],
    ['they go round', (w) => void (w.get(PARENT).parent = CALLER)],
    ['one that is in the group goes round', (w) => void Object.assign(w.get(PARENT), { parent: CALLER, group: 5000 })],
  ]))("[fixture] %s: the caller's parents cannot be read, so nothing is signalled: %s: %s", async (platform, _name, _who, caller, inside, spoil) => {
    const w = on(platform)
    const said = await caller.act(w, (one) => (enter(one, inside), spoil(one)))
    expect(w.signals, said).toEqual([])
    expect(said).toContain('skipped: cannot read (the parents of this script)')
  })
  it.each(CALLERS.map((caller) => [caller.name, caller]))(
    "[fixture] linux: one of the caller's parents cannot be read, so nothing is signalled: %s",
    async (_name, caller) => {
      const w = on('linux')
      // the listing needs each process's stat file, but the status file of the members only
      const said = await caller.act(w, (one) => void (one.patch = (read) => (read === `/proc/${PARENT}/status` ? fsError('EACCES') : undefined)))
      expect(w.signals, said).toEqual([])
      expect(said).toContain('skipped: cannot read (the parents of this script)')
    },
  )

  // D1, D2, D17 and D18: which process is which. `early` is decided before the group is listed, also with the caller in it
  const which = (platform, cases) => all(cases).filter(([one]) => one === platform)
  const decide = async (platform, caller, inside, [spoil, says, signals, early]) => {
    const w = on(platform)
    const said = await caller.act(w, (one) => (enter(one, inside), spoil(one)))
    const refused = inside && !caller.own && !early
    expect(w.signals, said).toEqual(refused ? [] : signals)
    expect(said).toMatch(refused ? REFUSED : says)
  }
  /** What follows the name's first letter in a stat line. With the PID before it, it looks like a whole line. */
  const like = (group, start, parent = 1) => `x) S ${parent} ${group} ${group} 0 -1 4194304 9 9 0 0 9 9 0 0 20 0 1 0 ${start} 999`

  it.each(which('linux', [
    ['the PID is reused, with the old start', [(w) => void w.add({ pid: 5000, name: like(5000, w.get(5000).start), start: '777' }), /skipped: pid reused/, [], true]],
    ['a stranger, with this group', [(w) => void w.add({ pid: 5002, name: like(5000, '5002') }), /(^|: )stopped;/, TERM(5000, 5001), false]],
    ['a member with a standing port, with another group',
      [(w) => void Object.assign(w.get(5001), { ports: [5432], name: like(7, '5001') }), /skipped: standing service/, [], false]],
    ["the caller's parent, with another parent",
      [(w) => (Object.assign(w.get(5000), { parent: 1 }), Object.assign(w.get(PARENT), { parent: 5001, name: like(PARENT, '800') })), /skipped: refused \(the group holds/, [], false]],
  ]))('[fixture] %s: a name like a stat line changes nothing: %s: %s', async (platform, _name, _who, caller, inside, one) => {
    await decide(platform, caller, inside, one)
  })

  const statOf = (pid, from, rest) => (w) => void (w.patch = (what) => (what === `/proc/${pid}/stat` ? `${from} (${rest}\n` : undefined))
  it.each(which('linux', [
    ["the leader's, with its group and start", [statOf(5000, 4242, like(5000, '5000')), /skipped: cannot read \(process 5000\)/, [], true]],
    ["a stranger's, with a member's line",
      [(w) => (w.add({ pid: 5002 }), statOf(5002, 5001, like(5000, '5001'))(w)), /skipped: cannot read \(the members of group 5000\)/, [], true]],
    ["the parent's, with the first process's line",
      [statOf(PARENT, 1, like(1, '1', 0)), /skipped: cannot read \(the parents of this script\)/, [], true]],
  ]))('[fixture] %s: a stat file with another PID is not read: %s: %s', async (platform, _name, _who, caller, inside, one) => {
    await decide(platform, caller, inside, one)
  })

  /** Gives a process these effective and real users. World's `ps` prints one user for both. */
  const users = (pid, own) => (w) => {
    const patch = (what) => {
      if (!what.startsWith('/bin/ps -A')) return undefined
      w.patch = () => undefined
      const { text } = w.tool('/bin/ps', ['-A']) ?? { text: '' }
      w.patch = patch
      const [effective, real] = own.map((mine) => (mine ? w.uid : w.uid + 1))
      return text.replace(new RegExp(`^( *${pid} +\\d+ +\\d+) +\\d+ +\\d+ `, 'm'), `$1 ${effective} ${real} `)
    }
    w.patch = patch
  }
  const OTHERS = [['its effective user', [false, true]], ['its real user', [true, false]]]
  it.each(which('darwin', [
    ...OTHERS.flatMap(([name, own]) => [
      [`the leader, ${name}`, [users(5000, own), /skipped: refused \(it belongs to another user\)/, [], true]],
      [`a member, ${name}`, [users(5001, own), /skipped: still running/, TERM(5000), false]],
    ]),
    ['nobody', [users(5001, [true, true]), /(^|: )stopped;/, TERM(5000, 5001), false]],
  ]))('[fixture] %s: no signal to a process when one of its users is another: %s: %s', async (platform, _name, _who, caller, inside, one) => {
    await decide(platform, caller, inside, one)
  })

  // ps is asked for: the leader (1), the parents (2 to 4), the group (5), its ports (6 on), the group (10 on), each signal.
  // A failure is never "gone", "empty" or "no ports"
  it.each(which('darwin', [1, 2, 5, 6, 10, 11].map((nth) => {
    const spoil = (w) => {
      let count = 0
      w.patch = (what) => (what.startsWith('/bin/ps -A') && ++count >= nth ? new Error() : undefined)
    }
    return [String(nth), [spoil, /skipped: (cannot read|cannot check ports) \(/, [], nth <= 5]]
  })))('[fixture] %s: ps fails from its call number %s on: %s', async (platform, _name, _who, caller, inside, one) => {
    await decide(platform, caller, inside, one)
  })
})

describe('the 2026-11-24 case', () => {
  // The standing server is in story A's own entries, so only its port keeps `finish --story A` from stopping it.
  it('[real] finish for story A stops only its program and that child, and finish for B only its program', async () => {
    const real = new Real()
    const dir = repo()
    const start = async (story, plan = {}) =>
      printed((await real.run(dir, ['--story', story, '--kind', 'server'], plan)).ran)
    const a = await start('A', { child: {} })
    const b = await start('B')
    const server = await start('A', { listens: true })
    const orphan = real.start(...real.program())
    expect(await real.ready()).toHaveLength(5)
    const [child, ...more] = [...real.records.keys()].filter((pid) => ![a, b, server, orphan].includes(pid))
    expect([look(child), more]).toEqual([expect.objectContaining({ group: a, parent: a }), []])
    makeStanding(dir, real.port(server))
    const entries = ledgerOf(real).trimEnd().split('\n').map((line) => JSON.parse(line))
    expect(entries.map(({ story, pid }) => [story, pid]), 'the orphan is in none').toEqual([['A', a], ['B', b], ['A', server]])

    const others = [b, server, orphan]
    const before = others.map(look)
    expect(before).toMatchObject(others.map((pid) => ({ pid, group: pid, uid: UID })))
    const standing = `server ${NODE} ${server}: skipped: standing service; still there: ${server} ${lookName(server)}`
    expect(real.finish(dir, 'A')).toEqual(finished(real, `server ${NODE} ${a}: stopped`, standing))
    expect([a, child].map(look)).toEqual(['ended', 'ended'])
    expect(others.map(look)).toEqual(before)

    expect(real.finish(dir, 'B')).toEqual(finished(real, `server ${NODE} ${b}: stopped`))
    expect(others.map(look)).toEqual(['ended', ...before.slice(1)])
    const added = ledgerOf(real).trimEnd().split('\n').slice(entries.length).map((line) => JSON.parse(line))
    expect(added, "the server's entry stays open").toEqual([{ closed: entries[0].id }, { closed: entries[1].id }])

    await closeAll() // only the helper stops the server and the orphan
    expect(others.map(look)).toEqual(['ended', 'ended', 'ended'])
  }, REAL_LIMIT)
})

describe('for the other scripts (L1)', () => {
  it('[fixture] repoPath gives one path for a repo, its worktrees, its folders and a link to it', () => {
    const dir = repo()
    git(dir, 'add', '.')
    git(dir, 'commit', '-q', '-m', 'one')
    const tree = join(temp(), 'tree')
    git(dir, 'worktree', 'add', '-q', tree)
    const link = join(temp(), 'link')
    symlinkSync(dir, link)
    for (const from of [dir, tree, join(dir, '.saen'), link]) {
      expect(api.repoPath(from), from).toEqual({ is: 'read', path: join(dir, '.git') })
    }
    const other = repo()
    const before = process.env.GIT_DIR
    process.env.GIT_DIR = join(other, '.git')
    try {
      expect(api.repoPath(dir), "git's variables do not change it").toEqual({ is: 'read', path: join(dir, '.git') })
    } finally {
      if (before === undefined) delete process.env.GIT_DIR
      else process.env.GIT_DIR = before
    }
  })

  it('[fixture] repoPath cannot be read outside a repo, in a missing folder, or when its path is not UTF-8', () => {
    const cannot = { is: 'cannot read', why: expect.stringMatching(/^the repo's path: ./) }
    expect(api.repoPath(temp())).toEqual(cannot)
    expect(api.repoPath('/nowhere')).toEqual(cannot)
    const parent = temp()
    const odd = Buffer.concat([Buffer.from(`${parent}/`), Buffer.from([0xff])])
    try {
      mkdirSync(odd)
    } catch {
      return // macOS has no such names
    }
    const link = join(temp(), 'link')
    symlinkSync(odd, link)
    git(link, 'init', '-q')
    expect(api.repoPath(link)).toEqual(cannot)
  })

  // `GOOD` is the right answer. What matters is the result: that answer or a clear error, never another value
  const GITS = [
    ['is missing', null],
    ['fails, although it prints the answer', 'console.log(GOOD); process.exitCode = 128'],
    ['prints nothing', ''],
    ['prints a path that is not a full one', "console.log('.git')"],
    ['prints a path that does not exist', "console.log('/nowhere/.git')"],
    ['prints a second line', "console.log(GOOD + '\\n' + GOOD)"],
    ['prints bytes that are not UTF-8', 'process.stdout.write(Buffer.from([47, 255, 10]))'],
    ['prints another folder that is there', "console.log('/')"],
  ]
  const cannotRead = { is: 'cannot read', why: "the repo's path" }
  const noRepo = { is: 'cannot read', why: expect.stringMatching(/^the repo's path: .*git/) }
  /** A made-up git. It answers what openRepo asks first as the real one does, so `code` is for repoPath's own question. */
  const answer = (dir, code) => [
    `const [TOP, GOOD] = ${JSON.stringify([dir, join(dir, '.git')])}`,
    "const first = { '--show-toplevel': TOP, '--absolute-git-dir': GOOD }[process.argv.at(-1)]",
    `if (first !== undefined) console.log(first)\nelse { ${code} }`,
  ].join('\n')

  // K8. realpath starts from node's folder, not from git's, so only the check for a full path refuses this answer
  it("[fixture] git prints the right folder, but as a path from node's own folder: an error", async () => {
    const dir = repo()
    const path = relative(process.cwd(), join(dir, '.git'))
    expect([isAbsolute(path), realpathSync(path)]).toEqual([false, join(dir, '.git')])
    expect(await withGit(answer(dir, `console.log(${JSON.stringify(path)})`), () => api.repoPath(dir))).toEqual(cannotRead)
    expect(await withGit(answer(dir, 'console.log(GOOD)'), () => api.repoPath(dir))).toEqual({ is: 'read', path: join(dir, '.git') })
  })

  it.each(GITS)('[fixture] git %s: an error, and both commands do nothing', async (_name, code) => {
    const dir = repo()
    await withGit(code === null ? null : answer(dir, code), async () => {
      expect(api.repoPath(dir)).toEqual(code === null ? noRepo : cannotRead)
      for (const args of [FINISH, START]) {
        const w = Object.assign(family(), { dir })
        expect([1, 3]).toContain(await api.main(args, w))
        expect(w.stderr).toMatch(/^run-ledger: .+\n/)
        expect([w.started, w.signals, existsSync(w.state)]).toEqual([[], [], false])
      }
    })
  })

  it('[fixture] an old git that prints --path-format back never gives a wrong path', async () => {
    const dir = repo()
    const old = "for (const a of process.argv.slice(2)) if (a.startsWith('--path-format')) console.log(a); console.log('.git')"
    const found = await withGit(answer(dir, old), () => api.repoPath(dir))
    expect([cannotRead, { is: 'read', path: join(dir, '.git') }]).toContainEqual(found)
  })

  it('[timeout] a git that is too slow gives an error, and not its late answer', async () => {
    const dir = repo()
    // it ends by itself; before that, node's time limit for this one child ends it
    expect(await withGit(answer(dir, 'setTimeout(() => console.log(GOOD), 36_000)'), () => api.repoPath(dir))).toEqual(cannotRead)
  }, 45_000)

  it.each([['a b'], [' a '], ['a\nb'], ['a\n'], ['é"$(id)\'\\']])('[fixture] in a repo named %j both commands use its exact path', async (name) => {
    const parent = temp()
    mkdirSync(join(parent, name))
    const w = Object.assign(family(), { dir: repo({}, join(parent, name)) })
    expect(api.repoPath(w.dir)).toEqual({ is: 'read', path: join(w.dir, '.git') })
    expect(await command(w, START)).toEqual({ status: 0, stdout: '5000\n', stderr: '' })
    expect(lines(w)[0].repo).toBe(join(w.dir, '.git'))
    expect((await command(w, FINISH)).stdout).toBe('server server 5000: stopped\n0 left running (state folder overridden)\n')
    expect(w.signals).toEqual(TERM(5000))
  })

  it('[fixture] outside a repo both commands do nothing', async () => {
    for (const args of [FINISH, START]) {
      const w = Object.assign(family(), { dir: temp() })
      expect([1, 3]).toContain(await api.main(args, w))
      expect(w.stderr).toMatch(/^run-ledger: .+\n/)
      expect([w.started, w.signals, existsSync(w.state)]).toEqual([[], [], false])
    }
  })

  const DELETED_CWD = /^it threw: ENOENT\b.+$/
  it('[writers] repoPath without a folder uses the working folder, and never throws when that was deleted (L12)', async () => {
    const dir = repo()
    const [said] = (await writers(writerState(DELETED), [[dir, ENV.PATH]]))
    expect([said.before, said.cwd]).toEqual([{ is: 'read', path: join(dir, '.git') }, expect.stringMatching(DELETED_CWD)])
    expect(said.repoPath).toEqual({ is: 'cannot read', why: expect.stringMatching(/^the repo's path: .*\bENOENT\b/) })
  })

  it('[writers] in a working folder that was deleted, both commands exit 1 with a message, and do nothing (L12)', async () => {
    const commands = [FINISH, START]
    const [said] = (await writers(writerState(DELETED), [[repo(), ENV.PATH, ...commands.map((args) => JSON.stringify(args))]]))
    expect(said.cwd).toMatch(DELETED_CWD)
    expect(said.main).toEqual(commands.map(() => [1, [], expect.stringMatching(/^run-ledger: ENOENT\b.+\n$/), false]))
    expect(JSON.stringify(said.main)).not.toContain(SECRET)
  })

  it('[fixture] safeText escapes what could change how a line is shown', () => {
    expect(api.safeText('a\n\u001b[2J\u007f\u009f‮  é /')).toBe('a\\x0a\\x1b[2J\\x7f\\x9f\\u202e\\u2028 é /')
  })
})

describe('which repo (G1, G2)', () => {
  const REAL_GIT = (process.env.PATH ?? '').split(':').map((dir) => join(dir, 'git')).find((path) => existsSync(path)) ?? ''
  /** A git that first does `code` with its arguments, `args`, and then what the real one does. */
  const wrapped = (code) => [
    "const { spawnSync } = require('node:child_process')",
    `let args = process.argv.slice(2)\n${code}`,
    `process.exitCode = spawnSync(${JSON.stringify(REAL_GIT)}, args, { stdio: 'inherit' }).status ?? 1`,
  ].join('\n')
  /** The real git, and one that drops the option of SAFE_GIT, as a git before 2.38 ignores it. */
  const BOTH_GITS = [
    ['the real git', wrapped('')],
    ['a git without safe.bareRepository', wrapped("args = args.filter((arg, i) => !/^safe\\.bareRepository=/.test(arg) && !/^safe\\.bareRepository=/.test(args[i + 1] ?? ''))")],
  ]
  const read = (path) => ({ is: 'read', path })
  const cannot = { is: 'cannot read', why: expect.stringMatching(/^the repo's path: ./) }
  /** Plain git, as the control: it takes a planted repo. */
  const plain = (dir, ...args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...ENV, GIT_CONFIG_NOSYSTEM: '1' } }).stdout.trim()

  /**
   * A fresh clone of a PR that committed a bare repo in `at`. Its `commondir` is another repo's git folder when
   * `joins`. Otherwise it has its own config, whose filter only makes the file `ran`, in the test's own folder.
   */
  function planted(at, joins) {
    const parent = temp()
    const [origin, other, clone, ran] = ['origin', 'other', 'clone', 'ran'].map((name) => join(parent, name))
    for (const dir of [origin, other]) {
      mkdirSync(dir)
      repo({}, dir)
      writeFileSync(join(dir, 'a file'), 'text\n')
      git(dir, 'add', '.')
      git(dir, 'commit', '-q', '-m', 'one')
    }
    const up = '../'.repeat(at.split('/').filter((part) => part !== '.').length)
    const files = joins
      ? { HEAD: 'ref: refs/heads/main\n', commondir: `${up}../other/.git\n`, 'sub/x': '' }
      : {
          HEAD: 'ref: refs/heads/main\n',
          config: `[core]\nrepositoryformatversion = 0\nbare = false\nworktree = ${up || '.'}\n[filter "planted"]\nclean = "touch '${ran}'; cat"\n`,
          'info/attributes': '* filter=planted\n',
          'objects/info/alternates': `../${up}.git/objects\n`,
          'refs/x': '',
          'sub/x': '',
        }
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(origin, at, name)), { recursive: true })
      writeFileSync(join(origin, at, name), text)
    }
    if (!joins) symlinkSync(`${up}.git/index`, join(origin, at, 'index'))
    git(origin, 'add', '.')
    git(origin, 'commit', '-q', '-m', 'a planted repo')
    git(parent, 'clone', '-q', origin, clone)
    expect(git(clone, 'status', '--porcelain'), 'the planted repo is only committed files').toBe('')
    return { clone, other, ran }
  }
  const common = ['rev-parse', '--path-format=absolute', '--git-common-dir']
  /** Adds an open entry for process `pid` of `w`. */
  function add(w, pid, repo) {
    const { bootId, start } = w.id(pid)
    const entry = { id: `entry-${pid}`, repo, story: '99.2', kind: 'server', pid, group: pid, bootId, start, program: 'prog', ports: [], stack: null, at: 'x' }
    api.appendLine(api.openState(w), LEDGER, entry)
  }

  describe.each(BOTH_GITS)('with %s', (_name, code) => {
    it.each([[true], [false]])('[fixture] a bare repo that a PR planted never gives the path (it names another repo: %s)', async (joins) => {
      const { clone, other, ran } = planted('above/fx', joins)
      const evil = join(clone, 'above', 'fx')
      const wrong = joins ? join(other, '.git') : evil
      expect(plain(evil, ...common), 'control: git takes the planted repo').toBe(wrong)
      if (!joins) {
        const touch = () => utimesSync(join(clone, 'a file'), new Date(), new Date(Date.now() - 1e8))
        touch()
        plain(evil, 'status', '--porcelain')
        expect(existsSync(ran), 'control: its filter runs').toBe(true)
        rmSync(ran)
        touch()
      }
      await withGit(code, async () => {
        for (const folder of ['.', '.saen', 'above', 'above/fx', 'above/fx/sub']) {
          const dir = join(clone, folder)
          expect(api.repoPath(dir), folder).toEqual(read(join(clone, '.git')))

          // 100 is this repo's, and 200 is the one that the planted repo would give
          const w = Object.assign(family(), { dir })
          add(w, 100, join(clone, '.git'))
          add(w, 200, wrong)
          const ran1 = await command(w, FINISH)
          expect([ran1, w.signals, w.started], folder).toEqual([
            { status: 0, stdout: 'server prog 100: stopped\n0 left running (state folder overridden)\n', stderr: '' }, TERM(100, 101), [],
          ])
          const fresh = Object.assign(family(), { dir })
          expect((await command(fresh, START)).status, folder).toBe(0)
          expect(lines(fresh)[0].repo, folder).toBe(join(clone, '.git'))
        }
      })
      expect(existsSync(ran), 'nothing of the planted repo ran').toBe(false)
    }, 60_000)

    it.each([[true], [false]])('[fixture] a planted repo at the top, beside a broken .git, is an error (it names another repo: %s)', async (joins) => {
      const { clone, other, ran } = planted('.', joins)
      const entry = join(clone, '.git')
      const breaks = [
        ['no HEAD', () => rmSync(join(entry, 'HEAD'))],
        ['an empty folder', () => (renameSync(entry, `${clone}-git`), mkdirSync(entry))],
        ['a file that leads to the planted repo', () => (rmdirSync(entry), writeFileSync(entry, 'gitdir: .\n'))],
      ]
      for (const [what, make] of breaks) {
        make()
        if (what === 'no HEAD') expect(plain(clone, ...common), 'control: git takes the planted repo').toBe(joins ? join(other, '.git') : clone)
        await withGit(code, async () => {
          for (const folder of ['.', 'sub', '.saen']) {
            const dir = join(clone, folder)
            expect(api.repoPath(dir), `${what}, from ${folder}`).toEqual(cannot)
            for (const args of [FINISH, START]) {
              const w = Object.assign(family(), { dir })
              add(w, 200, joins ? join(other, '.git') : clone)
              const before = ledgerText(w)
              expect([1, 3]).toContain(await api.main(args, w))
              expect(w.stderr).toMatch(/^run-ledger: .+\n/)
              expect([w.started, w.signals, ledgerText(w)]).toEqual([[], [], before])
            }
          }
        })
      }
      expect(existsSync(ran), 'nothing of the planted repo ran').toBe(false)
    }, 60_000)
  })

  it("[fixture] every git command, the settings reader's too, runs in the top folder, with SAFE_GIT and a clean environment", async () => {
    const dir = repo()
    mkdirSync(join(dir, 'a', 'b'), { recursive: true })
    const log = join(temp(), 'log')
    const note = `require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({ cwd: process.cwd(), args,
      env: Object.entries(process.env).filter(([name]) => name.startsWith('GIT_') || name === 'LC_ALL').sort() }) + '\\n')`
    const asked = ['--absolute-git-dir', '--show-toplevel']
    const expected = (...questions) => questions.map((last) => ({
      cwd: dir,
      args: ['--no-replace-objects', '-c', 'safe.bareRepository=explicit', 'rev-parse', ...(last === '--git-common-dir' ? ['--path-format=absolute'] : []), last],
      env: [['GIT_ALLOW_PROTOCOL', 'none'], ['GIT_TERMINAL_PROMPT', '0'], ['LC_ALL', 'C']],
    }))
    const ran = () => {
      const all = readFileSync(log, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line))
      rmSync(log)
      return all
    }
    const other = join(repo(), '.git')
    const bad = { GIT_DIR: other, GIT_COMMON_DIR: other, GIT_WORK_TREE: temp(), GIT_CEILING_DIRECTORIES: dir }
    const before = { ...process.env }
    Object.assign(process.env, bad)
    try {
      await withGit(wrapped(note), async () => {
        for (const from of [dir, join(dir, 'a', 'b')]) {
          expect(api.repoPath(from)).toEqual(read(join(dir, '.git')))
          expect(ran()).toEqual(expected(...asked, '--git-common-dir'))
          for (const args of [START, FINISH]) {
            expect((await command(Object.assign(inRepoOf(from)), args === FINISH ? ['finish', '--story', 'none'] : args)).status).toBe(0)
            // finish also asks for the top folder once more, then its shared git folder: the name of the folder that holds
            // it is the repo's container label (story 104.5; the main checkout's name in every worktree, F10)
            const more = args === FINISH ? [...asked, ...asked, '--git-common-dir'] : []
            expect(ran()).toEqual(expected(...asked, ...asked, '--git-common-dir', ...more))
          }
        }
      })
    } finally {
      for (const name of Object.keys(bad)) {
        if (before[name] === undefined) delete process.env[name]
        else process.env[name] = before[name]
      }
    }
  })
  /** A made-up system in this folder, with a ledger. */
  function inRepoOf(dir) {
    const w = Object.assign(family(), { dir })
    api.appendLine(api.openState(w), LEDGER, { closed: 'none' })
    return w
  }

  /** Each ordinary kind of repo: its folders, with the git folder that each must give. */
  function ordinary() {
    const parent = temp()
    const at = (...parts) => join(parent, ...parts)
    const committed = (dir) => {
      git(dir, 'add', '.')
      git(dir, 'commit', '-q', '-m', 'one')
      return dir
    }
    mkdirSync(at('origin'))
    committed(repo({}, at('origin')))
    git(parent, 'clone', '-q', at('origin'), at('clone'))
    git(at('clone'), 'worktree', 'add', '-q', at('tree-1'))
    git(at('clone'), 'worktree', 'add', '-q', at('clone', 'tree-2'))
    git(at('clone'), '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', at('origin'), 'sub')
    git(at('clone', 'sub'), 'worktree', 'add', '-q', at('sub-tree'))
    git(at('clone'), '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', '--name', 'worktrees/odd', at('origin'), 'odd')
    git(parent, 'clone', '-q', '--separate-git-dir', at('separate git'), at('origin'), at('separate'))
    git(at('separate'), 'worktree', 'add', '-q', at('separate-tree'))
    git(parent, 'clone', '-q', at('origin'), at('linked'))
    renameSync(at('linked', '.git'), at('linked git'))
    symlinkSync('../linked git', at('linked', '.git'))
    git(at('linked'), 'worktree', 'add', '-q', at('linked-tree'))
    git(parent, 'clone', '-q', '--bare', at('origin'), at('bare'))
    git(at('bare'), 'worktree', 'add', '-q', at('bare-tree'))
    git(parent, 'clone', '-q', at('origin'), at('a "b\n$(id) é'))
    const modules = at('clone', '.git', 'modules')
    return [
      ['a clone', at('clone'), at('clone', '.git')],
      ['a subfolder', at('clone', '.saen'), at('clone', '.git')],
      ['a worktree', at('tree-1'), at('clone', '.git')],
      ["a worktree's subfolder", at('tree-1', '.saen'), at('clone', '.git')],
      ['a worktree in the clone', at('clone', 'tree-2'), at('clone', '.git')],
      ['a submodule', at('clone', 'sub'), join(modules, 'sub')],
      ['a worktree of a submodule', at('sub-tree'), join(modules, 'sub')],
      ['a submodule named worktrees/odd', at('clone', 'odd'), join(modules, 'worktrees', 'odd')],
      ['--separate-git-dir', at('separate'), at('separate git')],
      ['a worktree of that', at('separate-tree'), at('separate git')],
      ['a .git that is a link', at('linked'), at('linked git')],
      ['a worktree of that one', at('linked-tree'), at('linked git')],
      ['a worktree of a bare repo', at('bare-tree'), at('bare')],
      ['an odd name', at('a "b\n$(id) é', '.saen'), at('a "b\n$(id) é', '.git')],
    ]
  }

  it('[fixture] each ordinary kind of repo gives the real path of its common git folder, as before', () => {
    for (const [what, dir, path] of ordinary()) {
      expect(api.repoPath(dir), what).toEqual(read(path))
      // what the script ran before, in the folder itself. `trimEnd` is right for these names
      expect(realpathSync(plain(dir, ...common)), `${what}: the same value as before`).toBe(path)
    }
  }, 60_000)

  it('[fixture] git must name the common folder that fits: the git folder, or the one whose worktrees hold it', async () => {
    const other = join(repo(), '.git')
    const says = (path) => wrapped(`if (args.at(-1) === '--git-common-dir') { console.log(${JSON.stringify(path)}); process.exit() }`)
    for (const [, dir, good] of ordinary()) {
      expect(await withGit(says(good), () => api.repoPath(dir)), dir).toEqual(read(good))
      for (const bad of [other, dir, dirname(good), join(good, 'objects')]) {
        expect(await withGit(says(bad), () => api.repoPath(dir)), `${dir}: ${bad}`).toEqual({ is: 'cannot read', why: "the repo's path" })
      }
    }
  }, 120_000)

  it('[fixture] it cannot be read in a git folder, a bare repo, an empty .git or with another work tree', () => {
    const dir = repo()
    const bare = temp()
    git(bare, 'init', '-q', '--bare')
    const empty = temp()
    mkdirSync(join(empty, '.git'))
    const moved = repo()
    git(moved, 'config', 'core.worktree', temp())
    const inside = repo()
    renameSync(join(inside, '.git'), join(inside, 'git'))
    writeFileSync(join(inside, '.git'), 'gitdir: git\n')
    for (const from of [join(dir, '.git'), join(dir, '.git', 'refs'), bare, join(bare, 'refs'), empty, moved, inside, join(inside, '.saen')]) {
      expect(api.repoPath(from), from).toEqual(cannot)
    }
  })
})

describe('how it is started (G3)', () => {
  const NOT_ITS_FILE = 'run-ledger: start this script from its file, by its full name, not from a folder, through stdin or with -e\n'
  const DONE = { status: 0, stdout: '0 left running (state folder overridden)\n', stderr: '' }

  /** Runs node with these arguments through `cli`, so `checkState` comes first. */
  function node(dir, state, args, input = '', begin = spawnSync) {
    const asGiven = (file, _args, options) => begin(file, args, { ...options, input })
    return cli(dir, state, [], {}, asGiven)
  }
  /** A folder with copies of the script and opt-in.mjs, these other files, and links. */
  function folderWith(files, links = {}) {
    const dir = temp()
    for (const name of ['run-ledger.mjs', 'opt-in.mjs']) writeFileSync(join(dir, name), readFileSync(join(dirname(SCRIPT), name)))
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true })
      writeFileSync(join(dir, name), text)
    }
    for (const [name, to] of Object.entries(links)) symlinkSync(to, join(dir, name))
    return dir
  }
  const main = (name) => ({ 'package.json': JSON.stringify({ main: name }) })
  /** Checks that it did nothing and exits 2, and that its state folder was never made. */
  function refused(dir, args, input = '') {
    const state = newState()
    const r = node(dir, state, args, input)
    expect(r, args.join(' ')).toEqual({ status: 2, stdout: '', stderr: expect.stringMatching(USAGE) })
    expect(r.stderr.startsWith(NOT_ITS_FILE), args.join(' ')).toBe(true)
    expect(existsSync(state)).toBe(false)
  }

  it('[start] the state folder is checked before node starts', () => {
    const begun = []
    const begin = ((...args) => begun.push(args))
    for (const state of [REAL_STATE, '', join(REAL_STATE, 'x')]) {
      expect(() => node(repo(), state, [SCRIPT, ...FINISH], '', begin)).toThrow('refused: SAEN_STATE_DIR')
    }
    expect(begun).toEqual([])
  })

  it.each([
    ['the main of its package.json', () => [folderWith(main('run-ledger.mjs'))]],
    ['a main without its extension', () => [folderWith(main('x'), { 'x.js': 'run-ledger.mjs' })]],
    ['its index.js', () => [folderWith({}, { 'index.js': 'run-ledger.mjs' })]],
    ['a name without its extension', () => [`${folderWith({}, { 'x.js': 'run-ledger.mjs' })}/x`]],
    ['that name, beside a folder called the same', () => [`${folderWith({ 'x/y': '' }, { 'x.js': 'run-ledger.mjs' })}/x`]],
  ])('[start] a start by folder or part of its name is an error, and not a good finish: %s', (_name, start) => {
    const [script] = start()
    refused(repo(), [script, ...FINISH])
    refused(repo(), [script])
    refused(dirname(script), [`./${basename(script)}`, ...FINISH])
  })

  it('[start] through stdin or with -e it is an error too, and from its file, also through a link, it runs', () => {
    const dir = repo()
    const text = readFileSync(SCRIPT, 'utf8').replace("'./opt-in.mjs'", JSON.stringify(pathToFileURL(join(dirname(SCRIPT), 'opt-in.mjs')).href))
    refused(dir, ['--input-type=module', '-', ...FINISH], text)
    refused(dir, ['--input-type=module', '-e', text, '--', ...FINISH])

    const linked = join(temp(), 'link.mjs')
    symlinkSync(SCRIPT, linked)
    for (const script of [SCRIPT, linked, join(folderWith({}), 'run-ledger.mjs')]) {
      const state = newState()
      expect(node(dir, state, [script, ...FINISH]), script).toEqual({ ...DONE, stdout: `state folder: ${state}\n${DONE.stdout}` })
    }
  })

  it('[start] a real import runs nothing, however node was started, also when the argument leads to this script', () => {
    const dir = repo()
    const importing = (url) => `void import(${JSON.stringify(url)}).then(() => console.log('imported'))\n`
    const imported = (cwd, args, input = '') => {
      const state = newState()
      const r = node(cwd, state, args, input)
      expect(r, args.join(' ')).toEqual({ status: 0, stdout: expect.stringMatching(/^(?:undefined\n)?imported\n(?:undefined\n)?$/), stderr: '' })
      expect(existsSync(state)).toBe(false)
    }
    const other = { 'other.mjs': importing('./run-ledger.mjs') }
    const folder = folderWith({ ...other, ...main('other.mjs') }, { 'x.js': 'other.mjs' })
    for (const script of [folder, `${folder}/x`, `${folder}/other.mjs`]) imported(dir, [script, ...FINISH])
    imported(dir, [`${folder}/other.mjs`, folder])

    // for code on stdin, argv[1] is `-`, which require() would look for as a package
    const dash = { 'node_modules/-/package.json': '{"main":"../../run-ledger.mjs"}' }
    const own = folderWith({ ...main('run-ledger.mjs'), ...dash }, { 'x.js': 'run-ledger.mjs' })
    const code = importing(pathToFileURL(join(own, 'run-ledger.mjs')).href)
    for (const arg of [own, `${own}/x`, `${own}/run-ledger.mjs`]) {
      for (const options of [['-e', code], ['--eval', code], [`--eval=${code}`], ['-p', code], ['-pe', code], ['--print', code], ['-']]) {
        imported(own, [...options, arg], options[0] === '-' ? code : '')
      }
    }
  }, 60_000)
})

// ── the text of start, signal and the first and last steps of this file (R1 to R7) ──────────────────────────────

/** A node's tokens, one space apart. Comments, spaces and line breaks don't count. */
const tokens = (node) => {
  const parts = node.getChildren().filter((one) => !isJSDoc(one))
  return parts.length === 0 ? node.getText() : parts.map(tokens).filter(Boolean).join(' ')
}
const identifiers = (file) => {
  const found = []
  const visit = (node) => {
    if (isIdentifier(node)) found.push(node)
    forEachChild(node, visit)
  }
  visit(file)
  return found
}
/** The parts that the requirements need in SYSTEM.start and SYSTEM.signal, and that this text doesn't have. */
function systemProblems(text) {
  const file = createSourceFile('script.mjs', text, ScriptTarget.Latest, true)
  const problems = []
  const need = (ok, what) => void (ok || problems.push(what))
  const words = identifiers(file)
  const times = (word) => words.filter((one) => one.text === word).length
  const imports = file.statements.filter(isImportDeclaration).map(tokens)
  const parts = (word) => words.filter((one) => one.text === word && isPropertyAccessExpression(one.parent) && one.parent.name === one)
  const whole = words.filter((one) => one.text === 'process' && !isPropertyAccessExpression(one.parent)).length // the import
  // another import, variable or call of the same name would add one. A variable named kill is no signal
  need(imports.includes("import { spawn , spawnSync } from 'node:child_process'") && times('spawn') === 2, "only start uses node's spawn")
  need(imports.includes("import process from 'node:process'") && parts('kill').length === 1 && whole === 1, "only signal uses node's kill")
  const made = file.statements.filter(isVariableStatement).flatMap((one) => [...one.declarationList.declarations])
  const value = made.filter((one) => one.name.getText() === 'SYSTEM').map((one) => one.initializer)
  const frozen = value.length === 1 && value[0] && isCallExpression(value[0]) && value[0].expression.getText() === 'Object.freeze'
  const list = frozen ? (value[0]).arguments[0] : undefined
  if (!list || !isObjectLiteralExpression(list)) return [...problems, 'SYSTEM is one frozen object']
  const fields = list.properties.filter(isPropertyAssignment)
  const names = fields.map((one) => one.name.getText())
  need(fields.length === list.properties.length && new Set(names).size === names.length && fields.every((one) => isIdentifier(one.name)), 'each part of SYSTEM is given once')
  const body = (name, params) => {
    const made = fields.find((one) => one.name.getText() === name)?.initializer
    const good = made && isArrowFunction(made) && isBlock(made.body) && made.parameters.map(tokens).join(' ') === params
    need(Boolean(good), `${name} takes ${params}`)
    return good ? [...(made.body).statements] : []
  }

  const [attempt, ...after] = body('start', 'program args output cwd')
  if (attempt && isTryStatement(attempt) && after.length === 0) {
    const [first, ...rest] = attempt.tryBlock.statements
    const child = first && isVariableStatement(first) ? first.declarationList.declarations[0] : undefined
    const call = child?.initializer
    const options = call && isCallExpression(call) ? call.arguments[2] : undefined
    const given = options && isObjectLiteralExpression(options) ? options.properties.map(tokens) : []
    need(Boolean(first) && tokens(first).startsWith('const child = spawn ( program , args , {') && given.length > 0, 'R3: the program and its list of arguments')
    need(given.includes('shell : false'), 'R3: no shell')
    need(given.includes('detached : true'), 'R4: a new group')
    need(given.includes("stdio : [ 'ignore' , output , output ]"), 'R5: no input')
    need(given.length === 4 && given.includes('cwd'), 'start has no other option')
    const steps = rest.map(tokens)
    need(steps[0] === "child . on ( 'error' , ( ) => { } )", 'R5: a failed start is not thrown later')
    need(steps[1] === 'child . unref ( )' && steps.length === 3, 'start does nothing else')
    need(steps[2] === 'return child . pid', "R5: the answer is the child's PID")
    need(!attempt.finallyBlock && tokens(attempt.catchClause) === 'catch { return undefined }', 'R5: undefined when it cannot start')
  } else problems.push('start is one try')

  const [pid, name, kill, ...more] = body('signal', 'pid name')
  /** This guard throws when any one of `when` is true (or all of them, for &&), and does nothing else. */
  const guards = (step, between, when) =>
    step !== undefined && isIfStatement(step) && !step.elseStatement && isThrowStatement(step.thenStatement) &&
    JSON.stringify(tokens(step.expression).split(between).sort()) === JSON.stringify([...when].sort())
  need(guards(pid, ' || ', ['! Number . isSafeInteger ( pid )', 'pid < 2', 'pid >= 2 ** 31']), 'R1: only a PID from 2 to 2**31 - 1, checked first')
  need(guards(name, ' && ', ["name !== 'SIGTERM'", "name !== 'SIGKILL'"]), 'R2: only SIGTERM and SIGKILL, checked before kill')
  need(kill !== undefined && tokens(kill) === 'process . kill ( pid , name )' && more.length === 0, 'kill comes last, with the PID and name that were checked')
  return problems
}
/** The same for the start and end of this file: what happens before the script is loaded, and after the tests. */
function fileProblems(text) {
  const file = createSourceFile('test.ts', text, ScriptTarget.Latest, true)
  const problems = []
  const need = (ok, what) => void (ok || problems.push(what))
  const all = file.statements.map(tokens)
  const steps = all.slice(0, all.findIndex((step) => step.startsWith('describe (')))
  const only = (step) => (steps.indexOf(step) === steps.lastIndexOf(step) ? steps.indexOf(step) : -1)
  const loads = steps.flatMap((step, at) => (step.includes('await import (') ? [at] : []))
  const load = loads.length === 1 && steps[loads[0]].startsWith('beforeAll ( async ( ) => { expect ( process . kill ) . toBe ( blockedKill ) ') ? loads[0]: -1
  const block = only('nodeProcess . kill = blockedKill')
  need(load > 0 && block > 0 && block < load, 'R6: kill is blocked, and checked, before the script is loaded')
  // the real folder can change while the tests run, so nothing is read before: only what this file wrote counts
  need(only('atEnd . push ( ( ) => checkTraces ( REAL_STATE ) )') > 0, 'R7: it is checked at the end')
  need(steps.filter((step) => step.startsWith('afterAll (')).length === 1 && only('afterAll ( ( ) => each ( atEnd ) , 60_000 )') > 0, 'R7: every step at the end runs')
  // a step can only be added: nothing can empty or replace the list
  const words = identifiers(file)
  const times = (word) => words.filter((one) => one.text === word).length
  const added = steps.filter((step) => /^(atEnd \. (push|unshift) \(|const atEnd = |afterAll \( \( \) => each \( atEnd \))/.test(step))
  need(times('atEnd') === added.length, 'R7: steps are only added')
  return problems
}

describe('the text of start, signal and the last steps (R1 to R7)', () => {
  // Only text is read and compared here. A changed text is a string: it is never saved, loaded or run.
  const scriptText = () => readFileSync(SCRIPT, 'utf8') // only the text
  /** `text` with this one part changed. The part must be there once. */
  const change = (text, from, to) => {
    expect(text.split(from), from).toHaveLength(2)
    return text.replace(from, () => to)
  }
  const OPTIONS = "{ cwd, detached: true, shell: false, stdio: ['ignore', output, output] }"
  const NO_PID = "    if (!Number.isSafeInteger(pid) || pid < 2 || pid >= 2 ** 31) throw new Error('not a PID that may be signalled')\n"
  const NO_NAME = "    if (name !== 'SIGTERM' && name !== 'SIGKILL') throw new Error('not a signal that may be sent')\n"
  const KILL = '    process.kill(pid, name)\n'
  const PID = 'R1: only a PID from 2 to 2**31 - 1, checked first'
  const NAME = 'R2: only SIGTERM and SIGKILL, checked before kill'
  const LAST = 'kill comes last, with the PID and name that were checked'
  const NO_SHELL = 'R3: no shell'
  const LIST = 'R3: the program and its list of arguments'
  const GROUP = 'R4: a new group'
  const INPUT = 'R5: no input'
  const OTHER = 'start has no other option'

  it('[fixture] the script has every part, also with other comments and line breaks', () => {
    expect(systemProblems(scriptText())).toEqual([])
    const more = change(change(scriptText(), OPTIONS, OPTIONS.replace('shell:', '/* none */\n shell:')), NO_PID, `    // first\n${NO_PID.replace(' || pid <', '\n      || /** 0 */ pid <')}`)
    expect(systemProblems(more)).toEqual([])
  })
  it.each([
    ['no check for a whole number', '!Number.isSafeInteger(pid) || pid < 2', 'pid < 2', [PID]],
    ['no lowest PID', 'pid < 2 || pid >= 2 ** 31', 'pid >= 2 ** 31', [PID]],
    ['PID 1', 'pid < 2 ||', 'pid < 1 ||', [PID]],
    ['no highest PID', 'pid < 2 || pid >= 2 ** 31', 'pid < 2', [PID]],
    ['a higher PID', 'pid >= 2 ** 31', 'pid > 2 ** 31', [PID]],
    ['all three at once', '!Number.isSafeInteger(pid) || pid < 2', '!Number.isSafeInteger(pid) && pid < 2', [PID]],
    ['a bad PID is not refused', "throw new Error('not a PID", "void new Error('not a PID", [PID]],
    ['no PID check', NO_PID, '', [PID, NAME, LAST]],
    ['kill before the PID check', NO_PID + NO_NAME + KILL, KILL + NO_PID + NO_NAME, [PID, NAME, LAST]],
    ['kill before the name check', NO_NAME + KILL, KILL + NO_NAME, [NAME, LAST]],
    ['another signal', "name !== 'SIGKILL') throw", "name !== 'SIGKILL' && name !== 'SIGHUP') throw", [NAME]],
    ['any name but two', "name !== 'SIGTERM' && name", "name !== 'SIGTERM' || name", [NAME]],
    ['a bad name is not refused', "throw new Error('not a signal", "void new Error('not a signal", [NAME]],
    ['no name check', NO_NAME, '', [NAME, LAST]],
    ['kill of the group', KILL, KILL.replace('(pid', '(-pid'), [LAST]],
    ['always SIGKILL', KILL, KILL.replace('name', "'SIGKILL'"), [LAST]],
    ['a second kill', KILL, KILL + KILL, ["only signal uses node's kill", LAST]],
    ['a kill elsewhere', 'const GONE =', 'process.kill(2)\nconst GONE =', ["only signal uses node's kill"]],
    ['kill taken from process', 'const GONE =', 'const { kill: end } = process\nconst GONE =', ["only signal uses node's kill"]],
    ['a second signal function', '  now: () =>', '  signal: () => {},\n  now: () =>', ['each part of SYSTEM is given once']],
    ['a shell', 'shell: false', 'shell: true', [NO_SHELL]],
    ['a shell that is only left out', ', shell: false', '', [NO_SHELL, OTHER]],
    ['a shell given twice', 'shell: false', 'shell: false, shell: true', [OTHER]],
    ['other options', OPTIONS, OPTIONS.replace('{', '{ ...more,'), [OTHER]],
    ['one text, not a list', 'spawn(program, args,', "spawn([program, ...args].join(' '), [],", [LIST]],
    ['another program', 'spawn(program, args,', "spawn('/bin/sh', ['-c', program],", [LIST]],
    ["another function as node's spawn", 'import { spawn, spawnSync }', 'import { exec as spawn, spawnSync }', ["only start uses node's spawn"]],
    ['not a new group', 'detached: true', 'detached: false', [GROUP]],
    ['a group that is only left out', 'detached: true, ', '', [GROUP, OTHER]],
    ["this script's input", "['ignore', output", "['inherit', output", [INPUT]],
    ['an open input', "['ignore', output, output]", "['pipe', output, output]", [INPUT]],
    ['a failed start is thrown later', "      child.on('error', () => {}) //", '      //', ['R5: a failed start is not thrown later', 'start does nothing else', "R5: the answer is the child's PID"]],
    ['another PID', 'return child.pid', 'return child.pid ?? 0', ["R5: the answer is the child's PID"]],
    ['a PID when it cannot start', '    } catch {\n      return undefined\n    }\n  },\n  /** The only', '    } catch {\n      return 0\n    }\n  },\n  /** The only', ['R5: undefined when it cannot start']],
    ['SYSTEM can be changed', 'export const SYSTEM = Object.freeze({', 'export const SYSTEM = Object.seal({', ['SYSTEM is one frozen object']],
  ])('[fixture] a changed script is refused: %s', (_, from, to, problems) => {
    expect(systemProblems(change(scriptText(), from, to))).toEqual(problems)
  })

  // the part of this file above its first suite, so that the cases below are not in it
  const [head, ...suites] = readFileSync(__filename, 'utf8').split(/(?=^describe\()/m)
  it('[fixture] this file has every step', () => expect(fileProblems([head, ...suites].join(''))).toEqual([]))
  it.each([
    ['kill is never blocked', 'nodeProcess.kill = blockedKill\n', '', ['R6: kill is blocked, and checked, before the script is loaded']],
    ['kill is not checked before the load', '  expect(process.kill).toBe(blockedKill)\n', '', ['R6: kill is blocked, and checked, before the script is loaded']],
    ['the folder is not checked', 'atEnd.push(() => checkTraces(REAL_STATE))\n', '', ['R7: it is checked at the end']],
    ['another folder is checked', 'checkTraces(REAL_STATE))', "checkTraces(join(REAL_STATE, 'x')))", ['R7: it is checked at the end']],
    ['it is checked twice, once in a step that can be dropped', 'atEnd.push(() => checkTraces(REAL_STATE))\n', 'atEnd.push(() => checkTraces(REAL_STATE))\natEnd.push(() => checkTraces(REAL_STATE))\n', ['R7: it is checked at the end']],
    ['the steps never run', 'afterAll(() => each(atEnd), 60_000)\n', '', ['R7: every step at the end runs']],
    ['the steps are dropped', 'let killAtLoad\n', 'let killAtLoad\natEnd.length = 0\n', ['R7: steps are only added']],
  ])('[fixture] a changed test file is refused: %s', (_, from, to, problems) => {
    expect(fileProblems([change(head, from, to), ...suites].join(''))).toEqual(problems)
  })
})
