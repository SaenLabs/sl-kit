/**
 * process-kit-pair-review-a.test.mjs: kit 1.8.3, the inputs of PR review A and of the live gate that got past the pair
 * rules, as the guards of a lab repo answer them, and what the rules cost in single mode.
 *
 * Each lab is a real git repo in a temporary folder with the kit's core and guard scripts committed in `.saen/`. A guard
 * gets hook JSON on stdin, with a temporary HOME and state folder; no command it is given is run. The approvals, the ask
 * guard and the role file's reader have their own inputs of that review in their own test files.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync,
  utimesSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const KIT = join(__dirname, '..', '..', 'kit')
const [LEAD, WORKER, FORMER, NONE] = [1, 2, 3, 4].map((n) => `aaaaaaa${n}-0000-4000-8000-00000000000${n}`)
const ACTIVE = 'docs/epics/SESSION-ACTIVE.md'
const LOCK = '.saen/process-kit.lock.json'
const TIME = '2026-12-10T08:00:00Z'
const ROLES = `Lead: ${LEAD} | Since: ${TIME}\nFormer lead: ${FORMER} | Until: ${TIME}\n` +
  `Worker: ${WORKER} | Since: ${TIME} | Epic: 12-demo\n`

const PASS = [0, '']
const FILE = [2, `command-guard: in pair mode ${ACTIVE} is written by node .saen/sessions.mjs only\n`]
const OPENED = [2, 'command-guard: in pair mode sessions are opened by the owner.\n']
const INTERNAL = [2, 'command-guard: the check failed, so the call is refused.\n']
const START_FAILED = [2, 'agent-start-guard: the check failed, so the start is refused.\n']
const UNREADABLE = [2, expect.stringMatching(/^command-guard: this command holds something the guard cannot read/)]
const claim = (why) => [2, `command-guard: in pair mode this role command is refused: ${why}.\n`]
const tree = (who) =>
  [2, `command-guard: in pair mode story branches and worktrees are made in the worker session; ${who}.\n`]
const heavy = (who) => [2, `command-guard: in pair mode heavy runs go in the worker session; ${who}.\n`]
const agent = (who) => [2, 'agent-start-guard: in pair mode build, merge, review and fix agents start in the worker ' +
  `session; ${who}. Hand the work to the worker (docs/workflow/sessions.md).\n`]
const [IS_LEAD, NO_ROLE] = ['this session is the lead', 'this session has no role']

const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
function git(dir, ...args) {
  const set = ['user.name=kit', 'user.email=kit@example.invalid', 'commit.gpgsign=false', 'core.hooksPath=/dev/null']
  const r = spawnSync('git', [...set.flatMap((one) => ['-c', one]), ...args], {
    cwd: dir, encoding: 'utf8', env: { ...ENV, GIT_CONFIG_NOSYSTEM: '1' },
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
}
function put(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
}

/** A repo with epic 12 and its worktree `epic`; `files` are committed too, `lock` true lists every kit script. */
function lab({ settings = { sessions: { mode: 'pair' } }, roles = ROLES, lock = false, files = {} } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'kit-pair-a-')))
  scratch.push(base)
  const [root, epic] = [join(base, 'repo'), join(base, 'wt', 'epic')]
  mkdirSync(join(root, '.saen'), { recursive: true })
  for (const layer of ['core', 'guard']) {
    const from = join(KIT, layer, '.saen')
    for (const name of readdirSync(from)) if (name.endsWith('.mjs')) copyFileSync(join(from, name), join(root, '.saen', name))
  }
  const listed = Object.fromEntries(readdirSync(join(root, '.saen')).map((name) => [`.saen/${name}`, 'x']))
  git(base, 'init', '-q', '-b', 'main', root)
  put(root, {
    '.saen/process.json': JSON.stringify(settings), 'src/a.js': 'one\n', 'docs/epics/12-demo/README.md': '# Epic 12\n',
    'docs/epics/12-demo/stories/STORY-12.1-a.md': '# Story 12.1\n',
    ...(lock ? { [LOCK]: JSON.stringify({ files: listed }) } : {}), ...files,
  })
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'kit')
  git(root, 'worktree', 'add', '-q', '-b', 'feature/epic-12-demo', epic)
  if (roles !== null) put(root, { [ACTIVE]: roles })
  mkdirSync(join(base, 'state'), { mode: 0o700 })
  const k = join(base, 'k') // a folder of the agent's own, with a role file and a docs tree in it
  put(k, { 'SESSION-ACTIVE.md': ROLES, 'epics/SESSION-ACTIVE.md': ROLES, 'a.png': '' })
  return { base, root, epic, k }
}

/** Runs a guard for a session opened in `top`: the worker in the epic's worktree, any other in the main one. */
function hook(repo, script, tool, input, o = {}) {
  const { session = LEAD, top = session === WORKER ? repo.epic : repo.root, cwd = top, env = {}, extra = {} } = o
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [join(top, '.saen', script)], {
      cwd, stdio: ['pipe', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH, HOME: repo.base, SAEN_STATE_DIR: join(repo.base, 'state'), ...env },
    })
    let out = ''
    child.stdout.on('data', (c) => (out += c))
    child.stderr.on('data', (c) => (out += c))
    child.on('error', fail)
    child.on('close', (status) => done([status, out]))
    const payload = { hook_event_name: 'PreToolUse', session_id: session, tool_name: tool, tool_input: input, cwd }
    child.stdin.end(JSON.stringify({ ...payload, ...extra }))
  })
}
const bash = (repo, command, o) => hook(repo, 'command-guard.mjs', 'Bash', { command }, o)
const start = (repo, input, o) => hook(repo, 'agent-start-guard.mjs', 'Agent', input, o)
/** Every command gives `want`, 6 at a time. */
async function all(repo, commands, want, o) {
  const got = []
  for (let i = 0; i < commands.length; i += 6) {
    got.push(...await Promise.all(commands.slice(i, i + 6).map(async (c) => [c, ...await bash(repo, c, o)])))
  }
  expect(got).toEqual(commands.map((c) => [c, ...want]))
}
const BUILD = { subagent_type: 'general-purpose', description: 'x', prompt: 'Go.' }
const worker = { session: WORKER }

let pair
beforeAll(() => {
  pair = lab()
})

describe('M1: a copy of sessions.mjs is a sessions.mjs command', () => {
  it('the worker does not make itself, or another session, the lead with one', async () => {
    const at = (id, set = '') => `cd ${pair.root} && ${set}node ${pair.k}/sessions.mjs claim lead --session ${id} --replace`
    await all(pair, [at(WORKER)], claim('the lead is a session opened in the main worktree, and this one was not'), worker)
    await all(pair, [at(NONE)], claim(`--session must be this session's own id, ${WORKER}`), worker)
    const sets = claim('a command does not set or unset CLAUDE_CODE_SESSION_ID')
    await all(pair, [at(WORKER, `CLAUDE_CODE_SESSION_ID=${WORKER} `), `export CLAUDE_CODE_SESSION_ID=${LEAD}`,
      'env -u CLAUDE_CODE_SESSION_ID node x.mjs', 'unset CLAUDE_CODE_SESSION_ID; ls',
      'ls; env A=1 -u CLAUDE_CODE_SESSION_ID ls'], sets, worker)
    await all(pair, ['echo $CLAUDE_CODE_SESSION_ID', 'env A=1 ls; echo CLAUDE_CODE_SESSION_ID', `node ${pair.k}/sessions.mjs show`], PASS, worker)
  }, 60_000)
})

describe('M2: the ordinary writers and removers of the role file', () => {
  it('a copy of a folder, a glob or a folder\'s contents over it', async () => {
    const { root, k } = pair
    await all(pair, [
      `cp ${k}/* ${root}/docs/epics/`, `cp -r ${k}/. ${root}/docs/epics/`, `cp -r ${k}/epics ${root}/docs/`,
      `cd ${root}/docs/epics && cp ${k}/* .`, `rsync -a ${k}/ ${root}/docs/epics/`, `cp -t ${root}/docs/epics ${k}/S*`,
      `cp -rT ${k} ${root}/docs/epics`, `cp --target-directory=${root}/docs -r ${k}/epics`,
    ], FILE, worker)
    await all(pair, [`cp ${k}/*.png ${root}/docs/epics/`, `cp -r ${k}/13-next ${root}/docs/epics/`, `cp -r ${k} ${root}`,
      `cp ${k}/* ${root}/docs/`, `cp -r ${root}/docs ${k}`, `cp ${k}/* docs/epics/`], PASS, worker)
  }, 60_000)
  it('a second name for it', async () => {
    const { root, k } = pair
    await all(pair, [`cp -l ${root}/${ACTIVE} ${k}/s.md`, `ln ${root}/docs/epics/SESSION-ACT* ${k}/s.md`,
      `cp -al ${root}/docs ${k}/d`], FILE, worker)
    await all(pair, [`cp ${root}/${ACTIVE} ${k}/s.md`, `ln -s ${root}/docs ${k}/docs`, `ln ${root}/src/* ${k}`], PASS, worker)
  }, 60_000)
  it('find that deletes it, and git with another git folder', async () => {
    const { root } = pair
    const gitDir = `${root}/.git`
    await all(pair, [
      `find ${root}/docs/epics -maxdepth 1 -name 'SESSION*' -delete`, `find ${root} -type f -delete`,
      `find ${root}/docs -iname 'session*' -exec rm {} +`, `cd ${root} && find -path './docs/*' -delete`,
      `git --git-dir=${gitDir} --work-tree=${root} clean -fdx docs/epics`,
      `GIT_DIR=${gitDir} GIT_WORK_TREE=${root} git clean -fdx docs/epics`,
      `git --git-dir ${gitDir} --work-tree ${root} stash -u`,
    ], FILE, worker)
    await all(pair, [`find ${root} -name '*.orig' -delete`, `find ${root}/docs -name 'S*'`, 'find . -type f -delete',
      `find ${root} -path './node_modules/*' -delete`, `find ${root} -type d -empty -delete`,
      `git --git-dir=${gitDir} stash list`], PASS, worker)
  }, 60_000)
  it('L11: also where .git is a file, in a repo made with --separate-git-dir', async () => {
    const repo = lab()
    git(repo.root, 'worktree', 'remove', '--force', repo.epic)
    git(repo.root, 'init', '-q', '--separate-git-dir', join(repo.base, 'apart'))
    await all(repo, [`echo x > ${ACTIVE}`], FILE)
  }, 60_000)
  it('L13: git add of everything passes where the file is ignored, and not with --force', async () => {
    const adds = ['git add -A', 'git add .', 'git add docs']
    await all(pair, adds, FILE)
    const repo = lab({ files: { '.gitignore': `${ACTIVE}\n` } })
    await all(repo, adds, PASS)
    await all(repo, ['git add -f docs', 'git add --force .', 'git clean -fdx'], FILE)
  }, 60_000)
})

describe('M3: a role in the file counts only in its place', () => {
  it('the session of the main checkout named the worker builds nothing', async () => {
    const repo = lab({ roles: `Former lead: ${FORMER} | Until: ${TIME}\nWorker: ${NONE} | Since: ${TIME} | Epic: 12-demo\n` })
    const o = { session: NONE }
    expect(await start(repo, { subagent_type: 'sl-builder', prompt: 'STORY-12.1' }, o)).toEqual(agent(NO_ROLE))
    await all(repo, ['git worktree add ../wt/12.2 -b story/12.2-b'], tree(NO_ROLE), o)
    await all(repo, ['node .saen/broker.mjs run -- npm test'], heavy(NO_ROLE), o)
    await all(repo, ['git worktree add ../wt/12.2 -b story/12.2-b'], PASS, { ...o, top: repo.epic })
  }, 60_000)
  it('the worker named the lead releases nobody, and a worker of another epic has no role', async () => {
    const forged = lab({ roles: `Lead: ${WORKER} | Since: ${TIME}\n` })
    await all(forged, ['node .saen/sessions.mjs release lead'], claim('only the lead releases the lead'), worker)
    const other = lab({ roles: ROLES.replace('12-demo', '13-next') })
    expect(await start(other, BUILD, worker)).toEqual(agent(NO_ROLE))
    expect(await start(pair, BUILD, worker)).toEqual(PASS)
  }, 60_000)
})

describe('M4: a kit file the lock lists is moved away', () => {
  const away = (repo, name, top = repo.root) => renameSync(join(top, '.saen', name), join(repo.base, name))
  it('approvals.mjs: the role file, the claims, the sessions and the heavy runs are still refused', async () => {
    for (const lock of [true, false]) { // not listed, but the mode is pair
      const repo = lab({ lock })
      away(repo, 'approvals.mjs')
      await all(repo, [`echo x > ${ACTIVE}`, `node .saen/sessions.mjs claim lead --session ${NONE} --replace`, 'claude -p hi',
        'node .saen/broker.mjs run -- npm test'], INTERNAL)
      expect(await hook(repo, 'command-guard.mjs', 'Write', { file_path: join(repo.root, ACTIVE) })).toEqual(INTERNAL)
      expect(await start(repo, BUILD)).toEqual(START_FAILED)
      await all(repo, ['ls', 'git status'], PASS)
    }
    const single = lab({ settings: {} })
    away(single, 'approvals.mjs')
    await all(single, ['node .saen/broker.mjs run -- true'], PASS)
  }, 60_000)
  it('approvals-guard.mjs: the command guard refuses; without a lock that lists it, as before', async () => {
    const repo = lab({ lock: true })
    away(repo, 'approvals-guard.mjs')
    await all(repo, ['git worktree add ../wt/12.2 -b story/12.2-b', `echo x > ${ACTIVE}`], INTERNAL)
    rmSync(join(repo.root, LOCK))
    await all(repo, ['ls'], PASS)
  }, 60_000)
  it('ask-guard.mjs: the build guards refuse while it is gone', async () => {
    const repo = lab({ lock: true })
    away(repo, 'ask-guard.mjs', repo.epic)
    expect(await start(repo, BUILD, worker)).toEqual(START_FAILED)
    await all(repo, ['git branch story/12.2-b'], INTERNAL, worker)
  }, 60_000)
})

describe('M6: a third session in the main checkout', () => {
  it('takes the lead only when the held lead\'s log was still for 3 minutes', async () => {
    const logs = join(pair.base, 'logs')
    const log = join(logs, `${LEAD}.jsonl`)
    put(logs, { [`${LEAD}.jsonl`]: '{}\n' })
    const take = `node .saen/sessions.mjs claim lead --session ${NONE} --replace`
    const o = { session: NONE, extra: { transcript_path: join(logs, `${NONE}.jsonl`) } }
    expect(await bash(pair, take, o)).toEqual([2, expect.stringMatching(new RegExp('^command-guard: in pair mode this ' +
      'role command is refused: the lead aaaaaaa1 is in use: its log was written in the last 3 minutes; after a clear ' +
      'try again in 1[78]\\d s, or the owner runs it in a terminal\\.\\n$'))])
    const old = Date.now() / 1000 - 181
    utimesSync(log, old, old)
    expect(await bash(pair, take, o)).toEqual(PASS)
  }, 60_000)
})

describe('the Lows', () => {
  it('O3: the lead\'s empty commit on the integration branch is refused, the worker\'s is not', async () => {
    const c = `git -C ${pair.epic} commit --allow-empty -m code`
    await all(pair, [c], tree(IS_LEAD))
    await all(pair, [c], PASS, worker)
  }, 60_000)
  it('L1: a heavy run behind a node flag with a value, or fed by xargs', async () => {
    await all(pair, ['node --title x .saen/broker.mjs run -- npm test', 'node --stack-size 2000 .saen/broker.mjs run -- x',
      'echo "run -- npm test" | xargs node .saen/broker.mjs'], heavy(IS_LEAD))
    await all(pair, ['node --title x .saen/broker.mjs status'], PASS)
  }, 60_000)
  it('L3, L6: a session start on stdin or by a substitution; only the hook\'s environment overrides it', async () => {
    await all(pair, ['$(command -v claude) -p hi', 'SAEN_GUARD_OVERRIDE="need a helper" claude -p hi'], OPENED)
    const [status, out] = await bash(pair, 'echo "claude -p hi" | bash')
    expect([status, out]).toEqual([2, expect.stringMatching(/^command-guard: /)])
    await all(pair, ['claude -p hi'], PASS, { env: { SAEN_GUARD_OVERRIDE: 'the owner asked' } })
  }, 60_000)
  it('a text that cannot be read is refused as before', async () => {
    expect(await bash(pair, 'git branch "$B"')).toEqual(UNREADABLE)
  }, 60_000)
})

describe('single mode costs what 1.8.2 did', () => {
  // the same kit with the pair rules answering nothing: what 1.8.2 runs
  const OFF = {
    '.saen/pair-guard.mjs': 'export const checkCommand = async () => null\nexport const decidePair = () => ({})\n',
    '.saen/approvals-sessions.mjs': 'export const pairOf = () => null\nexport const pairVerdict = () => null\n',
  }
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
  /** The git processes of one call, counted by a git on PATH that writes a line and runs the real one. */
  async function gits(repo, command, o) {
    const [bin, log] = [join(repo.base, 'bin'), join(repo.base, 'calls')]
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'git'), `#!/bin/sh\necho x >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 })
    rmSync(log, { force: true })
    const answer = await bash(repo, command, { ...o, env: { PATH: `${bin}:${process.env.PATH}` } })
    return { answer, count: existsSync(log) ? readFileSync(log, 'utf8').length / 2 : 0 }
  }
  it('git commit and a new story worktree start no git process more, with approvals off and on', async () => {
    for (const settings of [{}, { approvals: { since: '2026-12-01' } }]) {
      const [now, before] = [lab({ settings, roles: null }), lab({ settings, roles: null, files: OFF })]
      for (const [command, where] of [['git commit -m x', 'root'], ['git commit -m x', 'epic'],
        ['git worktree add ../wt/12.2 -b story/12.2-b', 'root']]) {
        const [a, b] = [await gits(now, command, { top: now[where] }), await gits(before, command, { top: before[where] })]
        expect(a.answer[0], command).toBe(b.answer[0])
        expect(b.count).toBeGreaterThan(0)
        expect(a.count, `${command} in ${where}`).toBeLessThanOrEqual(b.count)
      }
    }
  }, 60_000)
  // A ratio, not a number of ms: a slow or busy machine stretches both. Measured on 4 cores with 0, 4 and 10 busy
  // processes beside it: 1.02 to 1.24 now (1.25 on a CI runner), 1.65 to 2.04 before the early end in `single`.
  it('git commit: the median of 20 is under 1.4 times the one without the pair rules', async () => {
    const [now, before] = [lab({ settings: {}, roles: null }), lab({ settings: {}, roles: null, files: OFF })]
    const took = { now: [], before: [] }
    for (let i = 0; i < 21; i += 1) { // in turns, so that the machine's load is the same for both; the first is not counted
      for (const [name, repo] of [['now', now], ['before', before]]) {
        const from = performance.now()
        expect(await bash(repo, 'git commit -m x')).toEqual(PASS)
        if (i > 0) took[name].push(performance.now() - from)
      }
    }
    const median = (list) => list.sort((a, b) => a - b)[10]
    const [a, b] = [median(took.now), median(took.before)]
    console.log(`git commit in single mode: ${a.toFixed(0)} ms, ${b.toFixed(0)} ms without the pair rules`)
    expect(a / b).toBeLessThan(1.4)
  }, 120_000)
})

describe('R12, review B L7: a fix-lane fix in pair mode (docs/workflow/bug-path.md)', () => {
  const settings = { sessions: { mode: 'pair' }, optIn: { fixLane: true }, fixLane: { riskPaths: ['auth/**'] },
    approvals: { since: '2020-01-01' },
    commands: { verifyPr: 'npm run verify:pr' } }
  const REVIEW = { subagent_type: 'general-purpose', model: 'opus', prompt: 'Stage: final-review\nReview the diff of fix/login.' }
  const FIX = { subagent_type: 'general-purpose', prompt: 'Stage: fix\nFix the login bug in the worktree of fix/login.' }
  const VERIFY = 'node .saen/broker.mjs run --class final -- npm run verify:pr'
  /** A lab with the fix's own worktree beside the epic's. */
  function fixing() {
    const repo = lab({ settings })
    const fix = join(repo.base, 'wt', 'fix-login')
    git(repo.root, 'worktree', 'add', '-q', '-b', 'fix/login', fix, 'main')
    put(fix, { 'src/a.js': 'two\n' })
    git(fix, 'add', '-A')
    return { ...repo, fix }
  }
  it('the worker makes the branch in a worktree of its own, commits, checks, pushes and starts the agents', async () => {
    const repo = fixing()
    await all(repo, [`git worktree add -b fix/other ${repo.base}/wt/fix-other main`, `git -C ${repo.fix} commit -m "fix: login"`,
      `cd ${repo.fix} && git commit -m "fix: login"`, `cd ${repo.fix} && node .saen/fix-lane-check.mjs`,
      `cd ${repo.fix} && ${VERIFY}`, `git -C ${repo.fix} push origin fix/login`], PASS, worker)
    await all(repo, ['git commit -m "fix: login"', VERIFY], PASS, { ...worker, cwd: repo.fix })
    expect([await start(repo, FIX, worker), await start(repo, REVIEW, worker)]).toEqual([PASS, PASS])
  }, 60_000)
  it('a worker that puts its own worktree on the fix branch has no role there', async () => {
    const repo = lab({ settings })
    git(repo.epic, 'switch', '-q', '-c', 'fix/login')
    expect(await start(repo, REVIEW, worker)).toEqual(agent(NO_ROLE))
  }, 60_000)
  it('the lead is refused the check and the review; the override passes the check from the command, an agent only from the session\'s environment', async () => {
    const repo = fixing()
    const set = 'SAEN_GUARD_OVERRIDE=owner-said-so'
    expect(await bash(repo, VERIFY)).toEqual(heavy(IS_LEAD))
    expect((await bash(repo, `${set} ${VERIFY}`))[0]).toBe(0)
    expect(await start(repo, REVIEW)).toEqual(agent(IS_LEAD))
    expect((await start(repo, REVIEW, { env: { SAEN_GUARD_OVERRIDE: 'owner-said-so' } }))[0]).toBe(0)
  }, 60_000)
})
