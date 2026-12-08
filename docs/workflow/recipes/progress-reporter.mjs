// progress-reporter.mjs: an example Playwright reporter that tells the process kit's broker how far a browser run is.
//
// An example a repo copies or points its config at, never a requirement: nothing in the kit loads it. The recipe that
// shows the config lines is playwright-progress.md, beside this file. It imports nothing from Playwright (a reporter
// is a class with methods that Playwright calls), only node: modules.
//
// WHAT IT DOES. `node .saen/broker.mjs run` gives the command it starts the environment variable SAEN_PROGRESS_FILE,
// the one file the command writes its progress in. With that variable set, this reporter writes one line there:
//
//     <done> of <total> tests, <failed> failed
//
// at the start of the run (onBegin), when a test ends (onTestEnd, at most once a second) and at the end (onEnd). A
// test is done when its last attempt ends: an attempt that failed and will be retried is not done. A test whose
// expected status is `failed` and a skipped test are done, not failed. The file is written whole: the line goes to a
// draft file next to it, and the draft is renamed over the file, so a reader never sees half a line.
//
// WITHOUT SAEN_PROGRESS_FILE (or with it empty) it does nothing: it writes no file and prints nothing. A write that
// fails prints one line on stderr, the first time only, and the run goes on: a reporter never fails a test run.
//
// Tests drive it with plain objects: new ProgressReporter({}, system) and the three methods, where `system` has the
// functions of SYSTEM below. Importing this file runs nothing.
import { renameSync, rmSync, writeFileSync } from 'node:fs'
import process from 'node:process'

const THROTTLE_MS = 1000
const NAME = 'progress-reporter'

/** What the reporter touches outside itself; a test passes its own. */
export const SYSTEM = Object.freeze({
  env: () => process.env,
  now: () => Date.now(),
  write: (path, text) => writeFileSync(path, text, { mode: 0o600 }),
  rename: (from, to) => renameSync(from, to),
  remove: (path) => rmSync(path, { force: true }),
  err: (text) => process.stderr.write(text),
})

/** A message made safe for one line of stderr: no control character, at most 200 characters. */
const oneLine = (error) => String(error?.message ?? error).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, 200)

export default class ProgressReporter {
  constructor(options = {}, system = SYSTEM) {
    const file = system.env().SAEN_PROGRESS_FILE
    this.system = system
    this.file = typeof file === 'string' && file !== '' ? file : null
    this.total = 0
    this.done = new Set()
    this.failed = new Set()
    this.lastWrite = null
    this.said = false
  }

  /** Playwright's own output stays as the config has it: this reporter prints nothing. */
  printsToStdio() {
    return false
  }

  onBegin(config, suite) {
    const tests = typeof suite?.allTests === 'function' ? suite.allTests() : []
    this.total = Array.isArray(tests) ? tests.length : 0
    this.write()
  }

  onTestEnd(test, result) {
    const expected = test?.expectedStatus ?? 'passed'
    const status = result?.status
    const noRetryLeft = (result?.retry ?? 0) >= (test?.retries ?? 0)
    const last = status === expected || status === 'skipped' || status === 'interrupted' || noRetryLeft
    if (last && !this.done.has(test?.id)) {
      this.done.add(test?.id)
      if (status !== expected && status !== 'skipped') this.failed.add(test?.id)
    }
    if (this.lastWrite === null || this.system.now() - this.lastWrite >= THROTTLE_MS) this.write()
  }

  onEnd() {
    this.write()
  }

  /** Writes the line whole (a draft, then a rename); a failure is said once and never thrown. */
  write() {
    if (this.file === null) return
    const draft = `${this.file}.${process.pid}.draft`
    try {
      this.lastWrite = this.system.now()
      this.system.write(draft, `${this.done.size} of ${this.total} tests, ${this.failed.size} failed\n`)
      this.system.rename(draft, this.file)
    } catch (error) {
      try {
        this.system.remove(draft)
      } catch {
        // the draft stays: nothing more to do
      }
      if (!this.said) {
        this.said = true
        this.system.err(`${NAME}: cannot write ${this.file}: ${oneLine(error)}\n`)
      }
    }
  }
}
