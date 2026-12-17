/**
 * process-kit-pair-guard.test.mjs: story 109.3, the pair rules (`kit/guard/.saen/pair-guard.mjs`) as the command guard
 * and the agent-start guard give them: in pair mode the lead does not build.
 *
 * Each lab is a real git repo in a temporary folder with the kit's core and guard scripts committed in `.saen/`, so the
 * epic's worktree has its own copy, as a session opened there has. A guard gets hook JSON on stdin and runs with a
 * temporary HOME and state folder; no command it is given is run and no agent is started.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const KIT = join(__dirname, '..', '..', 'kit')
const GUARD_DIR = join(KIT, 'guard', '.saen')
const id = (n) => `aaaaaaaa-0000-4000-8000-00000000000${n}`
const [LEAD, WORKER, FORMER, NONE] = [1, 2, 3, 4].map(id)
const ACTIVE = 'docs/epics/SESSION-ACTIVE.md'
const TIME = '2026-12-10T08:00:00Z'
const L = `Lead: ${LEAD} | Since: ${TIME}`
const F = `Former lead: ${FORMER} | Until: ${TIME}`
const W = `Worker: ${WORKER} | Since: ${TIME} | Epic: 12-demo`
const ROLES = `${L}\n${F}\n${W}\n`
const PAIR_FILES = ['session-roles', 'sessions', 'pair-guard', 'approvals-sessions', 'ask-guard']
  .map((n) => `.saen/${n}.mjs`)

const IS_LEAD = 'this session is the lead'
const NO_ROLE = 'this session has no role'
const agent = (who) => 'agent-start-guard: in pair mode build, merge, review and fix agents start in the worker ' +
  `session; ${who}. Hand the work to the worker (docs/workflow/sessions.md).\n`
const tree = (who) =>
  `command-guard: in pair mode story branches and worktrees are made in the worker session; ${who}.\n`
const heavy = (who) => `command-guard: in pair mode heavy runs go in the worker session; ${who}.\n`
const OPENED = 'command-guard: in pair mode sessions are opened by the owner.\n'
/** The line of a refused sessions.mjs command, with the reason. */
const claim = (why) => `command-guard: in pair mode this role command is refused: ${why}.\n`
const PLAIN = claim('write it alone, with literal words: node .saen/sessions.mjs <command>')
const FILE = `command-guard: in pair mode ${ACTIVE} is written by node .saen/sessions.mjs only\n`
const UNREADABLE = 'command-guard: this command holds something the guard cannot read with certainty. ' +
  'Write it more simply, or split it.\n'
const INTERNAL = {
  command: 'command-guard: the check failed, so the call is refused.\n',
  agent: 'agent-start-guard: the check failed, so the start is refused.\n',
}

// The names are cut into pieces, one to a line, so that this file does not hold the names it looks for.
const PRODUCTS = new RegExp(
  [
    ['qk',
      'fill'],
    ['saen-',
      'platform'],
    ['@saen',
      'labs'],
  ]
    .map((pieces) => pieces.join(''))
    .join('|'),
  'i',
)
const UNREAD_MODE = /^(command|agent-start)-guard: sessions\.mode cannot be read \(.+\), so this is refused/

const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
function git(dir, ...args) {
  const set = ['user.name=kit', 'user.email=kit@example.invalid', 'commit.gpgsign=false', 'core.hooksPath=/dev/null']
  const r = spawnSync('git', [...set.flatMap((one) => ['-c', one]), ...args], {
    cwd: dir, encoding: 'utf8', env: { ...ENV, GIT_CONFIG_NOSYSTEM: '1' },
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

/** A repo in pair mode with epic 12, its worktree `epic` and a story worktree `story`; `roles` null: no role file. */
function lab({ settings = { sessions: { mode: 'pair' } }, roles = ROLES, lock, without = [], trees = true } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'kit-pair-')))
  scratch.push(base)
  const root = join(base, 'repo')
  mkdirSync(join(root, '.saen'), { recursive: true })
  for (const layer of ['core', 'guard']) {
    const from = join(KIT, layer, '.saen')
    for (const name of readdirSync(from)) {
      if (name.endsWith('.mjs') && !without.includes(name)) copyFileSync(join(from, name), join(root, '.saen', name))
    }
  }
  git(base, 'init', '-q', '-b', 'main', root)
  put(root, {
    '.saen/process.json': typeof settings === 'string' ? settings : JSON.stringify(settings),
    ...(lock ? { '.saen/process-kit.lock.json': JSON.stringify({ files: Object.fromEntries(lock.map((f) => [f,
    'x'])) }) } : {}),
    'package.json': JSON.stringify({ scripts: { test: 'vitest run', all: 'npm test', hello: 'echo hello' } }),
    'src/a.js': 'one\n',
    'docs/epics/12-demo/README.md': '# Epic 12\n',
    'docs/epics/12-demo/stories/STORY-12.1-a.md': '# Story 12.1\n',
  })
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'kit')
  const [epic, story] = [join(base, 'wt', 'epic'), join(base, 'wt', '12.1')]
  if (trees) {
    git(root, 'worktree', 'add', '-q', '-b', 'feature/epic-12-demo', epic)
    git(root, 'worktree', 'add', '-q', '-b', 'story/12.1-a', story)
  }
  if (roles !== null) put(root, { [ACTIVE]: roles })
  mkdirSync(join(base, 'state'), { mode: 0o700 })
  return { base, root, epic, story }
}

/** Where a session is opened: the worker in the epic's worktree, any other in the main one. */
const topOf = (repo, session) => (session === WORKER && existsSync(repo.epic) ? repo.epic : repo.root)
/** Runs a guard of the project root `top` for session `session`. */
function hook(repo, script, tool, input, { session = LEAD, top = topOf(repo, session), cwd = top, env = {}, extra = {} } = {}) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [join(top, '.saen', script)], {
      cwd: existsSync(cwd) ? cwd : top, stdio: ['pipe', 'pipe', 'pipe'],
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
const bash = (repo, command, o) => hook(repo, 'command-guard.mjs', o?.tool ?? 'Bash', { command }, o)
const start = (repo, input, o) => hook(repo, 'agent-start-guard.mjs', o?.tool ?? 'Agent', input, o)
/** Every input, 6 at a time, gives the exit code and the text. */
async function all(run, repo, inputs, [status, text], options) {
  const got = []
  for (let i = 0; i < inputs.length; i += 6) {
    got.push(...await Promise.all(inputs.slice(i, i + 6).map(async (one) => [one, ...await run(repo, one, options)])))
  }
  expect(got).toEqual(inputs.map((one) => [one, status, text]))
}
const PASS = [0, '']
const logged = (repo) => {
  const path = join(repo.base, 'state', 'guard-overrides.jsonl')
  return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map((l) => JSON.parse(l).pattern) : []
}

let pair
beforeAll(() => {
  pair = lab()
})

const general = (prompt, more = {}) => ({ subagent_type: 'general-purpose', description: 'x', prompt, ...more })

describe('DW-1, DW-2: which agents start outside the worker', () => {
  it('passes the four stages and the three types', async () => {
    const stages = ['plan', 'research', 'stories', 'design-attack'].map((s) => general(`Stage: ${s}\nRead the code.`))
    const types = ['Explore', 'Plan', 'claude-code-guide'].map((t) => ({ subagent_type: t, prompt: 'Read it.' }))
    const more = [general('stage:Research\nx'), { subagent_type: 'sl-reviewer', prompt: 'Stage: design-attack' }]
    await all(start, pair, [...stages, ...types, ...more], PASS)
    await all(start, pair, stages.slice(0, 1), PASS, { session: NONE, tool: 'Task' })
  }, 60_000)
  it('refuses every other start, whatever its label', async () => {
    await all(start, pair, [
      ...['general-purpose', 'fork', 'claude', 'my-builder', 'explore-x'].map((t) => ({ subagent_type: t,
      prompt: 'Go.' })),
      { prompt: 'Go.' },
      ...['Stage: Build', 'stage: build', 'Stage:build', '> Stage: plan', 'Stage: build\nStage: plan', 'Stage: plan x']
        .map((s) => general(`${s}\nGo.`)),
      ...['sl-builder', 'SL-BUILDER', 'x:sl-builder', 'sl-builder ', 'sl-merger', 'sl-walker', 'sl-reviewer']
        .map((t) => ({ subagent_type: t, prompt: 'Stage: plan\nSTORY-12.1' })),
      { subagent_type: 'sl-builder', prompt: 'no story named' },
    ], [2, agent(IS_LEAD)])
  }, 60_000)
  it('refuses isolation and a story start under an allowed stage or type', async () => {
    const starts = [{ isolation: 'worktree' }, { isolation: 'remote' }].map((more) => general('Stage: plan', more))
    starts.push({ subagent_type: 'Explore', prompt: 'x', isolation: 'worktree' })
    for (const text of ['implement story 12.1', 'Work on story/12.1-a', `Work in ${pair.story}`]) {
      starts.push(general(`Stage: research\n${text}`), { subagent_type: 'Explore', prompt: text })
    }
    await all(start, pair, starts, [2, agent(IS_LEAD)])
  }, 60_000)
  it('refuses Workflow and EnterWorktree', async () => {
    await all(start, pair, [{ script: 'agent("Stage: plan")' }, { script: 'Stage: plan\n' }], [2, agent(IS_LEAD)],
      { tool: 'Workflow' })
    await all(start, pair, [{}, { name: 'x' }], [2, agent(IS_LEAD)], { tool: 'EnterWorktree' })
  }, 60_000)
  it('reads a Stage: line by the rule of agent-runs.mjs', async () => {
    const source = readFileSync(join(GUARD_DIR, 'agent-runs.mjs'), 'utf8')
    const own = readFileSync(join(GUARD_DIR, 'pair-guard.mjs'), 'utf8')
    const line = (text) => /^const STAGE_LINE = .*$/m.exec(text)[0]
    expect(line(own)).toBe(line(source))
    const { STAGES } = await import('../../kit/guard/.saen/pair-guard.mjs')
    const listed = /^const STAGES = \[([^\]]*)\]/m.exec(source)[1]
    expect([...STAGES]).toEqual([...listed.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]))
    const types = /^const TYPE_STAGE = .*$/m.exec(source)[0]
    expect([...types.matchAll(/'(sl-[a-z]+)'/g)].map((m) => m[1]).sort()).toEqual(['sl-builder', 'sl-merger',
      'sl-reviewer', 'sl-walker'])
  })
})

const BUILD = general('Go.')
const MAKE = 'git branch story/12.2-b'

describe('DW-3: every session but the worker', () => {
  it('a session not named, a former lead and no session at all have no role', async () => {
    for (const o of [{ session: NONE }, { session: FORMER }, { session: undefined, extra: { session_id: 'x' } },
      { session: WORKER, extra: { transcript_path: `/x/${LEAD}.jsonl` } }]) {
      await all(start, pair, [BUILD], [2, agent(NO_ROLE)], o)
      await all(bash, pair, [MAKE], [2, tree(NO_ROLE)], o)
    }
  }, 60_000)
  it('a role file that is missing or in error gives every session the refusals, with why', async () => {
    const repo = lab({ roles: null })
    const missing = `${ACTIVE} cannot be read: it is missing`
    await all(start, repo, [BUILD], [2, agent(missing)], { session: WORKER })
    await all(bash, repo, [MAKE], [2, tree(missing)], { session: WORKER })
    put(repo.root, { [ACTIVE]: `${W}\nLead: x\n` })
    const broken = `${ACTIVE} cannot be read: line 2: a Lead: line not of its shape`
    await all(start, repo, [BUILD], [2, agent(broken)], { session: WORKER })
    await all(bash, repo, [MAKE], [2, tree(broken)], { session: WORKER })
  }, 60_000)
  it('the worker and its subagents pass to the approvals gate', async () => {
    const sub = { extra: { transcript_path: `/x/${WORKER}/subagents/agent-1.jsonl` } }
    for (const o of [{ session: WORKER }, { session: WORKER, ...sub }]) {
      await all(start, pair, [BUILD, { subagent_type: 'sl-builder', prompt: 'STORY-12.1' }], PASS, o)
      await all(bash, pair, [MAKE, 'node .saen/broker.mjs run -- npm test'], PASS, o)
    }
    const gated = lab({ settings: { sessions: { mode: 'pair' }, approvals: { since: '2026-12-01' } } })
    const [status, out] = await start(gated, { subagent_type: 'sl-builder', prompt: 'STORY-12.1' }, { session: WORKER })
    expect([status, out.includes('is not approved for building'), out.includes('pair mode build')]).toEqual([2, true,
      false])
  }, 60_000)
})

describe('DW-4: story branches and worktrees', () => {
  it('refuses each form that makes one', async () => {
    await all(bash, pair, [
      'git worktree add -b story/12.2-b ../x', 'git worktree add ../wt/12.2 story/12.1-a', MAKE,
      'git branch -m old story/12.2-b', 'git switch -c story/12.2-b', 'git switch --cr story/12.2-b',
      'git switch -qc story/12.2-b', 'git checkout -b story/12.2-b', 'git checkout -qbstory/12.2-b',
      'cd ../wt/epic && git worktree add -b story/12.2-b ../y', 'git -C ../wt/epic switch -c story/12.2-b',
      'bash -c "git branch story/12.2-b"', 'env X=1 git branch story/12.2-b',
    ], [2, tree(IS_LEAD)])
  }, 60_000)
  it('passes other branches and worktrees, and refuses what cannot be read', async () => {
    await all(bash, pair, ['git worktree add -b docs/x ../x', 'git branch fix-y', 'git switch -c feature/epic-13-next',
      'git switch story/12.1-a', 'git branch --list', 'git log --oneline'], PASS)
    await all(bash, pair, ['flock /tmp/l git branch story/12.2-b', 'git branch "$B"'], [2, UNREADABLE])
  }, 60_000)
})

describe('DW-5: heavy runs and sessions', () => {
  it('refuses the kit runners in every spelling, with no broker.commands', async () => {
    await all(bash, pair, [
      'node .saen/broker.mjs run -- true', 'node .saen/broker.mjs run --class final -- npm test',
      'SAEN_BROKER=off node .saen/broker.mjs run -- npm test', 'npx node .saen/broker.mjs run -- x',
      'node --no-warnings .saen/broker.mjs run -- x', 'cd .saen && node broker.mjs run -- x',
      'nodejs .saen/broker.mjs run -- x', 'bun .saen/broker.mjs run -- x', 'node .saen/full-check.mjs start',
      `node ${pair.epic}/.saen/full-check.mjs start --epic 12-demo`, 'node .saen/local-gate.mjs verify',
      'node .saen/parallel-suite.mjs', 'node .saen/nightly.mjs run', 'node .saen/rerun.mjs --run x --since HEAD',
      "tmux new -d 'node .saen/broker.mjs run -- x'", 'bash -c "node .saen/broker.mjs run -- x"',
    ], [2, heavy(IS_LEAD)])
    await all(bash, pair, ['node .saen/broker.mjs run -- true'], [2, heavy(IS_LEAD)], { tool: 'Monitor' })
  }, 60_000)
  it('passes the kit commands the lead needs', async () => {
    await all(bash, pair, [
      'node .saen/broker.mjs status', 'node .saen/full-check.mjs status',
      'node .saen/approvals.mjs check --epic 12-demo',
      'node .saen/plan-page.mjs docs/epics/12-demo', 'node .saen/collision-check.mjs docs/epics/12-demo',
      'node .saen/escalate.mjs list --epic 12-demo', 'node .saen/stage.mjs --epic 12-demo', 'node src/nightly.mjs run',
      'node --check .saen/rerun.mjs', 'grep run .saen/broker.mjs', 'echo "node .saen/broker.mjs run"', 'npm run hello',
    ], PASS)
  }, 60_000)
  it('refuses a match of broker.commands and of the settings checks, through package.json too', async () => {
    const repo = lab({ settings: {
      sessions: { mode: 'pair' }, broker: { commands: [{ pattern: 'playwright test' }] },
      commands: { verifyCommit: 'npm ci && npm test && git status', lint: 'npx eslint .', typecheck: 'tsc -b',
        verifyPr: 'make all' },
    } })
    await all(bash, repo, ['npx playwright test', 'npm test', 'npm t', 'npm run test -- a', 'npx vitest run a',
      'npm run all',
      'npx eslint .', 'node_modules/.bin/tsc -b', 'make all'], [2, heavy(IS_LEAD)])
    await all(bash, repo, ['npm ls', 'git status', 'npm run hello', 'make clean', 'npm ci'], PASS)
    await all(bash, repo, ['npm test'], PASS, { session: WORKER })
  }, 60_000)
  it('refuses a claude start that opens a session, in every session', async () => {
    const opens = ['claude', 'claude -p x', 'claude --bare -p x', 'claude -c', 'claude -r',
      `claude --session-id ${NONE}`,
      'claude --resume x --fork-session', 'claude "build it"', "tmux new-session -d 'claude -p x'",
      'tmux new -s a claude',
      'screen -dm claude', "script -c 'claude -p x' /dev/null", 'setsid claude -p x', 'nohup claude -p x &',
      'npx @anthropic-ai/claude-code -p x', 'cd /tmp; claude -p x']
    await all(bash, pair, opens, [2, OPENED])
    await all(bash, pair, [...opens.slice(0, 3), 'node .saen/broker.mjs run -- claude -p x'], [2, OPENED],
      { session: WORKER })
    await all(bash, pair, ['claude --version', 'claude --help', 'claude mcp list', 'command -v claude', 'ls ~/.claude',
      'grep claude README.md', 'tmux new -s claude', 'echo claude'], PASS)
  }, 60_000)
})

describe('DW-6: SESSION-ACTIVE.md is written by sessions.mjs only', () => {
  const both = async (commands, want, o = {}) => {
    await all(bash, pair, commands, want, { session: WORKER, top: pair.root, ...o })
  }
  it('refuses a Bash write, a removal and a link, in every session', async () => {
    symlinkSync(join(pair.root, ACTIVE), join(pair.base, 'link.md'))
    symlinkSync(join(pair.root, 'docs', 'epics'), join(pair.base, 'epics'))
    await both([
      `echo x > ${ACTIVE}`, `echo x >> ./${ACTIVE}`, `cp x ${ACTIVE}`, `ln -s ${ACTIVE} /tmp/l`,
      `sed -i s/a/b/ ${ACTIVE}`,
      `tee ${ACTIVE} < x`, `cd docs/epics && echo x > SESSION-ACTIVE.md`, `echo x > ${pair.base}/link.md`,
      `echo x > ${pair.base}/epics/SESSION-ACTIVE.md`, 'cp /tmp/SESSION-ACTIVE.md docs/epics/', `rm ${ACTIVE}`,
      'rm -rf docs/epics', 'mv docs /tmp/d', 'rm docs/epics/*', `rm -rf ${pair.root}/docs`, `mv ${ACTIVE} /tmp/a`,
      'F=SESSION-ACTIVE.md; echo x > docs/epics/$F', `bash -c "echo x > ${ACTIVE}"`,
      `node -e "fs.writeFileSync('${ACTIVE}', '')"`,
      `node .saen/sessions.mjs show > ${ACTIVE}`, `node .saen/sessions.mjs show; echo x >> ${ACTIVE}`,
    ], [2, FILE])
    await all(bash, pair, [`echo x > ${ACTIVE}`], [2, FILE])
    await both([`echo x > ${pair.root}/${ACTIVE}`], [2, FILE], { top: pair.epic })
  }, 60_000)
  it('refuses the git commands that take it, commit it or bring an old one back, in the main worktree', async () => {
    const gits = ['git stash -u', 'git stash push -ku', 'git stash --include-untracked', 'git stash -a',
      'git clean -fd', 'git add -A',
      'git add .', `git add ${ACTIVE}`, 'git add docs', 'git add *', 'git rm -r docs/epics', `git mv ${ACTIVE} x`,
      'git checkout -- .',
      `git restore ${ACTIVE}`, 'cd docs/epics && git add .', 'git add :/']
    await both(gits, [2, FILE])
    await both([`git -C ${pair.root} clean -fd`], [2, FILE], { top: pair.epic })
    await both(['git stash -u', 'git clean -fd', 'git add -A', 'git add .'], PASS, { top: pair.epic })
  }, 60_000)
  it('refuses the file tools, and passes reads and other files', async () => {
    const tool = (name, input, o) => hook(pair, 'command-guard.mjs', name, input, o)
    const path = join(pair.root, ACTIVE)
    for (const name of ['Write', 'Edit', 'MultiEdit']) expect(await tool(name, { file_path: path })).toEqual([2, FILE])
    expect(await tool('NotebookEdit', { notebook_path: path })).toEqual([2, FILE])
    expect(await tool('Write', { file_path: join(pair.base, 'epics', 'SESSION-ACTIVE.md') })).toEqual([2, FILE])
    expect(await tool('Write', { file_path: join(pair.root, 'docs/epics/12-demo/README.md') })).toEqual(PASS)
    expect(await tool('Write', { file_path: join(pair.epic, ACTIVE) })).toEqual(PASS)
    await both([`cat ${ACTIVE}`, `grep Lead ${ACTIVE}`, 'mkdir -p docs/epics', 'cp x docs/epics/', 'git stash',
      'git stash push -m "-u"',
      'git add docs/epics/12-demo', 'git add src/a.js', 'git checkout main', 'rm -rf docs/epics/12-demo',
      'echo x > /tmp/y',
      'rm src/*', 'git stash list'], PASS)
  }, 60_000)
})

describe('DW-7: the override', () => {
  it('passes the agent, worktree, heavy run and session rules, logged; the file rule takes none', async () => {
    const repo = lab()
    const env = { SAEN_GUARD_OVERRIDE: 'the owner asked' }
    await all(start, repo, [BUILD], PASS, { env })
    for (const c of [MAKE, 'node .saen/broker.mjs run -- x', 'claude -p x']) await all(bash, repo, [c], PASS, { env })
    await all(bash, repo, ['SAEN_GUARD_OVERRIDE="my reason" node .saen/rerun.mjs'], PASS)
    // Epic 112 (DW-1): a good override passes before the pair rules are checked, so no rule is named
    expect(logged(repo)).toEqual(['pair agent', 'pair rules not checked', 'pair rules not checked', 'pair rules not checked', 'pair heavy run'])
    const own = `node .saen/sessions.mjs claim lead --session ${NONE}`
    await all(bash, repo, [own], [2, claim(`--session must be this session's own id, ${LEAD}`)], { env })
    await all(bash, repo, [`echo x > ${ACTIVE}`, 'git clean -fd',
      `SAEN_GUARD_OVERRIDE="my reason" cp x ${ACTIVE}`], [2, FILE], { env })
    expect(logged(repo)).toHaveLength(5)
    const unlogged = { env: { ...env, SAEN_STATE_DIR: join(repo.root, 'src', 'a.js') } }
    await all(bash, repo, [MAKE], [2, tree(IS_LEAD)], unlogged)
    // the start guard also names why the override was not logged
    const cause = `override not logged: guard-overrides.jsonl: ${join(repo.root, 'src', 'a.js')} is not a folder\n`
    await all(start, repo, [BUILD], [2, cause + agent(IS_LEAD)], unlogged)
  }, 60_000)
})

describe('DW-8: single mode, missing files and a mode that cannot be read', () => {
  const refusedInPair = [MAKE, 'node .saen/broker.mjs run -- x', 'claude -p x', `echo x > ${ACTIVE}`, 'git clean -fd',
    `node .saen/sessions.mjs claim lead --session ${NONE}`]
  it('single mode passes all of it', async () => {
    for (const settings of [{}, { sessions: { mode: 'single' } }]) {
      const repo = lab({ settings, lock: PAIR_FILES.slice(0, 3) })
      await all(bash, repo, refusedInPair, PASS)
      await all(start, repo, [BUILD, general('x', { isolation: 'worktree' })], PASS)
    }
  }, 60_000)
  it('a text with no trigger word starts no process more than without the pair rules', async () => {
    const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
    const counts = []
    for (const without of [[], ['pair-guard.mjs']]) {
      const repo = lab({ settings: { commands: { lint: 'npx eslint .' } }, without, trees: false })
      const [bin, log] = [join(repo.base, 'bin'), join(repo.base, 'calls')]
      put(bin, { git: '' })
      rmSync(join(bin, 'git'))
      writeFileSync(join(bin, 'git'), `#!/bin/sh\necho call >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 })
      const got = []
      for (const c of ['ls', 'git status', 'npm run hello', 'cat README.md', 'echo x > y', 'git add src/a.js',
        'rm src/b.js']) {
        expect(await bash(repo, c, { env: { PATH: `${bin}:${process.env.PATH}` } })).toEqual(PASS)
        got.push([c, existsSync(log) ? readFileSync(log, 'utf8').length : 0])
      }
      counts.push(got)
    }
    expect(counts[0]).toEqual(counts[1])
  }, 60_000)
  it('a pair file that is missing: refused when the lock lists it, else 1.8.2', async () => {
    for (const name of PAIR_FILES.map((path) => path.slice('.saen/'.length))) {
      const listed = lab({ without: [name], lock: [`.saen/${name}`], trees: false })
      await all(start, listed, [BUILD], [2, INTERNAL.agent], { session: WORKER })
      await all(bash, listed, [MAKE, 'node .saen/broker.mjs run -- x'], [2, INTERNAL.command], { session: WORKER })
      rmSync(join(listed.root, '.saen/process-kit.lock.json')) // the default branch's lock still lists it
      await all(bash, listed, [MAKE], [2, INTERNAL.command], { session: WORKER })
    }
    for (const name of ['session-roles.mjs', 'pair-guard.mjs']) {
      const bare = lab({ without: [name, 'sessions.mjs', 'session-guard.mjs'], trees: false })
      await all(start, bare, [BUILD], PASS)
      await all(bash, bare, [MAKE, 'claude -p x'], PASS)
    }
  }, 120_000)
  it('settings in error, or pair with no default ref: refused in every session', async () => {
    const bad = lab({ settings: { sessions: { mode: 'both' } }, trees: false })
    const noRef = lab({ trees: false })
    git(noRef.root, 'branch', '-m', 'main', 'trunk')
    for (const repo of [bad, noRef]) {
      for (const got of [await start(repo, BUILD, { session: WORKER }), await bash(repo, MAKE, { session: WORKER }),
        await bash(repo, 'node .saen/broker.mjs run -- x', { session: WORKER })]) {
        expect(got).toEqual([2, expect.stringMatching(UNREAD_MODE)])
      }
      await all(bash, repo, ['ls', 'git status'], PASS)
      await all(start, repo, [{ subagent_type: 'Explore', prompt: 'x' }], PASS)
    }
  }, 60_000)
})

describe('DW-9: sizes', () => {
  it('pair-guard.mjs and approvals-guard.mjs fit a new file, and name no product', () => {
    for (const name of ['pair-guard.mjs', 'pair-files.mjs', 'approvals-guard.mjs']) {
      const text = readFileSync(join(GUARD_DIR, name), 'utf8')
      expect(text.split('\n').length - 1).toBeLessThanOrEqual(500)
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40960)
    }
    for (const name of ['pair-guard.mjs', 'pair-files.mjs']) {
      const text = readFileSync(join(GUARD_DIR, name), 'utf8')
      expect(text.split('\n').filter((l) => l.length > 120)).toEqual([])
      expect(text).not.toMatch(PRODUCTS)
    }
  })
})

describe('DW-10: who may claim a role, and the reason a refusal gives', () => {
  const run = (rest) => `node .saen/sessions.mjs ${rest}`
  const claimLead = (who, more = '') => run(`claim lead --session ${who}${more}`)
  const claimWorker = (who, more = '') => run(`claim worker --session ${who} --epic 12-demo${more}`)
  const ownId = (who) => claim(`--session must be this session's own id, ${who}`)
  const NOT_MAIN = claim('the lead is a session opened in the main worktree, and this one was not')
  const NOT_EPIC = claim("the worker is a session opened in the worktree on the epic's integration branch, and this " +
    'one was not')
  const HELD = claim('the worker is aaaaaaaa; it is released first')
  const NEVER = claim('a lead or a former lead is never the worker')
  const OPTIONS = claim('claim worker takes --session and --epic only')
  it('while both roles are held', async () => {
    const worker = { session: WORKER }
    await all(bash, pair, [claimLead(NONE, ' --replace')], [2, ownId(WORKER)], worker)
    await all(bash, pair, [claimLead(WORKER, ' --replace')], [2, NOT_MAIN], worker)
    await all(bash, pair, [claimWorker(WORKER)], [2, HELD], worker)
    await all(bash, pair, [claimWorker(WORKER, ' --replace')], [2, OPTIONS], worker)
    await all(bash, pair, [run('release lead')], [2, claim('only the lead releases the lead')], worker)
    await all(bash, pair, [run('release worker'), run('show'),
      run('pointer --epic 12-demo --branch "$B" --handoff x')], PASS, worker)
    await all(bash, pair, [claimWorker(NONE)], [2, HELD], { session: NONE, top: pair.epic })
    await all(bash, pair, [run('release worker'), run('release lead'), claimLead(LEAD)], PASS)
    await all(bash, pair, [run('release worker')], [2, claim('only the worker or the lead releases the worker')],
      { session: NONE })
    await all(bash, pair, [run('release lead')], [2, claim('only the lead releases the lead')], { session: NONE })
    await all(bash, pair, [claimLead(NONE, ' --replace'), run(`claim lead --replace --session ${NONE}`)], PASS,
      { session: NONE })
    await all(bash, pair, [claimLead(FORMER, ' --replace')], PASS, { session: FORMER })
  }, 60_000)
  it('while no worker is named', async () => {
    const repo = lab({ roles: `${L}\n${F}\n` })
    const inEpic = { session: NONE, top: repo.epic }
    await all(bash, repo, [claimWorker(NONE)], PASS, inEpic)
    await all(bash, repo, [claimWorker(NONE, ' --replace'), run(`claim worker --session ${NONE}`)], [2, OPTIONS],
      inEpic)
    await all(bash, repo, [run(`claim worker --session ${NONE} --epic 13-other`)], [2, NOT_EPIC], inEpic)
    await all(bash, repo, [`cd ${repo.root} && ${claimLead(NONE, ' --replace')}`], [2, NOT_MAIN], inEpic)
    // a cleared lead: its project root is the main worktree, whatever folder it goes to
    await all(bash, repo, [claimWorker(NONE), `cd ${repo.epic} && ${claimWorker(NONE)}`], [2, NOT_EPIC],
      { session: NONE })
    await all(bash, repo, [claimLead(NONE, ' --replace')], PASS, { session: NONE })
    for (const session of [LEAD, FORMER]) {
      await all(bash, repo, [claimWorker(session)], [2, NEVER], { session, top: repo.epic })
    }
  }, 60_000)
  it('any other form is refused', async () => {
    const own = claimLead(NONE, ' --replace')
    await all(bash, pair, [
      `echo ${NONE} | xargs node .saen/sessions.mjs claim lead --session`, `echo "${own}" | bash`,
      `node -e "require('child_process').execSync('${own}')"`, `python3 -c "import os; os.system('${own}')"`,
      run('"$V" lead'), run(''), `${own} # ${'x'.repeat(66_000)}`, `cd "$D" && ${own}`,
      run(`claim lead --session ${NONE} --session ${NONE}`),
    ], [2, PLAIN], { session: NONE })
    await all(bash, pair, [run('claim lead --session "$ID"')], [2, ownId(NONE)], { session: NONE })
    for (const c of [`bash -c "${own}"`, `eval "${own}"`, `bash <<'E'\n${own}\nE`]) {
      expect(await bash(pair, c, { session: NONE })).toEqual([2, expect.stringMatching(/this role command is refused/)])
    }
    await all(bash, pair, ['cat .saen/sessions.mjs', 'git log -- .saen/sessions.mjs',
      'git commit -m "fix .saen/sessions.mjs"', 'node --check .saen/sessions.mjs'], PASS, { session: NONE })
  }, 60_000)
})

describe('DW-11: commits outside the worker', () => {
  const MOVES = ['git merge main', 'git cherry-pick main', 'git revert HEAD', 'git am x.patch', 'git rebase main',
    'git pull']
  it('refuses a code commit and the other commit makers on a story or integration branch', async () => {
    const repo = lab()
    for (const dir of [repo.epic, repo.story]) {
      put(dir, { 'src/a.js': 'two\n' })
      git(dir, 'add', 'src/a.js')
      for (const o of [{ cwd: dir }, { cwd: dir, session: NONE }]) {
        await all(bash, repo, ['git commit -m x', ...MOVES], [2, tree(o.session ? NO_ROLE : IS_LEAD)], o)
      }
      await all(bash, repo, [`git -C ${dir} commit -m x`, `cd ${dir} && git commit -m x`], [2, tree(IS_LEAD)])
      await all(bash, repo, ['git merge --abort', 'git rebase --quit'], PASS, { cwd: dir })
      await all(bash, repo, ['git commit -m x', ...MOVES], PASS, { cwd: dir, session: WORKER })
    }
    await all(bash, repo, ['git commit -m x', 'git merge docs/x'], PASS) // main is no story or integration branch
    await all(bash, repo, ['git switch story/12.1-a && git commit -am x'], [2, tree(IS_LEAD)])
  }, 120_000)
  it('passes a commit of epic docs only, of any epic', async () => {
    const repo = lab()
    put(repo.epic, { 'docs/epics/12-demo/README.md': 'a\n', 'docs/epics/13-next/BRIEF.md': 'b\n', 'src/a.js': 'two\n' })
    await all(bash, repo, ['git add docs/epics/12-demo docs/epics/13-next && git commit -m x',
      'git commit -m x docs/epics/12-demo/README.md'], PASS, { cwd: repo.epic })
    await all(bash, repo, ['git commit -am x', 'git add . && git commit -m x',
      'git commit -m x docs/epics/../../src/a.js',
      'git add docs/epics/12-demo src/a.js && git commit -m x'], [2, tree(IS_LEAD)], { cwd: repo.epic })
  }, 60_000)
})

describe('DW-12: the mode and the role are those of the project root', () => {
  it('whatever the cwd, and a git command also in the repo it acts on', async () => {
    const single = lab({ settings: {} })
    const outside = join(pair.base, 'state')
    for (const cwd of [outside, single.root]) {
      await all(start, pair, [BUILD], [2, agent(IS_LEAD)], { cwd })
      await all(bash, pair, [`node ${pair.root}/.saen/broker.mjs run -- x`], [2, heavy(IS_LEAD)], { cwd })
      await all(bash, pair, [`git -C ${pair.root} branch story/12.2-b`], [2, tree(IS_LEAD)], { cwd })
      await all(bash, pair, [`git -C ${pair.root} branch story/12.2-b`], PASS, { cwd, session: WORKER })
    }
    // a session of a single repo has no role in the pair repo
    const there = [`git -C ${pair.root} branch story/12.2-b`, `cd ${pair.root} && git branch story/12.2-b`]
    await all(bash, single, there, [2, tree(NO_ROLE)], { session: NONE })
    await all(bash, single, [`echo x > ${pair.root}/${ACTIVE}`, `git -C ${pair.root} clean -fd`], [2, FILE],
      { session: NONE })
    await all(bash, single, [MAKE, 'node .saen/broker.mjs run -- x'], PASS, { session: NONE })
  }, 60_000)
})

describe('110.3 DW-9: the fail-before command is a heavy run', () => {
  const run = 'node .saen/fail-before.mjs run --epic 12-demo -- npx vitest run {file}'
  it('refuses the lead\'s run, in every spelling, with the existing line', async () => {
    await all(bash, pair, [run, 'node .saen/fail-before.mjs run --all --epic 12-demo -- node {file}',
      `node ${pair.root}/.saen/fail-before.mjs run --epic 12-demo -- node {file}`,
      'SAEN_BROKER=off node .saen/fail-before.mjs run --epic 12-demo -- node {file}',
      "tmux new -d 'node .saen/fail-before.mjs run --epic 12-demo -- node {file}'"], [2, heavy(IS_LEAD)])
    await all(bash, pair, [run], [2, heavy(NO_ROLE)], { session: NONE })
  }, 60_000)
  it('passes the worker\'s run, and calls that run nothing', async () => {
    await all(bash, pair, [run], PASS, { session: WORKER })
    await all(bash, pair, ['node .saen/fail-before.mjs --help', 'node .saen/fail-before.mjs -h',
      'node --check .saen/fail-before.mjs', 'grep run .saen/fail-before.mjs'], PASS)
  }, 60_000)
})

describe('113.9 DW-6: the driver in pair mode', () => {
  const [DRIVER, BUILDER, OTHER] = [5, 6, 7].map(id)
  /** A pair repo whose worker is the driver DRIVER, with BUILDER listed as one of its sessions (sessions.mjs DRIVEN). */
  function driven(listed = [[BUILDER, DRIVER, '12-demo']]) {
    const repo = lab({ roles: `${L}\nWorker: ${DRIVER} | Since: ${TIME} | Epic: 12-demo\n` })
    mkdirSync(join(repo.base, 'state', 'drive'), { recursive: true, mode: 0o700 })
    const lines = listed.map(([session, driver, epic]) => JSON.stringify({ session, driver, epic, time: TIME }))
    writeFileSync(join(repo.base, 'state', 'drive', 'sessions.jsonl'), `${lines.join('\n')}\n`, { mode: 0o600 })
    return repo
  }
  it('the session rule names drive.mjs start as the one opener: start, status, stop and next pass, any other form is refused', async () => {
    const forms = ['start', 'status', 'stop', 'next'].map((verb) => `node .saen/drive.mjs ${verb} --epic 12-demo`)
    await all(bash, pair, forms, PASS)
    await all(bash, pair, forms.slice(0, 1), PASS, { session: NONE })
    await all(bash, pair, ['node .saen/drive.mjs keep --epic 12-demo', 'node .saen/drive.mjs', 'node .saen/drive.mjs run --epic 12-demo',
      `node ${pair.root}/.saen/drive.mjs keep --epic 12-demo`, "tmux new -d 'node .saen/drive.mjs keep --epic 12-demo'"], [2, OPENED])
    await all(bash, pair, ['node .saen/drive.mjs keep --epic 12-demo'], [2, OPENED], { session: WORKER })
  }, 60_000)
  it('a session the worker\'s driver started is the worker, in its own story worktree too', async () => {
    const repo = driven()
    await all(bash, repo, [MAKE, 'npm test'], PASS, { session: BUILDER, top: repo.story })
    await all(bash, repo, [MAKE], PASS, { session: BUILDER, top: repo.root })
  }, 60_000)
  it('break-it: a session not listed, or listed for another driver or epic, has no role', async () => {
    const repo = driven([[BUILDER, OTHER, '12-demo'], [NONE, DRIVER, '13-other']])
    for (const session of [BUILDER, NONE, FORMER]) await all(bash, repo, [MAKE], [2, tree(NO_ROLE)], { session, top: repo.story })
  }, 60_000)
})
