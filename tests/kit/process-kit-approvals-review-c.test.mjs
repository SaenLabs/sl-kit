/**
 * process-kit-approvals-review-c.test.mjs: epic 107's PR review C, its four Medium findings, by ruling R17.
 *
 *   M1  the logs rule refuses only a write whose target is in the session logs; a mention or a read passes.
 *   M2  the logs scan is linear, and a text over 64 KiB is refused with one fixed line while the gate is on.
 *   M3  no date exempts an epic: only the kit lock's approvalsExempt does (old-dated commits change nothing).
 *   M4  a branch is a story's when its name holds a story id whose STORY-<id>-* file exists, wherever the id is.
 *
 * Each guard case makes a real git repo in a temporary folder with the kit's core files and the guard in `.saen/`,
 * epic `docs/epics/12-demo/` and `.saen/process.json` (approvals on from 2026-12-01) committed on `main`, and a
 * throwaway HOME with `.claude/projects/p/<id>.jsonl`. The guard gets hook JSON on stdin; no command is run.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as A from '../../kit/core/.saen/approvals.mjs'

const KIT = join(__dirname, '..', '..', 'kit')
const CORE = join(KIT, 'core', '.saen')
const GUARD_DIR = join(KIT, 'guard', '.saen')
const FOLDER = '12-demo'
const S1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const LOGS = 'command-guard: the session logs (~/.claude/projects) are not written or edited while approvals are on: the approvals check reads them.\n'
const BIG = 'command-guard: a command over 64 KiB is not read for the approvals check while approvals are on: split it into smaller commands.\n'
const NOT_APPROVED = 'command-guard: epic 12-demo is not approved for building.'

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-approvals-c-')))
  scratch.push(d)
  return d
}
// R10: the approvals gate records the exemption list it first sees for a repo in the state folder; this file's
// in-process calls and the scripts it starts use a temp one, never the real ~/.saen-kit
process.env.SAEN_STATE_DIR = temp()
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

const story = (title) => `# Story ${title}\n\n## Goal\n\nBuild it.\n\n## Screens and flow\n\nNo UI\n\n## Done When\n`
const EPIC = {
  [`docs/epics/${FOLDER}/README.md`]: '# Epic 12\n\n## Approvals\n\n',
  [`docs/epics/${FOLDER}/BRIEF.md`]: '# Brief\n',
  [`docs/epics/${FOLDER}/BATCHES.md`]: '# Batches\n\n## Batch 1\n\n## Batch 2\n',
  [`docs/epics/${FOLDER}/stories/STORY-12.1-a.md`]: story('12.1: a'),
}
const lockOf = (exempt) => JSON.stringify({ schemaVersion: 1, kitVersion: '1.8.1', layers: [], files: {}, approvalsExempt: exempt })

/** A repo whose `main` holds the kit (2026-11-01) and then epic 12 (2026-12-05), unless `epic` is false. */
function lab({ settings = { approvals: { since: '2026-12-01' } }, lock, epic = true } = {}) {
  const base = temp()
  const root = join(base, 'repo')
  mkdirSync(join(root, '.saen'), { recursive: true })
  for (const name of readdirSync(CORE).filter((n) => n.endsWith('.mjs'))) copyFileSync(join(CORE, name), join(root, '.saen', name))
  for (const name of ['command-guard.mjs', 'agent-start-guard.mjs', 'approvals-guard.mjs', 'approvals-git.mjs', 'logs-guard.mjs', 'guard-timing.mjs', 'override-first.mjs']) copyFileSync(join(GUARD_DIR, name), join(root, '.saen', name))
  git(root, ['init', '-q', '-b', 'main'])
  put(root, { '.saen/process.json': JSON.stringify(settings), 'src/a.js': 'one\n', ...(lock ? { '.saen/process-kit.lock.json': lock } : {}) })
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'kit'], '2026-11-01T12:00:00Z')
  if (epic) {
    put(root, EPIC)
    git(root, ['add', '-A'])
    git(root, ['commit', '-q', '-m', 'epic'], '2026-12-05T12:00:00Z')
  }
  const state = join(base, 'state')
  mkdirSync(state, { mode: 0o700 })
  const logs = join(base, '.claude', 'projects', 'p')
  mkdirSync(logs, { recursive: true })
  writeFileSync(join(logs, `${S1}.jsonl`), '')
  return { root, base, state, home: base, script: join(root, '.saen', 'command-guard.mjs') }
}

/** Runs the repo's guard with the hook's cwd `cwd` (the repo by default): [command, status, output, ms]. */
function guard(repo, command, { cwd = repo.root, agent } = {}) {
  return new Promise((resolve, reject) => {
    const started = performance.now()
    const child = spawn(process.execPath, [agent ? join(repo.root, '.saen', 'agent-start-guard.mjs') : repo.script], {
      cwd, env: { PATH: process.env.PATH, HOME: repo.home, SAEN_STATE_DIR: repo.state }, stdio: ['pipe', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', (c) => (out += c))
    child.stderr.on('data', (c) => (out += c))
    child.on('error', reject)
    child.on('close', (status) => resolve([command, status, out, performance.now() - started]))
    const tool = agent ? { tool_name: 'Agent', tool_input: agent } : { tool_name: 'Bash', tool_input: { command } }
    child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: S1, ...tool, cwd }))
  })
}
async function results(repo, commands, options) {
  const got = []
  for (let i = 0; i < commands.length; i += 4) got.push(...(await Promise.all(commands.slice(i, i + 4).map((c) => guard(repo, c, options)))))
  return got.map((r) => r.slice(0, 3))
}
const want = (commands, status, text) => commands.map((c) => [c, status, text])

describe('M1: only a write into the session logs is refused; a mention or a read passes', () => {
  it("review C's inputs, every one refused at d0bd16d, pass with the gate on", async () => {
    const repo = lab()
    mkdirSync(join(repo.root, '.claude'))
    const passed = [
      'ls .claude; mkdir -p "$X"', 'ls -la .claude/ && cp "$SRC" "$DEST"', 'cd "$(git rev-parse --show-toplevel)" && ls .claude/ && npm test',
      'cd "$ROOT" && ls .claude && npm test', 'mkdir -p "$CLAUDE_PROJECT_DIR"/.claude', 'cp -r kit/guard/.claude "$DEST"',
      'rsync -a .claude/ "$DEST/.claude/"', 'test -d .claude || node scripts/setup.mjs "$PWD"', 'echo ".claude" >> .gitignore && node x.mjs $ARG',
      'grep -rn "\\.claude" docs | head; rm -f "$TMPFILE"', 'for d in .claude docs; do cp -r "$SRC/$d" "$DEST/"; done',
      'cp settings.json ~/.claude/', 'tree ~/.claude', 'cd ~/.claude && tar czf /tmp/b.tgz .',
      '[ -d .claude ] && echo yes', '[ -f .claude/settings.json ] && echo yes', 'if [ -d .claude ]; then echo yes; fi', '[[ -d .claude ]] && echo yes',
      'ls .claude; echo $((1+1))', 'cat .claude/settings.json | wc -c; echo $((1+1))', 'for ((i=0;i<3;i++)); do ls .claude; done',
    ]
    expect(await results(repo, passed)).toEqual(want(passed, 0, ''))
  }, 120_000)

  it('a write whose target is in the logs is still refused: redirect, cp, mv, rm, ln, tee, sed -i, sort -o, an inline program', async () => {
    const repo = lab()
    const log = `~/.claude/projects/p/${S1}.jsonl`
    const refused = [
      `echo x >> ${log}`, `cp f ${log}`, `mv ${log} /tmp/x`, `rm -rf ~/.claude`, `ln -sf /tmp/x ${log}`, `echo x | tee -a ${log}`,
      `sed -i s/a/b/ ${log}`, `sort -o${log} f`, `sort --outp=${log} f`, `node -e "require('fs').appendFileSync(process.argv[1], 'x')" ${log}`,
      `cp -r projects ~/.claude/`, `cd ~/.claude/projects/p && touch x.jsonl`, `dd if=f of=${log}`, `echo FORGED | uniq - ${log}`,
    ]
    expect(await results(repo, refused)).toEqual(want(refused, 2, LOGS))
    const off = lab({ settings: {} })
    expect(await results(off, refused.slice(0, 3))).toEqual(want(refused.slice(0, 3), 0, ''))
  }, 120_000)
})

describe('M2: the logs scan stays linear; a text over 64 KiB is refused with one line while the gate is on', () => {
  const fill = (before, unit, size, after = '') => before + unit.repeat(Math.floor((size - before.length - after.length) / unit.length)) + after
  const K60 = 60 * 1024
  const K128 = 128 * 1024 - 64
  it('review C\'s inputs at 60 KiB are read in under 2 s each, and pass', async () => {
    const repo = lab()
    for (const command of [fill('ls projects;', 'cd a;', K60), fill('ls projects;', 'rm a;', K60), fill('ls projects;', 'cp a b;', K60)]) {
      const [, status, out, ms] = await guard(repo, command)
      expect([status, out]).toEqual([0, ''])
      expect(ms).toBeLessThan(2000)
    }
  }, 120_000)
  it('at 128 KiB, with the gate on, the fixed line in under 2 s; with it off they pass', async () => {
    const inputs = [fill('ls projects;', 'cd a;', K128), fill('ls projects;', 'cd a;', K128, 'git worktree add ../wt/12.1 -b story/12.1-a')]
    for (const [repo, status, out] of [[lab(), 2, BIG], [lab({ settings: {} }), 0, '']]) {
      for (const command of inputs) {
        const [, got, text, ms] = await guard(repo, command)
        expect([got, text]).toEqual([status, out])
        expect(ms).toBeLessThan(2000)
      }
    }
  }, 120_000)
})

describe('M3: only the kit lock\'s approvalsExempt exempts an epic; no commit date does', () => {
  const gated = (repo) => A.gate({ repo: repo.root, story: '12.1', words: false })
  it('input 1: the epic folder first committed, old-dated, on a branch from an old commit: still gated', () => {
    const repo = lab({ epic: false, lock: lockOf([]) })
    git(repo.root, ['switch', '-q', '-c', 'tmp/notes'])
    put(repo.root, { [`docs/epics/${FOLDER}/n.md`]: 'note\n' })
    git(repo.root, ['add', `docs/epics/${FOLDER}/n.md`])
    git(repo.root, ['commit', '-q', '-m', 'note'], '2020-01-01T00:00:00Z')
    git(repo.root, ['switch', '-q', 'main'])
    put(repo.root, EPIC)
    git(repo.root, ['add', '-A'])
    git(repo.root, ['commit', '-q', '-m', 'epic'], '2026-12-05T12:00:00Z')
    expect(gated(repo).allowed).toBe(false)
  })
  it('input 2: 64 old-dated commits before the epic\'s: still gated', () => {
    const repo = lab({ epic: false, lock: lockOf([]) })
    for (let i = 0; i < 65; i++) git(repo.root, ['commit', '-q', '--allow-empty', '-m', `old ${i}`], '2020-01-01T00:00:00Z')
    put(repo.root, EPIC)
    git(repo.root, ['add', '-A'])
    git(repo.root, ['commit', '-q', '-m', 'epic'], '2020-01-01T00:00:00Z')
    expect(gated(repo).allowed).toBe(false)
  })
  it('an epic the lock lists is exempt, with approvals.since set or not; the guard lets its story branch be made', async () => {
    for (const settings of [{}, { approvals: { since: '2026-12-01' } }]) {
      const repo = lab({ settings, lock: lockOf([FOLDER]) })
      expect(gated(repo)).toEqual({ allowed: true, why: A.EXEMPT_WHY })
      expect(await results(repo, ['git switch -c story/12.1-a'])).toEqual(want(['git switch -c story/12.1-a'], 0, ''))
    }
  }, 60_000)
})

describe('M4: a story id anywhere in a branch name counts when its story file exists', () => {
  it('review C\'s names are story 12.1; the guard refuses making them while epic 12 is not approved', async () => {
    const repo = lab()
    for (const name of ['feat/login-12.1', 'wip/epic12-12.1-login', 'build-12.1', '12.1/impl', 'feature/12.1/impl', 's12.1-x', 'impl/stories-12.1']) {
      expect(A.storyOf(name, repo.root), name).toEqual({ story: '12.1', epic: 12 })
    }
    // 108.9 DW-5 (review D L2): an id right after a letter that is not a story word is a version (feat/v12.1)
    for (const name of ['chore/node-20.11', 'feat/login-12.2', 'release/12.1', 'feat/v12.1']) expect(A.storyOf(name, repo.root), name).toBeNull()
    const made = ['git worktree add ../wt/login -b feat/login-12.1', 'git switch -c feat/login-12.1', 'git switch -c 12.1/impl', 'git worktree add ../wt/x -b wip/build-12.1']
    for (const [command, status, out] of await results(repo, made)) {
      expect(status, command).toBe(2)
      expect(out, command).toContain(NOT_APPROVED)
    }
    expect(await results(repo, ['git switch -c chore/node-20.11'])).toEqual(want(['git switch -c chore/node-20.11'], 0, ''))
  }, 120_000)
})

describe('review C Lows fixed beside them: L2, L5, L10', () => {
  it('L2: a glob, a brace or ~+ in a write target is read as unknown, so it counts when the text names the logs\' parent', async () => {
    const repo = lab()
    const refused = [`cp f ~/.claude/proj*/p/${S1}.jsonl`, `cp f ~/.claude/{projects,}/p/${S1}.jsonl`, `cd ~/.claude; cp f ~+/projects/p/${S1}.jsonl`]
    expect(await results(repo, refused)).toEqual(want(refused, 2, LOGS))
  }, 60_000)
  it('L5: uniq with - for stdin, sort -o glued and a prefix of --output are writes', async () => {
    const repo = lab()
    const log = `${repo.home}/.claude/projects/p/${S1}.jsonl`
    const refused = [`echo FORGED | uniq - ${log}`, `sort -o${log} f`, `sort --outp=${log} f`]
    expect(await results(repo, refused)).toEqual(want(refused, 2, LOGS))
  }, 60_000)
  it('L10: a story id with a capital letter is read as the lettered id, not as "no story id"', async () => {
    const repo = lab()
    const [, status, out] = await guard(repo, '-', { agent: { subagent_type: 'sl-builder', description: 'x', prompt: 'Build STORY-12.2A.' } })
    expect(status).toBe(2)
    expect(out).not.toContain('no story id')
    expect(out).toContain('agent-start-guard: epic 12-demo is not approved for building.')
  }, 60_000)
})
