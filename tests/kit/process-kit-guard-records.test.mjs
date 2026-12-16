/**
 * process-kit-guard-records.test.mjs: kit 1.8.8 (story 112.1), `kit/guard/.saen/guard-records.mjs`.
 *
 * DW-1, contract C1: one timing line per per-command guard check (`guard-timing.jsonl`) and one line per refusal
 * (`guard-refusals.jsonl`), exactly the C1 keys; ownerOnly false unless the caller says true; files 0600 in a 0700
 * folder; a link or a looser file is not written; a file that would pass 8 MiB moves to `.1` and a new one starts; two
 * writers at once give whole lines; a record that cannot be written never changes the guard's decision; a hook call
 * that names no session writes nothing.
 * DW-2: after a full check whose verdict is approved, the verdict is stored in the records folder, keyed on the repo,
 * the epic folder, the gate point, the kit version and the hash of what it reads, with the owner messages' offsets; a
 * refusal is never stored.
 *
 * Each case uses a temporary folder. No case reads the real home, state folder or session logs.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as A from '../../kit/core/.saen/approvals.mjs'
import * as R from '../../kit/guard/.saen/guard-records.mjs'

const KIT = join(__dirname, '..', '..', 'kit')
const CORE = join(KIT, 'core', '.saen')
const GUARD_DIR = join(KIT, 'guard', '.saen')
const FOLDER = '12-demo'
const S1 = 'aaaaaaa1-0000-4000-8000-000000000001'
const REAL_GIT = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-guard-records-')))
  scratch.push(d)
  return d
}
process.env.SAEN_STATE_DIR = temp() // never the real state folder
const jsonl = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
const mode = (path) => statSync(path).mode & 0o777

describe('DW-1: the C1 lines', () => {
  it('a timing line and a refusal line hold exactly the C1 keys; ownerOnly is false unless true is passed', () => {
    const state = join(temp(), 'state')
    const env = { SAEN_STATE_DIR: state }
    expect(R.timing({ repo: '/r', guard: 'command-guard', part: 'git log', ms: 1234.4, limit: 8000, verdict: 'pass', extra: 1 }, env)).toBe(true)
    expect(R.refusal({ repo: '/r', guard: 'pair-guard', key: 'slow', ms: 8001, line: 'command-guard: no' }, env)).toBe(true)
    expect(R.refusal({ repo: '/r', guard: 'command-guard', key: 'force', ms: 3, line: 'x', ownerOnly: true }, env)).toBe(true)
    expect(R.refusal({ repo: '/r', guard: 'command-guard', key: 'force', ms: 3, line: 'x', ownerOnly: 'yes' }, env)).toBe(true)
    const [t] = jsonl(join(state, 'guard-timing.jsonl'))
    expect(Object.keys(t)).toEqual(['time', 'repo', 'guard', 'part', 'ms', 'limit', 'verdict'])
    expect(t).toMatchObject({ repo: '/r', guard: 'command-guard', part: 'git log', ms: 1234, limit: 8000, verdict: 'pass' })
    expect(Date.parse(t.time)).not.toBeNaN()
    const refusals = jsonl(join(state, 'guard-refusals.jsonl'))
    expect(refusals.map((l) => Object.keys(l))).toEqual(Array(3).fill(['time', 'repo', 'guard', 'key', 'ms', 'line', 'ownerOnly']))
    expect(refusals.map((l) => [l.guard, l.key, l.ms, l.line, l.ownerOnly])).toEqual([
      ['pair-guard', 'slow', 8001, 'command-guard: no', false], ['command-guard', 'force', 3, 'x', true], ['command-guard', 'force', 3, 'x', false],
    ])
    expect([mode(state), mode(join(state, 'guard-timing.jsonl')), mode(join(state, 'guard-refusals.jsonl'))]).toEqual([0o700, 0o600, 0o600])
  })
  it('a link, a looser file or a state folder that is a file is not written, and nothing throws', () => {
    const base = temp()
    const state = join(base, 'state')
    mkdirSync(state, { mode: 0o700 })
    const target = join(base, 'elsewhere.jsonl')
    writeFileSync(target, '', { mode: 0o600 })
    symlinkSync(target, join(state, 'guard-timing.jsonl'))
    writeFileSync(join(state, 'guard-refusals.jsonl'), '', { mode: 0o644 })
    const line = { repo: '/r', guard: 'g', part: 'p', ms: 1, limit: 8000, verdict: 'pass' }
    expect(R.timing(line, { SAEN_STATE_DIR: state })).toBe(false)
    expect(R.refusal({ repo: '/r', guard: 'g', key: 'k', ms: 1, line: 'l' }, { SAEN_STATE_DIR: state })).toBe(false)
    expect([readFileSync(target, 'utf8'), readFileSync(join(state, 'guard-refusals.jsonl'), 'utf8')]).toEqual(['', ''])
    const file = join(base, 'a-file')
    writeFileSync(file, 'x')
    expect(R.timing(line, { SAEN_STATE_DIR: file })).toBe(false)
  })
  it('a file that would pass 8 MiB moves to .1 and a new one starts', () => {
    const state = join(temp(), 'state')
    mkdirSync(state, { mode: 0o700 })
    const file = join(state, 'guard-timing.jsonl')
    writeFileSync(file, `${'x'.repeat(R.MAX_FILE - 10)}\n`, { mode: 0o600 })
    expect(R.timing({ repo: '/r', guard: 'g', part: 'p', ms: 1, limit: 8000, verdict: 'pass' }, { SAEN_STATE_DIR: state })).toBe(true)
    expect(statSync(`${file}.1`).size).toBe(R.MAX_FILE - 9)
    expect(jsonl(file)).toHaveLength(1)
  })
  it('two writers at once give whole lines', async () => {
    const state = join(temp(), 'state')
    const script = `const R = await import(${JSON.stringify(pathToFileURL(join(GUARD_DIR, 'guard-records.mjs')).href)});` +
      "for (let i = 0; i < 300; i++) R.refusal({ repo: '/r', guard: 'g' + process.argv[1], key: 'k', ms: i, line: 'l'.repeat(500) })"
    const run = (n) => new Promise((done) => spawn(process.execPath, ['--input-type=module', '-e', script, String(n)], { env: { ...process.env, SAEN_STATE_DIR: state } }).on('close', done))
    await Promise.all([1, 2, 3, 4].map(run))
    const lines = readFileSync(join(state, 'guard-refusals.jsonl'), 'utf8').trim().split('\n')
    expect(lines).toHaveLength(1200)
    expect(lines.every((l) => JSON.parse(l).line.length === 500)).toBe(true)
  }, 30_000)
})

// ── the command guard writes them ─────────────────────────────────────────────

const ENV = { PATH: process.env.PATH ?? '', HOME: temp(), TMPDIR: tmpdir(), LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' }
function git(dir, args, env = {}) {
  const who = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
  const r = spawnSync(REAL_GIT, [...who, ...args], { cwd: dir, encoding: 'utf8', env: { ...ENV, ...env } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
function put(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text))
  }
}
function commitAt(root, files, date, message = 'change') {
  put(root, files)
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '--allow-empty', '-m', message], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date })
}
const PLAN = 'approve the demo plan'
const UI = 'the screens are approved'
const READY = 'ready to implement it now'
const BRIEF = '# Brief\n\nThe demo.\n'
const README = ['# Epic 12', '', '## Approvals', '', `- **Plan approved**: 2026-12-08, the owner: "${PLAN}" (brief ${A.briefHash(BRIEF)})`,
  `- **UI approved**: 2026-12-08, the owner: "${UI}"`, `- **Ready to implement**: 2026-12-08, the owner: "${READY}"`, ''].join('\n')
const OPEN = '# Epic 12\n\n## Approvals\n\n'
const at = (m) => `2026-12-08T10:${String(m).padStart(2, '0')}:00.000Z`
const typed = (text, m) => ({ type: 'user', origin: { kind: 'human' }, timestamp: at(m), message: { role: 'user', content: text } })
const LOG_LINES = [typed(PLAN, 1), typed(UI, 2), typed(READY, 3)].map((l) => `${JSON.stringify(l)}\n`)

/** A repo with the kit's core and guard files, epic 12 on main (approved or not) and a story worktree with a staged change. */
function lab({ approved = true } = {}) {
  const base = temp()
  const root = join(base, 'repo')
  mkdirSync(join(root, '.saen'), { recursive: true })
  for (const name of readdirSync(CORE).filter((n) => n.endsWith('.mjs'))) copyFileSync(join(CORE, name), join(root, '.saen', name))
  for (const name of ['command-guard.mjs', 'approvals-guard.mjs', 'approvals-git.mjs', 'logs-guard.mjs', 'guard-records.mjs', 'guard-timing.mjs', 'override-first.mjs']) copyFileSync(join(GUARD_DIR, name), join(root, '.saen', name))
  git(root, ['init', '-q', '-b', 'main'])
  put(root, { '.saen/process.json': { approvals: { since: '2026-12-01' } }, 'src/a.js': 'one\n' })
  commitAt(root, {}, '2026-11-01T12:00:00Z', 'kit')
  commitAt(root, {
    [`docs/epics/${FOLDER}/README.md`]: approved ? README : OPEN, [`docs/epics/${FOLDER}/BRIEF.md`]: BRIEF,
    [`docs/epics/${FOLDER}/stories/STORY-12.1-a.md`]: '# Story 12.1: a\n\n## Screens and flow\n\nNo UI\n',
    [`docs/epics/${FOLDER}/_evidence/mockups/list.png`]: 'a picture',
  }, '2026-12-05T12:00:00Z', 'epic')
  git(root, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
  const story = join(base, 'wt-12.1')
  git(root, ['worktree', 'add', '-q', '-b', 'story/12.1-a', story])
  put(story, { 'src/a.js': 'two\n' })
  git(story, ['add', 'src/a.js'])
  const state = join(base, 'state')
  mkdirSync(state, { mode: 0o700 })
  const log = join(base, '.claude', 'projects', 'p', `${S1}.jsonl`)
  mkdirSync(dirname(log), { recursive: true })
  writeFileSync(log, LOG_LINES.join(''))
  return { base, root, story, state, log, script: join(root, '.saen', 'command-guard.mjs') }
}
/** Runs the repo's command guard on `command` in the story worktree; `session` false: a payload with no session. */
function guard(repo, command, { state = repo.state, session = true } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [repo.script], { cwd: repo.story, env: { PATH: process.env.PATH, HOME: repo.base, SAEN_STATE_DIR: state }, stdio: ['pipe', 'pipe', 'pipe'] })
    let text = ''
    child.stdout.on('data', (c) => (text += c))
    child.stderr.on('data', (c) => (text += c))
    child.on('error', reject)
    child.on('close', (status) => resolve({ status, text }))
    const payload = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: repo.story, transcript_path: repo.log }
    child.stdin.end(JSON.stringify(session ? { ...payload, session_id: S1 } : payload))
  })
}
const FORCE = 'command-guard: force pushes are not allowed on any branch. The owner can run one in their own terminal.\n'

describe('DW-1: the command guard writes the C1 lines, and they never change its decision', () => {
  it('a check writes a timing line and a refusal a refusal line; a payload with no session writes nothing', async () => {
    const repo = lab()
    expect(await guard(repo, 'git commit -m x')).toEqual({ status: 0, text: '' })
    expect(await guard(repo, 'git push --force origin story/12.1-a')).toEqual({ status: 2, text: FORCE })
    const [t] = jsonl(join(repo.state, 'guard-timing.jsonl'))
    expect(t).toMatchObject({ repo: repo.story, guard: 'command-guard', limit: 8000, verdict: 'pass' })
    expect(typeof t.part).toBe('string')
    expect(t.ms).toBeGreaterThan(0)
    expect(jsonl(join(repo.state, 'guard-refusals.jsonl')).map((l) => [l.repo, l.guard, l.key, l.line, l.ownerOnly]))
      .toEqual([[repo.story, 'command-guard', 'force', FORCE.trim(), false]])
    const quiet = lab()
    expect(await guard(quiet, 'git push --force origin story/12.1-a', { session: false })).toEqual({ status: 2, text: FORCE })
    expect(await guard(quiet, 'git commit -m x', { session: false })).toEqual({ status: 0, text: '' })
    expect(readdirSync(quiet.state).filter((n) => ['guard-timing.jsonl', 'guard-refusals.jsonl'].includes(n))).toEqual([])
  }, 60_000)
  it('a state folder that cannot be written: the same decisions', async () => {
    const repo = lab()
    const file = join(repo.base, 'not-a-folder')
    writeFileSync(file, 'x')
    expect(await guard(repo, 'git push --force origin story/12.1-a', { state: file })).toEqual({ status: 2, text: FORCE })
    expect(await guard(repo, 'git commit -m x', { state: file })).toEqual({ status: 0, text: '' })
    chmodSync(repo.state, 0o500)
    try {
      expect(await guard(repo, 'git push --force origin story/12.1-a')).toEqual({ status: 2, text: FORCE })
      expect(await guard(repo, 'git commit -m x')).toEqual({ status: 0, text: '' })
    } finally {
      chmodSync(repo.state, 0o700)
    }
  }, 60_000)
})

describe('DW-2: an approved verdict is stored, keyed on what it reads; a refusal never', () => {
  it('after the full check: one line in check-records with the repo, epic folder, gate point, key and owner message offsets', async () => {
    const repo = lab()
    expect(await guard(repo, 'git commit -m x')).toEqual({ status: 0, text: '' })
    const file = join(repo.state, 'check-records', 'approvals-verdicts.jsonl')
    expect([mode(join(repo.state, 'check-records')), mode(file)]).toEqual([0o700, 0o600])
    const lines = jsonl(file)
    expect(lines).toHaveLength(1)
    const [line] = lines
    expect(Object.keys(line)).toEqual(['v', 'time', 'repo', 'epic', 'folder', 'point', 'templates', 'key', 'links'])
    expect(line).toMatchObject({ v: 1, repo: repo.story, epic: 12, folder: FOLDER, point: 'commit:story' })
    expect(line.templates).toEqual({ story: 'story/{story}-*', integration: 'feature/epic-{NN}-{slug}', ref: 'main' })
    const offsets = LOG_LINES.map((_, n) => LOG_LINES.slice(0, n).join('').length)
    expect(line.links).toEqual([['plan', 0], ['ui', 1], ['ready', 2]].map(([key, n]) => ({ key, session: S1, offset: offsets[n] })))
    // the key is the hash of what the verdict reads, now; a second approved check stores nothing new
    const L = await import(pathToFileURL(join(repo.root, '.saen', 'guard-records.mjs')).href)
    const now = () => L.keyParts({ top: repo.story, epic: 12, point: 'commit:story', templates: line.templates }, { SAEN_STATE_DIR: repo.state })
    expect(now().key).toBe(line.key)
    expect(await guard(repo, 'git commit -m x')).toEqual({ status: 0, text: '' })
    expect(jsonl(file)).toHaveLength(1)
    // the inputs of the key: the README, BRIEF.md, a story, a mockup's name and bytes, the kit version
    const keys = new Set([line.key])
    const epic = (path) => join(repo.root, 'docs', 'epics', FOLDER, path)
    for (const [path, text] of [['README.md', `${README}x\n`], ['BRIEF.md', `${BRIEF}x\n`], ['stories/STORY-12.1-a.md', 'x'], ['_evidence/mockups/list.png', 'b picture'], ['_evidence/mockups/new.png', 'n']]) {
      writeFileSync(epic(path), text)
      keys.add(now().key)
    }
    put(repo.root, { '.saen/process-kit.lock.json': { kitVersion: '9.9.9' } })
    keys.add(now().key)
    expect(keys.size).toBe(7)
  }, 60_000)
  it('a refusal (an epic not approved) stores nothing', async () => {
    const repo = lab({ approved: false })
    const r = await guard(repo, 'git commit -m x')
    expect(r.status).toBe(2)
    expect(existsSync(join(repo.state, 'check-records', 'approvals-verdicts.jsonl'))).toBe(false)
    expect(jsonl(join(repo.state, 'guard-refusals.jsonl')).map((l) => [l.guard, l.key])).toEqual([['command-guard', 'approvals']])
    expect(jsonl(join(repo.state, 'guard-timing.jsonl')).map((l) => l.verdict)).toEqual(['refused'])
  }, 60_000)
})
