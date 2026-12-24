/**
 * process-kit-speed-budget.test.mjs: story 112.11 part b (DW-2 to DW-5, DW-7): the kit's own speed budgets.
 *
 * The approvals check on the generated fixture (500 mockups, a 500 MB session log with the owner's records in its last
 * 5 MB, tests/fixtures/budget/) must end in under 2 s with no cache and with a warm one. Each per-command guard check
 * has a budget, at most half its limit, written in BUDGETS beside the limit. The test reads the kit's list of wanted
 * hook entries (HOOKS in watchman-rules.mjs): a PreToolUse or PostToolUse script with no budget fails by name. A time
 * is the median of 3 runs; a miss prints the check, its three times, the median and the budget, then fails. A disk
 * with no room for the fixture fails with that reason; nothing here skips.
 *
 * Every time is real wall-clock time of a started process, so a machine under heavy load can fail a budget for that
 * reason alone: the message then shows all three times, and the load average is printed beside them.
 *
 * DW-7 (1.9.0, ruling R36, plan review #13): proved by structure, not by time. In a repo holding the attention store and
 * the status file of 112.6b, both made unreadable (mode 000), each per-command hook gives the same output and exit as in
 * a repo without them: a hook that reads either one fails here by name.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import {
  appendFileSync, chmodSync, existsSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs'
import { loadavg, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { HOOKS } from '../../kit/core/.saen/watchman-rules.mjs'
import { checkRoom, makeBudgetFixture } from '../fixtures/budget/make-budget-fixture.mjs'

const KIT = join(__dirname, '..', '..', 'kit')
const RUNS = 3
const APPROVALS_BUDGET_MS = 2000

/**
 * One row for each script the kit runs on every tool call: the limit it works to (milliseconds: the guard's own
 * time limit, or the git timeout it works under) and its budget, at most half of that limit. A script that is a hook
 * entry (HOOKS) and has no row here fails DW-4. pair-guard.mjs is a library of command-guard.mjs and
 * agent-start-guard.mjs, so its budget is the time of command-guard in a pair-mode repo.
 */
const BUDGETS = Object.freeze({
  'command-guard.mjs': { limitMs: 8000, budgetMs: 2000 },
  'agent-start-guard.mjs': { limitMs: 8000, budgetMs: 2000 },
  'pair-guard.mjs': { limitMs: 8000, budgetMs: 2000 },
  'ask-guard.mjs': { limitMs: 3000, budgetMs: 1000 },
  'agent-lock.mjs': { limitMs: 3000, budgetMs: 1000 },
  'agent-lock-launch.mjs': { limitMs: 3000, budgetMs: 1000 }, // 1.9.7: the watch's entries run it (it runs agent-lock.mjs)
  'brief-warning.mjs': { limitMs: 3000, budgetMs: 1000 },
  'context-watch.mjs': { limitMs: 3000, budgetMs: 1000 }, // 112.8's PostToolUse hook
})

const median = (times) => [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)]
const ms = (n) => `${Math.round(n)} ms`

/** The failure text of a budget missed (or null): the check, its times, their median and the budget. */
function missText(name, times, budgetMs) {
  const m = median(times)
  if (m <= budgetMs) return null
  return `speed budget missed: ${name}: median of ${times.length} runs ${ms(m)} (${times.map(ms).join(', ')}), budget ${ms(budgetMs)}; ` +
    `load average at the time ${loadavg().map((n) => n.toFixed(2)).join(' ')}`
}
const within = (name, times, budgetMs) => {
  const text = missText(name, times, budgetMs)
  if (text) throw new Error(text)
}

/** The scripts of the hook rows of PreToolUse and PostToolUse that BUDGETS has no row for. */
const unbudgeted = (hooks, budgets) => [...new Set(hooks
  .filter((row) => row.event === 'PreToolUse' || row.event === 'PostToolUse')
  .map((row) => row.script))].filter((script) => !Object.hasOwn(budgets, script))

/** `times` runs of `run()` (milliseconds each). */
function timed(run, times = RUNS) {
  const out = []
  for (let i = 0; i < times; i++) {
    const start = performance.now()
    run()
    out.push(performance.now() - start)
  }
  return out
}

const CLEAN = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
const scratch = []
const lockedPaths = []
afterAll(() => {
  for (const path of lockedPaths.reverse()) chmodSync(path, path.endsWith('repo') ? 0o700 : 0o600) // the folder first
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true })
})
const temp = (prefix) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(dir)
  return dir
}
function git(cwd, args, env = {}) {
  const r = spawnSync('git', ['-c', 'user.name=budget', '-c', 'user.email=budget@example.invalid', '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=/dev/null', ...args], { cwd, env: { ...CLEAN, GIT_CONFIG_GLOBAL: '/dev/null', ...env }, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout
}
const put = (root, path, text) => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}

// ── DW-2: the approvals check on the generated fixture ───────────────────────────────────────────────────────────

const typedLine = (text, time) => `${JSON.stringify({
  type: 'user', origin: { kind: 'human' }, timestamp: time, message: { role: 'user', content: text },
})}\n`

/**
 * Makes the fixture repo ready for the approvals check: the kit's core scripts, `approvals.since`, a README whose three
 * records quote real owner messages of the log (two are added at its end, in order), the epic committed before those
 * messages, and a default ref. Returns the fixture, with the paths the check needs.
 */
function approvalsFixture() {
  // its own base folder: the generator removes old folders of its prefix in its base, which must not reach another test file's
  const fixture = makeBudgetFixture({ base: temp('kit-speed-budget-base-') }) // a disk with no room throws here with its reason: the test fails, never skips
  try {
    const { repo, epic, log } = fixture
    cpSync(join(KIT, 'core', '.saen'), join(repo, '.saen'), { recursive: true })
    put(repo, '.saen/process.json', JSON.stringify({ approvals: { since: '2026-11-01' } }))
    appendFileSync(log, typedLine('The screens look good', '2026-12-01T09:01:30.000Z') +
      typedLine('Ready to implement, go build it', '2026-12-01T09:03:00.000Z'))
    const record = (key, words) => `- **${key}**: 2026-12-01, the owner: "${words}"`
    const readme = join(repo, epic, 'README.md')
    writeFileSync(readme, `${readFileSync(readme, 'utf8')}\n## Approvals\n\n${[
      record('Plan approved', 'Approve plan, mockups, build all'),
      record('UI approved', 'The screens look good'),
      record('Ready to implement', 'Ready to implement, go build it'),
    ].join('\n')}\n`)
    const when = { GIT_COMMITTER_DATE: '2026-11-30T09:00:00Z', GIT_AUTHOR_DATE: '2026-11-30T09:00:00Z' }
    git(repo, ['add', '-A'], when)
    git(repo, ['commit', '-q', '--amend', '-m', 'fixture epic'], when)
    git(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
    git(repo, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'])
    return fixture
  } catch (error) {
    fixture.remove()
    throw error
  }
}

/** One run of `approvals.mjs check` on the fixture, with `state` as its state folder. */
function approvalsRun(f, state) {
  const r = spawnSync(process.execPath, ['.saen/approvals.mjs', 'check', f.epic, '--transcript', f.log], {
    cwd: f.repo, env: { ...CLEAN, GIT_CONFIG_GLOBAL: '/dev/null', SAEN_STATE_DIR: state, HOME: f.root }, encoding: 'utf8', timeout: 60_000,
  })
  return r
}

describe('DW-2 the approvals check on 500 mockups and a 500 MB session log', () => {
  it('ends in under 2 s with no cache (a new state folder for each run) and with a warm cache', () => {
    const f = approvalsFixture()
    try {
      let n = 0
      const state = () => join(f.root, `state-${n++}`)
      const verdicts = []
      const cold = timed(() => verdicts.push(approvalsRun(f, state())))
      const warmState = state()
      verdicts.push(approvalsRun(f, warmState)) // fills the cache; not timed
      const warm = timed(() => verdicts.push(approvalsRun(f, warmState)))
      for (const r of verdicts) {
        expect(r.stdout, r.stderr).toContain('approvals: approved') // real work was done: the epic is approved
        expect(r.status).toBe(0)
      }
      within('approvals check, no cache', cold, APPROVALS_BUDGET_MS)
      within('approvals check, warm cache', warm, APPROVALS_BUDGET_MS)
    } finally {
      f.remove()
    }
  }, 180_000)
})

// ── DW-3, DW-7: the per-command guard checks ─────────────────────────────────────────────────────────────────────

const ROOT_LEAD = '11111111-2222-4333-8444-555555555555'
const SINCE = '2026-12-10T06:00:00Z'
const STORY = 'docs/epics/42-demo/stories/STORY-42.1-first.md'

/**
 * A repo on main with the kit's core and guard scripts in .saen/, one epic with one story, and `mode` in
 * .saen/process.json. `stores` adds the attention store and the status file of 112.6b (contract C8: under the state
 * folder's check-records/attention/<repo id>/), then makes both and their folder unreadable (mode 000).
 */
function guardLab({ mode = 'single', stores = false } = {}) {
  const base = temp('kit-speed-budget-')
  const repo = join(base, 'repo')
  const state = join(base, 'state')
  mkdirSync(join(repo, '.saen'), { recursive: true })
  for (const layer of ['core', 'guard']) {
    for (const name of readdirSync(join(KIT, layer, '.saen'))) copyFileSync(join(KIT, layer, '.saen', name), join(repo, '.saen', name))
  }
  put(repo, '.saen/process.json', JSON.stringify({ sessions: { mode } }))
  put(repo, 'docs/epics/42-demo/README.md', '# Epic 42: demo\n')
  put(repo, STORY, '# Story 42.1: first\n\n## Goal\n\nBuild it.\n\n## Done When\n\n- [ ] done\n')
  const locked = []
  if (stores) {
    const dir = join(state, 'check-records', 'attention', 'repo')
    const item = JSON.stringify({ time: '2026-12-10T06:00:00Z', id: 'a1', epic: '42-demo', story: '42.1', reason: 'agent-idle',
      what: 'w', why: 'y', recommend: 'r', cleared: null, by: 'watchman' })
    put(dir, '42-demo.jsonl', `${item}\n`)
    put(dir, '42-demo-status.md', '# Status\n\nagent 42.1: idle\n')
    locked.push(join(dir, '42-demo.jsonl'), join(dir, '42-demo-status.md'), dir)
  }
  mkdirSync(state, { recursive: true })
  if (mode === 'pair') {
    put(repo, 'docs/epics/SESSION-ACTIVE.md', `# Active Session\nLead: ${ROOT_LEAD} | Since: ${SINCE}\n`)
  }
  git(repo, ['init', '-q', '-b', 'main'])
  git(repo, ['add', '-A'])
  git(repo, ['commit', '-q', '-m', 'kit'])
  for (const path of locked) chmodSync(path, 0o000) // the files first, then their folder
  return { base, repo, state, locked }
}

const payload = (lab, tool, toolInput, event = 'PreToolUse') => JSON.stringify({
  hook_event_name: event, tool_name: tool, tool_input: toolInput, cwd: lab.repo,
})

/** For each budgeted script: [lab flavour, tool call] -> the hook's stdin text. */
const CALLS = {
  'command-guard.mjs': { mode: 'single', input: (lab) => payload(lab, 'Bash', { command: 'git status --short' }) },
  'pair-guard.mjs': { mode: 'pair', script: 'command-guard.mjs', input: (lab) => payload(lab, 'Bash', { command: 'git status --short' }) },
  'agent-start-guard.mjs': {
    mode: 'single', input: (lab) => payload(lab, 'Agent', { subagent_type: 'Explore', prompt: 'look at the code' }),
  },
  'ask-guard.mjs': {
    mode: 'single', input: (lab) => payload(lab, 'AskUserQuestion', { questions: [{ question: 'Which one?', options: [] }] }),
  },
  'agent-lock.mjs': { mode: 'single', input: (lab) => payload(lab, 'Bash', { command: 'git status --short' }) },
  'agent-lock-launch.mjs': { mode: 'single', args: ['watch'], input: (lab) => JSON.stringify({ ...JSON.parse(payload(lab, 'Bash', { command: 'git status --short' }, 'PostToolUse')), tool_use_id: 'toolu_budget' }) },
  'context-watch.mjs': {
    mode: 'single', input: (lab) => payload(lab, 'Bash', { command: 'git status --short' }, 'PostToolUse'),
  },
  'brief-warning.mjs': {
    mode: 'single', input: (lab) => payload(lab, 'Write', { file_path: join(lab.repo, STORY), content: 'x' }, 'PostToolUse'),
  },
}

/** One run of a budgeted hook in `lab`: the result of the started process. */
function hookRun(name, lab) {
  const call = CALLS[name]
  return spawnSync(process.execPath, [join(lab.repo, '.saen', call.script ?? name), ...(call.args ?? [])], {
    cwd: lab.repo, input: call.input(lab), encoding: 'utf8', timeout: 30_000,
    env: { ...CLEAN, GIT_CONFIG_GLOBAL: '/dev/null', HOME: lab.base, SAEN_STATE_DIR: lab.state },
  })
}

/** The budgeted scripts that exist in the kit now: a row for a hook another story adds (context-watch.mjs, 112.8) is run once that script is in the kit. */
const RUNNABLE = Object.keys(BUDGETS).filter((name) => ['core', 'guard'].some((layer) =>
  existsSync(join(KIT, layer, '.saen', CALLS[name].script ?? name))))

const labs = {}
const labOf = (mode, stores = false) => {
  const key = `${mode}-${stores}`
  if (!labs[key]) {
    labs[key] = guardLab({ mode, stores })
    lockedPaths.push(...labs[key].locked)
  }
  return labs[key]
}

describe('DW-3 each per-command guard check has a budget, at most half its limit', () => {
  it('every budget is at most half of its limit, written beside it', () => {
    for (const [name, row] of Object.entries(BUDGETS)) {
      expect(row.budgetMs, `${name}: budget ${row.budgetMs} ms over half of the limit ${row.limitMs} ms`).toBeLessThanOrEqual(row.limitMs / 2)
      expect(row.budgetMs).toBeGreaterThan(0)
    }
    expect(Object.keys(BUDGETS).sort()).toEqual(
      ['agent-lock-launch.mjs', 'agent-lock.mjs', 'agent-start-guard.mjs', 'ask-guard.mjs', 'brief-warning.mjs', 'command-guard.mjs', 'context-watch.mjs', 'pair-guard.mjs'])
  })

  it.each(RUNNABLE)('%s runs within its budget (median of 3 runs, after one warm-up run)', (name) => {
    const lab = labOf(CALLS[name].mode)
    const first = hookRun(name, lab) // warm-up: the files are read from disk once
    expect([0, 2], `${name} did not run: ${first.stderr}`).toContain(first.status)
    const times = timed(() => hookRun(name, lab))
    within(name, times, BUDGETS[name].budgetMs)
  })
})

describe('RUNNABLE holds every budgeted script but those a later story adds', () => {
  it('only context-watch.mjs (112.8) may be missing', () => {
    expect(Object.keys(BUDGETS).filter((name) => !RUNNABLE.includes(name)).filter((name) => name !== 'context-watch.mjs')).toEqual([])
  })
})

describe('DW-4 a hook script with no budget fails by name', () => {
  it('every PreToolUse and PostToolUse script of the kit list has a budget', () => {
    expect(unbudgeted(HOOKS, BUDGETS), 'a per-command hook has no speed budget in BUDGETS').toEqual([])
  })

  it('the check names a script with no budget', () => {
    const extra = [...HOOKS, { event: 'PreToolUse', script: 'new-guard.mjs', matcher: 'Bash', layer: 'guard', file: 'repo' }]
    expect(unbudgeted(extra, BUDGETS)).toEqual(['new-guard.mjs'])
    expect(unbudgeted([{ event: 'PostToolUse', script: 'later.mjs' }], {})).toEqual(['later.mjs'])
  })

  it('the events it reads are only the per-command ones: a session-level script needs no budget', () => {
    expect(unbudgeted([{ event: 'Stop', script: 'session-guard.mjs' }, { event: 'SessionStart', script: 'x.mjs' }], {})).toEqual([])
  })
})

describe('DW-5 a budget missed prints the check, its time and its budget, then fails', () => {
  it('the text names the check, the three times, their median and the budget', () => {
    const text = missText('command-guard.mjs', [3100, 2900, 3300], 2000)
    expect(text).toContain('command-guard.mjs')
    expect(text).toContain('median of 3 runs 3100 ms')
    expect(text).toContain('3100 ms, 2900 ms, 3300 ms')
    expect(text).toContain('budget 2000 ms')
    expect(() => within('command-guard.mjs', [3100, 2900, 3300], 2000)).toThrow(/speed budget missed: command-guard\.mjs/)
  })

  it('the median decides: one slow run does not fail a budget, two do', () => {
    expect(missText('x', [100, 100, 9000], 2000)).toBeNull()
    expect(missText('x', [100, 9000, 9000], 2000)).not.toBeNull()
  })

  it('a disk with no room for the fixture fails with that reason; it does not skip', () => {
    const base = temp('kit-speed-budget-room-')
    expect(() => checkRoom(base, Number.MAX_SAFE_INTEGER)).toThrow(/no room for the budget fixture in .*bytes free.*needed/)
    expect(() => makeBudgetFixture({ base, mockups: 1, logBytes: Number.MAX_SAFE_INTEGER })).toThrow(/no room for the budget fixture/)
    expect(readdirSync(base)).toEqual([]) // nothing left behind
  })
})

describe('DW-7 no per-command hook reads the attention store or the status file (R36)', () => {
  /** The result of a run with the lab's folder name taken out, so two labs compare. */
  const shape = (r, lab) => ({
    status: r.status, stdout: r.stdout.replaceAll(lab.base, '<lab>'), stderr: r.stderr.replaceAll(lab.base, '<lab>'),
  })

  it('the lab with the stores holds both, and they cannot be read', () => {
    const lab = labOf('single', true)
    expect(lab.locked).toHaveLength(3)
    for (const path of lab.locked.slice(0, 2)) {
      expect(() => readFileSync(path), `${path} is still readable: a run as the super-user cannot prove DW-7`).toThrow(/EACCES|EPERM/)
    }
    expect(() => readdirSync(lab.locked[2])).toThrow(/EACCES|EPERM/)
  })

  it.each(RUNNABLE)('%s gives the same output and exit with the unreadable stores as without them', (name) => {
    const [plain, locked] = [labOf(CALLS[name].mode, false), labOf(CALLS[name].mode, true)]
    const [without, withStores] = [hookRun(name, plain), hookRun(name, locked)]
    expect(without.status, `${name} did not run: ${without.stderr}`).not.toBeNull()
    expect(shape(withStores, locked), `${name} changed with the attention store and the status file in place: it reads one of them`)
      .toEqual(shape(without, plain))
  })
})
