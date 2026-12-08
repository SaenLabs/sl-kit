/**
 * process-kit-require-lease.test.mjs — story 106.9 (R22): `kit/core/.saen/require-lease.mjs`, which a repo calls from
 * its browser setup and its `commands.stackUp`, and the parts of it that command-guard.mjs uses.
 *
 * Each test has its own state folder under the temporary folder. A live lease is a lease file naming this test
 * process (run-ledger.mjs identity); a dead one names a process that has ended. The script is run from its file with
 * node, as a repo runs it, except where a test needs a system of its own (another user's file).
 *
 * KIT_REQUIRE_LEASE_SCRIPT can name another copy (to show these tests failing on a missing one).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_REQUIRE_LEASE_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'require-lease.mjs')
const BROKER = join(REPO, 'kit', 'core', '.saen', 'broker.mjs')
const USAGE = 'usage: node .saen/require-lease.mjs [--needs <name>[,<name>]]'
const line = (flags) => `require-lease: run it through the broker: node .saen/broker.mjs run ${flags} -- <command>\n`

const scratch = []
let broker
let lease
beforeAll(async () => {
  broker = await import(pathToFileURL(BROKER).href)
  lease = existsSync(SCRIPT) ? await import(pathToFileURL(SCRIPT).href) : {}
})
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})

/** A new temporary folder with a state folder (0700) in it. */
function newState() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-require-lease-')))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  const state = join(d, 'state')
  mkdirSync(state, { mode: 0o700 })
  return { root: d, state }
}
function idOf(pid) {
  const found = broker.SYSTEM.identity(pid)
  if (found.is !== 'running') throw new Error(`process ${pid} cannot be read`)
  return { pid, bootId: found.bootId, start: found.start }
}
const deadIdent = () => ({ pid: spawnSync(process.execPath, ['-e', '']).pid, bootId: idOf(process.pid).bootId, start: '1' })
/** Writes a lease (live unless ident says otherwise) holding the names given; returns its id. */
function writeLease(state, { ident = idOf(process.pid), needs, quiet, changes } = {}) {
  mkdirSync(join(state, 'leases'), { recursive: true, mode: 0o700 })
  const id = randomUUID()
  const named = needs || quiet || changes ? { needs: needs ?? [], quiet: quiet ?? [], changes: changes ?? [] } : {}
  const value = { id, ...ident, class: 'builder', what: 'e2e', cpu: { min: 1, max: 1, grant: 1 }, mem: { min: 1, max: 1, grant: 1 }, since: Date.now(), ...named }
  writeFileSync(join(state, 'leases', `${id}.json`), JSON.stringify(value), { mode: 0o600 })
  return id
}
/** Runs the script from its file with exactly this environment (and PATH, for git). */
function run(args, env, cwd) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, env: { PATH: process.env.PATH, ...env }, encoding: 'utf8', timeout: 30_000 })
  return { code: r.status, out: r.stdout, err: r.stderr }
}
const overrides = (state) => join(state, 'guard-overrides.jsonl')
const logged = (state) => readFileSync(overrides(state), 'utf8').trim().split('\n').map((l) => JSON.parse(l))

describe('DW-6: a live lease of this user that holds the names passes', () => {
  it('a live lease holding every --needs name: exit 0, nothing printed; with no --needs any live lease passes', () => {
    const { root, state } = newState()
    const id = writeLease(state, { needs: ['db', 'stack'] })
    expect(run(['--needs', 'stack'], { SAEN_STATE_DIR: state, SAEN_LEASE: id }, root)).toEqual({ code: 0, out: '', err: '' })
    expect(run(['--needs', 'stack,db'], { SAEN_STATE_DIR: state, SAEN_LEASE: id }, root)).toEqual({ code: 0, out: '', err: '' })
    const plain = writeLease(state)
    expect(run([], { SAEN_STATE_DIR: state, SAEN_LEASE: plain }, root)).toEqual({ code: 0, out: '', err: '' })
    expect(existsSync(overrides(state))).toBe(false)
  })
  it('a lease that lacks a name, as --quiet only, or none at all: exit 2 and the contract line', () => {
    const { root, state } = newState()
    const other = writeLease(state, { needs: ['other'] })
    const quiet = writeLease(state, { quiet: ['stack'] })
    expect(run(['--needs', 'stack'], { SAEN_STATE_DIR: state, SAEN_LEASE: other }, root)).toEqual({ code: 2, out: '', err: line('--needs stack') })
    expect(run(['--needs', 'stack'], { SAEN_STATE_DIR: state, SAEN_LEASE: quiet }, root)).toEqual({ code: 2, out: '', err: line('--needs stack') })
    expect(run(['--needs', 'stack,db'], { SAEN_STATE_DIR: state, SAEN_LEASE: other }, root)).toEqual({ code: 2, out: '', err: line('--needs db,stack') })
    expect(run([], { SAEN_STATE_DIR: state }, root)).toEqual({ code: 2, out: '', err: line('--class builder') })
    expect(run(['--needs', 'stack'], { SAEN_STATE_DIR: state }, root)).toEqual({ code: 2, out: '', err: line('--needs stack') })
  })
  it('break-it: a dead lease, a lease file that is a link, an id that is no lease, an empty SAEN_LEASE: exit 2', () => {
    const { root, state } = newState()
    const dead = writeLease(state, { ident: deadIdent(), needs: ['stack'] })
    const real = writeLease(state, { needs: ['stack'] })
    const linked = randomUUID()
    const target = join(root, 'elsewhere.json')
    writeFileSync(target, readFileSync(join(state, 'leases', `${real}.json`), 'utf8').replace(real, linked), { mode: 0o600 })
    symlinkSync(target, join(state, 'leases', `${linked}.json`))
    for (const id of [dead, linked, randomUUID(), 'not-a-lease', '']) {
      expect(run(['--needs', 'stack'], { SAEN_STATE_DIR: state, SAEN_LEASE: id }, root), id).toEqual({ code: 2, out: '', err: line('--needs stack') })
    }
    // the same file by its own name passes: only the link is refused
    expect(run(['--needs', 'stack'], { SAEN_STATE_DIR: state, SAEN_LEASE: real }, root).code).toBe(0)
  })
  it("break-it: another user's lease file (the ownership check of the real state reader) is refused", async () => {
    const { root, state } = newState()
    const id = writeLease(state, { needs: ['stack'] })
    const errs = []
    const mine = { ...lease.SYSTEM, env: () => ({ SAEN_STATE_DIR: state, SAEN_LEASE: id }), cwd: () => root, err: (t) => errs.push(t) }
    const prior = process.env.SAEN_STATE_DIR
    process.env.SAEN_STATE_DIR = state
    try {
      expect(await lease.main(['--needs', 'stack'], mine)).toBe(0)
      const other = { ...broker.SYSTEM, uid: broker.SYSTEM.uid + 1 }
      const theirs = { ...mine, grantOf: async (lid) => broker.grantOf(lid, other) }
      expect(await lease.main(['--needs', 'stack'], theirs)).toBe(2)
      expect(errs).toEqual([line('--needs stack')])
    } finally {
      if (prior === undefined) delete process.env.SAEN_STATE_DIR
      else process.env.SAEN_STATE_DIR = prior
    }
  })
  it('break-it: `npm run e2e` with no lease: the setup call exits 2 (the guard passes those words, this does not)', () => {
    const { root, state } = newState()
    expect(run(['--needs', 'stack'], { SAEN_STATE_DIR: state, npm_lifecycle_event: 'e2e' }, root)).toEqual({ code: 2, out: '', err: line('--needs stack') })
  })
})

describe('DW-6: SAEN_BROKER=off and the override', () => {
  it('SAEN_BROKER=off: exit 0 and one line, whatever else is set', () => {
    const { root, state } = newState()
    for (const args of [[], ['--needs', 'stack']]) {
      expect(run(args, { SAEN_STATE_DIR: state, SAEN_BROKER: 'off' }, root)).toEqual({ code: 0, out: '', err: 'require-lease: SAEN_BROKER=off; not checked\n' })
    }
    expect(existsSync(overrides(state))).toBe(false)
  })
  it('SAEN_GUARD_OVERRIDE=<reason>: exit 0, one line {time, repo, pattern, reason} in guard-overrides.jsonl, mode 0600', () => {
    const { root, state } = newState()
    const before = Date.now()
    expect(run(['--needs', 'stack'], { SAEN_STATE_DIR: state, SAEN_GUARD_OVERRIDE: 'host has no stack yet' }, root)).toEqual({ code: 0, out: '', err: '' })
    const [one, ...rest] = logged(state)
    expect(rest).toEqual([])
    expect(Object.keys(one).sort()).toEqual(['pattern', 'reason', 'repo', 'time'])
    expect(one.reason).toBe('host has no stack yet')
    expect(one.pattern).toBe('require-lease --needs stack')
    expect(Date.parse(one.time)).toBeGreaterThanOrEqual(before - 1000)
    expect(statSync(overrides(state)).mode & 0o777).toBe(0o600)
    expect(run([], { SAEN_STATE_DIR: state, SAEN_GUARD_OVERRIDE: 'abc' }, root).code).toBe(0)
    expect(logged(state).length).toBe(2)
  })
  it('break-it: an empty, short or 1 000-character reason does not pass and logs nothing', () => {
    const { root, state } = newState()
    for (const reason of ['', 'ab', 'x'.repeat(201), 'y'.repeat(1000), 'tab\there']) {
      expect(run(['--needs', 'stack'], { SAEN_STATE_DIR: state, SAEN_GUARD_OVERRIDE: reason }, root), reason.slice(0, 20)).toEqual({ code: 2, out: '', err: line('--needs stack') })
    }
    expect(run([], { SAEN_STATE_DIR: state, SAEN_GUARD_OVERRIDE: 'z'.repeat(200) }, root).code).toBe(0)
    expect(logged(state).map((one) => one.reason)).toEqual(['z'.repeat(200)])
  })
  it('an override whose line cannot be written is refused (no unlogged override)', () => {
    const { root, state } = newState()
    mkdirSync(overrides(state)) // a folder where the log should be
    expect(run(['--needs', 'stack'], { SAEN_STATE_DIR: state, SAEN_GUARD_OVERRIDE: 'reason here' }, root)).toEqual({ code: 2, out: '', err: line('--needs stack') })
    const loose = newState()
    writeFileSync(overrides(loose.state), '', { mode: 0o644 }) // a log another user could read
    expect(run([], { SAEN_STATE_DIR: loose.state, SAEN_GUARD_OVERRIDE: 'reason here' }, loose.root)).toEqual({ code: 2, out: '', err: line('--class builder') })
    expect(readFileSync(overrides(loose.state), 'utf8')).toBe('')
  })
})

describe('DW-6: arguments and script conventions', () => {
  it('bad arguments: exit 2 and the usage line', () => {
    const { root, state } = newState()
    for (const args of [['--needs'], ['--needs', 'Stack'], ['--needs', 'a,,b'], ['--needs', 'a', '--needs', 'b'], ['--other', 'x'], ['stack'], ['--needs=stack'], ['--needs', Array.from({ length: 9 }, (_, n) => `n${n}`).join(',')]]) {
      expect(run(args, { SAEN_STATE_DIR: state }, root), args.join(' ')).toEqual({ code: 2, out: '', err: `${USAGE}\n` })
    }
  })
  it('another system than Linux and macOS: exit 3', async () => {
    const errs = []
    expect(await lease.main([], { ...lease.SYSTEM, platform: 'win32', err: (t) => errs.push(t) })).toBe(3)
    expect(errs).toEqual(['require-lease: this runs on Linux and macOS only\n'])
  })
  it('importing runs nothing; main and a frozen SYSTEM; ≤ 500 lines and 40,960 bytes; Node built-ins and kit files only', () => {
    const source = readFileSync(SCRIPT, 'utf8')
    expect(source.split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(source)).toBeLessThanOrEqual(40_960)
    expect(typeof lease.main).toBe('function')
    expect(Object.isFrozen(lease.SYSTEM)).toBe(true)
    const imported = [...source.matchAll(/(?:^\s*import\b[^'"\n]*|\bimport\()\s*['"]([^'"]+)['"]/gm)].map((m) => m[1])
    expect(imported.filter((name) => !/^node:/.test(name) && !/^\.\/[a-z-]+\.mjs$/.test(name))).toEqual([])
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(SCRIPT).href)})`], { encoding: 'utf8' })
    expect([r.status, r.stdout, r.stderr]).toEqual([0, '', ''])
  })
})

describe('the parts command-guard.mjs uses', () => {
  it('overrideReason: 3 to 200 printable characters, else null', () => {
    expect(['abc', 'a b', 'z'.repeat(200), 'é dé'].map(lease.overrideReason)).toEqual(['abc', 'a b', 'z'.repeat(200), 'é dé'])
    expect(['', 'ab', 'z'.repeat(201), 'a\tb', 'a‮b', undefined, 3].map(lease.overrideReason)).toEqual(Array(7).fill(null))
  })
  it('flagsOf: the names as broker.mjs run takes them, or --class builder', () => {
    expect(lease.flagsOf({})).toBe('--class builder')
    expect(lease.flagsOf({ needs: ['stack'] })).toBe('--needs stack')
    expect(lease.flagsOf({ needs: ['db', 'stack'], quiet: ['docker'], changes: [] })).toBe('--needs db,stack --quiet docker')
  })
})
