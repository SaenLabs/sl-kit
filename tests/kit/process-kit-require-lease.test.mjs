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
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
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
  it('SAEN_BROKER=off: exit 0 and one line, whatever else is set; logged as an override (review A M8)', () => {
    const { root, state } = newState()
    for (const args of [[], ['--needs', 'stack']]) {
      expect(run(args, { SAEN_STATE_DIR: state, SAEN_BROKER: 'off' }, root)).toEqual({ code: 0, out: '', err: 'require-lease: SAEN_BROKER=off; not checked, logged\n' })
    }
    expect(logged(state).map((one) => one.pattern)).toEqual(['require-lease (SAEN_BROKER=off)', 'require-lease --needs stack (SAEN_BROKER=off)'])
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
  it('break-it (112.9, DW-3): an empty reason gives the refusal, a reason out of 3 to 1000 characters gives the range line, and nothing is logged', () => {
    const { root, state } = newState()
    const range = `${lease.rangeLine('ab')}\n`
    expect(range).toBe('SAEN_GUARD_OVERRIDE was set, but the reason must be 3 to 1000 characters with no control characters.\n')
    expect(run(['--needs', 'stack'], { SAEN_STATE_DIR: state, SAEN_GUARD_OVERRIDE: '' }, root)).toEqual({ code: 2, out: '', err: line('--needs stack') })
    for (const reason of ['ab', 'x'.repeat(1001), 'tab\there']) {
      expect(run(['--needs', 'stack'], { SAEN_STATE_DIR: state, SAEN_GUARD_OVERRIDE: reason }, root), reason.slice(0, 20)).toEqual({ code: 2, out: '', err: range })
    }
    expect(run([], { SAEN_STATE_DIR: state, SAEN_GUARD_OVERRIDE: 'z"\'q'.repeat(250) }, root).code).toBe(0) // 1000 characters, quotes allowed
    expect(logged(state).map((one) => one.reason)).toEqual(['z"\'q'.repeat(250)]) // logged whole
  })
  it('an override whose line cannot be written is refused (no unlogged override)', () => {
    const { root, state } = newState()
    mkdirSync(overrides(state)) // a folder where the log should be
    expect(run(['--needs', 'stack'], { SAEN_STATE_DIR: state, SAEN_GUARD_OVERRIDE: 'reason here' }, root)).toEqual({ code: 2, out: '', err: line('--needs stack') })
    const loose = newState()
    writeFileSync(overrides(loose.state), '', { mode: 0o644 }) // a log another user could read
    expect(run([], { SAEN_STATE_DIR: loose.state, SAEN_GUARD_OVERRIDE: 'reason here' }, loose.root)).toEqual({ code: 2, out: '', err: line('--class builder') })
    expect(readFileSync(overrides(loose.state), 'utf8')).toBe('')
    const link = newState()
    const target = join(link.root, 'elsewhere.jsonl')
    writeFileSync(target, '', { mode: 0o600 })
    symlinkSync(target, overrides(link.state)) // never written through a link
    expect(run([], { SAEN_STATE_DIR: link.state, SAEN_GUARD_OVERRIDE: 'reason here' }, link.root)).toEqual({ code: 2, out: '', err: line('--class builder') })
    expect(readFileSync(target, 'utf8')).toBe('')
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
  it('overrideReason: 3 to 1000 characters with no control character, else null', () => {
    expect(['abc', 'a b', 'z'.repeat(1000), 'é dé'].map(lease.overrideReason)).toEqual(['abc', 'a b', 'z'.repeat(1000), 'é dé'])
    expect(['', 'ab', 'z'.repeat(1001), 'a\tb', 'a‮b', undefined, 3].map(lease.overrideReason)).toEqual(Array(7).fill(null))
  })
  it('flagsOf: the names as broker.mjs run takes them, or --class builder', () => {
    expect(lease.flagsOf({})).toBe('--class builder')
    expect(lease.flagsOf({ needs: ['stack'] })).toBe('--needs stack')
    expect(lease.flagsOf({ needs: ['db', 'stack'], quiet: ['docker'], changes: [] })).toBe('--needs db,stack --quiet docker')
  })
})

describe('PR review A M8 and M6: whose lease passes', () => {
  const LOG_SCRIPT = join(REPO, 'kit', 'core', '.saen', 'broker-log.mjs')
  const sleepers = []
  afterAll(() => { for (const one of sleepers) try { process.kill(one.pid, 'SIGKILL') } catch { /* gone */ } })
  /** A live process that is not an ancestor of the script (another session's run). */
  function stranger() {
    const child = spawn('sleep', ['120'], { stdio: 'ignore' })
    sleepers.push(child)
    for (let at = 0; at < 200 && broker.SYSTEM.identity(child.pid).is !== 'running'; at += 1) spawnSync('sleep', ['0.01'])
    return idOf(child.pid)
  }
  /** A git repo in a temporary folder and its repo id (broker-log.mjs repoOf). */
  async function gitRepo(root) {
    const dir = join(root, 'app')
    mkdirSync(dir)
    spawnSync('git', ['init', '-q'], { cwd: dir, env: { PATH: process.env.PATH, HOME: root } })
    return { dir, repo: (await import(pathToFileURL(LOG_SCRIPT).href)).repoOf(dir).repo }
  }

  it('M8: a live lease of this user whose process is not an ancestor of the caller: exit 2', () => {
    const { root, state } = newState()
    const id = writeLease(state, { ident: stranger(), needs: ['stack'] })
    expect(run(['--needs', 'stack'], { SAEN_STATE_DIR: state, SAEN_LEASE: id }, root)).toEqual({ code: 2, out: '', err: line('--needs stack') })
  })
  it('M8: a lease of another repo id: exit 2; of this repo: exit 0', async () => {
    const { root, state } = newState()
    const { dir, repo } = await gitRepo(root)
    const other = writeLease(state, { needs: ['stack'] })
    const value = JSON.parse(readFileSync(join(state, 'leases', `${other}.json`), 'utf8'))
    writeFileSync(join(state, 'leases', `${other}.json`), JSON.stringify({ ...value, repo: 'app-000000000000' }), { mode: 0o600 })
    expect(run(['--needs', 'stack'], { SAEN_STATE_DIR: state, SAEN_LEASE: other }, dir).code).toBe(2)
    writeFileSync(join(state, 'leases', `${other}.json`), JSON.stringify({ ...value, repo }), { mode: 0o600 })
    expect(run(['--needs', 'stack'], { SAEN_STATE_DIR: state, SAEN_LEASE: other }, dir)).toEqual({ code: 0, out: '', err: '' })
  })
  it('M8: SAEN_BROKER=off passes only as a logged override', () => {
    const { root, state } = newState()
    expect(run(['--needs', 'stack'], { SAEN_STATE_DIR: state, SAEN_BROKER: 'off' }, root).code).toBe(0)
    expect(logged(state)).toEqual([expect.objectContaining({ pattern: 'require-lease --needs stack (SAEN_BROKER=off)', reason: 'SAEN_BROKER=off' })])
    expect(run([], { SAEN_STATE_DIR: state, SAEN_BROKER: 'off', SAEN_GUARD_OVERRIDE: 'CI has no broker' }, root).code).toBe(0)
    expect(logged(state)[1]).toMatchObject({ pattern: 'require-lease (SAEN_BROKER=off)', reason: 'CI has no broker' })
  })
  it('M6 (R49): a waiting run\'s entry passes only while the sweep\'s start record of SAEN_STACK_ID names it, from the sweeping process', async () => {
    const { root, state } = newState()
    const { dir, repo } = await gitRepo(root)
    const waiter = stranger()
    mkdirSync(join(state, 'leases'), { recursive: true, mode: 0o700 })
    const id = randomUUID()
    const wait = { id, ...waiter, class: 'builder', what: 'e2e', cpu: { min: 1, max: 1 }, mem: { min: 1, max: 1 }, arrival: 1, needs: ['stack'], quiet: [], changes: [], repo, worktree: dir }
    writeFileSync(join(state, 'leases', `${id}.wait`), JSON.stringify(wait), { mode: 0o600 })
    const env = { SAEN_STATE_DIR: state, SAEN_LEASE: id, SAEN_STACK_ID: '1' }
    expect(run(['--needs', 'stack'], env, dir).code).toBe(2) // no start record
    const name = `${repo.replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 32)}-${createHash('sha256').update(repo).digest('hex').slice(0, 16)}.json`
    mkdirSync(join(state, 'stacks'), { mode: 0o700 })
    const pool = (stack) => writeFileSync(join(state, 'stacks', name), JSON.stringify({ repo, commands: {}, limits: {}, sizes: [], stacks: [stack] }), { mode: 0o600 })
    const record = { n: 1, state: 'starting', for: id, worktree: dir, since: 1, by: idOf(process.pid) }
    pool(record)
    expect(run(['--needs', 'stack'], env, dir)).toEqual({ code: 0, out: '', err: '' })
    expect(run(['--needs', 'stack'], { ...env, SAEN_STACK_ID: '2' }, dir).code).toBe(2)
    pool({ ...record, for: randomUUID() })
    expect(run(['--needs', 'stack'], env, dir).code).toBe(2)
    pool({ ...record, by: stranger() }) // a start record of another process
    expect(run(['--needs', 'stack'], env, dir).code).toBe(2)
    pool({ ...record, state: 'free' })
    expect(run(['--needs', 'stack'], env, dir).code).toBe(2)
  })
})
