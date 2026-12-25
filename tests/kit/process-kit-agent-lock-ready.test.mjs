/**
 * process-kit-agent-lock-ready.test.mjs — check-setting writes on an epic's branch after its Ready record (kit 1.9.4,
 * story 115.1, rulings R1 and R4).
 *
 * A throwaway repo has the kit's core and guard layers synced in, optIn.judgeFromMain on and approvals on, committed
 * and pushed to a bare origin. Every epic plan is on its own epic branch only, never on main (the usual path). Epic 7
 * is approved by the owner's words in a session log, Ready among them; the other epics each miss one thing. Each case
 * is a real hook call: the lock (PreToolUse) as hook JSON on stdin, or the judge-file watch around an act that changes
 * files, from the worktree's own synced copy of agent-lock.mjs. Nothing a case sends is run as a command.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, LOCK, makeRepo, put, rewriteConfig, scratch, sync } from '../fixtures/cli/helpers.mjs'

const KIT = fileURLToPath(new URL('../../kit/', import.meta.url))
const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_') && name !== 'SAEN_STATE_DIR'))
const SETTINGS = '.saen/process.json'
const JUDGE = ['.github/workflows/**', 'scripts/kit-hashes.json', '.claude/agents/data.json', 'package.json', 'eslint.config.js', 'data/table.json', 'data/*.json']
const FILES = [
  ['.github/workflows/ci.yml', 'on: push\n'],
  ['scripts/kit-hashes.json', '{ "a": 1 }\n'],
  ['.claude/agents/data.json', '{}\n'],
  ['.claude/settings.json', '{}\n'],
  ['package.json', '{}\n'],
  ['eslint.config.js', 'export default []\n'],
  ['data/table.json', '{}\n'],
  ['data/other.json', '{}\n'],
]
const WORDS = {
  lock: 'Approve the plan and be ready to implement the lock work',
  bug: 'Approve the plan for the bug work',
  old: 'Approve the plan and be ready to implement the older work',
  waiting: 'Approve the plan for the waiting work',
}
const JUDGE_LINE = 'agent-lock: this is a judge file: only a story worktree whose approved story lists it in ## Files may change it; otherwise the owner does.\n'
const END = 'added to the end list; carry on without it'

const record = (key, words) => `- **${key}**: 2026-12-08, the owner: "${words}"`
const readme = (words, ready = true) =>
  ['# Epic', '', '## Approvals', '', record('Plan approved', words), '- **UI approved**: not needed: no screens', ...(ready ? [record('Ready to implement', words)] : []), ''].join('\n')
const story = (title) => `# ${title}\n\n## Goal\n\n${title}.\n\n## Screens and flow\n\nNo UI\n\n## Files\n\n- Modify: \`src/a.ts\`\n`

function g(cwd, ...args) {
  const date = '2026-12-05T12:00:00Z'
  const r = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
    cwd, env: { ...ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, encoding: 'utf8',
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

let HOME
let STATE
let LOG
let EMPTY_LOG
let MAIN
let BASE // main's commit
const WT = {}

/** A repo with the kit synced, the judge files, and settings `patch`ed; committed on main (pushed when `origin`). */
function kitRepo(patch, origin = true) {
  const repo = makeRepo(['core', 'guard'], (c) => {
    c.judgeFiles = JUDGE
    patch(c)
  })
  const synced = sync(repo, [], KIT)
  if (synced.code !== 0) throw new Error(synced.text)
  {
    // a repo whose epics are under the 1.9.7 rules (ruling R38): the lock says 1.9.7, as approvals-pair's lockOf
    const lock = JSON.parse(text(repo, LOCK))
    lock.kitVersion = '1.9.7'
    writeFileSync(join(repo, LOCK), `${JSON.stringify(lock, null, 2)}\n`)
  }
  if (!JSON.parse(text(repo, SETTINGS)).approvals) {
    // the gate off: a synced lock's approvalsExempt list (from 1.8.1) turns it on, so this repo's lock has none
    const lock = JSON.parse(text(repo, LOCK))
    delete lock.approvalsExempt
    writeFileSync(join(repo, LOCK), `${JSON.stringify(lock, null, 2)}\n`)
  }
  for (const [path, text] of FILES) put(repo, path, text)
  g(repo, 'init', '-q', '-b', 'main')
  g(repo, 'add', '-A')
  g(repo, 'commit', '-q', '-m', 'init')
  if (origin) {
    const bare = scratch('lock-ready-origin-')
    g(bare, 'init', '-q', '--bare')
    g(repo, 'remote', 'add', 'origin', bare)
  }
  return repo
}
/** A branch from `from` holding the epic folder `files`, committed, and a worktree on it. */
function epicTree(repo, branch, from, files) {
  g(repo, 'switch', '-q', '-c', branch, from)
  for (const [path, text] of Object.entries(files)) put(repo, path, text)
  g(repo, 'add', '-A')
  g(repo, 'commit', '-q', '-m', `plan on ${branch}`)
  g(repo, 'switch', '-q', 'main')
  const top = join(scratch('lock-ready-wt-'), 'wt')
  g(repo, 'worktree', 'add', '-q', top, branch)
  return realpathSync(top)
}
/** A story whose ## Files lists judge files (R13: its worktree owns them). */
const owning = (title) => `${story(title)}- Modify: \`eslint.config.js\`, \`scripts/kit-hashes.json\`\n`
const approved7 = {
  'docs/epics/7-ready/README.md': readme(WORDS.lock),
  'docs/epics/7-ready/stories/STORY-7.1-own.md': story('STORY-7.1: own'),
  'docs/epics/7-ready/stories/STORY-7.2-data.md': owning('STORY-7.2: data'),
}
/** A worktree of a new branch `branch` from `from`. */
function storyTree(branch, from) {
  g(MAIN, 'branch', branch, from)
  const top = join(scratch('lock-ready-wt-'), 'story')
  g(MAIN, 'worktree', 'add', '-q', top, branch)
  return realpathSync(top)
}

/** The lock's answer to one PreToolUse call from `cwd`. */
function lock(cwd, tool, input, { env = {}, script = join(cwd, '.saen', 'agent-lock.mjs'), transcript = LOG } = {}) {
  const payload = { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, cwd, transcript_path: transcript }
  return spawnSync(process.execPath, [script], { cwd, env: { ...ENV, HOME, SAEN_STATE_DIR: STATE, ...env }, input: JSON.stringify(payload), encoding: 'utf8' })
}
const edit = (cwd, path, marker = 'x', options) => lock(cwd, 'Edit', { file_path: path, old_string: 'a', new_string: marker }, options)
const bash = (cwd, command, options) => lock(cwd, 'Bash', { command }, options)
const result = (r) => [r.status, r.stderr]
const ALLOWED = [0, '']
const AS_BEFORE = [2, JUDGE_LINE] // 1.9.3's refusal of a judge file

/** The lines of a guard record in STATE. */
const records = (name, state = STATE) =>
  existsSync(join(state, name)) ? readFileSync(join(state, name), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
const writes = () => records('check-records/judge-writes.jsonl').map(({ prev, ...line }) => line) // chained (1.9.5 fix round)
const ends = () => records('guard-end-list.jsonl')

let calls = 0
/** One watched call in `top`: its PreToolUse, then `act`, then its PostToolUse (returned). */
function watched(top, act, command, transcript = LOG) {
  const id = `call-${++calls}`
  const run = (name) =>
    spawnSync(process.execPath, [join(top, '.saen', 'agent-lock.mjs'), 'watch'], {
      cwd: top,
      env: { ...ENV, HOME, SAEN_STATE_DIR: STATE },
      input: JSON.stringify({ hook_event_name: name, tool_name: 'Bash', tool_input: { command }, cwd: top, tool_use_id: id, transcript_path: transcript }),
      encoding: 'utf8',
    })
  expect(result(run('PreToolUse'))).toEqual([0, ''])
  act()
  return run('PostToolUse')
}

/** Runs `test` in the worktree, then puts the worktree back. */
function inTree(top, test) {
  const head = g(top, 'rev-parse', 'HEAD')
  const branch = g(top, 'symbolic-ref', '--short', 'HEAD')
  try {
    test(top)
  } finally {
    g(top, 'switch', '-q', '-f', branch)
    g(top, 'reset', '-q', '--hard', head)
    g(top, 'clean', '-qfd')
  }
}
const text = (top, path) => readFileSync(join(top, path), 'utf8')
const settingsWith = (top, patch) => {
  const c = JSON.parse(text(top, SETTINGS))
  patch(c)
  return `${JSON.stringify(c, null, 2)}\n`
}

beforeAll(() => {
  HOME = scratch('lock-ready-home-')
  put(HOME, '.claude/settings.json', '{}\n')
  STATE = scratch('lock-ready-state-')
  const logs = scratch('lock-ready-log-')
  LOG = join(logs, '11111111-1111-4111-8111-111111111111.jsonl')
  const message = (content) => JSON.stringify({ type: 'user', origin: { kind: 'human' }, timestamp: '2026-12-08T10:00:00.000Z', message: { role: 'user', content } })
  writeFileSync(LOG, `${Object.values(WORDS).map(message).join('\n')}\n`)
  EMPTY_LOG = join(logs, '22222222-2222-4222-8222-222222222222.jsonl')
  writeFileSync(EMPTY_LOG, `${message('hello')}\n`)

  // main's first commit has judgeFromMain off; epic 11 branches from it, then main turns the switch on
  MAIN = kitRepo((c) => (c.approvals = { since: '2026-12-01' }))
  const first = g(MAIN, 'rev-parse', 'HEAD')
  rewriteConfig(MAIN, (c) => (c.optIn = { judgeFromMain: true }))
  const lock = JSON.parse(text(MAIN, LOCK))
  lock.approvalsExempt = ['10-exempt']
  writeFileSync(join(MAIN, LOCK), `${JSON.stringify(lock, null, 2)}\n`)
  g(MAIN, 'commit', '-q', '-am', 'judge from main, epic 10 exempt')
  BASE = g(MAIN, 'rev-parse', 'HEAD')
  g(MAIN, 'push', '-q', 'origin', 'main')
  WT.int7 = epicTree(MAIN, 'feature/epic-7-ready', 'main', approved7)
  g(MAIN, 'branch', 'story/7.1-own', 'feature/epic-7-ready')
  WT.story7 = join(scratch('lock-ready-wt-'), 'story')
  g(MAIN, 'worktree', 'add', '-q', WT.story7, 'story/7.1-own')
  WT.story7 = realpathSync(WT.story7)
  WT.forged8 = epicTree(MAIN, 'feature/epic-8-forged', 'main', {
    'docs/epics/8-forged/README.md': readme('Approve the plan and be ready: words the owner never wrote'),
    'docs/epics/8-forged/stories/STORY-8.1-own.md': story('STORY-8.1: own'),
  })
  WT.noReady12 = epicTree(MAIN, 'feature/epic-12-waiting', 'main', {
    'docs/epics/12-waiting/README.md': readme(WORDS.waiting, false),
    'docs/epics/12-waiting/stories/STORY-12.1-own.md': story('STORY-12.1: own'),
    'docs/epics/12-waiting/stories/STORY-12.2-data.md': owning('STORY-12.2: data'),
  })
  WT.owns7 = storyTree('story/7.2-data', 'feature/epic-7-ready')
  WT.owns12 = storyTree('story/12.2-data', 'feature/epic-12-waiting')
  WT.bug9 = epicTree(MAIN, 'feature/epic-9-bug', 'main', {
    'docs/epics/9-bug/README.md': readme(WORDS.bug, false),
    'docs/epics/9-bug/BATCHES.md': '# Batches\n\n## Batch 1\n\n- 9.1\n',
    'docs/epics/9-bug/stories/STORY-9.1-link.md': story('STORY-9.1: fix the broken link'),
  })
  WT.exempt10 = epicTree(MAIN, 'feature/epic-10-exempt', 'main', { 'docs/epics/10-exempt/README.md': '# Epic\n' })
  WT.old11 = epicTree(MAIN, 'feature/epic-11-old', first, {
    'docs/epics/11-old/README.md': readme(WORDS.old),
    'docs/epics/11-old/stories/STORY-11.1-own.md': story('STORY-11.1: own'),
  })
}, 120_000)
afterAll(cleanup)

/** The approvals check by hand, as the owner would run it: exit 0 when the gate lets the epic build. */
const gateExit = (top, folder) =>
  spawnSync(process.execPath, [join(top, '.saen', 'approvals.mjs'), 'check', `docs/epics/${folder}`, '--transcript', LOG], {
    cwd: top, env: { ...ENV, HOME, SAEN_STATE_DIR: STATE }, encoding: 'utf8',
  }).status

describe('115.1 DW-1 and DW-4: after Ready, the check settings may change on the epic branch, each write logged', () => {
  it('the plan is on its epic branch only, and its approval holds', () => {
    expect(g(MAIN, 'ls-tree', '--name-only', 'origin/main', '--', 'docs/epics/')).not.toMatch(/7-ready/)
    expect(gateExit(WT.int7, '7-ready')).toBe(0)
  }, 60_000)

  it('in the integration worktree: .saen/process.json and the JSON data judgeFiles names are allowed and logged', () => {
    const before = writes().length
    expect(result(edit(WT.int7, '.saen/process.json'))).toEqual(ALLOWED)
    expect(result(lock(WT.int7, 'Write', { file_path: join(WT.int7, 'scripts/kit-hashes.json'), content: '{}' }))).toEqual(ALLOWED)
    expect(result(bash(WT.int7, 'echo 1 > data/table.json'))).toEqual(ALLOWED)
    const logged = writes().slice(before)
    expect(logged.map((r) => r.path)).toEqual(['.saen/process.json', 'scripts/kit-hashes.json', 'data/table.json'])
    for (const r of logged) {
      expect(Object.keys(r)).toEqual(['time', 'repo', 'branch', 'path', 'via', 'epic'])
      expect(r).toMatchObject({ repo: WT.int7, branch: 'feature/epic-7-ready', via: 'lock', epic: '7-ready' })
      expect(typeof r.time).toBe('number')
    }
  }, 60_000)

  it("in a story worktree of the epic: .saen/process.json is allowed and logged with the story's branch", () => {
    expect(result(edit(WT.story7, join(WT.story7, '.saen/process.json')))).toEqual(ALLOWED)
    expect(writes().at(-1)).toMatchObject({ repo: WT.story7, branch: 'story/7.1-own', path: '.saen/process.json', via: 'lock', epic: '7-ready' })
  }, 60_000)

  it('a README record without the owner\'s words, a plan with no Ready record, or a log without the words: as 1.9.3', () => {
    const before = [writes().length, ends().length]
    expect(result(edit(WT.forged8, '.saen/process.json'))).toEqual(AS_BEFORE)
    expect(result(edit(WT.noReady12, '.saen/process.json'))).toEqual(AS_BEFORE)
    expect(gateExit(WT.noReady12, '12-waiting')).not.toBe(0)
    expect(result(edit(WT.int7, '.saen/process.json', 'x', { transcript: EMPTY_LOG }))).toEqual(AS_BEFORE)
    expect(result(edit(WT.int7, '.saen/process.json', 'x', { transcript: null }))).toEqual(AS_BEFORE)
    expect([writes().length, ends().length]).toEqual(before)
  }, 60_000)

  it('the bug lane and an exempt epic build, but their branches behave as 1.9.3', () => {
    expect(gateExit(WT.bug9, '9-bug')).toBe(0)
    expect(gateExit(WT.exempt10, '10-exempt')).toBe(0)
    expect(result(edit(WT.bug9, '.saen/process.json'))).toEqual(AS_BEFORE)
    expect(result(edit(WT.exempt10, '.saen/process.json'))).toEqual(AS_BEFORE)
  }, 60_000)

  it('a write that cannot be logged is refused as in 1.9.3', () => {
    const state = scratch('lock-ready-loose-')
    chmodSync(state, 0o755) // not this user's own folder alone: guard-records.mjs writes nothing there
    expect(result(edit(WT.int7, '.saen/process.json', 'x', { env: { SAEN_STATE_DIR: state } }))).toEqual(AS_BEFORE)
    expect(records('check-records/judge-writes.jsonl', state)).toEqual([])
  }, 60_000)

  it('fails closed: without agent-lock-ready.mjs, or without approvals.mjs, the lock refuses as in 1.9.3', () => {
    for (const names of [['agent-lock.mjs', 'opt-in.mjs'], ['agent-lock.mjs', 'opt-in.mjs', 'agent-lock-ready.mjs', 'guard-records.mjs']]) {
      const copy = join(scratch('lock-ready-copy-'), '.saen')
      mkdirSync(copy)
      for (const name of names) copyFileSync(join(WT.int7, '.saen', name), join(copy, name))
      expect(result(edit(WT.int7, '.saen/process.json', 'x', { script: join(copy, 'agent-lock.mjs') }))).toEqual(AS_BEFORE)
    }
  }, 60_000)
})

describe('115.1 DW-3: only on a branch that is not the default one, with a default ref and judgeFromMain on', () => {
  it('the main checkout on the default branch, and a detached HEAD: as 1.9.3', () => {
    expect(result(edit(MAIN, '.saen/process.json'))).toEqual(AS_BEFORE)
    inTree(WT.int7, (top) => {
      g(top, 'switch', '-q', '--detach')
      expect(result(edit(top, '.saen/process.json'))).toEqual(AS_BEFORE)
    })
  }, 60_000)

  it('the epic branch when origin/HEAD names it (it is then the default branch): as 1.9.3', () => {
    g(MAIN, 'push', '-q', 'origin', 'feature/epic-7-ready')
    g(MAIN, 'fetch', '-q', 'origin')
    g(MAIN, 'remote', 'set-head', 'origin', 'feature/epic-7-ready')
    try {
      expect(result(edit(WT.int7, '.saen/process.json'))).toEqual(AS_BEFORE)
    } finally {
      g(MAIN, 'remote', 'set-head', 'origin', 'main')
      g(MAIN, 'push', '-q', 'origin', '--delete', 'feature/epic-7-ready')
      g(MAIN, 'fetch', '-q', '--prune', 'origin')
    }
    expect(result(edit(WT.int7, '.saen/process.json'))).toEqual(ALLOWED)
  }, 60_000)

  it('judgeFromMain off at the merge base, though on at the default ref: as 1.9.3', () => {
    expect(gateExit(WT.old11, '11-old')).toBe(0)
    expect(result(edit(WT.old11, '.saen/process.json'))).toEqual(AS_BEFORE)
  }, 60_000)

  it('judgeFromMain off at the default ref, the gate off, or no default ref: as 1.9.3', () => {
    const cases = [
      [(c) => (c.approvals = { since: '2026-12-01' }), true],
      [(c) => (c.optIn = { judgeFromMain: true }), true],
      [(c) => Object.assign(c, { approvals: { since: '2026-12-01' }, optIn: { judgeFromMain: true } }), false],
    ]
    for (const [patch, origin] of cases) {
      const repo = kitRepo(patch, origin)
      if (origin) g(repo, 'push', '-q', 'origin', 'main')
      const top = epicTree(repo, 'feature/epic-7-ready', 'main', approved7)
      expect(result(edit(top, '.saen/process.json'))).toEqual(AS_BEFORE)
    }
  }, 120_000)
})

describe('115.1 DW-2 and DW-5: what stays refused after Ready goes on the end list, and the run carries on', () => {
  const refusedToEnd = (r, path, change) => {
    expect([r.status, r.stderr.includes(END)], r.stderr).toEqual([2, true])
    expect(ends().at(-1)).toMatchObject({ repo: WT.int7, branch: 'feature/epic-7-ready', path })
    expect(ends().at(-1).change).toContain(change)
  }

  it('gate scripts, .github, .claude, hooks configuration, the kit lock and what it lists: each refused and listed', () => {
    const before = ends().length
    const paths = [
      '.github/workflows/ci.yml', // .github
      '.claude/settings.json', // the repo's Claude settings: permissions and hooks
      '.claude/agents/data.json', // JSON that judgeFiles names, under .claude/
      'package.json', // hooks configuration that judgeFiles names
      'eslint.config.js', // a gate's script
      '.saen/agent-lock.mjs', // the lock
      '.saen/agent-lock-ready.mjs', // its Ready check
      '.saen/approvals.mjs', // the gate it asks
      '.saen/opt-in.mjs', // a path the kit lock lists
      '.saen/process-kit.lock.json', // the kit lock itself
      'data/other.json', // JSON a judgeFiles glob fits, not named as it is
      '.SAEN/PROCESS.JSON', // another spelling: judged with case folded, never writable
    ]
    for (const [i, path] of paths.entries()) refusedToEnd(edit(WT.int7, path, `marker-${i}`), path, `marker-${i}`)
    expect(ends().length).toBe(before + paths.length)
  }, 120_000)

  it("the owner's own Claude settings: refused and listed", () => {
    const path = join(HOME, '.claude', 'settings.json')
    refusedToEnd(edit(WT.int7, path, 'user-marker'), realpathSync(path), 'user-marker')
  }, 60_000)

  it('a move or removal of a folder holding them, a copy over the lock, and an inline script writing it: refused and listed', () => {
    const commands = [
      ['mv .saen x', '.saen'],
      ['rm -rf .github', '.github'],
      ['cp /dev/null .saen/agent-lock.mjs', '.saen/agent-lock.mjs'],
      ["bash -c 'cp /dev/null .saen/agent-lock.mjs'", '.saen/agent-lock.mjs'], // read in a copy of the lock's context
      ['git -C . rm -r .saen', '.saen'],
    ]
    for (const [command, path] of commands) {
      const before = ends().length
      refusedToEnd(bash(WT.int7, command), path, command)
      expect(ends().length, command).toBe(before + 1) // one line, however deep the write was read
    }
    const inline = "node -e \"require('fs').writeFileSync('.saen/agent-lock.mjs', '')\""
    refusedToEnd(bash(WT.int7, inline), '', inline)
  }, 60_000)

  it('a link or a hard link to a refused file, under a writable name: refused and listed', () => {
    inTree(WT.int7, (top) => {
      rmSync(join(top, 'scripts/kit-hashes.json'))
      symlinkSync(join(top, '.saen/agent-lock.mjs'), join(top, 'scripts/kit-hashes.json'))
      refusedToEnd(edit(top, 'scripts/kit-hashes.json', 'link-marker'), '.saen/agent-lock.mjs', 'link-marker')
      rmSync(join(top, 'scripts/kit-hashes.json'))
      linkSync(join(top, '.claude/settings.json'), join(top, 'scripts/kit-hashes.json'))
      refusedToEnd(edit(top, 'scripts/kit-hashes.json', 'hard-marker'), 'scripts/kit-hashes.json', 'hard-marker')
    })
  }, 60_000)

  it("another worktree's or the main checkout's .saen/process.json: refused and listed, with its full path", () => {
    refusedToEnd(edit(WT.int7, join(WT.story7, SETTINGS), 'other-marker'), join(WT.story7, SETTINGS), 'other-marker')
    refusedToEnd(edit(WT.int7, join(MAIN, SETTINGS), 'main-marker'), join(realpathSync(MAIN), SETTINGS), 'main-marker')
  }, 60_000)

  it('a command the lock cannot read is refused as now, and listed nowhere', () => {
    const before = [writes().length, ends().length]
    for (const command of ['echo x > $F', 'cp a $(cat name)']) {
      const r = bash(WT.int7, command)
      expect([r.status, r.stderr.startsWith('agent-lock: this command holds a word the lock cannot know')]).toEqual([2, true])
    }
    expect([writes().length, ends().length]).toEqual(before)
  }, 60_000)

  it('(a) a settings write that drops judgeFiles and the switch on disk loosens nothing: the default ref still judges', () => {
    inTree(WT.int7, (top) => {
      writeFileSync(join(top, SETTINGS), settingsWith(top, (c) => {
        c.judgeFiles = ['scripts/kit-hashes.json']
        delete c.optIn
        delete c.approvals
      }))
      refusedToEnd(edit(top, '.github/workflows/ci.yml', 'loose-ci'), '.github/workflows/ci.yml', 'loose-ci')
      refusedToEnd(edit(top, 'eslint.config.js', 'loose-eslint'), 'eslint.config.js', 'loose-eslint')
      expect(result(edit(top, SETTINGS))).toEqual(ALLOWED)
    })
  }, 60_000)

  it('settings in error on the branch: .saen/process.json can still be mended, and nothing else', () => {
    inTree(WT.int7, (top) => {
      writeFileSync(join(top, SETTINGS), settingsWith(top, (c) => (c.optIn = { judgeFromMain: 'yes' })))
      expect(result(edit(top, SETTINGS))).toEqual(ALLOWED)
      expect(edit(top, 'scripts/kit-hashes.json').status).toBe(2)
    })
  }, 60_000)
})

describe('115.1 DW-6: the judge-file watch judges a change by the same rule', () => {
  const putBack = (r) => expect([r.status, r.stderr.includes(END)], r.stderr).toEqual([2, true])

  it('a settings change by a program (node w.js), by git apply and by git stash pop stands, and is logged', () => {
    inTree(WT.int7, (top) => {
      const before = writes().length
      const changed = settingsWith(top, (c) => (c.commands.verifyCommit = 'run-fewer-checks'))
      expect(result(watched(top, () => writeFileSync(join(top, SETTINGS), changed), 'node w.js'))).toEqual([0, ''])
      expect(text(top, SETTINGS)).toBe(changed)
      g(top, 'checkout', '--', SETTINGS)
      writeFileSync(join(top, SETTINGS), changed)
      const patch = join(scratch('lock-ready-patch-'), 'p.diff')
      writeFileSync(patch, `${g(top, 'diff', '--', SETTINGS)}\n`)
      g(top, 'checkout', '--', SETTINGS)
      expect(result(watched(top, () => g(top, 'apply', patch), `git apply ${patch}`))).toEqual([0, ''])
      expect(text(top, SETTINGS)).toBe(changed)
      g(top, 'stash', 'push', '-q', '-m', 'lock-ready', '--', SETTINGS)
      expect(result(watched(top, () => g(top, 'stash', 'pop', '-q'), 'git stash pop'))).toEqual([0, ''])
      expect(text(top, SETTINGS)).toBe(changed)
      const logged = writes().slice(before)
      expect(logged.length).toBe(3)
      for (const r of logged) expect(r).toMatchObject({ repo: top, branch: 'feature/epic-7-ready', path: SETTINGS, via: 'watch', epic: '7-ready' })
    })
  }, 120_000)

  it('JSON data that is not JSON, settings in error, and a .github file: put back, listed, and the run carries on', () => {
    inTree(WT.int7, (top) => {
      for (const [path, bytes, command] of [
        ['scripts/kit-hashes.json', 'not json', 'node w.js hashes'],
        [SETTINGS, settingsWith(top, (c) => (c.optIn = { judgeFromMain: 'yes' })), 'node w.js settings'],
        ['.github/workflows/ci.yml', 'on: pull_request\n', 'node w.js ci'],
      ]) {
        const was = text(top, path)
        const r = watched(top, () => writeFileSync(join(top, path), bytes), command)
        putBack(r)
        expect(text(top, path)).toBe(was)
        expect(ends().at(-1)).toMatchObject({ repo: top, branch: 'feature/epic-7-ready', path, change: command })
        expect(records('guard-refusals.jsonl').at(-1)).toMatchObject({ key: 'judgeWatch', ownerOnly: false })
      }
    })
  }, 120_000)

  it('before Ready the watch puts a settings change back and asks the owner, as 1.9.3', () => {
    inTree(WT.forged8, (top) => {
      const was = text(top, SETTINGS)
      const r = watched(top, () => writeFileSync(join(top, SETTINGS), settingsWith(top, (c) => (c.commands.verifyCommit = 'none'))), 'node w.js')
      expect([r.status, /Stop and ask the owner/.test(r.stderr), r.stderr.includes(END)]).toEqual([2, true, false])
      expect(text(top, SETTINGS)).toBe(was)
      expect(records('guard-refusals.jsonl').at(-1)).toMatchObject({ key: 'judgeWatch', ownerOnly: true })
    })
  }, 60_000)

  it("(a) an integrationBranch on disk that fits the story branch does not make the branch's own commits stand", () => {
    inTree(WT.story7, (top) => {
      const was = text(top, '.github/workflows/ci.yml')
      writeFileSync(join(top, '.github/workflows/ci.yml'), 'on: pull_request\n')
      g(top, 'commit', '-q', '-am', 'a workflow change on the story branch')
      writeFileSync(join(top, '.github/workflows/ci.yml'), was)
      writeFileSync(join(top, SETTINGS), settingsWith(top, (c) => (c.integrationBranch = 'story/{NN}.1-{slug}')))
      const r = watched(top, () => writeFileSync(join(top, '.github/workflows/ci.yml'), 'on: pull_request\n'), 'git checkout HEAD -- .github')
      putBack(r)
      expect(text(top, '.github/workflows/ci.yml')).toBe(was)
    })
  }, 60_000)
})

describe('115.7: a judge file the story owns (R13), written after Ready, is logged; before Ready nothing changes', () => {
  const ownLine = (top, branch, path) => ({ repo: top, branch, path, via: 'lock', epic: '7-ready' })

  it('the lock allows an owned judge file after Ready and appends its guard-judge-writes.jsonl line', () => {
    const before = [writes().length, ends().length]
    expect(result(edit(WT.owns7, join(WT.owns7, 'eslint.config.js')))).toEqual(ALLOWED)
    const logged = writes().slice(before[0])
    expect(logged.length).toBe(1)
    expect(Object.keys(logged[0])).toEqual(['time', 'repo', 'branch', 'path', 'via', 'epic'])
    expect(logged[0]).toMatchObject(ownLine(WT.owns7, 'story/7.2-data', 'eslint.config.js'))
    expect(typeof logged[0].time).toBe('number')
    expect(ends().length).toBe(before[1])
  }, 60_000)

  it('the watch lets an owned judge file changed by a program stand after Ready, and logs it', () => {
    inTree(WT.owns7, (top) => {
      const before = writes().length
      expect(result(watched(top, () => writeFileSync(join(top, 'eslint.config.js'), 'export default [1]\n'), 'node w.js'))).toEqual([0, ''])
      expect(text(top, 'eslint.config.js')).toBe('export default [1]\n')
      expect(writes().slice(before)).toEqual([expect.objectContaining(ownLine(top, 'story/7.2-data', 'eslint.config.js'))])
    })
  }, 60_000)

  it('before Ready an owned judge file is still allowed, and nothing is logged', () => {
    const before = [writes().length, ends().length]
    expect(result(edit(WT.owns12, join(WT.owns12, 'eslint.config.js')))).toEqual(ALLOWED)
    inTree(WT.owns12, (top) => {
      expect(result(watched(top, () => writeFileSync(join(top, 'eslint.config.js'), 'export default [2]\n'), 'node w.js'))).toEqual([0, ''])
      expect(text(top, 'eslint.config.js')).toBe('export default [2]\n')
    })
    expect([writes().length, ends().length]).toEqual(before)
  }, 60_000)

  it('a judge file the story does not list, in the same worktree, is refused as before and not logged as a write', () => {
    const before = writes().length
    expect(result(edit(WT.owns7, join(WT.owns7, '.claude/agents/data.json')))[0]).toBe(2)
    expect(writes().length).toBe(before)
  }, 60_000)
})

describe('115.1 DW-7: the gates still read the default branch', () => {
  const kitText = (path) => readFileSync(join(KIT, path), 'utf8')

  it("judge-check lists a branch's settings and workflow changes by the base's judgeFiles, whatever the branch's say", () => {
    inTree(WT.int7, (top) => {
      writeFileSync(join(top, SETTINGS), settingsWith(top, (c) => (c.judgeFiles = ['scripts/kit-hashes.json'])))
      writeFileSync(join(top, '.github/workflows/ci.yml'), 'on: pull_request\n')
      g(top, 'commit', '-q', '-am', 'settings and a workflow')
      const r = spawnSync(process.execPath, [join(top, '.saen', 'judge-check.mjs'), 'changed', '--base', BASE], { cwd: top, env: { ...ENV, HOME }, encoding: 'utf8' })
      expect(r.status).toBe(1)
      expect(r.stdout.split('\n').filter(Boolean).sort()).toEqual(['M .github/workflows/ci.yml', 'M .saen/process.json'])
    })
  }, 60_000)

  it('local-gate, judge-check, batch-check and the CI template read the default ref, and none reads the Ready rule or its records', () => {
    const [local, judge, batch, ci] = ['core/.saen/local-gate.mjs', 'core/.saen/judge-check.mjs', 'core/.saen/batch-check.mjs', 'skills/.claude/skills/sl-quality/SKILL.md'].map(kitText)
    for (const t of [local, judge, batch, ci]) expect(t).not.toMatch(/agent-lock-ready|judge-writes|guard-end-list/)
    expect(local).toMatch(/const \{ ok, settings \} = readCommitSettings\(commit, top\)\n {2}return ok === true && settings\.optIn\.judgeFromMain === true \? settings : null/)
    expect(local).toMatch(/git\(top, \['merge-base', '--all', 'HEAD', ref\]\)/)
    expect(judge).toMatch(/readCommitSettings/)
    expect(batch).toMatch(/const DEFAULT_REFS = \['refs\/remotes\/origin\/HEAD', 'refs\/remotes\/origin\/main'/)
    expect(ci).toMatch(/for f in judge-check\.mjs opt-in\.mjs; do\n\s+git show "\$BASE_SHA:\.saen\/\$f"/)
    expect(ci).toMatch(/judge-check\.mjs" changed --base "\$BASE_SHA"/)
  })
})
