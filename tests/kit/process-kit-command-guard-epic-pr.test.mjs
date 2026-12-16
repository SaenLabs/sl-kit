/**
 * process-kit-command-guard-epic-pr.test.mjs — story 106.22 DW-8: the command guard refuses `gh pr create` on an epic
 * integration branch (`feature/epic-*`) while `release-report.mjs check` for that epic fails.
 *
 * Each test makes a throwaway repo with the kit's core files and the guard in `.saen/`, as a repo with both layers
 * has them, and sends the guard hook JSON on stdin. No command is run.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const KIT = join(__dirname, '..', '..', 'kit')
const GUARD = join(KIT, 'guard', '.saen', 'command-guard.mjs')
const CORE = join(KIT, 'core', '.saen')
const EPIC = '106-kit'
// Epic 112 (DW-4, R89): approvals, epic-PR and main refusals end with the owner-away words.
const AWAY = 'Only the owner can pass this. Tell the owner in your next message with this line, then go on with the stories that are not blocked. Do not set SAEN_GUARD_OVERRIDE for the owner.'
// Story 112.38: an owner-only refusal also asks for one push to the owner (alerts.ownerPush, on by default).
const PUSH = 'Send the owner one push notification now if this session has a tool for it, naming what waits, once for each wait, with no private text.'
const WAITS = `command-guard: the epic PR waits for the release report and the owner's answers\n${AWAY}\n`
const NO_REPORT = `release-report: no report for ${EPIC}: run release-report.mjs first\n`
const RUNS = 'd="${CLAUDE_PROJECT_DIR:-$PWD}"; test -f "$d/.saen/agent-runs.mjs" || exit 0; exec node "$d/.saen/agent-runs.mjs"'
const HOOKS = { hooks: { SubagentStop: [{ hooks: [{ type: 'command', command: RUNS }] }], SessionEnd: [{ hooks: [{ type: 'command', command: RUNS }] }] } }
const MAIN = { time: '2026-12-08T10:00:00.000Z', agentId: 's1', agentType: 'main', stage: null, model: 'claude-opus-4', inTokens: 1, outTokens: 1, cacheRead: 0, cacheWrite: 0, minutes: 1 }

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
const gitIn = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.email=kit@test', '-c', 'user.name=kit', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' })
  expect(r.status, r.stderr).toBe(0)
}
/** A repo with both layers on `branch`; `ready`: the report, every row answered, is committed too. */
function epicRepo(ready, branch = `feature/epic-${EPIC}`) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-guard-epic-pr-')))
  scratch.push(root)
  const saen = join(root, '.saen')
  mkdirSync(saen)
  for (const name of readdirSync(CORE).filter((n) => n.endsWith('.mjs'))) copyFileSync(join(CORE, name), join(saen, name))
  copyFileSync(GUARD, join(saen, 'command-guard.mjs'))
  // review A H2: the guard reads the PR's head with check-gate.mjs prHead, loaded through approvals-guard.mjs
  for (const name of ['approvals-guard.mjs', 'approvals-git.mjs', 'guard-timing.mjs', 'override-first.mjs']) copyFileSync(join(dirname(GUARD), name), join(saen, name))
  const file = (path, text) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  file('.saen/process.json', '{}')
  file('.claude/settings.json', JSON.stringify(HOOKS))
  file(`docs/epics/${EPIC}/_evidence/agent-runs.jsonl`, `${JSON.stringify(MAIN)}\n`)
  if (ready) file('docs/releases/1.8.0.md', `**Epics in this release:** \`${EPIC}\`\n\n| # | Proposal | Answer |\n|---|---|---|\n| 1 | a | refuse |\n`)
  gitIn(root, 'init', '-q', '-b', branch)
  gitIn(root, 'add', '-A')
  gitIn(root, 'commit', '-qm', 'epic')
  const state = join(root, 'state')
  mkdirSync(state, { mode: 0o700 })
  return { root, state, script: join(saen, 'command-guard.mjs') }
}
const payload = (command) => JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } })
/** The guard of that repo, started in its top folder with only these variables (and PATH). */
function inRepo(repo, command, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [repo.script], {
      cwd: repo.root,
      env: { PATH: process.env.PATH, HOME: repo.root, SAEN_STATE_DIR: repo.state, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c) => (stdout += c))
    child.stderr.on('data', (c) => (stderr += c))
    child.on('error', reject)
    child.on('close', (status) => resolve({ status, stdout, stderr }))
    child.stdin.end(payload(command))
  })
}
async function results(repo, commands, env) {
  const got = []
  for (const c of commands) {
    const r = await inRepo(repo, c, env)
    got.push([c, r.status, r.stdout, r.stderr])
  }
  return got
}
const want = (commands, status, stderr) => commands.map((c) => [c, status, '', stderr])

const CREATE = ['gh pr create --fill', 'GH_HOST=x FOO=1 gh pr create --title x --body y', 'node .saen/broker.mjs run --class builder -- gh pr create',
  'env X=1 gh pr create', 'git status && gh pr create -B main', 'npx gh pr create', 'echo "$(gh pr create)"', "bash -c 'gh pr create'"]
const OTHER = ['gh pr list', 'gh pr view 3', 'echo gh pr create', 'gh issue create', 'git status', "echo 'gh pr create'", 'ls']

describe('DW-8: the epic PR waits for the release report', () => {
  it('on feature/epic-* while the check fails: exit 2 with its lines and the guard line; other commands pass', async () => {
    const repo = epicRepo(false)
    expect(await results(repo, CREATE)).toEqual(want(CREATE, 2, `${PUSH}\n${NO_REPORT}${WAITS}`))
    expect(await results(repo, OTHER)).toEqual(want(OTHER, 0, ''))
  }, 120_000)
  it('once the check passes, gh pr create passes', async () => {
    expect(await results(epicRepo(true), CREATE)).toEqual(want(CREATE, 0, ''))
  }, 120_000)
  it('a story branch, or any branch not feature/epic-*, is never refused', async () => {
    for (const branch of ['story/106.22', 'main', 'feature/106-kit']) expect(await results(epicRepo(false, branch), CREATE.slice(0, 2)), branch).toEqual(want(CREATE.slice(0, 2), 0, ''))
  }, 120_000)
  it('SAEN_GUARD_OVERRIDE=<reason> passes and is logged as in 106.9; an unreadable or short one does not', async () => {
    const repo = epicRepo(false)
    const log = join(repo.state, 'guard-overrides.jsonl')
    expect(await results(repo, ['SAEN_GUARD_OVERRIDE="the owner opens it" gh pr create'])).toEqual(want(['SAEN_GUARD_OVERRIDE="the owner opens it" gh pr create'], 0, ''))
    expect(await results(repo, ['gh pr create'], { SAEN_GUARD_OVERRIDE: 'from the hook env' })).toEqual(want(['gh pr create'], 0, ''))
    const logged = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(logged.map((l) => [l.pattern, l.reason])).toEqual([['gh pr create', 'the owner opens it'], ['gh pr create', 'from the hook env']])
    expect(statSync(log).mode & 0o777).toBe(0o600)
    const bad = ['SAEN_GUARD_OVERRIDE="$WHY" gh pr create', 'SAEN_GUARD_OVERRIDE=ab gh pr create']
    expect(await results(repo, bad)).toEqual(want(bad, 2, `${PUSH}\n${NO_REPORT}${WAITS}`))
  }, 120_000)
  it('the guard alone (no release-report.mjs beside it) decides as before', async () => {
    const repo = epicRepo(false)
    rmSync(join(repo.root, '.saen', 'release-report.mjs'))
    expect(await results(repo, CREATE.slice(0, 2))).toEqual(want(CREATE.slice(0, 2), 0, ''))
  }, 60_000)
})

describe('PR review B M8: the gate checks the head branch the command names, with the repo\'s own prefix', () => {
  it('from main: `--head <epic branch>`, `-H`, and `cd <the epic worktree> &&` are refused while the check fails', async () => {
    const repo = epicRepo(false)
    gitIn(repo.root, 'checkout', '-q', '-b', 'main') // the session's folder is on main
    const wt = `${repo.root}-wt`
    gitIn(repo.root, 'worktree', 'add', '-q', wt, `feature/epic-${EPIC}`) // the epic branch's worktree
    scratch.push(wt)
    const cases = [`gh pr create --head feature/epic-${EPIC} --fill`, `gh pr create -H feature/epic-${EPIC}`, `gh pr create --head=owner:feature/epic-${EPIC}`, `cd ${wt} && gh pr create --fill`]
    expect(await results(repo, cases)).toEqual(want(cases, 2, `${PUSH}\n${NO_REPORT}${WAITS}`))
    expect(await results(repo, ['gh pr create --fill', 'gh pr create --head story/1'])).toEqual(want(['gh pr create --fill', 'gh pr create --head story/1'], 0, ''))
  }, 120_000)
  it('integrationBranch epic/{NN}-{slug}: that prefix is the epic branch', async () => {
    const repo = epicRepo(false, `epic/${EPIC}`)
    writeFileSync(join(repo.root, '.saen', 'process.json'), JSON.stringify({ integrationBranch: 'epic/{NN}-{slug}' }))
    gitIn(repo.root, 'commit', '-qam', 'settings')
    expect(await results(repo, ['gh pr create --fill'])).toEqual(want(['gh pr create --fill'], 2, `${PUSH}\n${NO_REPORT}${WAITS}`))
  }, 120_000)
})
