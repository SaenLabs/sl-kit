/**
 * process-kit-approvals-1-8-2.test.mjs: story 108.9, the exemption list and the approvals Lows of epic 107's reviews.
 *
 *   DW-1  review D M2: both checks report a grown list from HEAD's first-parent history, read with
 *         --no-replace-objects; a 1.8.1 lock with no list is a problem line; a shallow clone is a notice (R19).
 *   DW-2  review D M1: the list first seen on this computer; a name only the default ref's list holds is not exempt.
 *   DW-4  review D L1: story ids compared as numbers after lower-casing; full-width digits and look-alike dots are none.
 *   DW-5  review D L2: off the pattern an id counts at the start of a part or after a story word; chore/, deps/ ...
 *         are never story branches.
 *   DW-8  review C L13: a candidate transcript line is read 64 KiB first.
 *
 * Each case makes a real git repo in a temporary folder. The state folder of DW-2 is a temporary folder, never the
 * user's own.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, chmodSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as A from '../../kit/core/.saen/approvals.mjs'
import * as ex from '../../kit/core/.saen/approvals-exempt.mjs'
import * as T from '../../kit/core/.saen/approvals-transcript.mjs'
import { repoOf } from '../../kit/core/.saen/broker-log.mjs'
import { checkRepo } from '../../src/process/check.mjs'

const KIT = join(__dirname, '..', '..', 'kit')
const CORE = join(KIT, 'core', '.saen')
const GUARD_DIR = join(KIT, 'guard', '.saen')
const LOCK = '.saen/process-kit.lock.json'
const S1 = 'aaaaaaaa-0000-4000-8000-000000000001'

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-approvals-182-')))
  scratch.push(d)
  return d
}
const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
function git(dir, args, date) {
  const dated = date ? { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date } : {}
  const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: dir, encoding: 'utf8', env: { ...ENV, GIT_CONFIG_NOSYSTEM: '1', ...dated },
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
function put(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
}
const commit = (root, message, date) => {
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', message], date)
  return git(root, ['rev-parse', 'HEAD'])
}
const lockOf = (extra, kitVersion = '1.8.1', layers = ['guard']) => `${JSON.stringify({ schemaVersion: 1, kitVersion, layers, files: {}, ...extra }, null, 2)}\n`
const story = (title) => `# Story ${title}\n\n## Goal\n\nBuild it.\n\n## Screens and flow\n\nNo UI\n\n## Done When\n`
const EPICS = {
  'docs/epics/12-demo/README.md': '# Epic 12\n\n## Approvals\n\n',
  'docs/epics/12-demo/stories/STORY-12.1-a.md': story('12.1: a'),
  'docs/epics/13-new/README.md': '# Epic 13\n\n## Approvals\n\n',
  'docs/epics/13-new/BRIEF.md': '# Brief\n',
  'docs/epics/13-new/stories/STORY-13.1-a.md': story('13.1: a'),
  'docs/epics/13-new/stories/STORY-13.2a-b.md': story('13.2a: b'),
}

/** A repo whose `main` holds the epics, `.saen/process.json` ({} unless given) and a lock listing `list`. */
function lab({ list = ['12-demo'], settings = {}, guard = false } = {}) {
  const base = temp()
  const root = join(base, 'repo')
  mkdirSync(join(root, '.saen'), { recursive: true })
  if (guard) {
    for (const name of readdirSync(CORE).filter((n) => n.endsWith('.mjs'))) copyFileSync(join(CORE, name), join(root, '.saen', name))
    for (const name of ['command-guard.mjs', 'agent-start-guard.mjs', 'approvals-guard.mjs', 'approvals-git.mjs', 'logs-guard.mjs', 'guard-timing.mjs', 'override-first.mjs']) copyFileSync(join(GUARD_DIR, name), join(root, '.saen', name))
  }
  git(root, ['init', '-q', '-b', 'main'])
  put(root, { '.saen/process.json': JSON.stringify(settings), [LOCK]: lockOf({ approvalsExempt: list }), ...EPICS })
  commit(root, 'kit and epics', '2026-12-05T12:00:00Z')
  const state = join(base, 'state')
  mkdirSync(state, { mode: 0o700 })
  const logs = join(base, '.claude', 'projects', 'p')
  mkdirSync(logs, { recursive: true })
  writeFileSync(join(logs, `${S1}.jsonl`), '')
  return { root, base, state, system: { exempt: { stateDir: () => state } } }
}
const gate = (t, id) => A.gate({ repo: t.root, story: id, words: false }, t.system)
const recordOf = (t) => join(t.state, 'approvals', `${repoOf(t.root).repo}.json`)
const FIRST_SEEN = (folder) =>
  `approvals: ${folder} is in approvalsExempt but not in the list first seen on this computer; the owner adds it with saenlabs-kit exempt`

// ── DW-2 ─────────────────────────────────────────────────────────────────────

describe('DW-2 (review D M1): the list first seen on this computer', () => {
  it('the first read records the list (0600 in a 0700 folder); a name the default ref gains later is not exempt', () => {
    const t = lab()
    expect(gate(t, '12.1')).toEqual({ allowed: true, why: A.EXEMPT_WHY })
    const record = JSON.parse(readFileSync(recordOf(t), 'utf8'))
    expect(record).toMatchObject({ v: 1, repo: repoOf(t.root).repo, names: ['12-demo'] })
    expect(statSync(recordOf(t)).mode & 0o777).toBe(0o600)
    expect(statSync(join(t.state, 'approvals')).mode & 0o777).toBe(0o700)
    expect(gate(t, '13.1').allowed).toBe(false)

    // review D M1's input: a local branch adds 13-new to the list, and `git fetch .` moves origin/main to it
    git(t.root, ['switch', '-q', '-c', 'chore/x'])
    put(t.root, { [LOCK]: lockOf({ approvalsExempt: ['12-demo', '13-new'] }) })
    commit(t.root, 'exempt 13-new')
    git(t.root, ['fetch', '-q', '.', 'chore/x:refs/remotes/origin/main'])
    git(t.root, ['switch', '-q', 'main'])
    expect(A.readSettings(t.root).exempt).toEqual(['12-demo', '13-new'])
    const refused = gate(t, '13.1')
    expect(refused.allowed).toBe(false)
    expect(refused.lines[0]).toBe(FIRST_SEEN('13-new'))
    expect(gate(t, '12.1')).toEqual({ allowed: true, why: A.EXEMPT_WHY })
    expect(JSON.parse(readFileSync(recordOf(t), 'utf8')).names).toEqual(['12-demo'])

    // the owner's way (saenlabs-kit exempt writes the record with addSeen); then it is exempt
    expect(ex.addSeen(t.root, ['13-new'], [], t.system.exempt)).toEqual(['12-demo', '13-new'])
    expect(gate(t, '13.1')).toEqual({ allowed: true, why: A.EXEMPT_WHY })
  })

  it('the record deleted: the next read records the default ref\'s list again (accepted: a mistake guard)', () => {
    const t = lab({ list: ['12-demo', '13-new'] })
    expect(gate(t, '13.1')).toEqual({ allowed: true, why: A.EXEMPT_WHY })
    unlinkSync(recordOf(t))
    expect(gate(t, '13.1')).toEqual({ allowed: true, why: A.EXEMPT_WHY })
    expect(JSON.parse(readFileSync(recordOf(t), 'utf8')).names).toEqual(['12-demo', '13-new'])
  })

  it('a record that cannot be read exempts nothing, with one line; a record not of its shape too', () => {
    const t = lab()
    chmodSync(t.state, 0o755)
    const loose = gate(t, '12.1')
    expect(loose.allowed).toBe(false)
    expect(loose.lines[0]).toMatch(/^approvals: 12-demo is in approvalsExempt, but the list first seen on this computer cannot be read \(.*looser mode/)
    chmodSync(t.state, 0o700)
    mkdirSync(join(t.state, 'approvals'), { mode: 0o700 })
    writeFileSync(recordOf(t), '{"v":1,"names":"12-demo"}\n', { mode: 0o600 })
    expect(gate(t, '12.1').lines[0]).toMatch(/cannot be read \(the record is not of its shape\)$/)
  })
})

// ── DW-1 ─────────────────────────────────────────────────────────────────────

const SETTINGS = { schemaVersion: 1, layers: ['guard'], integrationBranch: 'feature/epic-{NN}-{slug}', worktreeRoot: '../wt', commands: { verifyCommit: 'true', verifyPr: 'true' }, productRules: 'none' }
/** A repo for the two checks, with the plain check script beside the lock; `main` holds `lock` first (`date`). */
function checked(lock, date = '2026-12-01T12:00:00Z') {
  const root = join(temp(), 'repo')
  mkdirSync(join(root, '.saen'), { recursive: true })
  copyFileSync(join(CORE, 'process-kit-check.mjs'), join(root, '.saen', 'process-kit-check.mjs'))
  git(root, ['init', '-q', '-b', 'main'])
  put(root, { '.saen/process.json': JSON.stringify(SETTINGS), ...(lock ? { [LOCK]: lock } : {}) })
  commit(root, 'adopt', date)
  return root
}
/** The approvalsExempt lines of both checks: { cli, mjs }, problems first, then notes. */
function both(root) {
  const result = checkRepo(root, null)
  const cli = [...result.problems.filter((p) => p.line.startsWith('approvalsExempt')).map((p) => p.line), ...result.notes.filter((n) => n.startsWith('note: approvalsExempt'))]
  const r = spawnSync(process.execPath, [join(root, '.saen', 'process-kit-check.mjs')], { cwd: root, encoding: 'utf8', env: ENV })
  const mjs = r.stdout.split('\n').filter((l) => l.startsWith('approvalsExempt') || l.startsWith('note: approvalsExempt'))
  return { cli, mjs }
}
const GREW = (names) => `approvalsExempt grew: ${LOCK} lists ${names}, which the first sync at kit 1.8.1 did not record; restore it from git`
const same = (lines) => ({ cli: lines, mjs: lines })

describe('DW-1 (review D M2): both checks read the list from history the same way', () => {
  it('a name added after the first commit that held the list is reported by both; nothing when unchanged', () => {
    const root = checked(lockOf({ approvalsExempt: ['3-old'] }))
    expect(both(root)).toEqual(same([]))
    put(root, { [LOCK]: lockOf({ approvalsExempt: ['12-demo', '3-old'] }) })
    expect(both(root)).toEqual(same([GREW('12-demo')]))
    commit(root, 'grow')
    expect(both(root)).toEqual(same([GREW('12-demo')]))
  })

  // R19: CI checks out at depth 1, so the line is a notice there; a full clone still reports a grown list.
  it('a shallow clone (--depth 1) exits 0 with a notice; a full clone with a grown list exits 1', () => {
    const exits = (root) => [
      [join(root, '.saen', 'process-kit-check.mjs')],
      [join(KIT, '..', 'bin', 'saenlabs-kit.mjs'), 'check', '--allow-version-mismatch'],
    ].map((args) => {
      const r = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', env: ENV })
      return { status: r.status, lines: r.stdout.split('\n').filter((l) => l.includes('approvalsExempt')) }
    })
    const root = checked(lockOf({ approvalsExempt: ['3-old'] }))
    const cloneOf = (...depth) => {
      const clone = join(temp(), 'clone')
      git(dirname(clone), ['clone', '-q', ...depth, `file://${root}`, clone])
      return clone
    }
    const NOTICE = 'note: approvalsExempt: not checked (shallow history); to check it, run git fetch --unshallow'
    const shallow = cloneOf('--depth', '1')
    expect(exits(shallow)).toEqual(Array(2).fill({ status: 0, lines: [NOTICE] }))
    expect(both(shallow)).toEqual(same([NOTICE]))

    put(root, { [LOCK]: lockOf({ approvalsExempt: ['12-demo', '3-old'] }) })
    commit(root, 'grow')
    expect(exits(cloneOf())).toEqual(Array(2).fill({ status: 1, lines: [GREW('12-demo')] }))
    // what the notice says to run finds the grown list
    const deepened = cloneOf('--depth', '1')
    git(deepened, ['fetch', '-q', '--unshallow'])
    expect(exits(deepened)).toEqual(Array(2).fill({ status: 1, lines: [GREW('12-demo')] }))
  })

  it('a lock at 1.8.1 or later that lists .saen/approvals.mjs and has no list is a problem line', () => {
    const files = { '.saen/approvals.mjs': `sha256-${'a'.repeat(64)}` }
    const MISSING = (v) => `approvalsExempt: missing from ${LOCK} (kit ${v} lists .saen/approvals.mjs, and without the list the approvals gate is off); restore it from git`
    const at = (version, extra = { files }) => both(checked(`${JSON.stringify({ schemaVersion: 1, kitVersion: version, layers: ['guard'], files: {}, ...extra })}\n`))
    expect(at('1.8.1')).toEqual(same([MISSING('1.8.1')]))
    expect(at('1.9.0')).toEqual(same([MISSING('1.9.0')]))
    expect(at('not-a-version')).toEqual(same([MISSING('not-a-version')]))
    expect(at('1.8.0')).toEqual(same([]))
    expect(at('1.8.1-rc.1')).toEqual(same([]))
    expect(at('1.8.1', {})).toEqual(same([]))
  })

  it('git replace of the adoption commit does not hide the grown name (--no-replace-objects)', () => {
    const root = checked(null, '2026-11-01T12:00:00Z')
    const c0 = git(root, ['rev-parse', 'HEAD'])
    put(root, { [LOCK]: lockOf({ approvalsExempt: ['3-old'] }) })
    const c1 = commit(root, 'sync 1.8.1', '2026-12-01T12:00:00Z')
    put(root, { [LOCK]: lockOf({ approvalsExempt: ['13-new', '3-old'] }) })
    commit(root, 'grow', '2026-12-02T12:00:00Z')
    git(root, ['switch', '-q', '-c', 'side', c0])
    put(root, { [LOCK]: lockOf({ approvalsExempt: ['13-new', '3-old'] }) })
    const other = commit(root, 'other', '2026-12-01T12:00:00Z')
    git(root, ['switch', '-q', 'main'])
    git(root, ['replace', c1, other])
    expect(both(root)).toEqual(same([GREW('13-new')]))
  })

  it('a side commit with an old date holding a longer list, merged: the first-parent baseline is unchanged', () => {
    const root = checked(null, '2026-11-01T12:00:00Z')
    const c0 = git(root, ['rev-parse', 'HEAD'])
    put(root, { [LOCK]: lockOf({ approvalsExempt: ['3-old'] }) })
    commit(root, 'sync 1.8.1', '2026-12-01T12:00:00Z')
    git(root, ['switch', '-q', '-c', 'side', c0])
    put(root, { [LOCK]: lockOf({ approvalsExempt: ['13-new', '3-old'] }) })
    commit(root, 'old side', '2020-01-01T00:00:00Z')
    git(root, ['switch', '-q', 'main'])
    git(root, ['merge', '-q', '--no-ff', '-X', 'theirs', '-m', 'merge side', 'side'], '2026-12-03T12:00:00Z')
    expect(JSON.parse(readFileSync(join(root, LOCK), 'utf8')).approvalsExempt).toEqual(['13-new', '3-old'])
    expect(both(root)).toEqual(same([GREW('13-new')]))
  })

  it('a name the owner\'s log holds is accepted, and each log entry is a note in both checks', () => {
    const root = checked(lockOf({ approvalsExempt: ['3-old'] }))
    const entry = { folder: '12-demo', who: 'Owner Name', when: '2026-12-10T04:00:00.000Z' }
    put(root, { [LOCK]: lockOf({ approvalsExempt: ['12-demo', '3-old'], approvalsExemptLog: [entry] }) })
    expect(both(root)).toEqual(same(['note: approvalsExempt: 12-demo added by Owner Name on 2026-12-10T04:00:00.000Z (saenlabs-kit exempt)']))
    put(root, { [LOCK]: lockOf({ approvalsExempt: ['3-old'], approvalsExemptLog: [{ ...entry, when: 'today' }] }) })
    const r = spawnSync(process.execPath, [join(root, '.saen', 'process-kit-check.mjs')], { cwd: root, encoding: 'utf8', env: ENV })
    expect(r.stdout).toContain(`invalid: ${LOCK} (approvalsExemptLog must be a list of { folder, who, when })`)
  })
})

// ── DW-4 and DW-5 ────────────────────────────────────────────────────────────

describe('DW-4 and DW-5 (review D L1, L2): which branch names are a story\'s', () => {
  it('ids are compared as numbers after lower-casing; full-width digits and look-alike dots are none', () => {
    const t = lab({ list: [] })
    const settings = A.readSettings(t.root)
    const of = (name) => A.storyOf(name, t.root, settings)
    expect(of('feat/x-013.1')).toEqual({ story: '13.1', epic: 13 })
    expect(of('feat/x-13.01')).toEqual({ story: '13.1', epic: 13 })
    expect(of('feat/x-13.2A')).toEqual({ story: '13.2a', epic: 13 })
    expect(of('Story/013.1-a')).toEqual({ story: '13.1', epic: 13 })
    expect(of('story/13.02a-x')).toEqual({ story: '13.2a', epic: 13 })
    for (const name of ['feat/login-１３.１', 'feat/login-13․1', 'feat/login-13-1', 'feat/login-13_1']) expect(of(name), name).toBeNull()
  })

  it('off the pattern an id counts at the start of a part or after a story word; chore/, deps/ ... never', () => {
    const t = lab({ list: [] })
    const settings = A.readSettings(t.root)
    const of = (name) => A.storyOf(name, t.root, settings)
    for (const name of ['feat/13.1-x', '13.1/impl', 'story-13.1', 'feat/login-13.1', 's13.1-x', 'story13.1', 'wip/epic13-13.1', '/tmp/wt/13.1']) {
      expect(of(name), name).toEqual({ story: '13.1', epic: 13 })
    }
    for (const name of ['chore/bump-node-13.1', 'deps/react-13.1', 'docs/v13.1', 'dependabot/npm/react-13.1', 'fix-13.1', 'release-13.1', 'feat/v13.1', 'feat/node13.1']) {
      expect(of(name), name).toBeNull()
    }
  })

  it('the guard lets chore/bump-node-13.1 be made and refuses feat/login-13.1 while epic 13 is not approved', async () => {
    const t = lab({ list: [], guard: true })
    const run = (command) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [join(t.root, '.saen', 'command-guard.mjs')], {
        cwd: t.root, env: { PATH: process.env.PATH, HOME: t.base, SAEN_STATE_DIR: t.state }, stdio: ['pipe', 'pipe', 'pipe'],
      })
      let out = ''
      child.stdout.on('data', (c) => (out += c))
      child.stderr.on('data', (c) => (out += c))
      child.on('error', reject)
      child.on('close', (status) => resolve([status, out]))
      child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: S1, tool_name: 'Bash', tool_input: { command }, cwd: t.root }))
    })
    expect(await run('git switch -c chore/bump-node-13.1')).toEqual([0, ''])
    expect(await run('git switch -c deps/react-13.1')).toEqual([0, ''])
    const [status, out] = await run('git switch -c feat/login-13.1')
    expect(status).toBe(2)
    expect(out).toContain('command-guard: epic 13-new is not approved for building.')
  }, 60_000)
})

// ── DW-8 ─────────────────────────────────────────────────────────────────────

describe('DW-8 (review C L13): a candidate line is read 64 KiB first', () => {
  it('a 61 MiB log with 2,000 owner lines reads under 1 s on a later call', () => {
    const dir = temp()
    const path = join(dir, `${S1}.jsonl`)
    const filler = `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'x'.repeat(32 * 1024) }] } })}\n`
    const parts = []
    for (let i = 0; i < 2000; i += 1) {
      const timestamp = new Date(Date.UTC(2026, 11, 8, 10, 0, i)).toISOString()
      parts.push(`${JSON.stringify({ type: 'user', origin: { kind: 'human' }, timestamp, message: { role: 'user', content: `owner line ${i}` } })}\n`, filler)
    }
    writeFileSync(path, parts.join(''))
    expect(statSync(path).size).toBeGreaterThan(61 * 1024 * 1024)
    const system = { ...T.SYSTEM, cacheDir: join(dir, 'cache') }
    const first = T.ownerMessages(path, system)
    expect(first.ok).toBe(true)
    expect(first.messages).toHaveLength(2000)
    const started = performance.now()
    const later = T.ownerMessages(path, system)
    const ms = performance.now() - started
    expect(later.messages).toHaveLength(2000)
    expect(later.messages.at(-1).text).toBe('owner line 1999')
    // the base 82d908b (1.8.1's reader): median 1170 ms of 20 later calls on this log; with this change 10 ms
    expect(ms).toBeLessThan(1000)
  }, 60_000)

  it('a line longer than 64 KiB is still read whole', () => {
    const dir = temp()
    const path = join(dir, `${S1}.jsonl`)
    const long = 'y'.repeat(200 * 1024)
    writeFileSync(path, `${JSON.stringify({ type: 'user', origin: { kind: 'human' }, timestamp: '2026-12-08T10:00:00Z', message: { role: 'user', content: long } })}\n`)
    const system = { ...T.SYSTEM, cacheDir: join(dir, 'cache') }
    expect(T.ownerMessages(path, system).messages.map((m) => m.text)).toEqual([long])
    expect(T.ownerMessages(path, system).messages.map((m) => m.text)).toEqual([long])
  })
})

// ── DW-9 ─────────────────────────────────────────────────────────────────────

describe('DW-9: sizes', () => {
  it('approvals.mjs, approvals-exempt.mjs and src/process/exempt.mjs are at most 500 lines and 40,960 bytes', () => {
    const REPO = join(__dirname, '..', '..')
    for (const path of ['kit/core/.saen/approvals.mjs', 'kit/core/.saen/approvals-exempt.mjs', 'src/process/exempt.mjs']) {
      const text = readFileSync(join(REPO, path), 'utf8')
      expect(text.split('\n').length - 1, path).toBeLessThanOrEqual(500)
      expect(Buffer.byteLength(text), path).toBeLessThanOrEqual(40960)
    }
  })
})
