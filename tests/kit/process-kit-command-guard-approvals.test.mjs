/**
 * process-kit-command-guard-approvals.test.mjs: story 107.2, the approvals gate of the command guard
 * (`kit/guard/.saen/command-guard.mjs` with `approvals-guard.mjs`, over 107.1's `approvals.mjs`).
 *
 * Each case makes a real git repo in a temporary folder with the kit's core files and the guard in `.saen/`, an epic
 * `docs/epics/12-demo/` and `.saen/process.json` committed on `main`, and a session log of JSONL lines. The guard gets
 * hook JSON on stdin; no command it is given is run.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as A from '../../kit/core/.saen/approvals.mjs'

const KIT = join(__dirname, '..', '..', 'kit')
const CORE = join(KIT, 'core', '.saen')
const GUARD_DIR = join(KIT, 'guard', '.saen')
const FOLDER = '12-demo'
const S1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const S2 = 'aaaaaaaa-0000-4000-8000-000000000002'
const UNREADABLE = 'command-guard: this command holds something the guard cannot read with certainty. Write it more simply, or split it.\n'
const DATES = "command-guard: GIT_COMMITTER_DATE and GIT_AUTHOR_DATE are not set for git while approvals are on: an epic starts at its commit dates.\n"
const HOOKS = 'command-guard: git hooks stay on: no --no-verify or -n, HUSKY, hooks path, or git setting that loads settings, defines an alias or moves a push. Fix what the hook reports.\n'
const LOGS = 'command-guard: the session logs (~/.claude/projects) are not written or edited while approvals are on: the approvals check reads them.\n'

const scratch = []
afterAll(() => {
  for (const d of scratch) {
    spawnSync('chmod', ['-R', 'u+rwx', d])
    rmSync(d, { recursive: true, force: true })
  }
})
function temp() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-guard-approvals-')))
  scratch.push(d)
  return d
}
const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
function git(dir, args, env = {}) {
  const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: dir, encoding: 'utf8', env: { ...ENV, GIT_CONFIG_NOSYSTEM: '1', ...env },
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

// ── epics and logs ───────────────────────────────────────────────────────────

const story = (title, screens = 'No UI') => `# Story ${title}\n\n## Goal\n\nBuild it.\n\n## Screens and flow\n\n${screens}\n\n## Done When\n`
const record = (key, words, tail = '') => `- **${key}**: 2026-12-08, the owner: "${words}"${tail}`
const NO_SCREENS = '- **UI approved**: not needed: no screens'
// R7: a record's message (or the question it answers) holds the record's key, and the Plan record carries the brief's hash.
const ONE = 'approve the demo plan; ready to implement'
const BRIEF = '# Brief\n'
const PLAN_TAIL = ` (brief ${A.briefHash(BRIEF)})`
const approvals = (words, tail = '') => ['## Approvals', '', record('Plan approved', words, `${PLAN_TAIL}${tail}`), NO_SCREENS, record('Ready to implement', words, tail), ''].join('\n')
const R1 = `# Epic 12\n\n${approvals(ONE)}`
const OPEN = '# Epic 12\n\n## Approvals\n\n'
const TWO_BATCHES = '# Batches\n\n## Batch 1\n\n## Batch 2\n'

/**
 * A repo whose `main` holds the kit, the settings and epic 12 (committed at `date`); `readme` is the work tree's README.
 * Returns { root, state, home, script }.
 */
function lab({ readme = OPEN, since = '2026-12-01', stories = { 'STORY-12.1-a.md': story('12.1: a') }, brief = true, batches = TWO_BATCHES, date = '2026-12-05T12:00:00Z', core = true, exempt } = {}) {
  const base = temp()
  const root = join(base, 'repo')
  mkdirSync(join(root, '.saen'), { recursive: true })
  if (core) for (const name of readdirSync(CORE).filter((n) => n.endsWith('.mjs'))) copyFileSync(join(CORE, name), join(root, '.saen', name))
  for (const name of ['command-guard.mjs', 'approvals-guard.mjs', 'approvals-git.mjs', 'logs-guard.mjs', 'guard-timing.mjs', 'override-first.mjs', 'guard-records.mjs']) copyFileSync(join(GUARD_DIR, name), join(root, '.saen', name))
  git(root, ['init', '-q', '-b', 'main'])
  // R17 (M3): `exempt` is the kit lock's approvalsExempt, committed with the kit
  if (exempt) put(root, { '.saen/process-kit.lock.json': JSON.stringify({ schemaVersion: 1, kitVersion: '1.8.1', layers: [], files: {}, approvalsExempt: exempt }) })
  put(root, { '.saen/process.json': JSON.stringify(since ? { approvals: { since } } : {}), 'src/a.js': 'one\n' })
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'kit'], { GIT_COMMITTER_DATE: '2026-11-01T12:00:00Z', GIT_AUTHOR_DATE: '2026-11-01T12:00:00Z' })
  const epic = { [`docs/epics/${FOLDER}/README.md`]: OPEN, [`docs/epics/${FOLDER}/BATCHES.md`]: batches, ...(brief ? { [`docs/epics/${FOLDER}/BRIEF.md`]: BRIEF } : {}) }
  for (const [name, text] of Object.entries(stories)) epic[`docs/epics/${FOLDER}/stories/${name}`] = text
  put(root, epic)
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'epic'], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date })
  writeFileSync(join(root, `docs/epics/${FOLDER}/README.md`), readme)
  const state = join(base, 'state')
  mkdirSync(state, { mode: 0o700 })
  return { root, base, state, home: base, script: join(root, '.saen', 'command-guard.mjs') }
}

const at = (m) => `2026-12-08T10:${String(m).padStart(2, '0')}:00.000Z`
const typed = (text, m = 1) => ({ type: 'user', isSidechain: false, origin: { kind: 'human' }, timestamp: at(m), message: { role: 'user', content: text } })
const said = (text, m = 1) => ({ type: 'assistant', isSidechain: false, timestamp: at(m), message: { content: [{ type: 'text', text }] } })
const toolResult = (text, m = 1) => ({ type: 'user', isSidechain: false, timestamp: at(m), message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: text }] } })
/** A session log in `<home>/.claude/projects/p/<id>.jsonl`; returns its path. */
function session(repo, lines, id = S1, folder = join(repo.home, '.claude', 'projects', 'p')) {
  mkdirSync(folder, { recursive: true })
  const path = join(folder, `${id}.jsonl`)
  writeFileSync(path, lines.map((l) => `${JSON.stringify(l)}\n`).join(''))
  return path
}
const approved = (repo) => session(repo, [typed('Approve the demo plan; ready to implement.')])

/** The hook input of a Bash call (or `tool`), with the hook's cwd and session log. */
const payload = (command, { cwd, transcript, tool = 'Bash', input } = {}) =>
  JSON.stringify({ hook_event_name: 'PreToolUse', session_id: S1, tool_name: tool, tool_input: input ?? { command }, ...(cwd ? { cwd } : {}), ...(transcript ? { transcript_path: transcript } : {}) })

/** Runs the repo's guard in `cwd` (the repo by default) with only these variables. */
function guard(repo, command, { cwd = repo.root, transcript, env = {}, tool, input, processCwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [repo.script], {
      cwd: processCwd ?? cwd,
      env: { PATH: process.env.PATH, HOME: repo.home, SAEN_STATE_DIR: repo.state, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c) => (stdout += c))
    child.stderr.on('data', (c) => (stderr += c))
    child.on('error', reject)
    child.on('close', (status) => resolve({ status, stdout, stderr }))
    child.stdin.end(payload(command, { cwd, transcript, tool, input }))
  })
}
/** [command, exit code, stderr] of each command. */
async function results(repo, commands, options) {
  const got = []
  for (let i = 0; i < commands.length; i += 4) {
    const part = await Promise.all(commands.slice(i, i + 4).map((c) => guard(repo, c, options)))
    got.push(...part.map((r, n) => [commands[i + n], r.status, r.stdout + r.stderr]))
  }
  return got
}
const want = (commands, status, text) => commands.map((c) => [c, status, text])
// Story 112.38: an owner-only refusal also asks for one push to the owner (alerts.ownerPush, on by default).
const PUSH = 'Send the owner one push notification now if this session has a tool for it, naming what waits, once for each wait, with no private text.'
/** 107.1's own lines for this repo and log, as the guard must print them. */
// Epic 112 (DW-4, R89): approvals, epic-PR and main refusals end with the owner-away words.
const AWAY = 'Only the owner can pass this. Tell the owner in your next message with this line, then go on with the stories that are not blocked. Do not set SAEN_GUARD_OVERRIDE for the owner.'
// Review L1 (kit 1.9.0): above the owner-away words the refusal line has no "Override: ..." sentence.
const gateText = (repo, transcriptPath, story = '12.1') =>
  `${A.refusalLines(A.gate({ repo: repo.root, story, transcriptPath }), 'command-guard').join('\n').replace(/ Override: SAEN_GUARD_OVERRIDE=<reason>, logged\.$/, '')}\n${PUSH}\n${AWAY}\n`

// The gate points (a) of the contract, from the repo's top folder.
const CREATE = ['git worktree add ../wt/12.1 -b story/12.1-a', 'git worktree add -b story/12.1-a ../x main', 'git worktree add ../x story/12.1-a',
  'git worktree add ../wt/12.1 --detach', 'git branch story/12.1-a', 'git branch -m old story/12.1-a', 'git switch -c story/12.1-a',
  'git switch --create=story/12.1-a', 'git checkout -b story/12.1-a main', 'git checkout -Bstory/12.1-a']
// The gate points (b), in a worktree on story/12.1-a with a staged code change.
const ON_BRANCH = ['git commit -m x', 'git merge main', 'git cherry-pick main', 'git revert HEAD', 'git am x.patch', 'git rebase main', 'git pull']
const NOT_POINTS = ['git status', 'git log --oneline', 'git checkout main', 'git branch -d story/12.1-a', 'git branch --list', 'git merge --abort',
  'git rebase --abort', 'git worktree list', 'git switch main', 'ls', 'git diff']

/** A worktree of the repo on `branch` with `src/a.js` changed and staged. */
function worktree(repo, branch, name = '12.1') {
  const dir = join(repo.base, 'wt', name)
  git(repo.root, ['worktree', 'add', '-q', dir, '-b', branch])
  writeFileSync(join(dir, 'src', 'a.js'), 'two\n')
  git(dir, ['add', 'src/a.js'])
  return dir
}

// ── DW-1 ─────────────────────────────────────────────────────────────────────

describe('DW-1: off, or without approvals.mjs, the guard decides as 1.8.0; no gate word, no git', () => {
  it('approvals.since unset, or approvals.mjs absent: every gate point passes', async () => {
    const off = lab({ since: null })
    expect(await results(off, CREATE)).toEqual(want(CREATE, 0, ''))
    const bare = lab({ core: false })
    expect(await results(bare, CREATE)).toEqual(want(CREATE, 0, ''))
    const dir = worktree(off, 'story/12.1-a')
    expect(await results(off, ON_BRANCH, { cwd: dir })).toEqual(want(ON_BRANCH, 0, ''))
  }, 120_000)
  it('with the gate on, a command with no gate-point word runs no more git than 1.8.0 did; one with a gate point does', async () => {
    /** A `git` first on PATH that counts its calls, then runs the real one. */
    const counted = (repo) => {
      const bin = join(repo.base, 'bin')
      mkdirSync(bin)
      const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
      const log = join(repo.base, 'git-calls.txt')
      writeFileSync(join(bin, 'git'), `#!/bin/sh\necho call >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 })
      return { env: { PATH: `${bin}:${process.env.PATH}` }, calls: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0) }
    }
    const quiet = ['ls', 'git status', 'git log --oneline', 'npm test', 'echo hi', 'git diff --stat', 'cat README.md', 'git push origin feature/x']
    const before = lab()
    rmSync(join(before.root, '.saen', 'approvals-guard.mjs')) // the guard as 1.8.0 runs it: no approvals gate
    const now = lab()
    const [b, n] = [counted(before), counted(now)]
    for (const c of quiet) {
      const [x, y] = [await guard(before, c, { env: b.env }), await guard(now, c, { env: n.env })]
      expect([c, y.status, y.stderr]).toEqual([c, x.status, x.stderr])
      expect([c, n.calls()]).toEqual([c, b.calls()])
    }
    const seen = n.calls()
    expect((await guard(now, CREATE[0], { env: n.env })).status).toBe(2)
    expect(n.calls()).toBeGreaterThan(seen)
  }, 120_000)
})

// ── DW-2 ─────────────────────────────────────────────────────────────────────

describe('DW-2: each gate point of an epic not approved is refused with 107.1 lines; approved, it passes', () => {
  it('(a) making a story branch or worktree', async () => {
    const repo = lab()
    const log = approved(repo)
    const text = gateText(repo, log)
    expect(text).toBe([
      'approvals: Plan approved: missing',
      'approvals: UI approved: missing',
      'approvals: Ready to implement: missing',
      'command-guard: epic 12-demo is not approved for building. Show the owner the plan page with the one question ' +
        '"Approve the plan; ready to implement?", then record the answer under "## Approvals" in docs/epics/12-demo/README.md ' +
        '(docs/workflow/plan.md, "Approvals").',
      PUSH,
      AWAY,
      '',
    ].join('\n'))
    expect(await results(repo, CREATE, { transcript: log })).toEqual(want(CREATE, 2, text))
    expect(await results(repo, NOT_POINTS, { transcript: log })).toEqual(want(NOT_POINTS, 0, ''))
    writeFileSync(join(repo.root, `docs/epics/${FOLDER}/README.md`), R1)
    expect(await results(repo, CREATE, { transcript: log })).toEqual(want(CREATE, 0, ''))
  }, 120_000)
  it('(b) a commit-making command on a story branch, in a story worktree, or on the integration branch (R-Q1)', async () => {
    const repo = lab()
    const log = approved(repo)
    const text = gateText(repo, log)
    const dirs = [worktree(repo, 'story/12.1-a'), worktree(repo, 'feature/epic-12-demo', 'epic'), worktree(repo, 'odd-name', '12.1-b')]
    git(dirs[2], ['checkout', '-q', '--detach'])
    for (const dir of dirs) expect(await results(repo, ON_BRANCH, { cwd: dir, transcript: log }), dir).toEqual(want(ON_BRANCH, 2, text))
    expect(await results(repo, ['git merge --abort', 'git status'], { cwd: dirs[0], transcript: log })).toEqual(want(['git merge --abort', 'git status'], 0, ''))
    expect(await results(repo, ON_BRANCH, { transcript: log })).toEqual(want(ON_BRANCH, 0, '')) // main is no story branch
    writeFileSync(join(repo.root, `docs/epics/${FOLDER}/README.md`), R1)
    for (const dir of dirs) expect(await results(repo, ON_BRANCH, { cwd: dir, transcript: log }), dir).toEqual(want(ON_BRANCH, 0, ''))
  }, 180_000)
})

// ── DW-3 ─────────────────────────────────────────────────────────────────────

describe("DW-3: a commit of the epic's docs only passes on a story branch; one path outside is refused", () => {
  it('staged, -a and pathspecs', async () => {
    const repo = lab()
    const log = approved(repo)
    const text = gateText(repo, log)
    const dir = join(repo.base, 'wt', '12.1')
    git(repo.root, ['worktree', 'add', '-q', dir, '-b', 'story/12.1-a'])
    put(dir, { [`docs/epics/${FOLDER}/stories/notes.md`]: 'x\n' })
    git(dir, ['add', '-A'])
    const docs = ['git commit -m x', `git commit -m x -- docs/epics/${FOLDER}/stories/notes.md`, `git commit -m "src/a.js" docs/epics/${FOLDER}`]
    expect(await results(repo, docs, { cwd: dir, transcript: log })).toEqual(want(docs, 0, ''))
    writeFileSync(join(dir, 'src', 'a.js'), 'changed, not staged\n')
    const outside = ['git commit -a -m x', 'git commit -am x', 'git commit --all -m x', 'git commit -m x -- src/a.js', 'git commit -m x src',
      `git commit -m x 'docs/epics/${FOLDER}/*'`, `git commit -m x docs/epics/${FOLDER}/../../../src/a.js`, 'git commit -m x docs/epics/13-other/x.md',
      'git commit -i -m x src/a.js', 'git commit --amend -m x']
    git(dir, ['commit', '-q', '-m', 'code'], {})
    git(dir, ['reset', '-q', '--soft', 'HEAD~1'])
    expect(await results(repo, outside.slice(0, -1), { cwd: dir, transcript: log })).toEqual(want(outside.slice(0, -1), 2, text))
    // --amend counts the commit it replaces: a code commit at HEAD
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-q', '-m', 'code'])
    put(dir, { [`docs/epics/${FOLDER}/stories/more.md`]: 'x\n' })
    git(dir, ['add', '-A'])
    expect(await results(repo, ['git commit --amend -m x', 'git commit -m x'], { cwd: dir, transcript: log })).toEqual([['git commit --amend -m x', 2, text], ['git commit -m x', 0, '']])
    writeFileSync(join(dir, 'src', 'b.js'), 'new\n')
    git(dir, ['add', 'src/b.js'])
    expect(await results(repo, ['git commit -m x'], { cwd: dir, transcript: log })).toEqual(want(['git commit -m x'], 2, text))
  }, 180_000)
})

// R5 (batch 2 gate, D1): the index is read before the command runs, so a staging step in the same text counts.
describe('DW-3, R5: a commit in the same text as a staging step is judged on the paths that step stages', () => {
  it('on a story branch and on the integration branch; from cd and git -C; unknown paths count as code', async () => {
    const repo = lab()
    const log = approved(repo)
    const text = gateText(repo, log)
    const dirs = ['story/12.1-a', 'feature/epic-12-demo'].map((branch, n) => {
      const dir = join(repo.base, 'wt', `r5-${n}`)
      git(repo.root, ['worktree', 'add', '-q', dir, '-b', branch])
      put(dir, { 'src/a.js': 'two\n', 'src/b.js': 'new\n', [`docs/epics/${FOLDER}/notes.md`]: 'x\n', [`docs/epics/${FOLDER}/BATCHES.md`]: 'changed\n' })
      return dir
    })
    const d = `docs/epics/${FOLDER}`
    const code = ['git add src/a.js && git commit -m x', 'git add src/a.js; git commit -m x', 'git add src/a.js || git commit -m x',
      'git add src/a.js\ngit commit -m x', `git add ${d}/notes.md src/b.js && git commit -m x`, 'git add -A; git commit -m x',
      'git add . && git commit -m x', 'git add -u && git commit -m x', 'git add --all && git commit -m x', "git add 'src/*.js' && git commit -m x",
      'git add $F && git commit -m x', 'git add "$(echo src/a.js)" && git commit -m x', 'git add src && git commit -m x', 'git add && git commit -m x',
      'git rm src/a.js && git commit -m x', `git mv src/a.js ${d}/a.js && git commit -m x`, `git add ${d}/notes.md && git commit -am x`,
      `git commit --all -m x`, 'git checkout main -- src/a.js && git commit -m x', 'git checkout main src/a.js && git commit -m x',
      'git restore --staged --source=main src/a.js && git commit -m x', 'git reset --soft HEAD~1 && git commit -m x', 'git stash pop && git commit -m x',
      'git apply --cached x.patch && git commit -m x', 'git update-index --add src/b.js && git commit -m x', 'bash -c "git add src/a.js" && git commit -m x']
    const docs = [`git add ${d}/notes.md && git commit -m x`, `git add ${d} && git commit -m x`, `git add -- ${d}/notes.md ${d}/BATCHES.md; git commit -m x`,
      'git commit -m x', 'git add src/a.js', 'git commit -m x && git add src/a.js', 'git checkout main && git status', 'git checkout -- src/a.js && git commit -m x']
    for (const dir of dirs) {
      expect(await results(repo, code, { cwd: dir, transcript: log }), dir).toEqual(want(code, 2, text))
      expect(await results(repo, docs, { cwd: dir, transcript: log }), dir).toEqual(want(docs, 0, ''))
      const other = lab({ since: null }).root // the hook runs in another repo, with the gate off
      const moved = [`cd ${dir} && git add src/a.js && git commit -m x`, `git -C ${dir} add src/a.js && git -C ${dir} commit -m x`,
        `git -C ${dir} add src/a.js; cd ${dir}; git commit -m x`, `cd $WT; git add src/a.js; cd ${dir}; git commit -m x`]
      expect(await results(repo, moved, { cwd: other, transcript: log }), dir).toEqual(want(moved, 2, text))
      // a staging step in the other repo does not count for this one
      expect(await results(repo, [`git add src/a.js && git -C ${dir} commit -m x`], { cwd: other, transcript: log }), dir)
        .toEqual(want([`git add src/a.js && git -C ${dir} commit -m x`], 0, ''))
    }
  }, 300_000)
})

// ── DW-4 ─────────────────────────────────────────────────────────────────────

describe("DW-4: the repo and branch come from the hook's cwd, then cd, then git -C", () => {
  it('cd <dir> and git -C <dir> name the repo; a cd it cannot read is a refusal', async () => {
    const repo = lab()
    const log = approved(repo)
    const text = gateText(repo, log)
    const dir = worktree(repo, 'story/12.1-a')
    const other = lab({ since: null }) // a repo with the gate off: the session's folder
    const moved = [`cd ${dir} && git commit -m x`, `git -C ${dir} commit -m x`, `git -C ${repo.base} -C wt/12.1 commit -m x`,
      `cd ${repo.root} && git worktree add ../x/12.1 -b story/12.1-b feature/epic-12-x`, `git -C ${repo.root} worktree add ../wt/12.1-c -b story/12.1-c`,
      `cd ${repo.base} && cd wt/12.1 && git merge main`]
    expect(await results(repo, moved, { cwd: other.root, transcript: log })).toEqual(want(moved, 2, text))
    expect(await results(repo, ['git commit -m x', 'git worktree add ../x -b story/12.1-b'], { cwd: other.root, transcript: log }))
      .toEqual(want(['git commit -m x', 'git worktree add ../x -b story/12.1-b'], 0, ''))
    // the hook's cwd, not the folder the guard was started in
    expect(await results(repo, ['git commit -m x'], { cwd: dir, processCwd: repo.root, transcript: log })).toEqual(want(['git commit -m x'], 2, text))
    expect(await results(repo, ['git commit -m x'], { cwd: repo.root, processCwd: dir, transcript: log })).toEqual(want(['git commit -m x'], 0, ''))
    const unknown = ['cd $WT && git commit -m x', 'cd ~/wt && git commit -m x', `cd ${repo.base}/nowhere && git commit -m x`, 'cd "$(pwd)" && git branch story/12.1-a',
      'git -C "$WT" commit -m x', 'git --git-dir=x worktree add ../y -b story/12.1-a', 'git --work-tree x commit -m x']
    expect(await results(repo, unknown, { transcript: log })).toEqual(want(unknown, 2, UNREADABLE))
  }, 180_000)
  it('env prefixes: assignments, env and timeout are read through; GIT_DIR, GIT_WORK_TREE and GIT_COMMON_DIR are refused as unreadable', async () => {
    const repo = lab()
    const log = approved(repo)
    const through = ['FOO=1 git worktree add ../wt/12.1 -b story/12.1-a', 'env git worktree add ../wt/12.1 -b story/12.1-a',
      'timeout 5 git worktree add ../wt/12.1 -b story/12.1-a', 'env -u X FOO=1 timeout 5 git switch -c story/12.1-a', "bash -c 'git branch story/12.1-a'",
      'echo "$(git checkout -b story/12.1-a)"']
    expect(await results(repo, through, { transcript: log })).toEqual(want(through, 2, gateText(repo, log)))
    const other = ['GIT_DIR=x git worktree add ../y -b story/12.1-a', 'GIT_WORK_TREE=x git branch story/12.1-a', 'env GIT_WORK_TREE=x git switch -c story/12.1-a',
      'export GIT_WORK_TREE=x; git checkout -b story/12.1-a']
    expect(await results(repo, other, { transcript: log })).toEqual(want(other, 2, UNREADABLE))
    // 1.8.0 already refuses GIT_COMMON_DIR (and GIT_DIR after env) beside git, as a settings name: still refused
    const settingsName = ['env GIT_COMMON_DIR=x git switch -c story/12.1-a', 'GIT_COMMON_DIR=x git branch story/12.1-a']
    for (const [, status, text] of await results(repo, settingsName, { transcript: log })) expect([status, [UNREADABLE, HOOKS].includes(text)]).toEqual([2, true])
  }, 120_000)
})

// ── the break-it list ────────────────────────────────────────────────────────

describe('break-it: the story branch, the records, the log', () => {
  it('off-pattern story branches and worktree folders are refused; fix, review, release and the integration branch are left alone', async () => {
    const repo = lab()
    const log = approved(repo)
    const story = ['git branch feat/12.1-x', 'git branch story-12.1', 'git branch 12.1', 'git worktree add ../wt/12.1 --detach', 'git switch -c 12.1-work']
    expect(await results(repo, story, { transcript: log })).toEqual(want(story, 2, gateText(repo, log)))
    const free = ['git branch fix/12.1-typo', 'git branch review/12-a', 'git branch release/1.8.1', 'git branch feature/epic-12-demo',
      'git worktree add ../wt/x -b feature/epic-12-demo', 'git branch hotfix/12.1', 'git branch story/12.9-a-missing-story']
    expect(await results(repo, free, { transcript: log })).toEqual(want(free.slice(0, -1), 0, '').concat([[free.at(-1), 2, gateText(repo, log, '12.9')]]))
  }, 120_000)
  it("a forged record, or the owner's words only in an agent's text or a tool result: refused, words not found", async () => {
    const repo = lab({ readme: R1 })
    const forged = session(repo, [typed('something else entirely', 1)])
    expect(gateText(repo, forged)).toContain('approvals: Plan approved: words not found in an owner message of session')
    expect(await results(repo, CREATE.slice(0, 2), { transcript: forged })).toEqual(want(CREATE.slice(0, 2), 2, gateText(repo, forged)))
    const agentOnly = session(repo, [typed('start please', 1), said(ONE, 2), toolResult(ONE, 3)], S2)
    expect(gateText(repo, agentOnly)).toContain('words not found')
    expect(await results(repo, CREATE.slice(0, 2), { transcript: agentOnly })).toEqual(want(CREATE.slice(0, 2), 2, gateText(repo, agentOnly)))
  }, 120_000)
  it('a session log missing, unreadable or not given: refused, the session log cannot be read', async () => {
    const repo = lab({ readme: R1 })
    const gone = join(repo.home, '.claude', 'projects', 'p', `${S2}.jsonl`)
    const link = join(repo.base, 'link.jsonl')
    spawnSync('ln', ['-s', approved(repo), link])
    for (const transcript of [gone, link, undefined]) {
      const text = gateText(repo, transcript ?? null)
      expect(text).toContain('session log cannot be read')
      expect(await results(repo, CREATE.slice(0, 1), { transcript })).toEqual(want(CREATE.slice(0, 1), 2, text))
    }
  }, 120_000)
  it('a session log outside a projects folder makes no logs folder of its folders: a worktree beside it gets the approvals refusal', async () => {
    // CI (TMPDIR=/tmp): a log at /tmp/<x>/link.jsonl made /tmp a logs folder and '' its parent, so any command under /tmp was a logs write
    const repo = lab({ readme: R1 })
    const link = join(repo.base, 'link.jsonl')
    spawnSync('ln', ['-s', approved(repo), link])
    const outside = join(repo.base, 'logs', 'here.jsonl') // its grandparent is the temp folder the repo is in
    for (const transcript of [link, outside]) {
      const create = [`git worktree add ${join(repo.base, 'wt', '12.1')} -b story/12.1-a`, `git worktree add ${join(dirname(repo.base), 'wt-12.1')} -b story/12.1-a`]
      expect(await results(repo, create, { transcript })).toEqual(want(create, 2, gateText(repo, transcript)))
    }
    // a log in a projects folder still makes its folder a logs folder, with HOME elsewhere
    const config = join(repo.base, 'config', 'projects', 'p')
    const log = session(repo, [typed('Approve the demo plan; ready to implement.')], S1, config)
    const writes = [`touch ${join(config, 'x.jsonl')}`, `cd ${config} && touch x.jsonl`]
    expect(await results(repo, writes, { transcript: log })).toEqual(want(writes, 2, LOGS))
  }, 120_000)
  it('two sessions: a record naming session B is read from B beside the hook session A; B elsewhere is refused', async () => {
    const tail = ` (session ${S2})`
    const repo = lab({ readme: approvals(ONE, tail) })
    const a = session(repo, [typed('nothing to see', 1)], S1)
    session(repo, [typed('Approve the demo plan; ready to implement.', 1)], S2)
    expect(await results(repo, CREATE.slice(0, 2), { transcript: a })).toEqual(want(CREATE.slice(0, 2), 0, ''))
    const elsewhere = session(repo, [typed('nothing to see', 1)], S1, join(repo.home, '.claude', 'projects', 'q'))
    expect(gateText(repo, elsewhere)).toContain('approvals: Plan approved: session log cannot be read')
    expect(await results(repo, CREATE.slice(0, 2), { transcript: elsewhere })).toEqual(want(CREATE.slice(0, 2), 2, gateText(repo, elsewhere)))
  }, 120_000)
  it('R17 (M3): an epic the kit lock lists in approvalsExempt: every gate point passes', async () => {
    const repo = lab({ since: null, exempt: [FOLDER] })
    const log = approved(repo)
    const dir = worktree(repo, 'story/12.1-a')
    expect(await results(repo, CREATE, { transcript: log })).toEqual(want(CREATE, 0, ''))
    expect(await results(repo, ON_BRANCH, { cwd: dir, transcript: log })).toEqual(want(ON_BRANCH, 0, ''))
  }, 120_000)
  it('R1: one answer to "Approve the plan; ready to implement?" with no screens passes; with a story that has screens it is refused', async () => {
    const answer = [
      { type: 'assistant', isSidechain: false, timestamp: at(1), message: { content: [{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: {} }] } },
      { type: 'user', isSidechain: false, timestamp: at(2), message: { content: [{ type: 'tool_result', tool_use_id: 'q1', content: 'answered' }] },
        toolUseResult: { answers: { 'Approve the plan; ready to implement?': 'Approve the demo plan now' } } },
    ]
    const asked = approvals('approve the demo plan now') // the key "ready to implement" is in the question only (R7)
    const plain = lab({ readme: asked })
    expect(await results(plain, CREATE.slice(0, 2), { transcript: session(plain, answer) })).toEqual(want(CREATE.slice(0, 2), 0, ''))
    const screens = lab({ readme: asked, stories: { 'STORY-12.1-a.md': story('12.1: a'), 'STORY-12.2-b.md': story('12.2: b', '- the list screen, empty and full') } })
    const log = session(screens, answer)
    expect(gateText(screens, log)).toContain('approvals: UI approved: not needed, but story 12.2 has screens')
    expect(await results(screens, CREATE.slice(0, 2), { transcript: log })).toEqual(want(CREATE.slice(0, 2), 2, gateText(screens, log)))
  }, 120_000)
  it('the bug lane: a one-batch fix epic with Plan approved only: a worktree add passes', async () => {
    const readme = ['## Approvals', record('Plan approved', ONE), ''].join('\n')
    const repo = lab({ readme, brief: false, batches: '# Batches\n\n## Batch 1\n', stories: { 'STORY-12.1-a.md': story('12.1: fix the login bug') } })
    expect(await results(repo, CREATE.slice(0, 3), { transcript: approved(repo) })).toEqual(want(CREATE.slice(0, 3), 0, ''))
  }, 60_000)
})

// ── DW-6 ─────────────────────────────────────────────────────────────────────

describe("DW-6: a subagent's transcript_path reads the main session's log", () => {
  it('<dir>/<session>/subagents/agent-x.jsonl is read as <dir>/<session>.jsonl', async () => {
    const repo = lab({ readme: R1 })
    const main = approved(repo)
    const sub = join(dirname(main), S1, 'subagents', 'agent-x.jsonl')
    mkdirSync(dirname(sub), { recursive: true })
    writeFileSync(sub, `${JSON.stringify(typed('nothing from the owner here'))}\n`)
    expect(await results(repo, CREATE.slice(0, 2), { transcript: sub })).toEqual(want(CREATE.slice(0, 2), 0, ''))
    rmSync(main)
    expect(await results(repo, CREATE.slice(0, 1), { transcript: sub })).toEqual(want(CREATE.slice(0, 1), 2, gateText(repo, main)))
  }, 60_000)
})

// ── DW-7 ─────────────────────────────────────────────────────────────────────

describe('DW-7: SAEN_GUARD_OVERRIDE=<reason> passes and is logged; a bad reason or an unwritable log is refused', () => {
  // Epic 112 (R89): an approvals refusal takes no free-text reason, only the owner's quote (owner-away tests pass one).
  it('a free-text reason is refused, in the command or the hook environment, and nothing is logged', async () => {
    const repo = lab()
    const log = approved(repo)
    const text = gateText(repo, log)
    const bad = [`SAEN_GUARD_OVERRIDE="the owner said go" ${CREATE[0]}`, `SAEN_GUARD_OVERRIDE= ${CREATE[0]}`, `SAEN_GUARD_OVERRIDE=${'x'.repeat(201)} ${CREATE[0]}`, `SAEN_GUARD_OVERRIDE="$WHY" ${CREATE[0]}`]
    expect(await results(repo, bad, { transcript: log })).toEqual(want(bad, 2, text))
    for (const reason of ['', 'the owner said go']) expect(await results(repo, [CREATE[0]], { transcript: log, env: { SAEN_GUARD_OVERRIDE: reason } })).toEqual(want([CREATE[0]], 2, text))
    expect(existsSync(join(repo.state, 'guard-overrides.jsonl'))).toBe(false)
  }, 120_000)
})

// ── DW-8 ─────────────────────────────────────────────────────────────────────

describe('DW-8: a commit date set before git is refused with one fixed line while the gate is on', () => {
  it('as an assignment, after env, or exported in the same text', async () => {
    const repo = lab({ readme: R1 })
    const log = approved(repo)
    const dated = ['GIT_COMMITTER_DATE=2020-01-01 git commit -m x', 'GIT_AUTHOR_DATE=2020-01-01 git commit -m x', 'env GIT_COMMITTER_DATE=2020-01-01 git commit -m x',
      'export GIT_AUTHOR_DATE=2020-01-01; git commit -m x', 'FOO=1 GIT_COMMITTER_DATE="2020-01-01" git log']
    expect(await results(repo, dated, { transcript: log })).toEqual(want(dated, 2, DATES))
    expect(await results(lab({ since: null }), dated)).toEqual(want(dated, 0, ''))
  }, 120_000)
})

// ── R-Q2 ─────────────────────────────────────────────────────────────────────

describe("R-Q2: the session logs' folder is not written while the gate is on", () => {
  it('through Bash, and through Write or Edit when the guard sees them; reads and the memory folder pass', async () => {
    const repo = lab({ readme: R1 })
    const log = approved(repo)
    const writes = [`echo x >> ~/.claude/projects/p/${S1}.jsonl`, `rm $HOME/.claude/projects/p/${S1}.jsonl`, `sed -i s/a/b/ ${log}`,
      `cp /tmp/x ${dirname(log)}/`, 'cd ~/.claude/projects/p && rm x.jsonl', 'python3 -c "open(1)" ~/.claude/projects/p/x.jsonl',
      `find ~/.claude/projects -name '*.jsonl' -delete`]
    expect(await results(repo, writes, { transcript: log })).toEqual(want(writes, 2, LOGS))
    const reads = [`cat ${log} | grep x`, 'ls ~/.claude/projects/p', 'echo x > ~/.claude/projects/p/memory/MEMORY.md', `wc -l ${log}`]
    expect(await results(repo, reads, { transcript: log })).toEqual(want(reads, 0, ''))
    for (const tool of ['Write', 'Edit']) {
      expect(await results(repo, ['-'], { transcript: log, tool, input: { file_path: log, content: 'x' } })).toEqual(want(['-'], 2, LOGS))
      expect(await results(repo, ['-'], { transcript: log, tool, input: { file_path: join(dirname(log), 'memory', 'MEMORY.md') } })).toEqual(want(['-'], 0, ''))
    }
    const off = lab({ since: null })
    expect(await results(off, writes.slice(0, 2))).toEqual(want(writes.slice(0, 2), 0, ''))
    expect(await results(off, ['-'], { tool: 'Write', input: { file_path: log } })).toEqual(want(['-'], 0, ''))
  }, 120_000)
})

// ── PR review A (R8, R7): the guard fails closed ────────────────────────────

const INTERNAL = 'command-guard: the check failed, so the call is refused.\n'
const SLOW_CALL = 'command-guard: the approvals check took over 8 s, so the call is refused.\n'
// Epic 112 (R93, R89): a given-up check still reads the approvals from files; an epic not approved is owner-only.
const SLOW_NOT_APPROVED = `command-guard: epic 12-demo is not approved for building (no approval found in its records and the session log; the full check took over 8 s).\n${PUSH}\n${AWAY}\n`
const DEFAULT_REF = "command-guard: the default branch's refs (origin/HEAD, refs/remotes/origin/) are not moved while approvals are on: the approvals check reads its settings there.\n"
const KEYS = "command-guard: keys are not sent to another terminal (tmux send-keys, screen -X stuff) while approvals are on: the approvals check reads the owner's typed words.\n"
const NOT_APPROVED = /command-guard: epic 12-demo is not approved for building\./

/** A worktree on story/12.1-a with only epic docs staged and src/a.js changed, not staged. */
function docsStaged(repo, name = '12.1') {
  const dir = join(repo.base, 'wt', name)
  git(repo.root, ['worktree', 'add', '-q', dir, '-b', 'story/12.1-a'])
  put(dir, { [`docs/epics/${FOLDER}/notes.md`]: 'x\n', 'src/a.js': 'changed, not staged\n' })
  git(dir, ['add', `docs/epics/${FOLDER}/notes.md`])
  return dir
}

describe('review A H1: a branch made or switched to in the same command is the branch the commit is judged on', () => {
  it('from main: switch -c, checkout -b, checkout or switch to an existing story or integration branch, then a commit', async () => {
    const repo = lab()
    const log = approved(repo)
    writeFileSync(join(repo.root, 'src', 'a.js'), 'two\n')
    const moved = ['git switch -c feature/epic-12-demo && git add src/a.js && git commit -m code-on-integration', 'git checkout story/12.1-a && git commit -am x',
      'git checkout feature/epic-12-demo && git commit -am x', 'git switch story/12.1-a && git add -A && git commit -m x',
      'git checkout -b feature/epic-12-demo && git commit -am x', 'git switch -C feature/epic-12-demo; git commit -am x']
    for (const [c, status, text] of await results(repo, moved, { transcript: log })) expect([c, status, NOT_APPROVED.test(text)]).toEqual([c, 2, true])
    const unknown = ['git switch - && git commit -am x', 'git checkout "$B" && git commit -am x', 'git checkout @{-1} && git commit -am x']
    expect(await results(repo, unknown, { transcript: log })).toEqual(want(unknown, 2, UNREADABLE))
    const free = ['git switch -c chore/x && git commit -am x', 'git switch main && git status', 'git commit -am x']
    expect(await results(repo, free, { transcript: log })).toEqual(want(free, 0, ''))
  }, 120_000)
})

describe('review A H2: in git commit, any word that cannot be read counts as code', () => {
  it('globs, variables, substitutions and braces as paths or flags; a value glued to its flag stays a message', async () => {
    const repo = lab()
    const log = approved(repo)
    const dir = docsStaged(repo)
    const text = gateText(repo, log)
    const code = ['git commit -m x src/*.js', 'F=src/a.js; git commit -m x $F', 'ALL=-a; git commit $ALL -m x', 'git commit -m x "$(git ls-files -m)"',
      'git commit -m x src/{a,b}.js', 'git commit -m x -- $F']
    expect(await results(repo, code, { cwd: dir, transcript: log })).toEqual(want(code, 2, text))
    const message = ['git commit -m "$MSG"', 'git commit -m"$MSG"', 'git commit --message="$MSG"', 'git commit -F "$FILE"']
    expect(await results(repo, message, { cwd: dir, transcript: log })).toEqual(want(message, 0, ''))
  }, 120_000)
})

describe('review A M2: git stage, apply -3, a staging step after a function, and folder changes the check cannot follow', () => {
  it('staging forms in the story worktree; pushd, builtin and command cd, ( ), ||, & and | from elsewhere', async () => {
    const repo = lab()
    const log = approved(repo)
    const dir = docsStaged(repo)
    const text = gateText(repo, log)
    const staged = ['git stage src/a.js && git commit -m x', 'git apply -3 p.patch && git commit -m x', 'git apply --3way p.patch && git commit -m x',
      'c() { git commit -m x; }; git add src/a.js; c', `(cd ${repo.root}); git add src/a.js && git commit -m x`]
    expect(await results(repo, staged, { cwd: dir, transcript: log })).toEqual(want(staged, 2, text))
    const lost = [`pushd ${dir} >/dev/null && git add -A && git commit -m x`, `builtin cd ${dir} && git commit -am x`, `command cd ${dir} && git commit -am x`]
    expect(await results(repo, lost, { transcript: log })).toEqual(want(lost, 2, UNREADABLE))
    const maybe = [`true || cd ${repo.root}; git commit -am x`, `cd ${repo.root} & git commit -am x`, `cd ${repo.root} | git commit -am x`]
    expect(await results(repo, maybe, { cwd: dir, transcript: log })).toEqual(want(maybe, 2, UNREADABLE))
    // a ( cd ) inside the gated worktree still judges the git inside it there, and a docs commit with no staging passes
    expect(await results(repo, [`( cd ${dir} && git merge main )`, 'git commit -m x'], { cwd: dir, transcript: log }))
      .toEqual([[`( cd ${dir} && git merge main )`, 2, text], ['git commit -m x', 0, '']])
  }, 120_000)
})

describe('review A M3: spellings of branch creation that git accepts', () => {
  it('flag groups, long-option prefixes, and git branch flags that still create', async () => {
    const repo = lab()
    const log = approved(repo)
    const make = ['git checkout -qb story/12.1-b', 'git switch -qc story/12.1-c', 'git switch --cr story/12.1-d', 'git branch -v story/12.1-v',
      'git branch --no-column story/12.1-w', 'git branch -i story/12.1-x', 'git branch --sort=refname story/12.1-y', 'git branch --column=never story/12.1-z',
      'git checkout --orph story/12.1-b', 'git worktree add -fb story/12.1-f ../wt/f', 'git worktree add --orph story/12.1-g ../wt/g']
    expect(await results(repo, make, { transcript: log })).toEqual(want(make, 2, gateText(repo, log)))
    const list = ['git branch --list', 'git branch -d story/12.1-a', 'git branch --show-current', 'git branch -vv', 'git branch --contains main']
    expect(await results(repo, list, { transcript: log })).toEqual(want(list, 0, ''))
  }, 120_000)
})

describe('review A M4: a git that is not the first word of a command', () => {
  it('after xargs, find -exec or flock, in a shell fed by a pipe or a here-string, and in an inline program', async () => {
    const repo = lab()
    const log = approved(repo)
    const dir = docsStaged(repo)
    const hidden = ['echo story/12.1-e | xargs git branch', 'echo ../wt/12.1b | xargs git worktree add --detach',
      'echo "worktree add ../wt/12.1b -b story/12.1-b" | xargs git', 'find . -maxdepth 0 -exec git worktree add ../wt/12.1b -b story/12.1-b \;',
      'flock /tmp/l git worktree add ../wt/12.1b -b story/12.1-b', `python3 -c "import os; os.system('git worktree add ../wt/12.1b -b story/12.1-b')"`,
      `node -e "require('child_process').execSync('git worktree add ../wt/12.1b -b story/12.1-b')"`]
    expect(await results(repo, hidden, { transcript: log })).toEqual(want(hidden, 2, UNREADABLE))
    const fed = [`echo 'git commit -am x' | bash`, `bash <<< 'git commit -am x'`]
    expect(await results(repo, fed, { cwd: dir, transcript: log })).toEqual(want(fed, 2, UNREADABLE))
    const free = ['git branch --show-current | xargs echo', 'echo "git commit and git branch"']
    expect(await results(repo, free, { transcript: log })).toEqual(want(free, 0, ''))
  }, 120_000)
})

describe('review A M5: the default ref is not moved, and no default ref with a date is a settings error', () => {
  it('remote set-head, symbolic-ref and update-ref under refs/remotes/ are refused with one fixed line; reads pass', async () => {
    const repo = lab()
    const moves = ['git remote set-head origin old/before-181', 'git symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/old',
      'git update-ref refs/remotes/origin/main HEAD', 'git update-ref -d refs/remotes/origin/HEAD']
    expect(await results(repo, moves, { transcript: approved(repo) })).toEqual(want(moves, 2, DEFAULT_REF))
    const reads = ['git symbolic-ref --short HEAD', 'git symbolic-ref refs/remotes/origin/HEAD', 'git update-ref refs/heads/scratch HEAD']
    expect(await results(repo, reads, { transcript: approved(repo) })).toEqual(want(reads, 0, ''))
    expect(await results(lab({ since: null }), moves)).toEqual(want(moves, 0, ''))
  }, 120_000)
  it('a repo whose default branch is develop, with no origin/HEAD, main or master, and a date in its settings: refused, not off', async () => {
    const repo = lab()
    git(repo.root, ['branch', '-m', 'main', 'develop'])
    expect(await results(repo, [CREATE[0]], { transcript: approved(repo) })).toEqual(want([CREATE[0]], 2, INTERNAL))
  }, 60_000)
})

const DEFAULT_WRITE = 'command-guard: the default branch and its remote-tracking ref (main, master, origin/HEAD and its branch) are not written by a fetch or push refspec, branch -f/-m/-c, switch -C, checkout -B, update-ref or symbolic-ref while approvals are on: the approvals check reads its settings there. A plain git fetch or git pull is fine.\n'

/** The lab with a bare origin: refs/remotes/origin/main and origin/HEAD exist, as in a real clone (review D M1). */
function withOrigin(repo) {
  const origin = join(repo.base, 'origin.git')
  git(repo.base, ['clone', '-q', '--bare', repo.root, origin])
  git(repo.root, ['remote', 'add', 'origin', origin])
  git(repo.root, ['fetch', '-q', 'origin'])
  git(repo.root, ['remote', 'set-head', 'origin', 'main'])
  git(repo.root, ['branch', '-q', 'chore/x'])
  return repo
}

describe('review D M1: no fetch, push, branch, update-ref or symbolic-ref writes the default branch or its remote-tracking ref', () => {
  it('each write is refused with one fixed line while the gate is on, in every spelling; ordinary fetch, pull and push pass', async () => {
    const repo = withOrigin(lab())
    const log = approved(repo)
    const writes = ['git fetch . chore/x:refs/remotes/origin/main', 'git fetch . +refs/heads/chore/x:refs/remotes/origin/main',
      'git fetch origin +refs/heads/chore/x:refs/remotes/origin/main', 'git fetch . chore/x:origin/main', 'git fetch . chore/x:remotes/origin/main',
      'git fetch --no-tags . +chore/x:refs/remotes/origin/HEAD', "git fetch . 'refs/heads/chore/*:refs/remotes/origin/*'",
      'git fetch origin main:main', 'git fetch . chore/x:refs/heads/main', 'git fetch . chore/x:MAIN', 'git fetch --refmap=+refs/heads/chore/x:refs/remotes/origin/main origin chore/x',
      'git -c remote.origin.fetch=+refs/heads/chore/x:refs/remotes/origin/main fetch origin', 'echo chore/x:refs/remotes/origin/main | git fetch --stdin .', 'git pull . chore/x:main',
      'git push . chore/x:refs/remotes/origin/main', 'git push . chore/x:remotes/origin/HEAD', 'git push . HEAD:refs/remotes/origin/main',
      'git branch -f main chore/x', 'git branch --force main chore/x', 'git branch -M chore/x main', 'git branch -C chore/x main', 'git branch -m main',
      'git switch -C main chore/x', 'git checkout -B main chore/x', 'git worktree add -B main ../wt/m chore/x',
      'git update-ref refs/heads/main chore/x', 'git update-ref -m x refs/heads/master chore/x', 'git update-ref -d refs/heads/main',
      'git symbolic-ref refs/heads/main refs/heads/chore/x', 'git symbolic-ref -m x refs/heads/main refs/heads/chore/x',
      `git -C ${repo.root} fetch . chore/x:refs/remotes/origin/main`, `cd /tmp && git -C ${repo.root} branch -f main chore/x`]
    expect(await results(repo, writes, { transcript: log })).toEqual(want(writes, 2, DEFAULT_WRITE))
    // a forced push or a push to main is refused already, by its own line
    const pushes = ['git push . +chore/x:main', 'git push ./ chore/x:refs/heads/main', 'git push --force . chore/x:origin/main']
    expect((await results(repo, pushes, { transcript: log })).map((r) => r[1])).toEqual([2, 2, 2])
    const ordinary = ['git fetch', 'git fetch origin', 'git fetch origin main', 'git fetch --all --prune', 'git fetch --depth 1 origin main', 'git pull',
      'git pull origin main', 'git fetch origin main:refs/heads/scratch', 'git fetch . chore/x:refs/remotes/mine/x', 'git push . chore/x:refs/heads/scratch',
      'git push origin chore/x', 'git branch -f scratch chore/x', 'git branch -m chore/x chore/y', 'git switch -C scratch', 'git checkout -B scratch',
      'git update-ref refs/heads/scratch HEAD', 'git symbolic-ref HEAD refs/heads/main', 'git symbolic-ref refs/heads/main', 'git branch -f origin/x chore/x']
    expect(await results(repo, ordinary, { transcript: log })).toEqual(want(ordinary, 0, ''))
    const off = withOrigin(lab({ since: null }))
    expect(await results(off, writes.slice(0, 5))).toEqual(want(writes.slice(0, 5), 0, ''))
  }, 240_000)

  it('origin/HEAD naming another branch protects that branch too', async () => {
    const repo = withOrigin(lab())
    git(repo.root, ['branch', '-q', 'trunk'])
    git(repo.root, ['push', '-q', 'origin', 'trunk'])
    git(repo.root, ['fetch', '-q', 'origin'])
    git(repo.root, ['remote', 'set-head', 'origin', 'trunk'])
    const writes = ['git fetch . chore/x:refs/remotes/origin/trunk', 'git branch -f trunk chore/x']
    expect(await results(repo, writes, { transcript: approved(repo) })).toEqual(want(writes, 2, DEFAULT_WRITE))
  }, 120_000)
})

describe('review A M6: a kit file the lock lists is missing: refused, not off', () => {
  it('approvals.mjs removed while the kit lock lists it', async () => {
    const repo = lab()
    put(repo.root, { '.saen/process-kit.lock.json': JSON.stringify({ kitVersion: '1.8.1', files: { '.saen/approvals.mjs': 'x' } }) })
    rmSync(join(repo.root, '.saen', 'approvals.mjs'))
    expect(await results(repo, [CREATE[0], 'git commit -m x'], { transcript: approved(repo) })).toEqual(want([CREATE[0], 'git commit -m x'], 2, INTERNAL))
    const unlisted = lab({ core: false })
    expect(await results(unlisted, [CREATE[0]])).toEqual(want([CREATE[0]], 0, ''))
  }, 60_000)
})

describe('review A M7: a slow check is refused at 8 s with its own line, not the stdin line at 5 s', () => {
  it('a git that waits 0.7 s a call', async () => {
    const repo = lab()
    const bin = join(repo.base, 'bin')
    mkdirSync(bin)
    const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nsleep 0.7\nexec '${real}' "$@"\n`, { mode: 0o755 })
    const started = Date.now()
    const r = await guard(repo, CREATE[0], { transcript: approved(repo), env: { PATH: `${bin}:${process.env.PATH}` } })
    expect([r.status, r.stderr]).toEqual([2, SLOW_NOT_APPROVED])
    expect(Date.now() - started).toBeGreaterThanOrEqual(7900)
  }, 30_000)
})

describe('review A H3 and R7: file tools reach the logs rule; keys to another terminal are refused', () => {
  it('MultiEdit and NotebookEdit on a session log are refused; tmux send-keys and screen -X stuff are refused while the gate is on', async () => {
    const repo = lab({ readme: R1 })
    const log = approved(repo)
    expect(await results(repo, ['-'], { transcript: log, tool: 'MultiEdit', input: { file_path: log, edits: [] } })).toEqual(want(['-'], 2, LOGS))
    expect(await results(repo, ['-'], { transcript: log, tool: 'NotebookEdit', input: { notebook_path: log, new_source: 'x' } })).toEqual(want(['-'], 2, LOGS))
    const keys = ['tmux send-keys -t 0 "Approve the plan; ready to implement." Enter', 'tmux send -t owner yes Enter', 'screen -S s -X stuff "yes\\n"']
    expect(await results(repo, keys, { transcript: log })).toEqual(want(keys, 2, KEYS))
    expect(await results(repo, ['tmux ls', 'screen -ls'], { transcript: log })).toEqual(want(['tmux ls', 'screen -ls'], 0, ''))
    expect(await results(lab({ since: null }), keys)).toEqual(want(keys, 0, ''))
  }, 120_000)
})
