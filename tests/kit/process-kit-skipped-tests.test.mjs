/**
 * process-kit-skipped-tests.test.mjs — story 110.12: a recorded run names its skipped tests,
 * `kit/core/.saen/skipped-tests.mjs` and `broker.mjs run --record` (DW-4 to DW-11, DW-14).
 *
 * Each case makes its own git repo and state folder under the system's temporary folder; the broker runs as a program
 * with SAEN_STATE_DIR set to that folder and SAEN_BROKER=off, so ~/.saen-kit is never read or written. The run's
 * command is node: it notes what it saw of SAEN_REPORT_DIR in a file outside the repo and writes the skips the test
 * gives it to the folder, where the repo's commands.skipList (`cat`) reads them. The full check's and the re-run's
 * halves are in process-kit-full-check.test.mjs and process-kit-rerun.test.mjs.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = join(__dirname, '..', '..')
const KIT = join(ROOT, 'kit', 'core', '.saen')
const BROKER = join(KIT, 'broker.mjs')
const EPIC = '12-x'
const LIST = 'cat "$SAEN_REPORT_DIR/skips.txt"'
const REASON = 'waits for its fix story, 12.9'

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-skips-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}
const HOME = temp('kit-skips-home-')
const ENV = {
  PATH: process.env.PATH ?? '', HOME, XDG_CONFIG_HOME: HOME, TMPDIR: tmpdir(), LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
}
const sha = (text) => createHash('sha256').update(text).digest('hex')

let m
let records
let reruns
beforeAll(async () => {
  m = await import(pathToFileURL(join(KIT, 'skipped-tests.mjs')).href)
  records = await import(pathToFileURL(join(KIT, 'check-records.mjs')).href)
  reruns = await import(pathToFileURL(join(KIT, 'rerun-records.mjs')).href)
})

/** What the run's command does: note SAEN_REPORT_DIR, write $SKIPS there, exit $CODE. */
const COMMAND = `
const fs = require('node:fs')
const dir = process.env.SAEN_REPORT_DIR ?? null
const seen = dir === null || !fs.existsSync(dir) ? { dir } : { dir, mode: (fs.statSync(dir).mode & 0o777).toString(8), empty: fs.readdirSync(dir).length === 0 }
if (seen.mode !== undefined && process.env.SKIPS !== undefined) fs.writeFileSync(dir + '/skips.txt', process.env.SKIPS)
fs.writeFileSync(process.argv[1], JSON.stringify(seen))
process.exit(Number(process.env.CODE ?? 0))
`

class Repo {
  constructor({ skipList = LIST, allowed } = {}) {
    this.root = temp()
    this.dir = join(this.root, 'repo')
    this.state = join(this.root, 'state')
    this.seen = join(this.root, 'seen.json')
    mkdirSync(this.state, { mode: 0o700 })
    mkdirSync(this.dir)
    this.git('init', '-q', '-b', 'main')
    this.write('.saen/process.json', JSON.stringify({ commands: skipList === null ? {} : { skipList } }))
    this.write(`docs/epics/${EPIC}/README.md`, '# epic\n')
    if (allowed !== undefined) this.allow(allowed, false)
    this.commit('base')
  }
  git(...args) {
    const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: this.dir, env: ENV, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  write(path, text) {
    mkdirSync(dirname(join(this.dir, path)), { recursive: true })
    writeFileSync(join(this.dir, path), text)
  }
  commit(message) {
    this.git('add', '-A')
    this.git('commit', '-q', '--allow-empty', '-m', message)
    return this.git('rev-parse', 'HEAD')
  }
  /** Writes skips-allowed.json (a list of [check, test] or a text) and commits it. */
  allow(list, commit = true) {
    const text = typeof list === 'string' ? list : JSON.stringify({ v: 1, allowed: list.map(([check, test]) => ({ check, test, reason: REASON })) })
    this.write(`docs/epics/${EPIC}/skips-allowed.json`, text)
    return commit ? this.commit('allowed skips') : null
  }
  /** broker.mjs run --record <kind> with the command above; { status, stderr, seen }. */
  broker(kind, { skips, code = 0, env = {} } = {}) {
    rmSync(this.seen, { force: true })
    const who = ['own-tests', 'live-call'].includes(kind) ? ['--story', '12.1'] : ['--epic', EPIC]
    const r = spawnSync(process.execPath, [BROKER, 'run', '--record', kind, ...who, '--', process.execPath, '-e', COMMAND, this.seen], {
      cwd: this.dir, encoding: 'utf8', timeout: 60_000,
      env: { ...ENV, SAEN_STATE_DIR: this.state, SAEN_BROKER: 'off', CODE: String(code), ...(skips === undefined ? {} : { SKIPS: skips }), ...env },
    })
    expect(r.error, 'the broker ended on its own').toBeUndefined()
    return { status: r.status, stderr: r.stderr, seen: existsSync(this.seen) ? JSON.parse(readFileSync(this.seen, 'utf8')) : null }
  }
  store(suffix) {
    const folder = join(this.state, 'check-records')
    const name = existsSync(folder) ? readdirSync(folder).find((one) => one.endsWith(suffix) && !one.slice(0, -suffix.length).includes('.')) : undefined
    return name === undefined ? null : join(folder, name)
  }
  lines(suffix) {
    const file = this.store(suffix)
    return file === null ? [] : readFileSync(file, 'utf8').split('\n').filter(Boolean)
  }
  records = () => this.lines('.jsonl').map((line) => JSON.parse(line))
  skips = () => this.lines('.skips.jsonl').map((line) => JSON.parse(line))
}

/** The verdict of skipCheck in a repo, without the broker. */
function verdictOf(repo, skips, { code = 0, epic = EPIC } = {}) {
  const check = m.skipCheck({ top: repo.dir, commit: repo.git('rev-parse', 'HEAD'), epic, of: 'own-tests', env: ENV })
  const { SAEN_REPORT_DIR: dir } = check.env()
  if (skips !== null) writeFileSync(join(dir, 'skips.txt'), skips)
  return check.finish(code)
}

// ── DW-4: the report folder ──────────────────────────────────────────────────

describe('DW-4: SAEN_REPORT_DIR, a new empty private folder, removed once commands.skipList has read it', () => {
  it.each([['own-tests'], ['light-check'], ['cut-rerun']])('%s gets it, and skipList reads what the run wrote there', (kind) => {
    const repo = new Repo({ allowed: [['unit', 'a > one']] })
    const r = repo.broker(kind, { skips: 'unit\ta > one\n' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.seen).toMatchObject({ mode: '700', empty: true })
    expect(r.seen.dir.startsWith(tmpdir())).toBe(true)
    expect(existsSync(r.seen.dir), 'removed after the skip check').toBe(false)
    expect(repo.skips()).toEqual([expect.objectContaining({ of: kind, state: 'allowed', skipped: 1 })])
    const again = repo.broker(kind, { skips: 'unit\ta > one\n' })
    expect(again.seen.dir, 'a new folder each run').not.toBe(r.seen.dir)
  })

  it.each([['fail-before'], ['live-call']])('%s gets none, and is not checked', (kind) => {
    const repo = new Repo()
    const r = repo.broker(kind, { skips: 'unit\ta > one\n', env: { SAEN_REPORT_DIR: '/elsewhere' } })
    expect(r.status, r.stderr).toBe(0)
    expect(r.seen).toEqual({ dir: '/elsewhere' }) // the caller's own value, untouched: no folder is made
    expect(r.stderr).not.toContain('skipped tests')
    expect(repo.skips()).toEqual([])
    expect(repo.records()).toEqual([expect.objectContaining({ kind, exit: 0 })])
  })
})

// ── DW-5, DW-6, DW-11: the verdict through the broker ────────────────────────

describe('DW-5: every skip allowed with a reason: the run passes', () => {
  it('two allowed skips: exit 0, state allowed, one line `skipped tests: 2, all allowed`', () => {
    const repo = new Repo({ allowed: [['unit', 'a > one'], ['e2e', 'b > two']] })
    const r = repo.broker('own-tests', { skips: 'unit\ta > one\ne2e\tb > two\n' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('\nskipped tests: 2, all allowed\n')
    expect(r.stderr.match(/skipped tests: /g)).toHaveLength(1)
    expect(repo.records()).toEqual([expect.objectContaining({ exit: 0 })])
    expect(repo.skips()).toEqual([expect.objectContaining({ state: 'allowed', skipped: 2, allowed: 2, refused: 0, why: null })])
  })
})

describe('DW-6: a skip that is not allowed fails the run', () => {
  it('one skip not in the list: the broker returns 1, the record\'s exit is 1, the name has its line', () => {
    const repo = new Repo({ allowed: [['unit', 'a > one']] })
    const r = repo.broker('light-check', { skips: 'unit\ta > one\nunit\ta > two\n' })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('skipped: unit a > two is not in skips-allowed.json\n')
    expect(r.stderr).toContain('skipped tests: 2, 1 not in skips-allowed.json\n')
    expect(repo.records()).toEqual([expect.objectContaining({ kind: 'light-check', exit: 1 })])
    expect(repo.skips()).toEqual([expect.objectContaining({ state: 'refused', skipped: 2, allowed: 1, refused: 1 })])
  })

  it('23 refused: 20 names, then `and 3 more`', () => {
    const repo = new Repo()
    const skips = Array.from({ length: 23 }, (_, i) => `unit\tt${String(i).padStart(2, '0')}\n`).join('')
    const r = repo.broker('cut-rerun', { skips })
    expect(r.status).toBe(1)
    const named = r.stderr.split('\n').filter((line) => line.startsWith('skipped: '))
    expect(named).toHaveLength(20)
    expect(named[0]).toBe('skipped: unit t00 is not in skips-allowed.json')
    expect(r.stderr).toContain('skipped: unit t19 is not in skips-allowed.json\nand 3 more\n')
  })
})

describe('DW-11: an allowed entry that matched nothing', () => {
  it('prints one line that names it, and is not a refusal', () => {
    const repo = new Repo({ allowed: [['unit', 'a > one'], ['unit', 'a > old']] })
    const r = repo.broker('own-tests', { skips: 'unit\ta > one\n' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('skipped: unit a > old is allowed in skips-allowed.json but was not skipped\n')
    expect(r.stderr.match(/a > old/g)).toHaveLength(1)
    expect(repo.skips()).toEqual([expect.objectContaining({ state: 'allowed' })])
  })
})

// ── DW-7: refused too ────────────────────────────────────────────────────────

describe('DW-7: a skipList or an allow list that cannot be trusted is a refusal', () => {
  it.each([
    ['skipList exits non-zero', { skipList: `${LIST}; exit 3` }, 'unit\ta\n', /^commands\.skipList failed \(exit 3\)$/],
    ['a line with no tab', {}, 'unit a\n', /^commands\.skipList printed a bad line: line 1 has no tab/],
    ['a blank check', {}, '\tname\n', /^commands\.skipList printed a bad line: line 1: the check is blank/],
    ['a blank test', {}, 'unit\t  \n', /^commands\.skipList printed a bad line: line 1: the failure line is blank/],
    ['a control character', {}, 'unit\ta\u0007b\n', /^commands\.skipList printed a bad line: line 1: the failure line is blank or holds a control/],
    ['text that is not UTF-8', {}, Buffer.from([0x75, 0x09, 0xff, 0x0a]), /^commands\.skipList printed a bad line: its output is not valid UTF-8$/],
  ])('%s', (_name, options, skips, why) => {
    const repo = new Repo(options)
    const verdict = verdictOf(repo, skips)
    expect(verdict.state).toBe('refused')
    expect(verdict.why).toMatch(why)
    expect(verdict.lines.at(-1)).toBe(`skipped tests: refused (${verdict.why})`)
  })

  const entry = (over = {}) => ({ check: 'unit', test: 'a', reason: REASON, ...over })
  it.each([
    ['not strict JSON (a trailing comma)', `{ "v": 1, "allowed": [${JSON.stringify(entry())},] }`, /not strict JSON/],
    ['a key twice', `{ "v": 1, "v": 1, "allowed": [] }`, /the key "v" is in one object twice/],
    ['another shape: v 2', JSON.stringify({ v: 2, allowed: [] }), /not of the shape/],
    ['another shape: a key more', JSON.stringify({ v: 1, allowed: [], note: 'x' }), /not of the shape/],
    ['an entry with a key more', JSON.stringify({ v: 1, allowed: [entry({ by: 'x' })] }), /entry 1 is not/],
    ['a pair twice', JSON.stringify({ v: 1, allowed: [entry(), entry({ reason: 'another reason here' })] }), /entry 2: the pair is in the list twice/],
    ['a reason under 10 characters', JSON.stringify({ v: 1, allowed: [entry({ reason: 'too short' })] }), /the reason must be 10 to 300/],
    ['a reason over 300 characters', JSON.stringify({ v: 1, allowed: [entry({ reason: 'r'.repeat(301) })] }), /the reason must be 10 to 300/],
    ['a reason with a control character', JSON.stringify({ v: 1, allowed: [entry({ reason: 'a reason\nwith a break' })] }), /the reason must be/],
    ['more than 500 entries', JSON.stringify({ v: 1, allowed: Array.from({ length: 501 }, (_, i) => entry({ test: `t${i}` })) }), /more than 500 entries/],
    ['over 256 KiB', `${JSON.stringify({ v: 1, allowed: [entry()] })}${' '.repeat(256 * 1024)}`, /it is over 256 KiB/],
  ])('an allow list with %s', (_name, text, why) => {
    const repo = new Repo()
    repo.allow(text)
    const verdict = verdictOf(repo, 'unit\ta\n')
    expect(verdict).toMatchObject({ state: 'refused', skipped: 1, allowed: null, refused: null })
    expect(verdict.why).toMatch(/^skips-allowed\.json: /)
    expect(verdict.why).toMatch(why)
  })

  it('an allow list that is a link', () => {
    const repo = new Repo()
    repo.write('elsewhere.json', JSON.stringify({ v: 1, allowed: [entry()] }))
    symlinkSync('../../../elsewhere.json', join(repo.dir, 'docs', 'epics', EPIC, 'skips-allowed.json'))
    repo.commit('a link')
    expect(verdictOf(repo, 'unit\ta\n')).toMatchObject({ state: 'refused', why: 'skips-allowed.json: it is a link' })
  })

  it('exactly 500 entries, a reason of 10 and of 300 characters are good', () => {
    const repo = new Repo()
    const list = Array.from({ length: 500 }, (_, i) => entry({ test: `t${i}`, reason: i % 2 ? 'r'.repeat(10) : 'r'.repeat(300) }))
    repo.allow(JSON.stringify({ v: 1, allowed: list }))
    expect(verdictOf(repo, 'unit\tt1\n')).toMatchObject({ state: 'allowed', skipped: 1 })
  })

  it('through the broker: a skipList that fails makes the run fail, exit 1', () => {
    const repo = new Repo({ skipList: 'exit 2' })
    const r = repo.broker('own-tests')
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('skipped tests: refused (commands.skipList failed (exit 2))\n')
    expect(repo.records()).toEqual([expect.objectContaining({ exit: 1 })])
  })
})

// ── DW-8: not checked ────────────────────────────────────────────────────────

describe('DW-8: not checked, said in one line, the exit kept', () => {
  it('no commands.skipList at the run\'s commit: the exit is unchanged, the skip line is not-checked', () => {
    const repo = new Repo({ skipList: null })
    const r = repo.broker('own-tests', { skips: 'unit\ta\n' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('\nskipped tests: not checked (commands.skipList is not set)\n')
    expect(repo.skips()).toEqual([expect.objectContaining({ state: 'not-checked', why: 'commands.skipList is not set', skipped: null, allowed: null, refused: null })])
    expect(repo.records()).toEqual([expect.objectContaining({ exit: 0 })])
  })

  it('a command that exited non-zero: not-checked, `the run failed`, its exit kept', () => {
    const repo = new Repo()
    const r = repo.broker('own-tests', { skips: 'unit\ta\n', code: 3 })
    expect(r.status).toBe(3)
    expect(r.stderr).toContain('skipped tests: not checked (the run failed)\n')
    expect(repo.records()).toEqual([expect.objectContaining({ exit: 3 })])
    expect(repo.skips()).toEqual([expect.objectContaining({ state: 'not-checked', why: 'the run failed' })])
  })

  it('no skip at all: `none`', () => {
    const repo = new Repo()
    const r = repo.broker('own-tests', { skips: '' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('skipped tests: none\n')
    expect(repo.skips()).toEqual([expect.objectContaining({ state: 'none', skipped: 0, allowed: 0, refused: 0 })])
  })
})

describe('the temp folder: made only when commands.skipList is set (dry-run finding F8)', () => {
  it('no commands.skipList and no temp folder: no folder is asked for, the exit is kept, the record says not checked', () => {
    const repo = new Repo({ skipList: null })
    const gone = join(repo.root, 'no-such-temp')
    const r = repo.broker('own-tests', { skips: 'unit\ta\n', env: { TMPDIR: gone } })
    expect(r.status, r.stderr).toBe(0)
    expect(r.seen).toEqual({ dir: null })
    expect(r.stderr).toContain('skipped tests: not checked (commands.skipList is not set)\n')
    expect(r.stderr).not.toContain('the skip check failed')
    expect(repo.records()).toEqual([expect.objectContaining({ exit: 0 })])
    expect(repo.skips()).toEqual([expect.objectContaining({ state: 'not-checked', why: 'commands.skipList is not set' })])
    let asked = 0
    const check = m.skipCheck({ top: repo.dir, commit: repo.git('rev-parse', 'HEAD'), epic: EPIC, of: 'own-tests', env: ENV },
      { ...m.SYSTEM, tmp: () => { asked += 1; return gone } })
    expect(check.env()).toEqual({})
    expect(check.finish(0)).toMatchObject({ state: 'not-checked', why: 'commands.skipList is not set' })
    expect(asked, 'no temp folder was asked for').toBe(0)
  })

  it('commands.skipList set and the temp folder cannot be made: the run is refused with the reason, exit 1', () => {
    const repo = new Repo({ allowed: [['unit', 'a']] })
    const r = repo.broker('own-tests', { skips: 'unit\ta\n', env: { TMPDIR: join(repo.root, 'no-such-temp') } })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/skipped tests: refused \(the skip check failed: ENOENT/)
    expect(repo.skips()).toEqual([expect.objectContaining({ state: 'refused' })])
    expect(repo.records()).toEqual([expect.objectContaining({ exit: 1 })])
  })
})

// ── DW-9: the skip line ──────────────────────────────────────────────────────

describe('DW-9: the skip line, beside the records, chained, naming the record by the sha256 of its stored line', () => {
  it('keys exactly as the contract; modes, the chain, and `record` equal to the record line\'s sha256', () => {
    const repo = new Repo({ allowed: [['unit', 'secret test name']] })
    repo.broker('own-tests', { skips: 'unit\tsecret test name\n' })
    repo.broker('light-check', { skips: 'unit\tanother secret\n' })
    const [one, two] = repo.lines('.skips.jsonl')
    const [first, second] = [one, two].map((line) => JSON.parse(line))
    expect(Object.keys(first)).toEqual(['v', 'time', 'kind', 'of', 'record', 'commit', 'state', 'skipped', 'allowed', 'refused', 'why', 'prev'])
    expect(first).toMatchObject({ v: 1, kind: 'skips', of: 'own-tests', commit: repo.git('rev-parse', 'HEAD'), state: 'allowed', prev: '0'.repeat(64) })
    expect(second).toMatchObject({ of: 'light-check', state: 'refused', prev: sha(one) })
    const recordLines = repo.lines('.jsonl')
    expect([first.record, second.record]).toEqual(recordLines.map((line) => sha(line)))
    expect(statSync(repo.store('.skips.jsonl')).mode & 0o777).toBe(0o600)
    expect(statSync(join(repo.state, 'check-records')).mode & 0o777).toBe(0o700)
    // DW-9: names are not stored
    const all = readFileSync(repo.store('.skips.jsonl'), 'utf8')
    expect(all).not.toContain('secret')
    expect(all).not.toContain('unit')
  })

  it('append of each store returns the sha256 of the line it stored', () => {
    const state = temp('kit-skips-state-')
    const system = { ...records.SYSTEM, stateDir: () => state, cwd: () => state, repo: () => ({ repo: 'fixture-0123456789ab' }) }
    const record = { v: 1, time: '2026-12-11T00:00:00.000Z', kind: 'own-tests', story: '12.1', epic: EPIC, commit: 'a'.repeat(40), clean: true, files: [], exit: 0, signal: null, ranS: 1, lease: null, what: 'x', argv: '0'.repeat(64) }
    const hash = records.append(record, system)
    expect(hash).toBe(sha(readFileSync(join(state, 'check-records', 'fixture-0123456789ab.jsonl'), 'utf8').trimEnd()))
    const rerun = { v: 1, time: '2026-12-11T00:00:00.000Z', kind: 'rerun', epic: '12-x', since: 'b'.repeat(40), commit: 'c'.repeat(40), clean: true, verdict: 'pass', failed: 1, touched: 0, commands: { failureList: '1'.repeat(64), checksForChange: '2'.repeat(64), runChecks: '3'.repeat(64) }, exit: 0, signal: null, ranS: 1 }
    expect(reruns.appendRerun(rerun, system)).toBe(sha(readFileSync(join(state, 'check-records', 'fixture-0123456789ab.reruns.jsonl'), 'utf8').trimEnd()))
    const verdict = { state: 'none', skipped: 0, allowed: 0, refused: 0, why: null, lines: ['skipped tests: none'] }
    expect(m.writeSkips(verdict, { of: 'own-tests', record: hash, commit: 'a'.repeat(40) }, system)).toBeNull()
    expect(m.skipStates(system)).toEqual(new Map([[hash, 'none']]))
  })

  it('the size limit moves the store to .1, one kept, and the chain goes on; the lock is the store\'s own', () => {
    const state = temp('kit-skips-state-')
    const system = { ...records.SYSTEM, stateDir: () => state, cwd: () => state, repo: () => ({ repo: 'fixture-0123456789ab' }), maxStoreBytes: 700 }
    const verdict = { state: 'none', skipped: 0, allowed: 0, refused: 0, why: null, lines: [] }
    for (let i = 0; i < 4; i += 1) expect(m.writeSkips(verdict, { of: 'rerun', record: sha(String(i)), commit: 'a'.repeat(40) }, system)).toBeNull()
    const folder = join(state, 'check-records')
    expect(readdirSync(folder).sort()).toEqual(['fixture-0123456789ab.skips.jsonl', 'fixture-0123456789ab.skips.jsonl.1'])
    expect([...m.skipStates(system).keys()]).toEqual([0, 1, 2, 3].map((i) => sha(String(i))))
    writeFileSync(join(folder, 'fixture-0123456789ab.skips.lock'), `${process.pid}\n`, { mode: 0o600 })
    expect(m.writeSkips(verdict, { of: 'rerun', record: sha('5'), commit: 'a'.repeat(40) }, system)).toMatch(/locked by another run/)
  })

  it('a skip line that cannot be written: one line, and the verdict is kept', () => {
    const refused = new Repo()
    refused.broker('own-tests', { skips: '' }) // makes the store
    chmodSync(refused.store('.skips.jsonl'), 0o644)
    const r = refused.broker('own-tests', { skips: 'unit\ta\n' })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/\nskipped tests: 1, 1 not in skips-allowed\.json\nskip line: not written \([^\n]+\)\n$/)
    const allowed = new Repo({ allowed: [['unit', 'a']] })
    allowed.broker('own-tests', { skips: '' })
    chmodSync(allowed.store('.skips.jsonl'), 0o644)
    const ok = allowed.broker('own-tests', { skips: 'unit\ta\n' })
    expect(ok.status, ok.stderr).toBe(0)
    expect(ok.stderr.match(/skip line: not written/g)).toHaveLength(1)
  })
})

// ── DW-10: the old stores ────────────────────────────────────────────────────

describe('DW-10: the old stores are untouched', () => {
  it('1.8.3\'s check-records.mjs reads the record store after a run with skips', async () => {
    const repo = new Repo({ allowed: [['unit', 'a']] })
    repo.broker('own-tests', { skips: 'unit\ta\n' })
    repo.broker('light-check', { skips: 'unit\tb\n' })
    const old = temp('kit-skips-183-')
    // 1.8.3's reader, kept as a fixture, beside today's modules it imports: CI clones one commit, so the base commit
    // is not there to archive
    cpSync(KIT, old, { recursive: true })
    writeFileSync(join(old, 'check-records.mjs'), readFileSync(join(ROOT, 'tests', 'fixtures', 'kit', 'kit-1.8.3',
      'check-records.mjs')))
    const oldRecords = await import(pathToFileURL(join(old, 'check-records.mjs')).href)
    const id = readdirSync(join(repo.state, 'check-records')).find((name) => /^[^.]+\.jsonl$/.test(name)).slice(0, -'.jsonl'.length)
    const system = { ...oldRecords.SYSTEM, stateDir: () => repo.state, cwd: () => repo.dir, repo: () => ({ repo: id }) }
    expect(oldRecords.read({}, system).map((r) => [r.kind, r.exit])).toEqual([['own-tests', 0], ['light-check', 1]])
  })
})

// ── DW-14: the limits ────────────────────────────────────────────────────────

describe('DW-14: every changed script stays in its limit', () => {
  const measure = (file) => {
    const bytes = readFileSync(join(KIT, file))
    return { lines: bytes.toString('latin1').split('\n').length - 1, bytes: bytes.length }
  }
  it('the new modules and check-records.mjs: at most 500 lines and 40,960 bytes', () => {
    for (const file of ['skipped-tests.mjs', 'work-state.mjs', 'check-records.mjs', 'rerun-records.mjs', 'fail-before.mjs']) {
      const size = measure(file)
      expect(size.lines, file).toBeLessThanOrEqual(500)
      expect(size.bytes, file).toBeLessThanOrEqual(40_960)
    }
  })
  it('full-check.mjs and rerun.mjs stay under their records, with no record raised', () => {
    const budget = JSON.parse(readFileSync(join(ROOT, 'tests', 'fixtures', 'kit', 'size-budget.json'), 'utf8'))
    const { percent, minLines, minBytes } = budget.margin
    for (const [file, record] of [['full-check.mjs', { lines: 1398, bytes: 74042 }], ['rerun.mjs', { lines: 389, bytes: 19234 }]]) {
      const last = budget.files[`core/.saen/${file}`].at(-1) // a file that shrank may have a smaller one
      expect(last.lines, `${file}: its record is not raised`).toBeLessThanOrEqual(record.lines)
      expect(last.bytes, `${file}: its record is not raised`).toBeLessThanOrEqual(record.bytes)
      const size = measure(file)
      expect(size.lines, file).toBeLessThanOrEqual(record.lines + Math.max(Math.floor((record.lines * percent) / 100), minLines))
      expect(size.bytes, file).toBeLessThanOrEqual(record.bytes + Math.max(Math.floor((record.bytes * percent) / 100), minBytes))
    }
  })
})

describe('fix pass A (security review L6): commands.skipList is tied to the default branch\'s text', () => {
  it.each([
    ['deletes it', {}],
    ['sets it to a command that prints nothing', { skipList: 'true' }],
  ])('a branch that %s: the skip check refuses, so the run fails', (_name, commands) => {
    const repo = new Repo()
    repo.git('checkout', '-q', '-b', 'feature/epic-12-x')
    repo.write('.saen/process.json', JSON.stringify({ commands }))
    repo.commit('my own skip list')
    const verdict = verdictOf(repo, null)
    expect(verdict).toMatchObject({ state: 'refused', why: "commands.skipList differs from the default branch's" })
  })
  it('the same text as the default branch: checked as before; no default ref that sets it: the commit\'s own', () => {
    const repo = new Repo()
    repo.git('checkout', '-q', '-b', 'feature/epic-12-x')
    repo.commit('code')
    expect(verdictOf(repo, '')).toMatchObject({ state: 'none' })
    const none = new Repo({ skipList: null })
    none.git('checkout', '-q', '-b', 'feature/epic-12-x')
    none.write('.saen/process.json', JSON.stringify({ commands: { skipList: LIST } }))
    none.commit('a list of its own')
    expect(verdictOf(none, '')).toMatchObject({ state: 'none' })
  })
})

// ── 119.16 DW-2: the platform list ───────────────────────────────────────────

describe('119.16 DW-2: a skip the default refs allow on this platform is allowed in every epic', () => {
  const HERE = process.platform
  const OTHER = HERE === 'darwin' ? 'linux' : 'darwin'
  const PLATFORM_REASON = 'needs a tool this platform lacks'
  /** Commits .saen/skips-by-platform.json on main (a text, or the skips of one platform), then goes back. */
  const platform = (repo, value, branch = 'main') => {
    const back = repo.git('rev-parse', '--abbrev-ref', 'HEAD')
    if (back !== branch) repo.git('checkout', '-q', branch)
    repo.write('.saen/skips-by-platform.json', typeof value === 'string' ? value : JSON.stringify(value))
    repo.commit('platform skips')
    if (back !== branch) repo.git('checkout', '-q', back)
  }
  const list = (name, ...tests) => ({ v: 1, [name]: tests.map((test) => ({ check: 'unit', test, reason: PLATFORM_REASON })) })
  /** The repo under the 1.9.8 rules: a kit lock of 1.9.8 on main (rules-198.mjs). */
  const adopt = (repo) => {
    repo.write('.saen/process-kit.lock.json', JSON.stringify({ schemaVersion: 1, kitVersion: '1.9.8', layers: ['core'], files: {} }))
    repo.commit('kit 1.9.8')
  }

  it('allowed, its line naming the platform and the reason; the epic list still comes first', () => {
    const repo = new Repo({ allowed: [['unit', 'a > epic']] })
    platform(repo, list(HERE, 'a > mac only'))
    const verdict = verdictOf(repo, 'unit\ta > epic\nunit\ta > mac only\n')
    expect(verdict).toMatchObject({ state: 'allowed', skipped: 2, allowed: 2, refused: 0, why: null })
    expect(verdict.lines).toContain(`skipped: unit a > mac only allowed (platform ${HERE}: ${PLATFORM_REASON})`)
    expect(verdict.lines.at(-1)).toBe('skipped tests: 2, all allowed')
    const other = verdictOf(repo, 'unit\ta > mac only\n', { epic: null }) // no epic: allowed too
    expect(other.state).toBe('allowed')
  })

  it('through the broker: an own-tests record of a run that skips it passes', () => {
    const repo = new Repo()
    platform(repo, list(HERE, 'a > mac only'))
    const r = repo.broker('own-tests', { skips: 'unit\ta > mac only\n' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain(`skipped: unit a > mac only allowed (platform ${HERE}: ${PLATFORM_REASON})`)
    expect(repo.skips()).toEqual([expect.objectContaining({ state: 'allowed', skipped: 1, allowed: 1, refused: 0 })])
  })

  it('B-2: a skip listed under another platform only: refused', () => {
    const repo = new Repo()
    platform(repo, list(OTHER, 'a > mac only'))
    const verdict = verdictOf(repo, 'unit\ta > mac only\n')
    expect(verdict).toMatchObject({ state: 'refused', refused: 1, why: '1 not in skips-allowed.json' })
    expect(verdict.lines).toContain('skipped: unit a > mac only is not in skips-allowed.json')
  })

  it('B-1: the file on the story branch only (or in the work tree only): not read, the skip refused', () => {
    const repo = new Repo()
    repo.git('checkout', '-q', '-b', 'story/12.1-a')
    platform(repo, list(HERE, 'a > mac only'), 'story/12.1-a')
    expect(verdictOf(repo, 'unit\ta > mac only\n')).toMatchObject({ state: 'refused', refused: 1 })
    repo.write('.saen/skips-by-platform.json', JSON.stringify(list(HERE, 'a > other')))
    expect(verdictOf(repo, 'unit\ta > other\n')).toMatchObject({ state: 'refused', refused: 1 })
  })

  it('B-7: a file in error, under the 1.9.7 rules: the note, and the skip refused as 1.9.7 would refuse it', () => {
    const repo = new Repo()
    platform(repo, '{ "v": 1, "linux": [ }')
    const verdict = verdictOf(repo, 'unit\ta > mac only\n')
    expect(verdict).toMatchObject({ state: 'refused', refused: 1, why: '1 not in skips-allowed.json' })
    expect(verdict.lines.find((line) => line.startsWith('platform skips not read: '))).toMatch(
      /^platform skips not read: \.saen\/skips-by-platform\.json: not strict JSON at [0-9a-f]{12}$/)
  })

  it('B-7: a file in error, under rules198: refused with its error; with no skip outside the epic list it is not read', () => {
    const repo = new Repo({ allowed: [['unit', 'a > epic']] })
    adopt(repo)
    platform(repo, '{ "v": 1, "linux": [ }')
    const verdict = verdictOf(repo, 'unit\ta > mac only\n')
    expect(verdict.state).toBe('refused')
    expect(verdict.why).toMatch(/^\.saen\/skips-by-platform\.json: not strict JSON at [0-9a-f]{12}$/)
    expect(verdict.lines.at(-1)).toBe(`skipped tests: refused (${verdict.why})`)
    expect(verdictOf(repo, 'unit\ta > epic\n')).toMatchObject({ state: 'allowed', refused: 0 })
  })
})
