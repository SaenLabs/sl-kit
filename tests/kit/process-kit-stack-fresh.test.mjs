/**
 * process-kit-stack-fresh.test.mjs — story 119.17: whether a pool stack is fresh for the run about to take it, and the
 * rest of a stack whose start failed, `kit/core/.saen/stack-fresh.mjs` (Mac feedback A.6).
 *
 * The command is read from real git repos made under the temporary folder (a main branch, a linked worktree, an
 * origin ref set with update-ref); no remote is reached. A fake runner records each command it is asked to start and
 * answers what the test sets; one test starts real bash children through broker-stacks.mjs's runner to show the 60 s
 * limit stops a process group (the limit is made short there; the default is checked as passed). No test reads the real
 * home: the setup file redirects HOME, and the state folder is a new temporary one.
 * KIT_STACK_FRESH_SCRIPT can name another copy of the script.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { childEnv } from '../setup/no-real-home.mjs'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_STACK_FRESH_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'stack-fresh.mjs')
const FRESH = 'scripts/fresh.sh {stack}'
const ME = { pid: 4242, bootId: 'boot', start: 's4242' }

const scratch = []
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
function temp(prefix) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

let F, STACKS
beforeAll(async () => {
  F = await import(pathToFileURL(SCRIPT).href)
  STACKS = await import(pathToFileURL(join(REPO, 'kit', 'core', '.saen', 'broker-stacks.mjs')).href)
})

/** A git repo with main holding `settings` as .saen/process.json (null: no file); a linked worktree on `branch`. */
function repoWith(settings, { branch = null, branchSettings } = {}) {
  const top = temp('kit-fresh-repo-')
  const env = childEnv({ GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' })
  const git = (cwd, ...args) => {
    const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, env, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  git(top, 'init', '-q', '-b', 'main')
  mkdirSync(join(top, '.saen'))
  writeFileSync(join(top, 'README.md'), 'x\n')
  if (settings !== null) writeFileSync(join(top, '.saen', 'process.json'), typeof settings === 'string' ? settings : JSON.stringify(settings))
  git(top, 'add', '-A')
  git(top, 'commit', '-q', '-m', 'one')
  let worktree = top
  if (branch !== null) {
    worktree = join(temp('kit-fresh-wt-'), 'wt')
    git(top, 'worktree', 'add', '-q', '-b', branch, worktree)
    if (branchSettings !== undefined) {
      if (branchSettings === null) git(worktree, 'rm', '-q', '.saen/process.json')
      else writeFileSync(join(worktree, '.saen', 'process.json'), JSON.stringify(branchSettings))
      git(worktree, 'commit', '-q', '-am', 'branch')
    }
  }
  return { top, worktree, git }
}
const withFresh = (text, more = {}) => ({ layers: ['core'], commands: { stackFresh: text, ...more } })

/** A test system: a fake runner answering `answer(text, options)` (a code or { code, first, late }). */
function lab(answer = () => 0) {
  const l = { calls: [], events: [] }
  l.system = {
    env: () => ({ PATH: '/usr/bin', SAEN_STACK_ID: '99', SAEN_LEASE: 'outer' }),
    wall: () => Date.parse('2026-12-24T10:00:00Z'),
    log: (event) => l.events.push(event),
    run: async (text, options) => { l.calls.push({ text, ...options }); return answer(text, options) },
  }
  return l
}
const stack = (n, more = {}) => ({ n, state: 'free', worktree: '/x', since: 1, ...more })

describe('DW-1 freshOf: the command from the raw blobs of the default refs and of HEAD', () => {
  it('no default ref sets commands.stackFresh: fresh, and nothing runs', async () => {
    const { top } = repoWith({ layers: ['core'], commands: { stackUp: 'up' } })
    const l = lab()
    expect(await F.freshOf(stack(1), { worktree: top }, l.system)).toEqual({ state: 'fresh', why: 'commands.stackFresh not set' })
    expect(F.freshCommand(top, l.system)).toEqual({ off: true })
    expect(l.calls).toEqual([])
  })
  it('a folder with no default ref at all (not a repo): off, nothing runs', async () => {
    const l = lab()
    expect(await F.freshOf(stack(1), { worktree: temp('kit-fresh-none-') }, l.system)).toMatchObject({ state: 'fresh' })
    expect(l.calls).toEqual([])
  })
  it('set on main and the same at HEAD: bash -c text with {stack} filled, SAEN_STACK_ID and _NAME, the worktree, 60 s; exit 0 fresh', async () => {
    const { worktree } = repoWith(withFresh(FRESH), { branch: 'feature' })
    const l = lab(() => ({ code: 0, tail: '', first: '', late: false }))
    expect(await F.freshOf(stack(3, { name: 't3' }), { worktree }, l.system)).toEqual({ state: 'fresh', why: 'exit 0' })
    expect(l.calls).toHaveLength(1)
    expect(l.calls[0]).toMatchObject({ text: 'scripts/fresh.sh t3', cwd: worktree, limitMs: 60_000 })
    expect(l.calls[0].env).toMatchObject({ PATH: '/usr/bin', SAEN_STACK_ID: '3', SAEN_STACK_NAME: 't3' })
    expect(l.calls[0].env.SAEN_LEASE).toBeUndefined()
    expect(F.FRESH_LIMIT_MS).toBe(60_000)
  })
  it('the stack\'s own ports reach the command (SAEN_PORTS, SAEN_PORT)', async () => {
    const { top } = repoWith(withFresh(FRESH))
    const l = lab()
    await F.freshOf(stack(1, { ports: [41000, 41001] }), { worktree: top }, l.system)
    expect(l.calls[0].env).toMatchObject({ SAEN_PORTS: '41000,41001', SAEN_PORT: '41000' })
  })
  it('exit 1: stale, its first output line escaped and cut to 200 characters as why', async () => {
    const { top } = repoWith(withFresh(FRESH))
    const first = `stale: seeded for main \u001b[31m${'x'.repeat(300)}`
    const l = lab(() => ({ code: 1, first, tail: 'later', late: false }))
    const got = await F.freshOf(stack(1), { worktree: top }, l.system)
    expect(got.state).toBe('stale')
    expect(got.why.startsWith('stale: seeded for main \\x1b[31m')).toBe(true)
    expect(got.why).toHaveLength(200)
  })
  it('exit 1 with no output: stale, why `exit 1`; exit 2: unknown `exit 2`; a runner that throws: unknown `exit 127`', async () => {
    const { top } = repoWith(withFresh(FRESH))
    expect(await F.freshOf(stack(1), { worktree: top }, lab(() => 1).system)).toEqual({ state: 'stale', why: 'exit 1' })
    expect(await F.freshOf(stack(1), { worktree: top }, lab(() => ({ code: 2 })).system)).toEqual({ state: 'unknown', why: 'exit 2' })
    expect(await F.freshOf(stack(1), { worktree: top }, lab(() => { throw new Error('no') }).system)).toEqual({ state: 'unknown', why: 'exit 127' })
  })
  it('B-1: a branch whose own .saen/process.json sets another command: refused, nothing runs', async () => {
    const { worktree } = repoWith(withFresh(FRESH), { branch: 'feature', branchSettings: withFresh('true') })
    const l = lab()
    expect(await F.freshOf(stack(1), { worktree }, l.system)).toEqual({ state: 'refused', why: "commands.stackFresh differs from the default branch's" })
    expect(l.calls).toEqual([])
  })
  it('F-M11: a branch that dropped the file, or sets no commands.stackFresh key, runs the default refs\' text (a branch adds no command)', async () => {
    const dropped = repoWith(withFresh(FRESH), { branch: 'feature', branchSettings: null })
    expect(F.freshCommand(dropped.worktree, {})).toEqual({ text: FRESH })
    const unset = repoWith(withFresh(FRESH), { branch: 'feature', branchSettings: { layers: ['core'], commands: { stackUp: 'up' } } })
    const l = lab()
    expect(await F.freshOf(stack(1, { name: 't1' }), { worktree: unset.worktree }, l.system)).toEqual({ state: 'fresh', why: 'exit 0' })
    expect(l.calls.map((one) => one.text)).toEqual(['scripts/fresh.sh t1'])
    const bad = repoWith(withFresh(FRESH), { branch: 'feature', branchSettings: withFresh('') })
    expect(F.freshCommand(bad.worktree, {})).toEqual({ text: FRESH }) // an empty text is no text: as not set
  })
  it('S-L7: the command\'s environment has no secret names (*_TOKEN, *_KEY, *_SECRET, *PASSWORD, ANTHROPIC_*, AWS_*); others pass', async () => {
    const { top } = repoWith(withFresh(FRESH))
    const l = lab()
    l.system.env = () => ({ PATH: '/usr/bin', GH_TOKEN: 't', OPENAI_API_KEY: 'k', STRIPE_SECRET: 's', DB_PASSWORD: 'p', db_password: 'p',
      ANTHROPIC_BASE_URL: 'u', AWS_REGION: 'r', KEYBOARD: 'us', TOKEN_TTL: '5', LANG: 'C' })
    await F.freshOf(stack(1), { worktree: top }, l.system)
    expect(Object.keys(l.calls[0].env).filter((name) => !name.startsWith('SAEN_')).sort()).toEqual(['KEYBOARD', 'LANG', 'PATH', 'TOKEN_TTL'])
  })
  it('only committed blobs count: a work-tree edit of the setting changes nothing', async () => {
    const { worktree } = repoWith(withFresh(FRESH), { branch: 'feature' })
    writeFileSync(join(worktree, '.saen', 'process.json'), JSON.stringify(withFresh('echo mine')))
    expect(F.freshCommand(worktree, {})).toEqual({ text: FRESH })
  })
  it('the raw blob: keys the settings reader does not know are no reason to drop the command', async () => {
    const { top } = repoWith({ layers: ['core'], someLaterKey: { a: 1 }, commands: { stackFresh: FRESH, stackLater: 'x' } })
    expect(F.freshCommand(top, {})).toEqual({ text: FRESH })
  })
  it('origin/main is a default ref before local main: its text is the one HEAD must hold', async () => {
    const { top, git } = repoWith(withFresh(FRESH))
    const first = git(top, 'rev-parse', 'HEAD')
    writeFileSync(join(top, '.saen', 'process.json'), JSON.stringify(withFresh('echo local')))
    git(top, 'commit', '-q', '-am', 'local only')
    git(top, 'update-ref', 'refs/remotes/origin/main', first)
    expect(F.freshCommand(top, {})).toEqual({ state: 'refused', why: "commands.stackFresh differs from the default branch's" })
    git(top, 'checkout', '-q', '-b', 'side', first)
    expect(F.freshCommand(top, {})).toEqual({ text: FRESH })
  })
  it('a default ref\'s blob that is not strict JSON: unknown, nothing runs', async () => {
    const { top } = repoWith(`{ "commands": { "stackFresh": "${FRESH}", }, }`)
    const l = lab()
    expect(await F.freshOf(stack(1), { worktree: top }, l.system)).toEqual({ state: 'unknown', why: '.saen/process.json of a default ref is not a JSON object' })
    expect(l.calls).toEqual([])
  })
  it('B-2: a command that sleeps for ever is stopped (its process group too): unknown, `stopped at <limit> s`', async () => {
    const marks = temp('kit-fresh-marks-')
    const { top } = repoWith(withFresh(`sleep 1000 & echo $! > ${marks}/child; sleep 1000 # {stack}`))
    const system = { ...lab().system, run: STACKS.SYSTEM.run, env: () => ({ PATH: process.env.PATH }), freshLimitMs: 400 }
    const begun = Date.now()
    expect(await F.freshOf(stack(1), { worktree: top }, system)).toEqual({ state: 'unknown', why: 'stopped at 0.4 s' })
    expect(Date.now() - begun).toBeLessThan(10_000)
    const child = Number(readFileSync(join(marks, 'child'), 'utf8'))
    await sleep(100)
    expect(() => process.kill(child, 0)).toThrow()
  })
  it('the real runner: the first output line is the why of a stale stack', async () => {
    const { top } = repoWith(withFresh('echo "stale: seeded for main"; echo more; exit 1'))
    const system = { ...lab().system, run: STACKS.SYSTEM.run, env: () => ({ PATH: process.env.PATH }) }
    expect(await F.freshOf(stack(1), { worktree: top }, system)).toEqual({ state: 'stale', why: 'stale: seeded for main' })
  })
})

describe('DW-2 rested, lastLines and freshStep', () => {
  const at = Date.parse('2026-12-24T10:00:00Z')
  const failed = { stacks: [], rests: { 2: { startFailed: new Date(at).toISOString(), log: 'address already in use' } } }
  it('B-5: rested for 30 minutes after the failed start: yes at 5 min, no at 31 min, no for another number or a time ahead', () => {
    expect(F.rested(failed, 2, at + 5 * 60_000)).toBe(true)
    expect(F.rested(failed, 2, at + 29 * 60_000)).toBe(true)
    expect(F.rested(failed, 2, at + 31 * 60_000)).toBe(false)
    expect(F.rested(failed, 3, at + 60_000)).toBe(false)
    expect(F.rested(failed, 2, at - 60_000)).toBe(false)
    expect(F.rested({ stacks: [], rests: { 2: { startFailed: 'soon' } } }, 2, at)).toBe(false)
  })
  it('restAfter keeps a failure with its log and drops it on a later success', () => {
    const pool = { stacks: [] }
    expect(F.restAfter(pool, 4, { code: 1, tail: 'a\nb' }, at)).toBe(1)
    expect(pool.rests).toEqual({ 4: { startFailed: new Date(at).toISOString(), log: 'a\nb' } })
    expect(F.restAfter(pool, 4, { code: 0, tail: '' }, at + 60_000)).toBe(0)
    expect(pool.rests).toEqual({})
  })
  it('lastLines: copies both streams to the broker\'s stderr, keeps the last 20 lines escaped, at most 4 KiB, and the first line', async () => {
    const [stdout, stderr] = [new PassThrough(), new PassThrough()]
    const copied = []
    const kept = F.lastLines({ stdout, stderr }, (chunk) => copied.push(String(chunk)))
    for (let i = 1; i <= 25; i += 1) stdout.write(`line ${i}\n`)
    stderr.write('bell \u0007 here\n')
    stdout.end(), stderr.end()
    await kept.settle()
    const tail = kept.tail().split('\n')
    expect(tail).toHaveLength(20)
    expect(tail[0]).toBe('line 7')
    expect(tail.at(-1)).toBe('bell \\x07 here')
    expect(kept.first()).toBe('line 1')
    expect(copied.join('')).toContain('line 1\n')
    const [long, quiet] = [new PassThrough(), new PassThrough()]
    const big = F.lastLines({ stdout: long, stderr: quiet }, () => {})
    for (let i = 0; i < 20; i += 1) long.write(`${String(i).padStart(2, '0')}${'y'.repeat(400)}\n`)
    long.end(), quiet.end()
    await big.settle()
    expect(Buffer.byteLength(big.tail())).toBeLessThanOrEqual(4096)
    expect(big.tail().endsWith(`19${'y'.repeat(400)}`)).toBe(true)
  })
  it('lastLines settle does not wait for a stream a left-over process holds open (at most 200 ms)', async () => {
    const kept = F.lastLines({ stdout: new PassThrough(), stderr: new PassThrough() }, () => {})
    const begun = Date.now()
    await kept.settle()
    expect(Date.now() - begun).toBeLessThan(2_000)
  })
  const turn = (more = {}) => ({ want: 1, me: ME, pick: () => true, quiet: () => undefined, ...more })
  it('freshStep off (no default ref sets it): every free stack of the taker, lowest first, as 1.9.7', () => {
    const { top } = repoWith({ layers: ['core'] })
    const pool = { stacks: [stack(2), stack(1), stack(3, { state: 'busy' })] }
    expect(F.freshStep(pool, { worktree: top }, lab().system, turn({ want: 2 })).map((one) => one.n)).toEqual([1, 2])
  })
  it('freshStep on: the first free stack is held `resetting` by this process and asked; a quiet run: none asked, none given', () => {
    const { top } = repoWith(withFresh(FRESH))
    const pool = { stacks: [stack(2), stack(1)] }
    const system = lab().system
    expect(F.freshStep(pool, { worktree: top }, system, turn())).toEqual({ check: expect.objectContaining({ n: 1, state: 'resetting', by: ME }) })
    expect(pool.stacks.find((one) => one.n === 1)).toMatchObject({ state: 'resetting', by: ME })
    const other = { stacks: [stack(1)] }
    expect(F.freshStep(other, { worktree: top }, lab().system, turn({ quiet: () => ({ class: 'final' }) }))).toEqual([])
    expect(other.stacks[0].state).toBe('free')
  })
  it('freshStep refused: each free stack gets the answer in the pool\'s `fresh` key, `stack-stale` logged, none handed out', () => {
    const { worktree } = repoWith(withFresh(FRESH), { branch: 'feature', branchSettings: withFresh('true') })
    const l = lab()
    const pool = { stacks: [stack(1), stack(2)] }
    expect(F.freshStep(pool, { worktree, repo: 'acme/site', id: 'L' }, l.system, turn())).toEqual([])
    expect(pool.fresh).toEqual({
      1: { state: 'refused', why: "commands.stackFresh differs from the default branch's", time: '2026-12-24T10:00:00.000Z' },
      2: { state: 'refused', why: "commands.stackFresh differs from the default branch's", time: '2026-12-24T10:00:00.000Z' },
    })
    expect(l.events.map((event) => event.type)).toEqual(['stack-stale', 'stack-stale'])
    expect(pool.stacks.map((one) => one.state)).toEqual(['free', 'free'])
    expect(l.calls).toEqual([])
  })
})
