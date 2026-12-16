/**
 * process-kit-slow-approvals-1-8-6.test.mjs: kit 1.8.6, the approvals check on a large epic.
 *
 * Part 1, `kit/core/.saen/approvals-mockups.mjs`: the mockups behind `UI approved` are read from one index of the epic
 * folder (one ls-tree and one log), not two git calls per mockup; the verdicts stay the same, a file renamed inside the
 * folder counts as added at the rename, and a path the index does not hold (or an index git call that fails) is asked
 * of git on its own. git is a wrapper on PATH that writes each call to a file, so the calls can be counted.
 *
 * Part 2, `kit/guard/.saen/command-guard.mjs` with `approvals-guard.mjs` settleSlow: a check given up after 8 s passes
 * with a good SAEN_GUARD_OVERRIDE (the command's leading assignment, else the hook's) and is logged (since 1.8.7 as
 * `approvals slow check: git <verb> in <folder>`); without one it refuses with the same line as before; a failed check
 * and a fixed refusal take no override.
 *
 * Each case makes a real git repo in a temporary folder. No case reads the real home, state folder or session logs.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as A from '../../kit/core/.saen/approvals.mjs'
import * as T from '../../kit/core/.saen/approvals-transcript.mjs'

const KIT = join(__dirname, '..', '..', 'kit')
const CORE = join(KIT, 'core', '.saen')
const GUARD_DIR = join(KIT, 'guard', '.saen')
const FOLDER = '12-demo'
const S1 = 'aaaaaaa1-0000-4000-8000-000000000001'
const LOCK = '.saen/process-kit.lock.json'
const REAL_GIT = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-slow-approvals-186-')))
  scratch.push(d)
  return d
}
process.env.SAEN_STATE_DIR = temp() // never the real state folder
const ENV = { PATH: process.env.PATH ?? '', HOME: temp(), TMPDIR: tmpdir(), LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', SAEN_STATE_DIR: process.env.SAEN_STATE_DIR }
function git(dir, args, env = {}) {
  const who = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
  const r = spawnSync(REAL_GIT, [...who, ...args], { cwd: dir, encoding: 'utf8', env: { ...ENV, ...env } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
function put(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof text === 'string' || Buffer.isBuffer(text) ? text : JSON.stringify(text))
  }
}
/** Commits `files` (and every other change) at `date`. */
function commitAt(root, files, date, message = 'change') {
  put(root, files)
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '--allow-empty', '-m', message], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date })
}
/**
 * A git on PATH that writes each call's words to `log` and, when the words hold `fail`, exits 1 without running.
 * `wait`: seconds each call sleeps first.
 */
function gitWrapper(base, { fail = '', wait = 0 } = {}) {
  const bin = join(base, `bin-${Math.random().toString(36).slice(2)}`)
  const log = join(bin, 'calls.log')
  mkdirSync(bin)
  const failing = fail ? `case "$*" in *'${fail}'*) exit 1;; esac\n` : ''
  writeFileSync(join(bin, 'git'), `#!/bin/sh\n${wait ? `sleep ${wait}\n` : ''}printf '%s\\n' "$*" >> '${log}'\n${failing}exec '${REAL_GIT}' "$@"\n`, { mode: 0o755 })
  return { bin, calls: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => l !== '') : []) }
}

// ── part 1: the mockups, read from one index of the epic folder ──────────────

const PLAN = 'approve the demo plan'
const UI = 'the screens are approved'
const READY_WORDS = 'ready to implement it now'
const record = (title, words) => `- **${title}**: 2026-12-08, the owner: "${words}"`
const README = ['# Epic 12', '', '## Approvals', '', record('Plan approved', PLAN), record('UI approved', UI), record('Ready to implement', READY_WORDS), ''].join('\n')
const story = (title, screens) => `# Story ${title}\n\n## Goal\n\nBuild it.\n\n## Screens and flow\n\n${screens}\n\n## Done When\n\n` +
  `- [x] **DW-1** a thing\n      - → \`docs/epics/${FOLDER}/README.md\`\n`
const at = (m) => `2026-12-08T10:${String(m).padStart(2, '0')}:00.000Z`
const typed = (text, m) => ({ type: 'user', origin: { kind: 'human' }, timestamp: at(m), message: { role: 'user', content: text } })
const APPROVED = [typed(PLAN, 1), typed(UI, 2), typed(READY_WORDS, 3)]
const MOCKS = `docs/epics/${FOLDER}/_evidence/mockups`
const names = (n) => Array.from({ length: n }, (_, i) => `screen-${i + 1}.png`)
const picture = (name) => Buffer.from(`a picture of ${name}`)

/**
 * A repo with epic 12 on main (2026-12-05), story 12.1 linking a mockup for each of `links`, mockups `mockups` committed
 * at 2026-12-07, and the kit lock at 1.8.4 on 2026-12-06 (so mockups are needed for the owner's words of 2026-12-08).
 */
function mockLab({ links = names(20), mockups = Object.fromEntries(links.map((n) => [n, picture(n)])) } = {}) {
  const base = temp()
  const root = join(base, 'repo')
  mkdirSync(root)
  git(root, ['init', '-q', '-b', 'main'])
  const screens = `- the pages\n${links.map((l) => `- [page](../_evidence/mockups/${l})`).join('\n')}`
  commitAt(root, { [`docs/epics/${FOLDER}/README.md`]: README, [`docs/epics/${FOLDER}/stories/STORY-12.1-a.md`]: story('12.1: pages', screens), '.saen/process.json': { approvals: { since: '2026-12-01' } } }, '2026-12-05T12:00:00Z', 'epic')
  commitAt(root, { [LOCK]: { schemaVersion: 1, kitVersion: '1.8.4', layers: ['core'], files: {} } }, '2026-12-06T12:00:00Z', 'kit 1.8.4')
  const files = Object.fromEntries(Object.entries(mockups).map(([name, bytes]) => [`${MOCKS}/${name}`, bytes]))
  if (Object.keys(files).length > 0) commitAt(root, files, '2026-12-07T12:00:00Z', 'mockups')
  const words = join(base, 'logs', `${S1}.jsonl`)
  mkdirSync(dirname(words), { recursive: true })
  writeFileSync(words, APPROVED.map((l) => `${JSON.stringify(l)}\n`).join(''))
  /** The gate's verdict with git counted through `wrapper` (gitWrapper's options), and the calls it made. */
  const verdict = (options = {}) => {
    const w = gitWrapper(base, options)
    const before = process.env.PATH
    process.env.PATH = `${w.bin}:${before}`
    try {
      return { ...A.gate({ repo: root, story: '12.1', transcriptPath: words }, { ...T.SYSTEM }), calls: w.calls() }
    } finally {
      process.env.PATH = before
    }
  }
  return { base, root, verdict }
}
const BAD = (why, name) => `approvals: UI approved: 12.1's mockup _evidence/mockups/${name} ${why}`
const LATE = (name) => BAD('was added after the approval; show it on the plan page and ask a new question that names what changed', name)
/** The calls that read one mockup on its own (ls-tree of the file, log of the file), and the two of the folder index. */
const perFile = (calls) => calls.filter((c) => new RegExp(` -- ${MOCKS}/[^ ]+$`).test(c) && /(^| )(ls-tree -l -z|log --diff-filter=A --format=%ct) /.test(c))
const folderReads = (calls) => calls.filter((c) => c.endsWith(` -- docs/epics/${FOLDER}/`) && /(^| )(ls-tree -r|log (--full-history )?--no-renames) /.test(c))

describe('1.8.6 part 1: the mockups of a large epic are read with one index, and the verdicts are the same', () => {
  it('20 committed mockups: approved, with the folder read once and no call per mockup', () => {
    const r = mockLab().verdict()
    expect(r).toMatchObject({ allowed: true, why: 'approved' })
    expect(perFile(r.calls)).toEqual([])
    expect(folderReads(r.calls)).toHaveLength(2)
  })
  it('one of 20 added after the owner\'s words: the same refusal, still with no call per mockup', () => {
    const t = mockLab()
    commitAt(t.root, { [`${MOCKS}/late.png`]: picture('late') }, '2026-12-09T12:00:00Z', 'a late mockup')
    const screens = `- the pages\n${[...names(20), 'late.png'].map((l) => `- [page](../_evidence/mockups/${l})`).join('\n')}`
    commitAt(t.root, { [`docs/epics/${FOLDER}/stories/STORY-12.1-a.md`]: story('12.1: pages', screens) }, '2026-12-09T12:01:00Z', 'link it')
    const r = t.verdict()
    expect(r.lines).toEqual([LATE('late.png')])
    expect(perFile(r.calls)).toEqual([])
  })
  it('an empty mockup and a missing one: the same reasons; the missing path, not in the index, is asked on its own', () => {
    const r = mockLab({ links: ['a.png', 'gone.png'], mockups: { 'a.png': picture('a') } }).verdict()
    expect(r.allowed).toBe(false)
    expect(r.lines).toEqual([BAD('is missing', 'gone.png')])
    expect(perFile(r.calls).map((c) => c.split(' -- ')[1])).toEqual([`${MOCKS}/gone.png`])
    expect(folderReads(r.calls)).toHaveLength(2)
    const empty = mockLab({ links: ['a.png', 'empty.png'], mockups: { 'a.png': picture('a'), 'empty.png': '' } }).verdict()
    expect(empty.lines).toEqual([BAD('is empty', 'empty.png')])
    expect(perFile(empty.calls)).toEqual([])
  })
})

// Owner, 2026-12-15, and ruling R82 (story 112.10): after Ready a changed mockup needs no new yes and is listed in the PR
// report instead, a move or rename from a path committed at the UI answer included. So the late rename below passes.
describe('1.8.6 part 1: a mockup renamed inside the epic folder', () => {
  it('renamed after or before the owner\'s words: counts, with Ready recorded (R82)', () => {
    for (const date of ['2026-12-09T12:00:00Z', '2026-12-08T09:00:00Z']) {
      const t = mockLab({ links: ['list.png'], mockups: { 'old.png': picture('list') } })
      git(t.root, ['mv', `${MOCKS}/old.png`, `${MOCKS}/list.png`])
      git(t.root, ['commit', '-q', '-m', 'rename'], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date })
      const r = t.verdict()
      expect(r).toMatchObject({ allowed: true })
      // the new path is read from the index; only a late rename asks git when the old path was first committed
      expect(perFile(r.calls).map((c) => c.split(' -- ')[1])).toEqual(date > '2026-12-09' ? [`${MOCKS}/old.png`] : [])
    }
  })
})

describe('1.8.6 part 1: an index git call that fails falls back to the call per mockup', () => {
  it('the folder log fails: each mockup\'s own log answers, with the same verdicts', () => {
    const r = mockLab({ links: names(3) }).verdict({ fail: '--no-renames' })
    expect(r).toMatchObject({ allowed: true })
    expect(folderReads(r.calls)).toHaveLength(2)
    expect(perFile(r.calls).filter((c) => c.includes('log --diff-filter=A'))).toHaveLength(3)
    const t = mockLab({ links: ['list.png'], mockups: { 'old.png': picture('list') } })
    git(t.root, ['mv', `${MOCKS}/old.png`, `${MOCKS}/list.png`])
    git(t.root, ['commit', '-q', '-m', 'rename'], { GIT_COMMITTER_DATE: '2026-12-09T12:00:00Z', GIT_AUTHOR_DATE: '2026-12-09T12:00:00Z' })
    expect(t.verdict({ fail: '--no-renames' })).toMatchObject({ allowed: true }) // R82, as above
  })
  it('the folder ls-tree fails: each mockup\'s own ls-tree answers, with the same verdicts', () => {
    const r = mockLab({ links: ['a.png', 'empty.png'], mockups: { 'a.png': picture('a'), 'empty.png': '' } }).verdict({ fail: 'ls-tree -r' })
    expect(r.lines).toEqual([BAD('is empty', 'empty.png')])
    expect(folderReads(r.calls)).toHaveLength(2)
    expect(perFile(r.calls).filter((c) => c.includes('ls-tree -l -z'))).toHaveLength(2)
  })
})

// ── part 2: a slow approvals check and the override ──────────────────────────

const SLOW = 'command-guard: the approvals check took over 8 s, so the call is refused.\n'
const INTERNAL = 'command-guard: the check failed, so the call is refused.\n'
const DATES = 'command-guard: GIT_COMMITTER_DATE and GIT_AUTHOR_DATE are not set for git while approvals are on: an epic starts at its commit dates.\n'
const ONE = 'approve the demo plan; ready to implement'
const BRIEF = '# Brief\n'
const OPEN = '# Epic 12\n\n## Approvals\n\n'

/** A repo whose `main` holds the kit's core and guard files, the settings, and epic 12 with no approvals recorded. */
function guardLab() {
  const base = temp()
  const root = join(base, 'repo')
  mkdirSync(join(root, '.saen'), { recursive: true })
  for (const name of readdirSync(CORE).filter((n) => n.endsWith('.mjs'))) copyFileSync(join(CORE, name), join(root, '.saen', name))
  for (const name of ['command-guard.mjs', 'approvals-guard.mjs', 'approvals-git.mjs', 'logs-guard.mjs', 'guard-timing.mjs', 'override-first.mjs', 'guard-records.mjs']) copyFileSync(join(GUARD_DIR, name), join(root, '.saen', name))
  git(root, ['init', '-q', '-b', 'main'])
  put(root, { '.saen/process.json': { approvals: { since: '2026-12-01' } }, 'src/a.js': 'one\n' })
  commitAt(root, {}, '2026-11-01T12:00:00Z', 'kit')
  commitAt(root, { [`docs/epics/${FOLDER}/README.md`]: OPEN, [`docs/epics/${FOLDER}/BRIEF.md`]: BRIEF, [`docs/epics/${FOLDER}/stories/STORY-12.1-a.md`]: story('12.1: a', 'No UI') }, '2026-12-05T12:00:00Z', 'epic')
  const state = join(base, 'state')
  mkdirSync(state, { mode: 0o700 })
  const log = join(base, '.claude', 'projects', 'p', `${S1}.jsonl`)
  mkdirSync(dirname(log), { recursive: true })
  writeFileSync(log, `${JSON.stringify(typed(`${ONE}.`, 1))}\n`)
  return { base, root, state, log, script: join(root, '.saen', 'command-guard.mjs') }
}
/** Runs the repo's guard on a Bash call of `command`, with only these variables; { status, text }. */
function guard(repo, command, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [repo.script], { cwd: repo.root, env: { PATH: process.env.PATH, HOME: repo.base, SAEN_STATE_DIR: repo.state, ...env }, stdio: ['pipe', 'pipe', 'pipe'] })
    let text = ''
    child.stdout.on('data', (c) => (text += c))
    child.stderr.on('data', (c) => (text += c))
    child.on('error', reject)
    // Epic 112 (R93): with guard-records.mjs beside the guard the slow line also names the slowest part (1.8.8).
    child.on('close', (status) => resolve({ status, text: text.replace(/ \(slowest: [^)]*\)/, '') }))
    child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: S1, tool_name: 'Bash', tool_input: { command }, cwd: repo.root, transcript_path: repo.log }))
  })
}
const overrides = (repo) => {
  const file = join(repo.state, 'guard-overrides.jsonl')
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map((l) => [l.pattern, l.reason]) : []
}

describe('1.8.6 part 2: a slow approvals check passes with a good override, logged; without one it refuses as before', () => {
  it('a git that waits 0.7 s a call: the leading override and the hook\'s pass and are logged; none or a bad one refuse with the slow line', async () => {
    const repo = guardLab()
    const slow = { PATH: `${gitWrapper(repo.base, { wait: 0.7 }).bin}:${process.env.PATH}` }
    const runs = await Promise.all([
      guard(repo, 'SAEN_GUARD_OVERRIDE="the owner said go" git commit -m x', slow),
      guard(repo, 'git commit -m x', { ...slow, SAEN_GUARD_OVERRIDE: 'the hook says go' }),
      guard(repo, 'git status && SAEN_GUARD_OVERRIDE="only the commit" git commit -m x', slow),
      guard(repo, 'git commit -m x', slow),
      guard(repo, 'SAEN_GUARD_OVERRIDE= git commit -m x', slow),
      guard(repo, 'SAEN_GUARD_OVERRIDE="$WHY" git commit -m x', slow),
    ])
    expect(runs.map((r) => [r.status, r.text])).toEqual([[0, ''], [0, ''], [0, ''], [2, SLOW], [2, SLOW], [2, SLOW]])
    expect(overrides(repo).sort()).toEqual([
      [`approvals slow check: git commit in ${repo.root}`, 'only the commit'], [`approvals slow check: git commit in ${repo.root}`, 'the hook says go'],
      [`approvals slow check: git commit in ${repo.root}`, 'the owner said go'],
    ])
  }, 60_000)
  it('a text the check refuses with a fixed line (a commit date) is not passed by an override when slow', async () => {
    const repo = guardLab()
    const slow = { PATH: `${gitWrapper(repo.base, { wait: 0.7 }).bin}:${process.env.PATH}` }
    const r = await guard(repo, 'SAEN_GUARD_OVERRIDE="the owner said go" GIT_COMMITTER_DATE=2020-01-01 git commit -m x', slow)
    expect([r.status, r.text]).toEqual([2, SLOW])
    expect(overrides(repo)).toEqual([])
  }, 60_000)
})

describe('1.8.6 part 2: a failed check and a fixed refusal are unaffected by an override', () => {
  it('approvals.mjs missing while the lock lists it: the internal line; a commit date: its fixed line; nothing logged', async () => {
    const repo = guardLab()
    put(repo.root, { [LOCK]: { kitVersion: '1.8.6', files: { '.saen/approvals.mjs': 'x' } } })
    rmSync(join(repo.root, '.saen', 'approvals.mjs'))
    const failed = await guard(repo, 'SAEN_GUARD_OVERRIDE="the owner said go" git commit -m x')
    expect([failed.status, failed.text]).toEqual([2, INTERNAL])
    const other = guardLab()
    const key = await guard(other, 'SAEN_GUARD_OVERRIDE="the owner said go" GIT_COMMITTER_DATE=2020-01-01 git commit -m x')
    expect([key.status, key.text]).toEqual([2, DATES])
    expect([...overrides(repo), ...overrides(other)]).toEqual([])
  }, 60_000)
})
