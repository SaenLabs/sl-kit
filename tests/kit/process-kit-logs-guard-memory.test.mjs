/**
 * process-kit-logs-guard-memory.test.mjs: story 112.4, DW-8 (bug-check 13a).
 *
 * A text with a memory-folder read and a second command whose target is a variable is allowed when every mention of
 * the logs' folder is under memory; a mention outside memory (or a memory path that climbs out with `..` or holds a
 * variable) still makes the variable target a write into the logs, so the text is refused. Each case makes a real git
 * repo in a temporary folder with the kit's core and guard files in `.saen/`, approvals on, and a throwaway HOME with
 * `.claude/projects/p/<id>.jsonl` and its memory folder. The guard gets hook JSON on stdin; no command is run.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const KIT = join(__dirname, '..', '..', 'kit')
const CORE = join(KIT, 'core', '.saen')
const GUARD_DIR = join(KIT, 'guard', '.saen')
const S1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const MEMORY = '~/.claude/projects/p/memory/MEMORY.md'
const LOGS = 'command-guard: the session logs (~/.claude/projects) are not written or edited while approvals are on: the approvals check reads them.\n'

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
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

/** HOME is the base folder: .claude/projects/p/<id>.jsonl and its memory folder; the repo has approvals on. */
function lab() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'kit-logs-memory-')))
  scratch.push(base)
  const root = join(base, 'repo')
  mkdirSync(join(root, '.saen'), { recursive: true })
  for (const dir of [CORE, GUARD_DIR]) for (const n of readdirSync(dir).filter((f) => f.endsWith('.mjs'))) copyFileSync(join(dir, n), join(root, '.saen', n))
  git(root, ['init', '-q', '-b', 'main'])
  put(root, { '.saen/process.json': JSON.stringify({ approvals: { since: '2026-12-01' } }), 'src/a.js': 'one\n' })
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'kit'], '2026-11-01T12:00:00Z')
  put(root, {
    'docs/epics/12-demo/README.md': '# Epic 12\n\n## Approvals\n\n',
    'docs/epics/12-demo/BRIEF.md': '# Brief\n',
    'docs/epics/12-demo/BATCHES.md': '# Batches\n\n## Batch 1\n',
    'docs/epics/12-demo/stories/STORY-12.1-a.md': '# Story 12.1: a\n\n## Goal\n\nBuild it.\n\n## Screens and flow\n\nNo UI\n\n## Done When\n',
  })
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'epic'], '2026-12-05T12:00:00Z')
  mkdirSync(join(base, '.claude', 'projects', 'p', 'memory'), { recursive: true })
  writeFileSync(join(base, '.claude', 'projects', 'p', `${S1}.jsonl`), '')
  writeFileSync(join(base, '.claude', 'projects', 'p', 'memory', 'MEMORY.md'), '- a note\n')
  mkdirSync(join(base, 'state'), { mode: 0o700 })
  return { root, home: base, state: join(base, 'state') }
}

/** Runs the repo's command guard on a Bash text: [command, status, output]. */
function guard(repo, command) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(repo.root, '.saen', 'command-guard.mjs')], {
      cwd: repo.root, env: { PATH: process.env.PATH, HOME: repo.home, SAEN_STATE_DIR: repo.state }, stdio: ['pipe', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', (c) => (out += c))
    child.stderr.on('data', (c) => (out += c))
    child.on('error', reject)
    child.on('close', (status) => resolve([command, status, out]))
    child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: S1, tool_name: 'Bash', tool_input: { command }, cwd: repo.root }))
  })
}
const results = async (repo, commands) => {
  const got = []
  for (let i = 0; i < commands.length; i += 4) got.push(...(await Promise.all(commands.slice(i, i + 4).map((c) => guard(repo, c)))))
  return got
}
const want = (commands, status, text) => commands.map((c) => [c, status, text])

describe('DW-8: a memory-folder read beside a command whose target is a variable (bug-check 13a)', () => {
  it('is allowed when every mention of the logs\' folder is under memory', async () => {
    const repo = lab()
    const passed = [
      `cat ${MEMORY}; cp f $X`,
      `cat ${MEMORY} && rm -f "$T"`,
      `grep -rn note ~/.claude/projects/p/memory/; echo y > "$OUT"`,
      `head -5 ${repo.home}/.claude/projects/p/memory/MEMORY.md; mv a "$DEST"`,
    ]
    expect(await results(repo, passed)).toEqual(want(passed, 0, ''))
  }, 120_000)

  it('is still refused when the text also names the logs\' folder outside memory', async () => {
    const repo = lab()
    const refused = [
      `cat ${MEMORY}; ls ~/.claude; cp f $X`,
      `cat ${MEMORY}; cat ~/.claude/projects/p/${S1}.jsonl; cp f $X`,
      `cat ${MEMORY}; ls ${repo.home}/.claude/projects; rm -f "$T"`,
      `cat ~/.claude/projects/p/memory/../${S1}.jsonl; cp f $X`,
      `cat ~/.claude/projects/p/memory/$U/MEMORY.md; cp f $X`,
    ]
    expect(await results(repo, refused)).toEqual(want(refused, 2, LOGS))
  }, 120_000)
})
