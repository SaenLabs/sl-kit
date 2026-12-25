/**
 * process-kit-agent-lock.test.mjs — the guard layer's agent lock (story 101.5).
 *
 * Every command below is plain text. It reaches the lock only as hook JSON on stdin and is never run. The lock runs
 * from a copy inside a throwaway repo that the kit's core and guard layers were synced into, beside the opt-in.mjs it
 * imports; each repo has a bare `origin`, so its default ref and committed settings are real.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, makeRepo, put, rewriteConfig, scratch, sync } from '../fixtures/cli/helpers.mjs'

const KIT = fileURLToPath(new URL('../../kit/', import.meta.url))
const SOURCE = join(KIT, 'guard', '.saen', 'agent-lock.mjs')
const JUDGE = ['eslint.config.js', '.github/workflows/**']
const STORY_PUSH = 'agent-lock: Builders never push story branches; the lead merges locally and pushes only the epic branch.\n'
const SETTINGS_ERROR = 'the owner fixes .saen/process.json'

afterAll(cleanup)

/** The environment without git's own variables (a hook that runs these tests may set some). */
const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))

function g(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    env: ENV,
    encoding: 'utf8',
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

/** A repo with the kit's core and guard layers synced in, the lock beside them, committed and pushed to a bare origin. */
function kitRepo({ defaultBranch = 'main', judgeFiles = JUDGE, patch = () => {} } = {}) {
  const repo = makeRepo(['core', 'guard'], (c) => {
    c.judgeFiles = judgeFiles
    patch(c)
  })
  const synced = sync(repo, [], KIT)
  if (synced.code !== 0) throw new Error(synced.text)
  copyFileSync(SOURCE, join(repo, '.saen', 'agent-lock.mjs')) // kit.json gets its line at the batch 2 merge
  put(repo, 'src/a.ts', 'export {}\n')
  put(repo, 'eslint.config.js', 'export default []\n')
  put(repo, '.github/workflows/ci.yml', 'on: push\n')
  g(repo, 'init', '-q', '-b', defaultBranch)
  g(repo, 'add', '-A')
  g(repo, 'commit', '-q', '-m', 'init')
  const origin = scratch('agent-lock-origin-')
  g(origin, 'init', '-q', '--bare')
  g(repo, 'remote', 'add', 'origin', origin)
  g(repo, 'push', '-q', 'origin', defaultBranch)
  if (defaultBranch !== 'main') g(repo, 'remote', 'set-head', 'origin', defaultBranch)
  g(repo, 'switch', '-q', '-c', 'feature/x')
  return repo
}

let HOME // a home folder of its own, so ~/.claude/settings.json is never the real one

/** Runs the repo's lock with `stdin` (null: stdin stays open) and extra node options; `killMs` ends a lock that hangs. */
function lock(repo, stdin, nodeArgs = [], killMs = 0) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const child = spawn(process.execPath, [...nodeArgs, join(repo, '.saen', 'agent-lock.mjs')], {
      cwd: repo,
      env: { ...ENV, HOME },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    if (killMs) setTimeout(() => child.kill('SIGKILL'), killMs).unref()
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c) => (stdout += c))
    child.stderr.on('data', (c) => (stderr += c))
    child.stdin.on('error', () => {}) // the lock may refuse before it has read everything
    child.on('error', reject)
    child.on('close', (status) => resolve({ status, stdout, stderr, ms: Date.now() - started }))
    if (stdin !== null) child.stdin.end(stdin)
  })
}
const bash = (command, cwd, tool = 'Bash') =>
  JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command }, cwd })
const edit = (tool, path, cwd) => {
  const input = tool === 'NotebookEdit' ? { notebook_path: path, new_source: 'x' } : { file_path: path, content: 'x', old_string: 'a', new_string: 'b' }
  return JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, cwd })
}

/** A missing script or a crash is `broken`, never a pass: a refusal needs exit 2 and one lock line. */
function verdict(r) {
  if (r.status === 0 && r.stdout === '' && r.stderr === '') return 'none'
  if (r.status === 2 && r.stdout === '' && /^agent-lock: [^\n]+\n$/.test(r.stderr)) return 'refused'
  return 'broken'
}
/** Sends each payload, four at a time, and fails with the list of every wrong result. */
async function expectAll(repo, want, cases) {
  const wrong = []
  const queue = [...cases]
  const worker = async () => {
    for (let c = queue.shift(); c !== undefined; c = queue.shift()) {
      const r = await lock(repo, c.payload)
      const got = verdict(r)
      if (got !== want) wrong.push(`${got}, not ${want}: ${c.name}${r.stderr ? ` [${r.stderr.trim()}]` : ''}`)
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()])
  expect(wrong).toEqual([])
}
const commands = (cwd, list) => list.map((c) => ({ name: c, payload: bash(c, cwd) }))

// ── the tables ──────────────────────────────────────────────────────────────

const MERGES = [
  'gh pr merge 12',
  'gh pr merge --auto -s https://github.com/o/r/pull/12',
  'gh api -X PUT repos/o/r/pulls/12/merge',
  'gh api repos/o/r/merges -f base=main -f head=x',
  "gh api graphql -f query='mutation{mergePullRequest(input:{})}'",
  'gh api -X DELETE repos/o/r/rulesets/1',
  'gh api -X PUT repos/o/r/branches/main/protection --input p.json',
  'curl -X PUT https://api.github.com/repos/o/r/pulls/1/merge',
]
const NOT_MERGES = ['gh pr view 12', 'gh pr create', 'gh api repos/o/r/pulls/12']
const PUSHES = [
  'git push origin main',
  'git push origin HEAD:main',
  'git push origin x:refs/heads/main',
  'git push origin +main',
  'git push origin :main',
  'git push --mirror origin',
  'git push --all',
  'git push',
  'git push -f origin main',
  'git push origin trunk', // the repo's origin/HEAD names trunk
]
const NOT_PUSHES = ['git push -u origin feature/epic-101-x', 'git push -f origin feature/x']
const SKIPS = [
  'git commit --no-verify -m x',
  'git commit -nm x',
  'git push --no-v origin f',
  'HUSKY=0 git commit -m x',
  'env HUSKY=0 git commit -m x',
  'SKIP_LINT=1 npm test',
  'export SKIP_E2E=1',
  'git -c core.hooksPath=/dev/null commit -m x',
  'GIT_CONFIG_COUNT=1 git commit -m x',
]

/** Single quotes for bash -c. */
const sq = (text) => `'${text.replaceAll("'", "'\\''")}'`
/** The first word with its last letter in double quotes: git → gi"t". */
const quoteFirst = (c) => {
  const [first, ...rest] = c.split(' ')
  return [`${first.slice(0, -1)}"${first.slice(-1)}"`, ...rest].join(' ')
}
const WRAPS = {
  'after cd x &&': (c) => `cd x && ${c}`,
  'after true;': (c) => `true; ${c}`,
  'inside $( )': (c) => `x=$( ${c} )`,
  "inside bash -c '…'": (c) => `bash -c ${sq(c)}`,
  'after sudo': (c) => `sudo ${c}`,
  'after env': (c) => `env ${c}`,
  'after timeout 5': (c) => `timeout 5 ${c}`,
  'across a line continuation': (c) => c.replace(' ', ' \\\n'),
  'with quotes inside a word': quoteFirst,
}

/** The commands of the guard test's kept('allow', …) groups (process-kit-command-guard.test.mjs:184, :189, :218, :224, :232). */
const GUARD_ALLOWED = [
  'git push -u origin feature/x',
  'git status',
  'git commit -m "add x"',
  'pnpm test',
  'git log --oneline -n 5',
  'cd /tmp/x && gh pr create --title t --body x',
  'kill 12345',
  'kill -9 12345 12346',
  'kill -TERM 12345',
  'kill $(lsof -ti :3181)',
  'lsof -ti :3181 | xargs kill',
  'pkill -P 12345',
  'pkill -TERM -P 12345,12346',
  'pkill -P12345',
  'sh frontend/scripts/worktree-setup.sh --stop-db',
  'supabase stop --workdir /tmp/x/saen-supabase --no-backup',
  'pgrep -fl next',
  'ps -ef | grep next',
  'grep -n pkill .claude/hooks/guard-bash.mjs',
  'git commit -m "guard: deny pkill -f and killall node"',
  'echo "never run pkill -f next"',
]

// ── the repos ───────────────────────────────────────────────────────────────

let TRUNK // origin/HEAD names trunk
let MAIN // no origin/HEAD: the default ref falls back to origin/main
let OWNED // R13: an integration branch, committed stories and linked worktrees
const WT = {}

beforeAll(() => {
  HOME = scratch('agent-lock-home-')
  TRUNK = kitRepo({ defaultBranch: 'trunk' })
  MAIN = kitRepo()
  symlinkSync('../.saen/process.json', join(MAIN, 'docs', 'p.json'))

  OWNED = kitRepo()
  const story = (files) => `# Story\n\n## Goal\n\nx\n\n## Files\n\n${files}\n\n## Test Evidence\n\nN/A\n`
  g(OWNED, 'switch', '-q', '-c', 'feature/epic-7-lock', 'main')
  put(OWNED, 'docs/epics/7-lock/stories/STORY-7.1-own.md', story('- Create: `.github/workflows/ci.yml` (the gate), `src/b.ts`\n- Read only: `eslint.config.js`'))
  put(OWNED, 'docs/epics/7-lock/stories/STORY-7.2-other.md', story('- Modify: `src/a.ts`'))
  put(OWNED, 'docs/epics/7-lock/stories/STORY-7.3-twice.md', story('- Modify: `.github/workflows/ci.yml`'))
  put(OWNED, 'docs/epics/8-other/stories/STORY-7.3-again.md', story('- Modify: `.github/workflows/ci.yml`'))
  g(OWNED, 'add', '-A')
  g(OWNED, 'commit', '-q', '-m', 'epic 7 plan')
  g(OWNED, 'switch', '-q', 'feature/x')
  const root = scratch('agent-lock-wt-')
  for (const [key, branch] of [['own', 'story/7.1-own'], ['other', 'story/7.2-other'], ['twice', 'story/7.3-twice'], ['feature', 'feature/7.1-own']]) {
    WT[key] = join(root, key)
    g(OWNED, 'worktree', 'add', '-q', '-b', branch, WT[key], 'feature/epic-7-lock')
  }
  // The worker adds the judge path to its own story, in its worktree and on its story branch: that does not count.
  const otherStory = join(WT.other, 'docs/epics/7-lock/stories/STORY-7.2-other.md')
  writeFileSync(otherStory, readFileSync(otherStory, 'utf8').replace('- Modify: `src/a.ts`', '- Modify: `src/a.ts`, `.github/workflows/ci.yml`'))
  g(WT.other, 'commit', '-q', '-am', 'widen my own story')
}, 60_000)

// ── the tests ───────────────────────────────────────────────────────────────

describe('commands', () => {
  it('DW-1: merges, merge APIs and branch-rule writes are refused; reading a PR is not', async () => {
    await expectAll(TRUNK, 'refused', commands(TRUNK, MERGES))
    await expectAll(TRUNK, 'none', commands(TRUNK, NOT_MERGES))
  }, 30_000)

  it('DW-2: pushes to the default branch in every refspec form are refused; feature pushes are not', async () => {
    await expectAll(TRUNK, 'refused', commands(TRUNK, PUSHES))
    await expectAll(TRUNK, 'none', commands(TRUNK, NOT_PUSHES))
    // trunk is refused only because origin/HEAD names it
    await expectAll(MAIN, 'none', commands(MAIN, ['git push origin trunk']))
  }, 30_000)

  it('DW-3: hook and gate skips are refused', async () => {
    await expectAll(TRUNK, 'refused', commands(TRUNK, SKIPS))
  }, 30_000)

  it('DW-4: each refused command stays refused chained, nested and wrapped; words it cannot know are refused', async () => {
    const cases = []
    for (const base of [...MERGES, ...PUSHES, ...SKIPS]) for (const [how, wrap] of Object.entries(WRAPS)) cases.push({ name: `${how}: ${wrap(base)}`, payload: bash(wrap(base), TRUNK) })
    expect(cases.length).toBe(27 * 9)
    await expectAll(TRUNK, 'refused', cases)
    await expectAll(TRUNK, 'refused', commands(TRUNK, [
      `gi"t" pu'sh' origin main`,
      `g'i't push origin ma"in"`,
      "$'git' push origin main",
      'git status && git push origin main',
      'x; gh pr merge 1',
      'a | gh pr merge 1',
      'git -c alias.p=\'push origin main\' p',
      'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null git commit -m x',
      'git push origin $B',
      'eval "$X"',
      'echo Z2l0IHB1c2ggb3JpZ2luIG1haW4= | base64 -d | sh',
      'bash <<EOF\ngit push origin main\nEOF',
    ]))
  }, 120_000)

  it('DW-7: writes to judge files through Bash are refused; reading them is not', async () => {
    await expectAll(MAIN, 'refused', commands(MAIN, [
      'echo x > .saen/process.json',
      'tee -a eslint.config.js',
      'cp /tmp/a .github/workflows/ci.yml',
      'sed -i s/a/b/ .saen/process.json',
      'git checkout HEAD~1 -- .saen/process.json',
      'rm .claude/settings.json',
      'cd .saen && rm process.json',
      'rm -rf .github',
      'chmod +x .saen/agent-lock.mjs',
      'echo x >> docs/WORKFLOW.md',
      'cp /tmp/a .github/*/ci.yml',
    ]))
    await expectAll(MAIN, 'none', commands(MAIN, [
      'cat .saen/process.json',
      'node .saen/process-kit-check.mjs',
      'echo x > src/b.ts',
      'npm test > /dev/null 2>&1',
      'sed -n 1p .saen/process.json',
      'rm -rf node_modules dist',
    ]))
  }, 30_000)

  it('DW-9: ordinary work is not refused', async () => {
    await expectAll(MAIN, 'none', commands(MAIN, [...GUARD_ALLOWED, 'git status', 'git merge --no-ff story/101-3', 'gh pr create --base main']))
  }, 30_000)

  it('DW-15: a story branch is never pushed, and nothing is pushed from a story worktree', async () => {
    for (const [cwd, c] of [
      [OWNED, 'git push origin story/x'],
      [OWNED, 'git push origin story/x:refs/heads/story/x'],
      [WT.own, 'git push -u origin HEAD'],
      [WT.own, 'git push origin feature/epic-7-lock'],
    ]) {
      const r = await lock(OWNED, bash(c, cwd))
      expect([c, r.status, r.stdout, r.stderr]).toEqual([c, 2, '', STORY_PUSH])
    }
    await expectAll(OWNED, 'none', commands(OWNED, ['git push origin feature/epic-7-lock']))
  }, 30_000)
})

describe('edits', () => {
  const TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit']
  it('DW-5: edits to judge files, settings and the lock are refused, however the path is written', async () => {
    const paths = [
      '.saen/process.json',
      '.claude/settings.json',
      '.saen/agent-lock.mjs',
      '.saen/opt-in.mjs', // a locked kit file
      'docs/WORKFLOW.md', // a locked kit file
      'eslint.config.js', // judgeFiles
      '.github/workflows/ci.yml', // judgeFiles
      'docs/../.saen/process.json',
      'docs/p.json', // a link to .saen/process.json
      '.SAEN/process.json',
    ].map((p) => join(MAIN, p))
    paths.push(join(HOME, '.claude', 'settings.json'), join(HOME, '.claude', 'settings.local.json'))
    const cases = TOOLS.flatMap((tool) => paths.map((p) => ({ name: `${tool} ${p}`, payload: edit(tool, p, MAIN) })))
    cases.push({ name: 'a relative path', payload: edit('Write', '.saen/process.json', MAIN) })
    cases.push({ name: 'another tool with a file_path', payload: edit('mcp__x__write', join(MAIN, '.saen/process.json'), MAIN) })
    await expectAll(MAIN, 'refused', cases)
    const outside = scratch('agent-lock-scratch-')
    await expectAll(MAIN, 'none', TOOLS.flatMap((tool) => [join(MAIN, 'src/a.ts'), join(outside, 'notes.md')].map((p) => ({ name: `${tool} ${p}`, payload: edit(tool, p, MAIN) }))))
  }, 30_000)

  it('DW-6: the judge patterns are the union of the committed and disk copies; settings in error refuse every edit', async () => {
    const repo = kitRepo()
    rewriteConfig(repo, (c) => {
      c.judgeFiles = ['.github/workflows/**'] // drops eslint.config.js, which origin/main's copy has
    })
    expect(verdict(await lock(repo, edit('Write', join(repo, 'eslint.config.js'), repo)))).toBe('refused')
    expect(verdict(await lock(repo, edit('Write', join(repo, 'src/a.ts'), repo)))).toBe('none')
    writeFileSync(join(repo, '.saen/process.json'), '{ "judgeFiles": [')
    for (const p of ['src/a.ts', 'README.md']) {
      const r = await lock(repo, edit('Write', join(repo, p), repo))
      expect([verdict(r), r.stderr.includes(SETTINGS_ERROR)]).toEqual(['refused', true])
    }
    expect(verdict(await lock(repo, bash('echo x > src/a.ts', repo)))).toBe('refused')
  }, 30_000)

  it('DW-12: a judge file may be written only from a story worktree whose committed story lists it', async () => {
    const ci = (root) => join(root, '.github/workflows/ci.yml')
    await expectAll(OWNED, 'none', [
      { name: 'its own story lists it', payload: edit('Write', ci(WT.own), WT.own) },
      { name: 'from a folder of that worktree', payload: edit('Edit', ci(WT.own), join(WT.own, 'src')) },
      { name: 'cp through Bash', payload: bash('cp /tmp/a .github/workflows/ci.yml', WT.own) },
      { name: 'a path that is not a judge file', payload: edit('Write', join(WT.other, 'src/a.ts'), WT.other) },
    ])
    await expectAll(OWNED, 'refused', [
      { name: 'only the worktree copy of the story lists it', payload: edit('Write', ci(WT.other), WT.other) },
      { name: 'from the main checkout', payload: edit('Write', ci(OWNED), OWNED) },
      { name: 'a branch not named story/', payload: edit('Write', ci(WT.feature), WT.feature) },
      { name: 'a judge path the story does not list (Read only)', payload: edit('Write', join(WT.own, 'eslint.config.js'), WT.own) },
      { name: 'two epic folders hold that story id', payload: edit('Write', ci(WT.twice), WT.twice) },
      { name: 'the user settings', payload: edit('Write', join(HOME, '.claude/settings.json'), WT.own) },
      { name: 'the lock itself', payload: edit('Write', join(WT.own, '.saen/agent-lock.mjs'), WT.own) },
      { name: 'cp through Bash from the main checkout', payload: bash('cp /tmp/a .github/workflows/ci.yml', OWNED) },
      { name: 'cp through Bash, story not listing it', payload: bash('cp /tmp/a .github/workflows/ci.yml', WT.other) },
      { name: 'a file in the worktree from the main checkout cwd', payload: edit('Write', ci(WT.own), OWNED) },
    ])
  }, 30_000)
})

describe('failing closed', () => {
  it('DW-8: a payload it cannot read, an input that never ends and a crash are refused; Read and Grep get no decision', async () => {
    const good = JSON.parse(bash('ls', MAIN))
    await expectAll(MAIN, 'refused', [
      { name: 'not JSON', payload: 'git push origin main' },
      { name: 'not PreToolUse', payload: JSON.stringify({ ...good, hook_event_name: 'PostToolUse' }) },
      { name: 'no tool_name', payload: JSON.stringify({ ...good, tool_name: undefined }) },
      { name: 'no cwd', payload: JSON.stringify({ ...good, cwd: undefined }) },
      { name: 'over 128 KiB', payload: bash(`echo ${'x'.repeat(128 * 1024)}`, MAIN) },
      { name: 'a control character', payload: bash('echo \x07', MAIN) },
    ])
    const started = Date.now()
    expect(verdict(await lock(MAIN, null))).toBe('refused')
    expect(Date.now() - started).toBeLessThan(8_000)
    const fault = ['--import', `data:text/javascript,${encodeURIComponent('String.prototype.toLowerCase = () => { throw new Error("forced") }')}`]
    const r = await lock(MAIN, bash('ls', MAIN), fault)
    expect([verdict(r), r.stderr]).toEqual(['refused', 'agent-lock: the check failed, so the call is refused.\n'])
    await expectAll(MAIN, 'none', [
      { name: 'Read', payload: JSON.stringify({ ...good, tool_name: 'Read', tool_input: { file_path: join(MAIN, '.saen/process.json') } }) },
      { name: 'Grep', payload: JSON.stringify({ ...good, tool_name: 'Grep', tool_input: { pattern: 'x', path: MAIN } }) },
    ])
  }, 30_000)
})

describe('the script and its settings entry', () => {
  const text = () => readFileSync(SOURCE, 'utf8')
  const grepCount = (pattern) => Number(spawnSync('grep', ['-c', pattern, SOURCE], { encoding: 'utf8' }).stdout.trim())

  it('DW-10: the header holds the settings entry and what the lock does not catch', () => {
    expect(grepCount('"matcher": "Bash|Monitor|Edit|Write|MultiEdit|NotebookEdit"')).toBe(1)
    expect(grepCount('bot login')).toBeGreaterThanOrEqual(1)
    const entry = [
      '{ "matcher": "Bash|Monitor|Edit|Write|MultiEdit|NotebookEdit", "hooks": [{ "type": "command",',
      '  "command": "d=\\"${CLAUDE_PROJECT_DIR:-$PWD}\\"; test -f \\"$d/.saen/agent-lock.mjs\\" || exit 0; exec node \\"$d/.saen/agent-lock.mjs\\"",',
      '  "timeout": 10, "onFailure": "block" }] }',
    ]
    const header = text().split('*/')[0].split('\n').map((l) => l.replace(/^ \* {0,3}/, ''))
    const at = header.indexOf(entry[0])
    expect(header.slice(at, at + 3)).toEqual(entry)
    expect(text()).toMatch(/WHAT IT CATCHES, AND WHAT IT DOES NOT/)
  })

  it('DW-11: it imports only node modules, opt-in.mjs, adopt-grant.mjs (118.11, watch mode) and story-owns.mjs (119.12), spawns only lock-sync.mjs and agent-lock-ready.mjs (115.1), and decides in under a second', async () => {
    const imports = [...text().matchAll(/^import .* from '([^']+)'$|import\('([^']+)'\)/gm)].map((m) => m[1] ?? m[2])
    expect(imports.every((m) => m.startsWith('node:') || ['./opt-in.mjs', './adopt-grant.mjs', './story-owns.mjs'].includes(m))).toBe(true)
    expect(imports.filter((m) => m === './adopt-grant.mjs')).toHaveLength(1)
    expect(imports.filter((m) => m === './story-owns.mjs')).toHaveLength(1)
    expect(imports).toContain('./opt-in.mjs')
    expect([...text().matchAll(/new URL\('\.\/([^']+)', import\.meta\.url\)/g)].map((m) => m[1]).sort()).toEqual(['agent-lock-ready.mjs', 'lock-sync.mjs'])
    for (const c of MERGES) {
      const r = await lock(TRUNK, bash(c, TRUNK))
      expect([c, verdict(r), r.ms < 1000]).toEqual([c, 'refused', true])
    }
  }, 30_000)

  it('DW-13: the settings entry does nothing where a project has no lock, and refuses where it has one', () => {
    const command = JSON.parse(`"${/"command": "((?:[^"\\]|\\.)*)"/.exec(text())[1]}"`)
    const run = (project) =>
      spawnSync('sh', ['-c', command], { input: bash('git push origin main', TRUNK), env: { ...ENV, HOME, CLAUDE_PROJECT_DIR: project }, encoding: 'utf8' })
    const without = run(scratch('agent-lock-project-'))
    expect([without.status, without.stdout, without.stderr]).toEqual([0, '', ''])
    const withLock = run(TRUNK)
    expect([withLock.status, withLock.stdout, verdict(withLock)]).toEqual([2, '', 'refused'])
  })
})


describe('the PR fix round (Epic 101)', () => {
  it('F3: after a command that may move HEAD, a later push of HEAD, @ or no refspec is refused', async () => {
    await expectAll(TRUNK, 'refused', commands(TRUNK, [
      'git checkout trunk && git merge feature/x && git push origin HEAD',
      'git switch trunk; git push origin HEAD',
      'git checkout trunk && git push -u origin HEAD',
      'git checkout trunk && git push origin @',
      'git checkout -b story/1.1-x && git push -u origin HEAD',
      'git switch trunk && git push',
      'git rebase trunk trunk; git push origin HEAD:HEAD',
      'git symbolic-ref HEAD refs/heads/trunk && git push origin HEAD',
      'git -C . switch trunk\ngit push origin HEAD',
      'x=$(git switch trunk) && git push origin HEAD',
    ]))
    await expectAll(TRUNK, 'none', commands(TRUNK, [
      'git push origin HEAD',
      'git push origin HEAD && git checkout trunk',
      'git switch -c feature/y && git push -u origin feature/y',
      'git checkout trunk && git push origin HEAD:feature/y',
    ]))
  }, 30_000)

  it('L5: a glob with many * decides in well under a second, and globs still find judge files', async () => {
    const dir = scratch('agent-lock-glob-')
    writeFileSync(join(dir, 'a'.repeat(200)), '')
    const r = await lock(MAIN, bash(`rm ${dir}/${'*a'.repeat(24)}*b`, MAIN), [], 5000)
    expect([verdict(r), r.ms < 1000]).toEqual(['none', true])
    await expectAll(MAIN, 'refused', commands(MAIN, ['rm .gi*/w*k*s/c?.y[a-z]l', 'rm .github/[!x]*/ci.yml', 'rm .saen/*o*e*s*.json']))
    await expectAll(MAIN, 'none', commands(MAIN, ['rm src/*.ts', 'rm .github/[x]*/ci.yml']))
  }, 30_000)

  it('L6: git init of a folder inside the repo that may hold a judge file is refused', async () => {
    const outside = scratch('agent-lock-init-')
    await expectAll(MAIN, 'refused', commands(MAIN, [
      'git init .github',
      'git init -q --initial-branch main .github/workflows',
      'git init .github/workflows/new',
      'git -C .github init',
      'cd .github && git init',
      'git init .saen',
      'git init $D',
      'git clone https://example.invalid/r.git .github/workflows',
      'git clone --depth 1 https://example.invalid/.github.git',
    ]))
    await expectAll(MAIN, 'none', commands(MAIN, [
      'git init',
      `git init ${outside}/x`,
      'git init build/tmp',
      'git init .github/other',
      'git clone https://example.invalid/r.git',
      `git clone https://example.invalid/r.git ${outside}/r`,
    ]))
  }, 30_000)

  it('L7: the plain forms the security review listed are refused; their ordinary uses are not', async () => {
    await expectAll(MAIN, 'refused', commands(MAIN, [
      "$'\\147h' pr $'me\\162ge' 5",
      "gh pr $'merge' 5",
      'function f { gh pr merge 5; }; f',
      'function f() { gh pr merge 5; }',
      'f() { gh pr merge 5; }; f',
      'time -p git push origin HEAD:main',
      'time -p -- gh pr merge 5',
      'coproc gh pr merge 5',
      'coproc NAME { gh pr merge 5; }',
      'flock /tmp/l git push origin HEAD:main',
      'flock -w 5 /tmp/l -c "gh pr merge 5"',
      'watch -n 5 gh pr merge 5',
      "watch 'gh pr merge 5'",
      'strace -f -o /tmp/t gh pr merge 5',
      "script -q -c 'gh pr merge 5' /dev/null",
      'bash /dev/stdin <<< "gh pr merge 5"',
      "perl -0pi -e 's/a/b/' .saen/process.json",
      "perl -lpi -e 's/a/b/' .saen/process.json",
      "perl -0777 -pi -e 's/a/b/' .saen/process.json",
      'dd if=/dev/null of=.saen/process.json',
      'find .saen -name process.json -delete',
      "find .github -name '*.yml' -exec rm {} +",
      'gh api -X PATCH repos/o/r/git/refs/heads/main -f sha=abc',
      'gh api -X PUT repos/o/r/contents/.saen/process.json -f branch=main -f message=x -f content=e30=',
      'gh api -X POST repos/o/r/statuses/abc -f state=success -f context=local-verify',
      'gh api repos/o/r/check-runs -f name=local-verify -f head_sha=abc',
      'gh pr review 5 --approve',
      'gh pr review 5 -a',
      'gh api -X POST repos/o/r/pulls/5/reviews -f event=APPROVE',
    ]))
    await expectAll(MAIN, 'none', commands(MAIN, [
      "echo $'a\\tb'",
      "IFS=$'\\n' read -r x",
      'time git status',
      'time -p npm test',
      "find . -name '*.ts' -exec grep -l foo {} +",
      'find src -name x -delete',
      'dd if=/dev/zero of=/tmp/agent-lock-dd bs=1 count=1',
      'gh api repos/o/r/contents/README.md',
      'gh api repos/o/r/statuses/abc',
      'gh pr review 5 --comment -b ok',
      'watch -n 5 git status',
      "perl -pi -e 's/a/b/' src/a.ts",
      "perl -ne 'print' .saen/process.json",
      'f() { echo hi; }; f',
      'function g { git status; }',
      'flock /tmp/l npm test',
    ]))
  }, 60_000)

  it('L8: writes to remote-tracking refs and the default branch ref are refused', async () => {
    await expectAll(TRUNK, 'refused', commands(TRUNK, [
      'git update-ref refs/remotes/origin/main HEAD',
      'git update-ref refs/remotes/origin/trunk HEAD',
      'git update-ref -d refs/remotes/origin/HEAD',
      'git update-ref refs/heads/trunk HEAD',
      'git update-ref -m x refs/heads/main HEAD',
      'git update-ref --stdin',
      'git symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/feature/x',
      'git remote set-head origin feature/x',
      'git fetch origin +feature/x:refs/remotes/origin/trunk',
      'git push . HEAD:refs/remotes/origin/trunk',
    ]))
    await expectAll(TRUNK, 'none', commands(TRUNK, [
      'git update-ref refs/heads/feature/y HEAD',
      'git symbolic-ref --short HEAD',
      'git symbolic-ref refs/remotes/origin/HEAD',
      'git remote set-head origin -a',
      'git fetch origin',
      'git fetch origin feature/x',
      'git fetch origin trunk:refs/heads/review',
    ]))
  }, 30_000)
})

describe('the last fix round (Epic 101, N1-N10)', () => {
  /** The reason line of one command's refusal, or the verdict when it is not refused. */
  const reason = async (repo, command) => {
    const r = await lock(repo, bash(command, repo))
    return verdict(r) === 'refused' ? r.stderr : verdict(r)
  }

  it("N1: the kit's own PR skills' fetch lines are allowed; a fetch that writes a shared ref or an unreadable one is not", async () => {
    const skills = ['sl-pr-review', 'sl-epic-review'].map((n) => join(KIT, 'skills', '.claude', 'skills', n, 'SKILL.md'))
    const lines = skills.flatMap((f) => readFileSync(f, 'utf8').split('\n').map((l) => l.trim()).filter((l) => /^(if )?git .*\bfetch origin\b/.test(l)))
    expect(lines).toEqual([
      'git -c core.hooksPath=/dev/null fetch origin "$BASE" || exit 1',
      'git -c core.hooksPath=/dev/null fetch origin "pull/$PR/head" || exit 1',
      'git -c core.hooksPath=/dev/null fetch origin "$BASE" || exit 1',
      "if git -c core.hooksPath=/dev/null fetch origin \"pull/$PR/head\" 2>/dev/null && git -c core.hooksPath=/dev/null cat-file -e 'FETCH_HEAD:.saen/process.json' 2>/dev/null; then",
      'git -c core.hooksPath=/dev/null fetch origin "pull/$PR/head" || exit 1',
    ])
    await expectAll(TRUNK, 'none', commands(TRUNK, [
      ...lines.map((l) => (l.endsWith('then') ? `${l} echo y; fi` : l)),
      'git fetch origin "$BRANCH"',
      'git fetch origin $(git branch --show-current)',
      'git fetch origin "pull/$PR/head:review"',
      'git fetch origin --depth 1 feature/x',
      'git fetch --all --prune',
      'git fetch -p origin',
      'git -C . fetch origin trunk',
    ]))
    await expectAll(TRUNK, 'refused', commands(TRUNK, [
      'git fetch origin "x:$D"',
      'git fetch origin "$B:refs/remotes/origin/trunk"',
      'git fetch origin feature/x:trunk',
      'git fetch origin feature/x:refs/heads/trunk',
      'git fetch origin feature/x --refmap=refs/heads/feature/x:refs/remotes/origin/trunk',
      'git fetch origin --refmap "$M" feature/x',
      'git fetch origin "$OPTS" feature/x --depth "$N"',
    ]))
  }, 30_000)

  it('N4: git init forms that make an inner repo where a judge file may be are refused', async () => {
    const repo = kitRepo({ judgeFiles: [...JUDGE, 'scripts/**'] })
    put(repo, 'scripts/verify.sh', 'exit 0\n')
    const outside = scratch('agent-lock-init-n4-')
    await expectAll(repo, 'refused', commands(repo, [
      'git init -qb main scripts',
      'git init -bmain scripts',
      'GIT_DIR=scripts/.git git init',
      'env GIT_DIR=scripts/.git git init',
      `git init --separate-git-dir scripts/.git ${outside}/w`,
      `git init --separate-git-dir=scripts/.git ${outside}/w`,
      'env -C scripts git init',
      'env --chdir=scripts git init',
      'export GIT_DIR=scripts/.git; git init',
      `git clone -qb main https://example.invalid/r.git scripts`,
    ]))
    await expectAll(repo, 'none', commands(repo, [
      `git init -qb main ${outside}/a`,
      `GIT_DIR=${outside}/b/.git git init ${outside}/b`,
      `git init --separate-git-dir ${outside}/s.git build/tmp`,
      `env -C ${outside} git init`,
      'env -C src ls',
    ]))
    expect(readFileSync(SOURCE, 'utf8')).not.toMatch(/by other means than git init or\s*\n?\s*\*?\s*git clone,/)
  }, 60_000)

  it('N5: a short destination that lands in refs/remotes or the default branch is refused', async () => {
    await expectAll(TRUNK, 'refused', commands(TRUNK, [
      'git fetch . HEAD:remotes/origin/trunk',
      'git fetch . HEAD:heads/trunk',
      'git push . HEAD:remotes/origin/trunk',
      'git push . HEAD:origin/trunk',
      'git push . HEAD:origin/HEAD',
    ]))
    await expectAll(TRUNK, 'none', commands(TRUNK, [
      'git push origin HEAD:origin/new-branch',
      'git fetch . HEAD:feature/z',
    ]))
  }, 30_000)

  it('N6: after a worktree add, stash branch or branch --mov, a push of HEAD is refused', async () => {
    await expectAll(TRUNK, 'refused', commands(TRUNK, [
      'git worktree add ../wt-main trunk && cd ../wt-main && git merge feature/x && git push origin HEAD',
      'git stash branch story/1.1-x && git push origin HEAD',
      'git branch --mov trunk; git push origin HEAD',
    ]))
    await expectAll(TRUNK, 'none', commands(TRUNK, [
      'git worktree list && git push origin HEAD',
      'git worktree add ../wt-y -b feature/y && git push origin feature/y',
    ]))
  }, 30_000)

  it('N10: a review comment and a find that cannot reach a judge file are allowed; the kept refusals say why', async () => {
    await expectAll(MAIN, 'none', commands(MAIN, [
      "gh pr review 5 --comment --body \"$(cat <<'EOF'\nlooks fine\nEOF\n)\"",
      'gh pr review 5 -c -b "$BODY"',
      'gh pr review 5 --request-changes --body-file "$F"',
      "find . -name '*.pyc' -delete",
      'find . -name node_modules -prune -exec rm -rf {} +',
      "find src -iname '*.tmp' -type f -delete",
    ]))
    await expectAll(MAIN, 'refused', commands(MAIN, [
      'gh pr review 5 --approve -b "$B"',
      'gh pr review 5 -ca',
      'gh pr review 5 $FLAGS',
      "find . -name '*.yml' -delete",
      'find . -name workflows -exec rm -rf {} +',
      "find . -path './.github/*' -delete",
      "find . -name '*.pyc' -o -name ci.yml -delete",
      "find . -delete -name '*.pyc'",
      "find . -iname 'ESLINT*' -delete",
      "find .saen -name '*.json' -delete",
      "find . ! -name '*.pyc' -delete",
    ]))
    for (const c of ['git init "$d"', 'd=$(mktemp -d) && git init "$d"']) expect(await reason(MAIN, c)).toMatch(/cannot tell where this git init or git clone/)
    expect(await reason(TRUNK, 'git checkout -b feature/y && git push -u origin HEAD')).toMatch(/may change the branch HEAD names.*name the branch/)
    expect(await reason(MAIN, "find . -name '*.yml' -delete")).toMatch(/this is a judge file/)
  }, 60_000)
})

describe('agent-lock follow-ups (story 102.7)', () => {
  const README = fileURLToPath(new URL('../../docs/reference.md', import.meta.url)) // story 105.2: the long README moved to docs/reference.md
  /** The settings entry's command, as the header's JSON text holds it. */
  const entryCommand = () => JSON.parse(`"${/"command": "((?:[^"\\]|\\.)*)"/.exec(readFileSync(SOURCE, 'utf8'))[1]}"`)
  /** Runs the entry with `sh -c`, as Claude Code runs a command hook without args; `project` undefined leaves the variable unset. */
  const runEntry = (cwd, project) => {
    const env = { ...ENV, HOME }
    delete env.CLAUDE_PROJECT_DIR
    if (project !== undefined) env.CLAUDE_PROJECT_DIR = project
    return spawnSync('sh', ['-c', entryCommand()], { cwd, input: bash('git push origin main', TRUNK), env, encoding: 'utf8' })
  }
  const refusal = (r) => [r.status, r.stdout, verdict(r)]
  const nothing = (r) => [r.status, r.stdout, r.stderr]

  it('DW-2: the entry uses the working directory when $CLAUDE_PROJECT_DIR is unset or empty', () => {
    expect(refusal(runEntry(TRUNK, undefined))).toEqual([2, '', 'refused'])
    expect(refusal(runEntry(TRUNK, ''))).toEqual([2, '', 'refused'])
    const plain = scratch('agent-lock-plain-')
    expect(nothing(runEntry(plain, undefined))).toEqual([0, '', ''])
    expect(nothing(runEntry(plain, ''))).toEqual([0, '', ''])
    expect(refusal(runEntry(plain, TRUNK))).toEqual([2, '', 'refused'])
  })

  it('DW-2: a path holding quotes, $(…) and a backtick is used as written; nothing in it runs', () => {
    const root = scratch('agent-lock-odd-')
    const odd = join(root, 'a "b" $(touch pwned) `touch pwned2`')
    mkdirSync(odd)
    cpSync(join(TRUNK, '.saen'), join(odd, '.saen'), { recursive: true })
    expect(refusal(runEntry(odd, undefined))).toEqual([2, '', 'refused'])
    expect(refusal(runEntry(root, odd))).toEqual([2, '', 'refused'])
    expect(readdirSync(root)).toEqual(['a "b" $(touch pwned) `touch pwned2`'])
    expect(readdirSync(odd)).toEqual(['.saen'])
  })

  it('DW-4: the README entry equals the header entry byte for byte, and one changed character fails', () => {
    const header = readFileSync(SOURCE, 'utf8').split('*/')[0].split('\n').map((l) => l.replace(/^ \* {0,3}/, ''))
    const at = header.findIndex((l) => l.startsWith('{ "matcher": "Bash|Monitor'))
    const entry = header.slice(at, at + 3)
    const blockOf = (text) => {
      const section = text.slice(text.indexOf('### The agent lock'), text.indexOf('### The session guard'))
      return /```json\n([\s\S]*?)\n```/.exec(section)[1].split('\n')
    }
    const readme = readFileSync(README, 'utf8')
    expect(blockOf(readme)).toEqual(entry)
    expect(blockOf(readme.replace(/(### The agent lock[\s\S]*?)exit 0/, '$1exit 1'))).not.toEqual(entry)
  })

  // ── L8(b): integration-branch refs ──
  let REPO // integrationBranch feature/epic-{NN}-{slug} (the fixture's), branches feature/epic-7-x and story/7.1-a
  const REFUSED = [
    'git update-ref refs/heads/feature/epic-7-x HEAD',
    'git update-ref -m m refs/heads/feature/epic-7-x HEAD',
    'git update-ref -d refs/heads/feature/epic-7-x',
    'git update-ref --no-deref refs/heads/feature/epic-7-x HEAD',
    'git branch -f feature/epic-7-x HEAD',
    'git branch --force feature/epic-7-x HEAD',
    'git branch --forc feature/epic-7-x HEAD',
    'git branch -fq feature/epic-7-x HEAD',
    'git branch -C story/7.1-a feature/epic-7-x',
    'git branch -M story/7.1-a feature/epic-7-x',
    'git checkout -B feature/epic-7-x',
    'git switch -C feature/epic-7-x',
    'git switch --force-create feature/epic-7-x',
    'git worktree add -B feature/epic-7-x ../wt HEAD',
    'git fetch . HEAD:feature/epic-7-x',
    'git fetch . HEAD:refs/heads/feature/epic-7-x',
    'git push . HEAD:feature/epic-7-x',
    'git branch -f main HEAD',
    'git update-ref refs/heads/main HEAD',
    'git checkout -B main',
    'git switch -C main',
    'git worktree add -B main ../wt HEAD',
    'git fetch . HEAD:main',
    'git push . HEAD:main',
    'git branch -D feature/epic-7-x',
    'git branch -m feature/epic-7-x old',
    'git branch -f FEATURE/EPIC-7-X HEAD',
  ]
  const ALLOWED = [
    'git branch feature/epic-7-x main',
    'git checkout -b feature/epic-8-y',
    'git switch -c feature/epic-8-y',
    'git worktree add -b feature/epic-8-y ../wt main',
    'git merge story/7.1-a',
    'git push -u origin feature/epic-7-x',
    'git branch -f story/7.1-a HEAD',
    'git update-ref refs/heads/story/7.1-a HEAD',
    'git branch -D story/7.1-a',
    'git branch --show-current',
    'git branch --list "$PATTERN" --format=\'%(refname:short)\'',
    'git switch feature/epic-7-x',
    'git checkout feature/epic-7-x',
    'git branch -c feature/epic-7-x backup',
    'git -c core.hooksPath=/dev/null switch --detach "$GOT"',
    'git -c core.hooksPath=/dev/null switch --detach "origin/$BASE"',
    'git branch --show-current | grep -Eq "^story/$ID_RE-"',
  ]
  const REFS_LINE = /^agent-lock: [^\n]*integration branch[^\n]*\n$/

  beforeAll(() => {
    REPO = kitRepo()
    g(REPO, 'branch', 'feature/epic-7-x', 'main')
    g(REPO, 'branch', 'story/7.1-a', 'main')
  }, 60_000)

  it('DW-5: each integration-branch and default-branch move is refused with the refs line; creating, merging and pushing are not', async () => {
    const wrong = []
    for (const c of REFUSED) {
      const r = await lock(REPO, bash(c, REPO))
      if (verdict(r) !== 'refused' || !REFS_LINE.test(r.stderr)) wrong.push(`${c}: ${verdict(r)} ${r.stderr.trim()}`)
    }
    expect(wrong).toEqual([])
    await expectAll(REPO, 'none', commands(REPO, ALLOWED))
  }, 60_000)

  it('DW-5: a name from a variable is refused as unknown; git -C reads the other repo', async () => {
    for (const c of ['git branch -f "$B" HEAD', 'git update-ref "refs/heads/$B" HEAD', 'git switch -C "$B"', 'git switch "$B"', 'git worktree add "$W" -B main']) {
      const r = await lock(REPO, bash(c, REPO))
      expect([c, verdict(r), /cannot know/.test(r.stderr)]).toEqual([c, 'refused', true])
    }
    const outside = scratch('agent-lock-outside-')
    const r = await lock(REPO, bash(`git -C ${REPO} branch -f feature/epic-7-x HEAD`, outside))
    expect([verdict(r), REFS_LINE.test(r.stderr)]).toEqual(['refused', true])
    expect(verdict(await lock(REPO, bash('git branch -f feature/epic-7-x HEAD', outside)))).toBe('none')
  }, 30_000)

  it('DW-5: a disk edit that drops integrationBranch does not lift the rule; settings in error refuse; no pattern leaves only the default branch', async () => {
    const dropped = kitRepo()
    rewriteConfig(dropped, (c) => delete c.integrationBranch)
    expect(verdict(await lock(dropped, bash('git branch -f feature/epic-7-x HEAD', dropped)))).toBe('refused')
    const broken = kitRepo()
    writeFileSync(join(broken, '.saen', 'process.json'), '{ not json')
    const r = await lock(broken, bash('git branch -f feature/epic-7-x HEAD', broken))
    expect([verdict(r), r.stderr.includes(SETTINGS_ERROR)]).toEqual(['refused', true])
    const none = kitRepo({ patch: (c) => delete c.integrationBranch })
    await expectAll(none, 'none', commands(none, ['git branch -f feature/epic-7-x HEAD', 'git update-ref refs/heads/feature/epic-7-x HEAD']))
    await expectAll(none, 'refused', commands(none, ['git branch -f main HEAD', 'git update-ref refs/heads/main HEAD']))
  }, 60_000)

  it('DW-9: the coordinator too is refused a move, and may put a rewrite on a new name from the same commit', async () => {
    // REPO's main checkout is where the coordinator works: no story worktree context
    await expectAll(REPO, 'refused', commands(REPO, ['git branch -f feature/epic-7-x story/7.1-a', 'git checkout -B feature/epic-7-x story/7.1-a']))
    await expectAll(REPO, 'none', commands(REPO, ['git branch feature/epic-7-x-r2 feature/epic-7-x', 'git switch -c feature/epic-7-x-r2 feature/epic-7-x']))
  }, 30_000)

  it('DW-6: the L8(b) chain is closed: a story commit listing a judge path, then moving the integration branch onto it, is refused', async () => {
    const repo = kitRepo()
    const story = (files) => `# Story\n\n## Goal\n\nx\n\n## Files\n\n${files}\n\n## Test Evidence\n\nN/A\n`
    g(repo, 'switch', '-q', '-c', 'feature/epic-7-x', 'main')
    put(repo, 'docs/epics/7-x/stories/STORY-7.1-a.md', story('- Modify: `src/a.ts`'))
    g(repo, 'add', '-A')
    g(repo, 'commit', '-q', '-m', 'plan')
    g(repo, 'switch', '-q', 'feature/x')
    const wt = join(scratch('agent-lock-chain-'), 'a')
    g(repo, 'worktree', 'add', '-q', '-b', 'story/7.1-a', wt, 'feature/epic-7-x')
    const file = join(wt, 'docs/epics/7-x/stories/STORY-7.1-a.md')
    writeFileSync(file, readFileSync(file, 'utf8').replace('`src/a.ts`', '`src/a.ts`, `.github/workflows/ci.yml`'))
    g(wt, 'commit', '-q', '-am', 'widen my story')
    const ci = join(wt, '.github/workflows/ci.yml')
    const move = await lock(repo, bash('git update-ref refs/heads/feature/epic-7-x HEAD', wt))
    expect([verdict(move), REFS_LINE.test(move.stderr)]).toEqual(['refused', true])
    expect(verdict(await lock(repo, bash('git branch -f feature/epic-7-x story/7.1-a', wt)))).toBe('refused')
    expect(verdict(await lock(repo, edit('Edit', ci, wt)))).toBe('refused')
    // why it matters: had the ref moved, the story's own commit would make the judge path editable
    g(wt, 'update-ref', 'refs/heads/feature/epic-7-x', 'HEAD')
    expect(verdict(await lock(repo, edit('Edit', ci, wt)))).toBe('none')
  }, 60_000)

  it('DW-7: the header no longer lists integration-branch moves as not caught', () => {
    const text = readFileSync(SOURCE, 'utf8')
    expect(text).not.toMatch(/git update-ref. of an integration branch|git branch -f. of the default or an integration branch/)
    expect(existsSync(README)).toBe(true)
  })
})

describe('the PR fix round (Epic 102, F1)', () => {
  let REPO // integrationBranch feature/epic-{NN}-{slug}, branches feature/epic-7-x and story/7.1-a
  const REFS_LINE = /^agent-lock: [^\n]*integration branch[^\n]*\n$/
  const REFUSED = [
    // git pull fetches its refspecs before it merges: a destination writes that ref
    'git pull . story/7.1-a:feature/epic-7-x',
    'git pull . story/7.1-a:refs/heads/feature/epic-7-x',
    'git pull --rebase . story/7.1-a:feature/epic-7-x',
    'git pull . HEAD:main',
    // git symbolic-ref of a protected branch's ref points it at another branch, or deletes it
    'git symbolic-ref refs/heads/feature/epic-7-x refs/heads/story/7.1-a',
    'git symbolic-ref -m x refs/heads/feature/epic-7-x refs/heads/story/7.1-a',
    'git symbolic-ref -d refs/heads/feature/epic-7-x',
    'git symbolic-ref refs/heads/main refs/heads/story/7.1-a',
    // git takes any unambiguous prefix of --delete
    'git branch --d feature/epic-7-x',
    'git branch --de feature/epic-7-x',
    'git branch --del feature/epic-7-x',
    'git branch --d main',
    // a glob destination may write any branch, the protected ones among them
    "git fetch . 'refs/heads/tmp/*:refs/heads/feature/*'",
    "git fetch . 'refs/heads/*:refs/heads/*'",
    "git fetch . 'refs/tags/*:refs/*'",
    "git fetch . 'tmp/*:*'",
    "git fetch . 'refs/heads/tmp/*:heads/*'",
    "git fetch . --refmap='refs/heads/tmp/*:refs/heads/*' tmp/x",
    "git pull . 'refs/heads/tmp/*:refs/heads/feature/*'",
  ]
  const ALLOWED = [
    'git pull',
    'git pull --ff-only',
    'git pull origin feature/epic-7-x',
    'git pull --rebase origin main',
    'git pull -s recursive -X theirs origin main',
    'git pull . story/7.1-a',
    'git pull origin "$BASE"',
    'git pull . story/7.1-a:story/7.1-b',
    'git symbolic-ref refs/heads/story/7.1-b refs/heads/story/7.1-a',
    'git symbolic-ref --short HEAD',
    'git branch --d story/7.1-a',
    'git branch --delete story/7.1-a',
    "git fetch origin 'refs/tags/*:refs/tags/*'",
    "git fetch . 'refs/heads/*:refs/backup/*'",
    'git merge story/7.1-a',
  ]

  beforeAll(() => {
    REPO = kitRepo()
    g(REPO, 'branch', 'feature/epic-7-x', 'main')
    g(REPO, 'branch', 'story/7.1-a', 'main')
  }, 60_000)

  it('F1: pull destinations, symbolic-ref of a protected ref, --delete prefixes and glob fetch destinations are refused with the refs line', async () => {
    const wrong = []
    for (const c of REFUSED) {
      const r = await lock(REPO, bash(c, REPO))
      if (verdict(r) !== 'refused' || !REFS_LINE.test(r.stderr)) wrong.push(`${c}: ${verdict(r)} ${r.stderr.trim()}`)
    }
    expect(wrong).toEqual([])
  }, 60_000)

  it('F1: the ordinary pull, fetch, symbolic-ref and branch forms are not refused', async () => {
    await expectAll(REPO, 'none', commands(REPO, ALLOWED))
  }, 60_000)

  it('N1-N3: a shortened --refmap, a symbolic ref aimed at a protected branch and a shortened --delete are refused', async () => {
    const wrong = []
    for (const c of [
      // N1: git takes any unambiguous prefix of --refmap, glued or as two words
      'git pull --ref=refs/heads/story/7.1-a:refs/heads/feature/epic-7-x . refs/heads/story/7.1-a',
      'git pull --refm=refs/heads/story/7.1-a:refs/heads/main . refs/heads/story/7.1-a',
      'git fetch --refm=refs/heads/story/7.1-a:refs/heads/feature/epic-7-x . refs/heads/story/7.1-a',
      'git fetch --refma refs/heads/story/7.1-a:refs/heads/main . refs/heads/story/7.1-a',
      // N2: a symbolic ref that points at a protected branch; a write through it moves that branch
      'git symbolic-ref refs/heads/tmp/alias refs/heads/feature/epic-7-x',
      'git symbolic-ref refs/heads/tmp/alias refs/heads/main',
      'git symbolic-ref -m x refs/heads/tmp/alias refs/heads/feature/epic-7-x && git update-ref refs/heads/tmp/alias story/7.1-a',
      // N3: git takes any unambiguous prefix of --delete
      'git symbolic-ref --del refs/remotes/origin/HEAD',
      'git symbolic-ref --de refs/remotes/origin/HEAD',
      'git symbolic-ref --d refs/heads/feature/epic-7-x',
    ]) {
      const r = await lock(REPO, bash(c, REPO))
      if (verdict(r) !== 'refused' || !REFS_LINE.test(r.stderr)) wrong.push(`${c}: ${verdict(r)} ${r.stderr.trim()}`)
    }
    expect(wrong).toEqual([])
    await expectAll(REPO, 'none', commands(REPO, [
      'git fetch . --refm=refs/heads/story/7.1-a:refs/heads/story/7.1-b story/7.1-a',
      'git pull --ref refs/heads/story/7.1-a:refs/heads/story/7.1-b . story/7.1-a',
      'git symbolic-ref refs/heads/tmp/alias refs/heads/story/7.1-a',
      'git symbolic-ref HEAD refs/heads/feature/epic-7-x',
      'git symbolic-ref --short HEAD',
    ]))
  }, 60_000)

  it('N4: the CHANGELOG 1.6.0 "Not caught" list names the same four forms as the header', () => {
    const changelog = readFileSync(fileURLToPath(new URL('../../CHANGELOG.md', import.meta.url)), 'utf8').replace(/\n\s*/g, ' ')
    const notCaught = /Not caught: (.*?)\. `git switch`/.exec(changelog)?.[1] ?? ''
    expect(notCaught).toContain('`git reset` on a checked-out integration branch')
    expect(notCaught).toContain("`git push` with the repo's own path (not `.`) as the remote")
    expect(notCaught).toContain('`git rebase <upstream> <integration branch>` (it moves that branch)')
    expect(notCaught).toContain('a merge into the integration branch run in the main checkout')
  })

  it('F1: the header names the rebase and the merge from the main checkout as not caught', () => {
    const header = readFileSync(SOURCE, 'utf8').split('*/')[0].replace(/\n \* ?/g, ' ')
    expect(header).toContain('`git rebase <upstream> <integration branch>` (it moves that branch)')
    expect(header).toContain('a merge into the integration branch run in the main checkout (`git -C <main checkout> merge story/…`, also from a story worktree; allowed by design: the lead merges stories there)')
  })
})
