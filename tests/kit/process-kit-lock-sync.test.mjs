/**
 * process-kit-lock-sync.test.mjs — the kit lock changes by sync only in an approved epic (story 112.29).
 *
 * Each case is a call to the judge-file watch: its PreToolUse, then the test writes the lock itself (standing for what
 * the command did; the command is never run), then its PostToolUse with the command's text.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, makeRepo, put, scratch, sync, LOCK } from '../fixtures/cli/helpers.mjs'

const KIT = fileURLToPath(new URL('../../kit/', import.meta.url))
const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
const APPROVED = '# Epic\n\n## Approvals\n\n- **Plan approved**: 2026-01-02, the owner: "Approve the plan, go ahead"\n'

function g(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, env: ENV, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
}

let HOME
let STATE
let MAIN
const WT = {}
let calls = 0

function watch(name, cwd, command, id) {
  const r = spawnSync(process.execPath, [join(MAIN, '.saen', 'agent-lock.mjs'), 'watch'], {
    cwd: MAIN,
    env: { ...ENV, HOME, SAEN_STATE_DIR: STATE },
    input: JSON.stringify({ hook_event_name: name, tool_name: 'Bash', tool_input: { command }, cwd, tool_use_id: id }),
    encoding: 'utf8',
  })
  return r
}

/** A call in the worktree `top` that changes its lock: { status, stderr, kept (the change stands) }. */
function change(top, command, cwd = top) {
  const id = `call-${++calls}`
  const path = join(top, LOCK)
  const before = readFileSync(path, 'utf8')
  expect(watch('PreToolUse', cwd, command, id).status).toBe(0)
  const after = before.replace(/"kitVersion": "[^"]*"/, `"kitVersion": "9.0.${calls}"`)
  expect(after).not.toBe(before)
  writeFileSync(path, after)
  const post = watch('PostToolUse', cwd, command, id)
  const now = readFileSync(path, 'utf8')
  expect([before, after]).toContain(now)
  writeFileSync(path, before)
  return { status: post.status, stderr: post.stderr, kept: now === after }
}
const log = () => readFileSync(join(STATE, 'check-records', 'judge-watch', 'changes.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))

beforeAll(() => {
  HOME = scratch('lock-sync-home-')
  STATE = scratch('lock-sync-state-')
  MAIN = makeRepo(['core', 'guard'])
  const synced = sync(MAIN, [], KIT)
  if (synced.code !== 0) throw new Error(synced.text)
  for (const name of ['agent-lock.mjs', 'lock-sync.mjs']) if (existsSync(join(KIT, 'guard', '.saen', name))) copyFileSync(join(KIT, 'guard', '.saen', name), join(MAIN, '.saen', name)) // kit.json gets its line at the batch merge
  g(MAIN, 'init', '-q', '-b', 'main')
  g(MAIN, 'add', '-A')
  g(MAIN, 'commit', '-q', '-m', 'init')
  const origin = scratch('lock-sync-origin-')
  g(origin, 'init', '-q', '--bare')
  g(MAIN, 'remote', 'add', 'origin', origin)
  g(MAIN, 'push', '-q', 'origin', 'main')
  for (const [epic, readme] of [['7-lock', APPROVED], ['8-draft', '# Epic\n\n## Approvals\n']]) {
    g(MAIN, 'switch', '-q', '-c', `feature/epic-${epic}`, 'main')
    put(MAIN, `docs/epics/${epic}/README.md`, readme)
    put(MAIN, `docs/epics/${epic}/stories/STORY-${epic[0]}.1-own.md`, `# Story\n\n## Files\n\n- Modify: \`${LOCK}\`\n`)
    g(MAIN, 'add', '-A')
    g(MAIN, 'commit', '-q', '-m', 'plan')
  }
  g(MAIN, 'switch', '-q', '-c', 'feature/x', 'main')
  const root = scratch('lock-sync-wt-')
  const trees = [['int', 'feature/epic-7-lock'], ['story', 'story/7.1-own'], ['draft', 'feature/epic-8-draft'], ['draftStory', 'story/8.1-own'], ['other', 'feature/other']]
  for (const [key, branch] of trees) {
    WT[key] = join(root, key)
    const from = branch.startsWith('story/') ? [`feature/epic-${branch[6]}-${branch[6] === '7' ? 'lock' : 'draft'}`] : []
    if (branch.startsWith('feature/epic-')) g(MAIN, 'worktree', 'add', '-q', WT[key], branch)
    else g(MAIN, 'worktree', 'add', '-q', '-b', branch, WT[key], ...from)
  }
}, 60_000)
afterAll(cleanup)

const SYNCS = [
  'saenlabs-kit sync --kit kit',
  'npx saenlabs-kit sync',
  'nice -n 10 node bin/saenlabs-kit.mjs sync --kit kit 2>&1 | tail -20',
  'node packages/x/cli/dist/cli.js process sync --kit process-kit',
  'pnpm saen process sync',
]

describe('the kit lock in an approved epic (112.29)', () => {
  it('DW-1: the sync command in the integration worktree stands, and is logged with the command and the worktree', () => {
    for (const command of [...SYNCS, `cd ${WT.int} && saenlabs-kit sync --kit kit`]) {
      const r = change(WT.int, command)
      expect([command, r.status, r.stderr, r.kept]).toEqual([command, 0, '', true])
      expect(log().findLast((e) => e.command === command)).toMatchObject({ path: LOCK, worktree: WT.int, done: 'taken as good: the sync command in the integration worktree' })
    }
  }, 60_000)

  it('DW-2: a hand edit, a script, an interpreter run, a copy, or a sync with something else is put back there', () => {
    const others = [
      `echo x > ${LOCK}`,
      'sh w.sh',
      'node -e "1"',
      `cp /tmp/a ${LOCK}`,
      'saenlabs-kit sync; node w.js',
      'saenlabs-kit sync && node w.js',
      'saenlabs-kit sync\nnode w.js',
      'node w.js saenlabs-kit sync',
      `saenlabs-kit sync > ${LOCK}`,
      'saenlabs-kit sync | tee w',
      'echo saenlabs-kit sync',
      `cd ${WT.story} && saenlabs-kit sync`,
    ]
    for (const command of others) {
      const r = change(WT.int, command)
      expect([command, r.status, r.kept]).toEqual([command, 2, false])
      expect(r.stderr).not.toMatch(/sync the lock/)
    }
  }, 60_000)

  it('DW-3: in a story worktree the sync command is put back with the line, though the story lists the lock', () => {
    for (const command of SYNCS) {
      const r = change(WT.story, command)
      expect([command, r.status, r.kept]).toEqual([command, 2, false])
      expect(r.stderr).toMatch(/sync the lock in the integration worktree/)
    }
  }, 60_000)

  it('DW-4: outside an approved epic, nothing changes from 112.4', () => {
    const owned = change(WT.draftStory, SYNCS[0]) // its story lists the lock, so 112.4 lets it stand
    expect([owned.status, owned.kept]).toEqual([0, true])
    for (const top of [WT.draft, WT.other, MAIN]) {
      const r = change(top, SYNCS[0])
      expect([top, r.status, r.kept]).toEqual([top, 2, false])
      expect(r.stderr).not.toMatch(/sync the lock/)
    }
  }, 60_000)
})
