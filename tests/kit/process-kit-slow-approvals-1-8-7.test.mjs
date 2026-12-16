/**
 * process-kit-slow-approvals-1-8-7.test.mjs: kit 1.8.7, the fixes to 1.8.6's slow approvals check.
 *
 * Part 1, `kit/guard/.saen/command-guard.mjs` with `approvals-guard.mjs` settleSlow and `approvals-git.mjs`
 * slowRefusals: a check given up after 8 s passes by override only what the not-approved path would pass with one. A
 * move of the default branch's refs, a ref write, a fetch from the repo itself, a `cd` the guard cannot read and a
 * folder that does not exist are refused even with a good override; a plain commit still passes, and its log line names
 * the git verb and the folder.
 *
 * Part 2, `kit/core/.saen/approvals-mockups.mjs` folderIndex: a mockup added on a side branch, deleted there, and added
 * again on the main line after the owner's words is judged by its own log (late), never by its first, older add.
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
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-slow-approvals-187-')))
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
const dated = (date) => ({ GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date })
/** Commits `files` (and every other change) at `date`. */
function commitAt(root, files, date, message = 'change') {
  put(root, files)
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '--allow-empty', '-m', message], dated(date))
}
/** A git on PATH that writes each call's words to a file and sleeps `wait` seconds first. */
function gitWrapper(base, wait = 0) {
  const bin = join(base, `bin-${Math.random().toString(36).slice(2)}`)
  const log = join(bin, 'calls.log')
  mkdirSync(bin)
  writeFileSync(join(bin, 'git'), `#!/bin/sh\n${wait ? `sleep ${wait}\n` : ''}printf '%s\\n' "$*" >> '${log}'\nexec '${REAL_GIT}' "$@"\n`, { mode: 0o755 })
  return { bin, calls: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => l !== '') : []) }
}
const story = (title, screens) => `# Story ${title}\n\n## Goal\n\nBuild it.\n\n## Screens and flow\n\n${screens}\n\n## Done When\n\n` +
  `- [x] **DW-1** a thing\n      - → \`docs/epics/${FOLDER}/README.md\`\n`
const at = (m) => `2026-12-08T10:${String(m).padStart(2, '0')}:00.000Z`
const typed = (text, m) => ({ type: 'user', origin: { kind: 'human' }, timestamp: at(m), message: { role: 'user', content: text } })

// ── part 1: the slow path passes only what the not-approved path passes ─────

const SLOW = 'command-guard: the approvals check took over 8 s, so the call is refused.\n'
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
  commitAt(root, { [`docs/epics/${FOLDER}/README.md`]: OPEN, [`docs/epics/${FOLDER}/BRIEF.md`]: '# Brief\n', [`docs/epics/${FOLDER}/stories/STORY-12.1-a.md`]: story('12.1: a', 'No UI') }, '2026-12-05T12:00:00Z', 'epic')
  git(root, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
  const state = join(base, 'state')
  mkdirSync(state, { mode: 0o700 })
  const log = join(base, '.claude', 'projects', 'p', `${S1}.jsonl`)
  mkdirSync(dirname(log), { recursive: true })
  writeFileSync(log, `${JSON.stringify(typed('approve the demo plan; ready to implement.', 1))}\n`)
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
const GO = 'SAEN_GUARD_OVERRIDE="the owner said go"'

describe('1.8.7 part 1: a slow check passes by override only what the not-approved path would', () => {
  it('the default branch\'s refs, a ref write and a fetch from here are refused with a good override when slow; nothing is logged', async () => {
    const repo = guardLab()
    const slow = { PATH: `${gitWrapper(repo.base, 3).bin}:${process.env.PATH}` }
    const commands = [
      `${GO} git update-ref refs/remotes/origin/main HEAD`,
      `${GO} git remote set-head origin main`,
      `${GO} git branch -f main HEAD`,
      `${GO} git checkout -B main`,
      `${GO} git fetch . main:refs/remotes/origin/main`,
    ]
    const runs = await Promise.all(commands.map((c) => guard(repo, c, slow)))
    expect(runs.map((r, n) => [commands[n], r.status, r.text])).toEqual(commands.map((c) => [c, 2, SLOW]))
    expect(overrides(repo)).toEqual([])
  }, 150_000)
  it('a git in a folder the guard cannot know, or one that does not exist, is refused with a good override when slow', async () => {
    const repo = guardLab()
    const slow = { PATH: `${gitWrapper(repo.base, 3).bin}:${process.env.PATH}` }
    const commands = [`cd "$SOMEWHERE" && ${GO} git commit -m x`, `${GO} git -C ${join(repo.base, 'not-there')} commit -m x`]
    const runs = await Promise.all(commands.map((c) => guard(repo, c, slow)))
    expect(runs.map((r) => r.status)).toEqual([2, 2])
    expect(overrides(repo)).toEqual([])
  }, 150_000)
  it('a plain commit still passes, and the log line names the git verb and the folder', async () => {
    const repo = guardLab()
    const slow = { PATH: `${gitWrapper(repo.base, 3).bin}:${process.env.PATH}` }
    const r = await guard(repo, `${GO} git commit -m x`, slow)
    expect([r.status, r.text]).toEqual([0, ''])
    expect(overrides(repo)).toEqual([[`approvals slow check: git commit in ${repo.root}`, 'the owner said go']])
  }, 150_000)
})

// ── part 2: a mockup added, deleted and added again ─────────────────────────

const MOCKS = `docs/epics/${FOLDER}/_evidence/mockups`
const README = ['# Epic 12', '', '## Approvals', '', '- **Plan approved**: 2026-12-08, the owner: "approve the demo plan"',
  '- **UI approved**: 2026-12-08, the owner: "the screens are approved"', '- **Ready to implement**: 2026-12-08, the owner: "ready to implement it now"', ''].join('\n')
const APPROVED = [typed('approve the demo plan', 1), typed('the screens are approved', 2), typed('ready to implement it now', 3)]
const LATE = "approvals: UI approved: 12.1's mockup _evidence/mockups/list.png was added after the approval; show it on the plan page and ask a new question that names what changed"

describe('1.8.7 part 2: a mockup added on a side branch, deleted there, and added again after the approval', () => {
  it('is late, as its own log says, and is asked of git on its own', () => {
    const base = temp()
    const root = join(base, 'repo')
    mkdirSync(root)
    git(root, ['init', '-q', '-b', 'main'])
    const screens = '- the page\n- [page](../_evidence/mockups/list.png)'
    commitAt(root, { [`docs/epics/${FOLDER}/README.md`]: README, [`docs/epics/${FOLDER}/stories/STORY-12.1-a.md`]: story('12.1: a page', screens), '.saen/process.json': { approvals: { since: '2026-12-01' } } }, '2026-12-05T12:00:00Z', 'epic')
    commitAt(root, { [LOCK]: { schemaVersion: 1, kitVersion: '1.8.4', layers: ['core'], files: {} } }, '2026-12-06T12:00:00Z', 'kit 1.8.4')
    git(root, ['checkout', '-q', '-b', 'side'])
    commitAt(root, { [`${MOCKS}/list.png`]: 'a picture' }, '2026-12-07T12:00:00Z', 'add on the side')
    git(root, ['rm', '-q', `${MOCKS}/list.png`])
    git(root, ['commit', '-q', '-m', 'delete on the side'], dated('2026-12-07T13:00:00Z'))
    git(root, ['checkout', '-q', 'main'])
    commitAt(root, { [`${MOCKS}/list.png`]: 'a picture' }, '2026-12-09T12:00:00Z', 'add again after the approval')
    git(root, ['merge', '-q', '--no-ff', '-m', 'merge the side', 'side'], dated('2026-12-09T13:00:00Z'))
    git(root, ['branch', '-q', '-d', 'side']) // reached only through the merge, as a merged branch is
    const words = join(base, 'logs', `${S1}.jsonl`)
    mkdirSync(dirname(words), { recursive: true })
    writeFileSync(words, APPROVED.map((l) => `${JSON.stringify(l)}\n`).join(''))
    const w = gitWrapper(base)
    const before = process.env.PATH
    process.env.PATH = `${w.bin}:${before}`
    let r
    try {
      r = A.gate({ repo: root, story: '12.1', transcriptPath: words }, { ...T.SYSTEM })
    } finally {
      process.env.PATH = before
    }
    expect(r.lines).toEqual([LATE])
    expect(w.calls().filter((c) => c.includes('log --diff-filter=A --format=%ct') && c.endsWith(` -- ${MOCKS}/list.png`))).toHaveLength(1)
    expect(w.calls().some((c) => c.includes('log --full-history --no-renames --diff-filter=AD'))).toBe(true)
  })
})
