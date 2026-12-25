/**
 * process-kit-usage-so-far.test.mjs — story 110.5: the main session's usage so far, and one reader of the token log.
 *
 * `node .saen/agent-runs.mjs so-far --epic <folder> [--session <id>]` writes a main line for a running session; each
 * later main line (so-far's or the session end's) has `after` and counts only what came after the line before. The
 * mark in the git common folder is shared by the repo's worktrees. usage.mjs and release-report.mjs read the lines
 * with usage-lines.mjs's reader, so so-far, more work, so-far and session end add up to one count of the whole log.
 *
 * Each case makes a throwaway git repo (HOME and the git config isolated), copies the kit scripts into its `.saen`
 * as a kit sync would, and writes a synthetic session transcript under a throwaway home's `.claude/projects`. The
 * hook and the command run through main() with a system of their own (the home, the session variable, the clock);
 * usage.mjs runs through its main(), release-report.mjs from its file. No real transcript or home is read.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync, appendFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cleanup, scratch } from '../fixtures/cli/helpers.mjs'

afterAll(cleanup)

const KIT = fileURLToPath(new URL('../../kit/', import.meta.url))
// every core script, as a sync has them: release-report.mjs loads many of them (kit 1.8.5)
const SCRIPTS = [['guard', 'agent-runs.mjs'],
  ...readdirSync(join(KIT, 'core', '.saen')).filter((name) => name.endsWith('.mjs')).map((name) => ['core', name])]
const TEMPLATE = join(KIT, 'core', 'docs', 'epics', '_release-report-template.md')
const EPIC = '9-sample'
const LOG = `docs/epics/${EPIC}/_evidence/agent-runs.jsonl`
const SESSION = '0a1b2c3d-1111-4222-8333-444455556666'
const OTHER = '0a1b2c3d-9999-4222-8333-444455556666'
const MODEL = 'claude-opus-x'
const NOW = '2026-12-11T12:00:00.000Z'
const TODAY_KEYS = ['time', 'agentId', 'agentType', 'stage', 'branch', 'model', 'models', 'inTokens', 'outTokens', 'cacheRead',
  'cacheWrite', 'minutes', 'start', 'end'] // models: kit 1.9.8 (119.18)

const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
const GIT_PATH = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
const GIT_BIN = scratch('usage-so-far-git-')
symlinkSync(GIT_PATH, join(GIT_BIN, 'git'))

function git(dir, home, ...args) {
  const r = spawnSync('git', [...IDENTITY, ...args], {
    cwd: dir, encoding: 'utf8', env: { PATH: GIT_BIN, HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' },
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

const t = (minute, second = 0, ms = 0) => new Date(Date.UTC(2026, 11, 11, 10, minute, second, ms)).toISOString()
const usage = (input, output, read, write) => ({ input_tokens: input, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: write })

/**
 * A repo with the kit scripts in .saen, the epic folder committed, a release template and settings; `home` holds the
 * session logs. `transcript(items)` writes the session's log; `more(items)` adds to it.
 */
function world({ branch = 'feature/epic-9-sample' } = {}) {
  const dir = realpathSync(scratch('usage-so-far-'))
  const home = join(dir, 'home')
  const repo = join(dir, 'repo')
  mkdirSync(home)
  mkdirSync(join(repo, 'docs', 'epics', EPIC, 'stories'), { recursive: true })
  git(repo, home, 'init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'docs', 'epics', EPIC, 'README.md'), '# Epic 9\n')
  mkdirSync(join(repo, 'docs', 'epics'), { recursive: true })
  copyFileSync(TEMPLATE, join(repo, 'docs', 'epics', '_release-report-template.md'))
  mkdirSync(join(repo, '.saen'))
  writeFileSync(join(repo, '.saen', 'process.json'), `${JSON.stringify({ schemaVersion: 1 }, null, 2)}\n`)
  git(repo, home, 'add', '-A')
  git(repo, home, 'commit', '-q', '-m', 'first')
  install(repo)
  const w = { dir, home, repo, branch, session: SESSION }
  w.logPath = (tree = repo, session = SESSION) => {
    const folder = join(home, '.claude', 'projects', tree.replace(/[^A-Za-z0-9]/g, '-'))
    mkdirSync(folder, { recursive: true })
    return join(folder, `${session}.jsonl`)
  }
  w.line = (item) => JSON.stringify({ cwd: repo, gitBranch: w.branch, sessionId: SESSION, ...item })
  w.transcript = (items, path = w.logPath()) => {
    writeFileSync(path, `${items.map(w.line).join('\n')}\n`)
    return path
  }
  w.more = (items, path = w.logPath()) => appendFileSync(path, `${items.map(w.line).join('\n')}\n`)
  return w
}

/** The kit scripts copied into a tree's .saen, as a sync would (a script the kit does not have is left out). */
function install(tree) {
  mkdirSync(join(tree, '.saen'), { recursive: true })
  for (const [layer, name] of SCRIPTS) {
    if (existsSync(join(KIT, layer, '.saen', name))) copyFileSync(join(KIT, layer, '.saen', name), join(tree, '.saen', name))
  }
}

const user = (time) => ({ type: 'user', timestamp: time, message: { role: 'user', content: 'go on' } })
const said = (id, time, figures, model = MODEL) => ({ type: 'assistant', timestamp: time, message: { id, model, usage: usage(...figures) } })

/** The system the scripts get in a test: the throwaway home, the session variable, the clock, captured output. */
function systemOf(SYSTEM, w, over = {}) {
  const out = []
  const err = []
  const system = {
    ...SYSTEM,
    now: () => Date.parse(NOW),
    readInput: async () => '',
    env: { CLAUDE_CODE_SESSION_ID: w.session },
    roles: { uid: () => (typeof process.getuid === 'function' ? process.getuid() : null), home: () => w.home },
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    ...over,
  }
  return { system, out, err }
}

/** `agent-runs.mjs so-far <args>` in `tree`, through main(). */
async function soFar(w, args = ['--epic', EPIC], { tree = w.repo, ...over } = {}) {
  const { main, SYSTEM } = await import(pathToFileURL(join(tree, '.saen', 'agent-runs.mjs')).href)
  const { system, out, err } = systemOf(SYSTEM, w, over)
  const code = await main(['so-far', ...args], system)
  return { code, out: out.join(''), err: err.join('') }
}

/** The SessionEnd hook in `tree`, through main(). */
async function sessionEnd(w, { tree = w.repo, path = w.logPath(), session = w.session, ...over } = {}) {
  const { main, SYSTEM } = await import(pathToFileURL(join(tree, '.saen', 'agent-runs.mjs')).href)
  const input = JSON.stringify({ session_id: session, transcript_path: path, cwd: tree, hook_event_name: 'SessionEnd', reason: 'other' })
  const { system, err } = systemOf(SYSTEM, w, { readInput: async () => input, ...over })
  const code = await main([], system)
  return { code, err: err.join('') }
}

const logLines = (tree, rel = LOG) => {
  const path = join(tree, rel)
  return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
}

/** usage.mjs --json in `tree`: the lead row. */
async function usageLead(tree) {
  const { main, SYSTEM } = await import(pathToFileURL(join(tree, '.saen', 'usage.mjs')).href)
  const out = []
  const code = await main([EPIC, '--json'], { ...SYSTEM, out: (text) => out.push(text), err: () => {} })
  expect(code).toBe(0)
  const result = JSON.parse(out.join(''))
  return { lead: result.stages.find((row) => row.stage === 'lead'), skipped: result.skipped, stories: result.stories }
}

/** release-report.mjs --print in `w.repo`: the `**all**` row of the token log's main-session table, as numbers. */
function reportMain(w, extra = []) {
  const r = spawnSync(process.execPath, [join(w.repo, '.saen', 'release-report.mjs'), ...extra], {
    cwd: w.repo,
    encoding: 'utf8',
    env: { PATH: GIT_BIN, HOME: w.home, XDG_CONFIG_HOME: w.home, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C', SAEN_STATE_DIR: join(w.dir, 'state') },
    timeout: 60_000,
  })
  return r
}
function mainRows(w, status = 0) {
  const r = reportMain(w, ['--version', '1.5.0', '--epic', EPIC, '--print'])
  expect(r.status, r.stderr).toBe(status) // 1 when a line could not be read
  const table = (r.stdout.split('#### From the token log (`agentType: main` lines)')[1] ?? '').split('\n## ')[0]
  const rows = table.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| Model ')).map((l) => l.slice(2, -2).split(' | '))
  const unread = r.stdout.split('## What could not be read')[1] ?? ''
  return { rows, unread }
}

/** The figures of a transcript counted as one: the sums the test wrote, by kind. */
const total = (...figures) => figures.reduce((sum, f) => sum.map((n, i) => n + f[i]), [0, 0, 0, 0])

// ── DW-1 ─────────────────────────────────────────────────────────────────────

describe('110.5 DW-1: so-far writes a main line of a running session to the epic\'s token log', () => {
  it('writes one main line with CLAUDE_CODE_SESSION_ID, and with --session when the variable is not set', async () => {
    const w = world()
    w.transcript([user(t(0)), said('m1', t(1), [1, 2, 3, 4]), user(t(2))])
    const r = await soFar(w)
    expect(r, r.err).toMatchObject({ code: 0, err: '' })
    expect(r.out).toBe(`agent-runs: wrote the usage so far (the session's first line) to ${LOG}\n`)
    const lines = logLines(w.repo)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ agentId: SESSION, agentType: 'main', stage: null, model: MODEL, inTokens: 1, outTokens: 2, cacheRead: 3, cacheWrite: 4 })

    const v = world()
    v.transcript([user(t(0)), said('m1', t(1), [1, 2, 3, 4]), user(t(2))])
    const given = await soFar(v, ['--epic', `docs/epics/${EPIC}/`, '--session', SESSION], { env: {} })
    expect(given.code, given.err).toBe(0)
    expect(logLines(v.repo)).toHaveLength(1)
  })

  it('with neither the variable nor --session, or a bad argument: the usage, exit 2, nothing written', async () => {
    const w = world()
    w.transcript([user(t(0)), said('m1', t(1), [1, 2, 3, 4]), user(t(2))])
    const usageText = 'usage: node .saen/agent-runs.mjs so-far --epic <folder> [--session <id>]\n'
    for (const [args, env] of [
      [['--epic', EPIC], {}],
      [['--epic', EPIC], { CLAUDE_CODE_SESSION_ID: '' }],
      [['--epic', EPIC, '--session', 'not-a-session'], {}],
      [['--epic', '../x'], { CLAUDE_CODE_SESSION_ID: SESSION }],
      [['--epic', EPIC, '--epic', EPIC], { CLAUDE_CODE_SESSION_ID: SESSION }],
      [['--epic'], { CLAUDE_CODE_SESSION_ID: SESSION }],
      [[], { CLAUDE_CODE_SESSION_ID: SESSION }],
    ]) {
      const r = await soFar(w, args, { env })
      expect({ code: r.code, out: r.out }, JSON.stringify(args)).toEqual({ code: 2, out: '' })
      expect(r.err.endsWith(usageText), r.err).toBe(true)
    }
    expect(existsSync(join(w.repo, LOG))).toBe(false)
  })

  it('release-report.mjs check no longer says `no main-session line` once so-far has run', async () => {
    const w = world()
    const runs = 'd="${CLAUDE_PROJECT_DIR:-$PWD}"; test -f "$d/.saen/agent-runs.mjs" || exit 0; exec node "$d/.saen/agent-runs.mjs"'
    const hook = [{ hooks: [{ type: 'command', command: runs, timeout: 30 }] }]
    mkdirSync(join(w.repo, '.claude'))
    writeFileSync(join(w.repo, '.claude', 'settings.json'), JSON.stringify({ hooks: { SubagentStop: hook, SessionEnd: hook } }))
    mkdirSync(join(w.repo, 'docs', 'releases'))
    writeFileSync(join(w.repo, 'docs', 'releases', '1.8.0.md'), `# Release report: 1.8.0\n\n**Epics in this release:** \`${EPIC}\`\n\n## Proposed changes\n\n| # | Proposal | Evidence | Where (kit, repo workflow, skill, check) | Answer |\n|---|---|---|---|---|\n| 1 | a | e | repo workflow | refuse |\n`)
    git(w.repo, w.home, 'add', '-A')
    git(w.repo, w.home, 'commit', '-q', '-m', 'settings')
    mkdirSync(join(w.repo, 'docs', 'epics', EPIC, '_evidence'))
    const build = { time: t(0), agentId: 'a1', agentType: 'sl-builder', stage: 'build', model: 'claude-sonnet-x', inTokens: 1, outTokens: 1, cacheRead: 1, cacheWrite: 1, minutes: 1 }
    writeFileSync(join(w.repo, LOG), `${JSON.stringify(build)}\n`)
    const check = () => reportMain(w, ['check', '--version', '1.8.0', '--epic', EPIC])
    const before = check()
    expect(before.stdout).toContain(`release-report: no main-session line for ${EPIC}`)

    w.transcript([user(t(0)), said('m1', t(1), [1, 2, 3, 4]), user(t(2))])
    expect((await soFar(w)).code).toBe(0)
    const after = check()
    expect(after.stdout, after.stderr).not.toContain('no main-session line')
    expect(after.status, after.stdout).toBe(0)
  })
})

// ── DW-2 ─────────────────────────────────────────────────────────────────────

describe('110.5 DW-2: the first line has today\'s keys; a later one has `after` and counts only what came after', () => {
  it('first line: exactly today\'s keys; second: `after` = the first line\'s end, only messages that started later', async () => {
    const w = world()
    // m2 is the message running so-far: no user line follows it, so it is left for the next line
    w.transcript([user(t(0)), said('m1', t(1), [10, 20, 30, 40]), user(t(2)), said('m2', t(3), [1, 1, 1, 1])])
    const first = await soFar(w)
    expect(first.code, first.err).toBe(0)
    const [one] = logLines(w.repo)
    expect(Object.keys(one)).toEqual(TODAY_KEYS)
    expect(one).toMatchObject({ inTokens: 10, outTokens: 20, cacheRead: 30, cacheWrite: 40, start: t(0), end: t(2, 59, 999) })

    // m2 ends with its larger figures; m1 gets a late line (its first line is before `after`: not counted again)
    w.more([said('m2', t(4), [2, 5, 7, 9]), said('m1', t(4, 30), [99, 99, 99, 99]), user(t(5)), said('m3', t(6), [100, 200, 300, 400]), user(t(7))])
    const second = await soFar(w)
    expect(second.out).toBe(`agent-runs: wrote the usage so far (after ${one.end}) to ${LOG}\n`)
    const [, two] = logLines(w.repo)
    expect(Object.keys(two)).toEqual([...TODAY_KEYS, 'after'])
    expect(two).toMatchObject({ after: one.end, inTokens: 102, outTokens: 205, cacheRead: 307, cacheWrite: 409, start: t(3), end: t(7) })
  })

  it('the session end after so-far: also `after`, and it takes the message so-far left out', async () => {
    const w = world()
    w.transcript([user(t(0)), said('m1', t(1), [10, 20, 30, 40]), user(t(2)), said('m2', t(3), [1, 1, 1, 1])])
    await soFar(w)
    const ended = await sessionEnd(w)
    expect(ended).toEqual({ code: 0, err: '' })
    const [one, two] = logLines(w.repo)
    expect(two).toMatchObject({ after: one.end, inTokens: 1, outTokens: 1, cacheRead: 1, cacheWrite: 1, start: t(3), end: t(3) })
  })
})

// ── DW-3 ─────────────────────────────────────────────────────────────────────

describe('110.5 DW-3: so-far, more work, so-far, session end add up to one count, per model, in both readers', () => {
  it('the three lines sum to the whole transcript in usage.mjs and in release-report.mjs', async () => {
    const w = world()
    const f = { m1: [10, 20, 30, 40], m2: [1, 2, 3, 4], m3: [100, 200, 300, 400], m4: [5, 6, 7, 8] }
    w.transcript([user(t(0)), said('m1', t(1), f.m1), user(t(2))])
    expect((await soFar(w)).code).toBe(0)
    w.more([said('m2', t(3), f.m2), user(t(4))])
    expect((await soFar(w)).code).toBe(0)
    w.more([said('m3', t(5), f.m3), user(t(6)), said('m4', t(7), f.m4, 'claude-sonnet-x')])
    expect((await sessionEnd(w)).code).toBe(0)
    const lines = logLines(w.repo)
    expect(lines.map((l) => l.after === undefined)).toEqual([true, false, false])

    // the whole transcript at once: the sums, and the one model the hook names (the last message's)
    const [inT, outT, read, write] = total(f.m1, f.m2, f.m3, f.m4)
    const { lead } = await usageLead(w.repo)
    expect(lead).toMatchObject({ agents: 1, output: outT, newInput: inT + write, cacheRead: read })

    const { rows, unread } = mainRows(w)
    expect(unread).toContain('Nothing: every input was read.')
    // one row a model; Lines counts the session's entries after the reader (one a model)
    const byModel = Object.fromEntries(rows.map((cells) => [cells[0], cells.slice(1).map(Number)]))
    const opus = total(f.m1, f.m2) // the two so-far lines name the model of their last message
    const sonnet = total(f.m3, f.m4) // the session end's names m4's
    expect(byModel[MODEL]).toEqual([1, opus[0] + opus[1] + opus[3], opus[2]])
    expect(byModel['claude-sonnet-x']).toEqual([1, sonnet[0] + sonnet[1] + sonnet[3], sonnet[2]])
    expect(byModel['**all**']).toEqual([2, inT + outT + write, read])
  })
})

// ── DW-4 ─────────────────────────────────────────────────────────────────────

describe('110.5 DW-4: a session ended, resumed and ended again is counted once; a cleared session has its own first line', () => {
  it('session end, resume, session end: one count in usage.mjs and in release-report.mjs', async () => {
    const w = world()
    w.transcript([user(t(0)), said('m1', t(1), [10, 20, 30, 40]), user(t(2))])
    expect(await sessionEnd(w)).toEqual({ code: 0, err: '' })
    w.more([user(t(10)), said('m2', t(11), [1, 2, 3, 4]), user(t(12))]) // resumed: the same id, the same transcript
    expect(await sessionEnd(w)).toEqual({ code: 0, err: '' })
    const [one, two] = logLines(w.repo)
    expect(one.after).toBeUndefined()
    expect(two).toMatchObject({ after: one.end, inTokens: 1, outTokens: 2, cacheRead: 3, cacheWrite: 4 })

    const { lead } = await usageLead(w.repo)
    expect(lead).toMatchObject({ agents: 1, output: 22, newInput: 11 + 44, cacheRead: 33 })
    const { rows } = mainRows(w)
    expect(rows.find((cells) => cells[0] === '**all**')).toEqual(['**all**', '1', String(11 + 22 + 44), '33'])
  })

  it('a cleared session: a new id, its own first line with no `after`', async () => {
    const w = world()
    w.transcript([user(t(0)), said('m1', t(1), [10, 20, 30, 40]), user(t(2))])
    await sessionEnd(w)
    const fresh = w.logPath(w.repo, OTHER)
    w.transcript([user(t(20)), said('n1', t(21), [1, 1, 1, 1]), user(t(22))], fresh)
    expect(await sessionEnd(w, { path: fresh, session: OTHER })).toEqual({ code: 0, err: '' })
    const [, two] = logLines(w.repo)
    expect(two).toMatchObject({ agentId: OTHER, inTokens: 1 })
    expect(Object.keys(two)).toEqual(TODAY_KEYS)
  })
})

// ── DW-5 ─────────────────────────────────────────────────────────────────────

describe('110.5 DW-5: nothing new since the last line', () => {
  it('so-far writes no line, says so, exit 0; a session end writes none either', async () => {
    const w = world()
    w.transcript([user(t(0)), said('m1', t(1), [10, 20, 30, 40]), user(t(2))])
    await soFar(w)
    const [one] = logLines(w.repo)
    const again = await soFar(w)
    expect(again).toEqual({ code: 0, out: `agent-runs: nothing new since ${one.end}; no line was written\n`, err: '' })
    w.more([user(t(3))]) // a user line is no message
    expect((await soFar(w)).out).toContain('nothing new since')
    const ended = await sessionEnd(w)
    expect(ended).toEqual({ code: 0, err: `agent-runs: nothing new since ${one.end}; nothing was logged\n` })
    expect(logLines(w.repo)).toHaveLength(1)
  })
})

// ── DW-6 ─────────────────────────────────────────────────────────────────────

describe('110.5 DW-6: the mark in the git common folder, shared by the worktrees; the search when it is gone', () => {
  it('so-far in the epic\'s worktree, then the session end in the main checkout: only what came after', async () => {
    const w = world({ branch: 'main' }) // a branch that names no epic: the session end goes to the mark's epic
    const tree = join(w.dir, 'tree')
    git(w.repo, w.home, 'worktree', 'add', '-q', '-b', 'feature/epic-9-sample', tree)
    install(tree)
    const path = w.logPath(tree)
    w.transcript([user(t(0)), said('m1', t(1), [10, 20, 30, 40]), user(t(2))], path)
    const r = await soFar(w, ['--epic', EPIC], { tree })
    expect(r.code, r.err).toBe(0)
    const [one] = logLines(tree)
    expect(existsSync(join(w.repo, '.git', 'saen-agent-runs', `${SESSION}.json`))).toBe(true)
    w.more([said('m2', t(3), [1, 2, 3, 4]), user(t(4))], path)
    expect(await sessionEnd(w, { tree: w.repo, path })).toEqual({ code: 0, err: '' })
    const lines = logLines(w.repo)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ after: one.end, inTokens: 1, outTokens: 2, cacheRead: 3, cacheWrite: 4 })
    expect(logLines(tree)).toHaveLength(1)
  })

  it('the mark deleted, or unreadable: the session\'s last line is found in the repo\'s logs', async () => {
    for (const spoil of [(mark) => rmSync(mark), (mark) => writeFileSync(mark, '{not json'), (mark) => writeFileSync(mark, '{"v":1,"end":"soon"}')]) {
      const w = world()
      w.transcript([user(t(0)), said('m1', t(1), [10, 20, 30, 40]), user(t(2))])
      await soFar(w)
      spoil(join(w.repo, '.git', 'saen-agent-runs', `${SESSION}.json`))
      w.more([said('m2', t(3), [1, 2, 3, 4]), user(t(4))])
      expect(await sessionEnd(w)).toEqual({ code: 0, err: '' })
      const [one, two] = logLines(w.repo)
      expect(two).toMatchObject({ after: one.end, inTokens: 1, outTokens: 2 })
    }
  })

  it('no mark and no line of the session in any log: a full first line', async () => {
    const w = world()
    w.transcript([user(t(0)), said('m1', t(1), [10, 20, 30, 40]), user(t(2))])
    mkdirSync(join(w.repo, '.git', 'saen-agent-runs'))
    writeFileSync(join(w.repo, '.git', 'saen-agent-runs', `${SESSION}.json`), 'garbage')
    mkdirSync(join(w.repo, 'docs', 'epics', EPIC, '_evidence'))
    writeFileSync(join(w.repo, LOG), `${JSON.stringify({ time: t(0), agentId: OTHER, agentType: 'main', stage: null, model: MODEL, inTokens: 1, outTokens: 1, cacheRead: 1, cacheWrite: 1, minutes: 1, start: t(0), end: t(30) })}\n`)
    const r = await soFar(w)
    expect(r.out).toContain("(the session's first line)")
    const [, mine] = logLines(w.repo)
    expect(Object.keys(mine)).toEqual(TODAY_KEYS)
    expect(mine).toMatchObject({ agentId: SESSION, inTokens: 10 })
  })
})

// ── DW-8 ─────────────────────────────────────────────────────────────────────

describe('110.5 DW-8: the session\'s log is found by findSessionLog', () => {
  it('a log of another repo, a link, or no log: exit 1 with the reason, nothing written', async () => {
    const w = world()
    const elsewhere = join(w.home, '.claude', 'projects', '-somewhere-else')
    mkdirSync(elsewhere, { recursive: true })
    w.transcript([user(t(0)), said('m1', t(1), [1, 2, 3, 4]), user(t(2))], join(elsewhere, `${SESSION}.jsonl`))
    const other = await soFar(w)
    expect(other).toEqual({ code: 1, out: '', err: "agent-runs: the session's log: not a session of this repo; nothing was written\n" })

    const real = join(w.dir, 'real.jsonl')
    w.transcript([user(t(0)), said('m1', t(1), [1, 2, 3, 4]), user(t(2))], real)
    rmSync(join(elsewhere, `${SESSION}.jsonl`))
    symlinkSync(real, w.logPath())
    const link = await soFar(w)
    expect(link).toMatchObject({ code: 1, out: '' })
    expect(link.err).toMatch(/^agent-runs: the session's log: not found; nothing was written\n$/)

    rmSync(w.logPath())
    expect(await soFar(w)).toEqual({ code: 1, out: '', err: "agent-runs: the session's log: not found; nothing was written\n" })
    expect(existsSync(join(w.repo, LOG))).toBe(false)
    expect(existsSync(join(w.repo, '.git', 'saen-agent-runs', `${SESSION}.json`))).toBe(false)
  })

  it('an epic folder that is missing or a link: exit 1, nothing written', async () => {
    const w = world()
    w.transcript([user(t(0)), said('m1', t(1), [1, 2, 3, 4]), user(t(2))])
    expect(await soFar(w, ['--epic', '8-missing'])).toEqual({ code: 1, out: '', err: 'agent-runs: docs/epics/8-missing is not a real folder; nothing was written\n' })
    symlinkSync(join(w.repo, 'docs', 'epics', EPIC), join(w.repo, 'docs', 'epics', '7-link'))
    expect((await soFar(w, ['--epic', '7-link'])).code).toBe(1)
    expect(existsSync(join(w.repo, LOG))).toBe(false)
  })
})

// ── the break-it list ────────────────────────────────────────────────────────

describe('110.5 break-it', () => {
  it('two commands at once: the second waits for the lock and sees the first one\'s mark', async () => {
    const w = world()
    w.transcript([user(t(0)), said('m1', t(1), [10, 20, 30, 40]), user(t(2)), said('m2', t(3), [1, 2, 3, 4]), user(t(4))])
    const marks = join(w.repo, '.git', 'saen-agent-runs')
    mkdirSync(join(marks, `${SESSION}.lock`), { recursive: true })
    let waits = 0
    const sleep = () => {
      waits += 1
      // the first command finishes: its mark is written, its lock let go
      writeFileSync(join(marks, `${SESSION}.json`), JSON.stringify({ v: 1, end: t(2), epic: EPIC }))
      rmSync(join(marks, `${SESSION}.lock`), { recursive: true })
    }
    const r = await soFar(w, ['--epic', EPIC], { sleep })
    expect(r.code, r.err).toBe(0)
    expect(waits).toBe(1)
    expect(logLines(w.repo)[0]).toMatchObject({ after: t(2), inTokens: 1, outTokens: 2 })
    expect(existsSync(join(marks, `${SESSION}.lock`))).toBe(false)
  })

  it('a lock that stays held: so-far exits 1 and the hook exits 0, nothing written (DW-9)', async () => {
    const w = world()
    w.transcript([user(t(0)), said('m1', t(1), [10, 20, 30, 40]), user(t(2))])
    mkdirSync(join(w.repo, '.git', 'saen-agent-runs', `${SESSION}.lock`), { recursive: true })
    let clock = Date.parse(NOW)
    const over = { now: () => (clock += 3000), sleep: () => {} }
    const r = await soFar(w, ['--epic', EPIC], over)
    expect(r).toEqual({ code: 1, out: '', err: 'agent-runs: the session lock is held by another writer; nothing was written\n' })
    const ended = await sessionEnd(w, over)
    expect(ended).toEqual({ code: 0, err: 'agent-runs: the session lock is held by another writer; nothing was logged\n' })
    expect(existsSync(join(w.repo, LOG))).toBe(false)
  })

  it('a transcript that shrank, or a mark later than its last line: nothing subtracted, no line, the reason', async () => {
    const w = world()
    w.transcript([user(t(0)), said('m1', t(1), [10, 20, 30, 40]), user(t(2))])
    mkdirSync(join(w.repo, '.git', 'saen-agent-runs'))
    writeFileSync(join(w.repo, '.git', 'saen-agent-runs', `${SESSION}.json`), JSON.stringify({ v: 1, end: t(30), epic: EPIC }))
    const why = `the transcript ends before the last line's end (${t(30)}): it shrank, or the mark is wrong`
    expect(await soFar(w)).toEqual({ code: 1, out: '', err: `agent-runs: ${why}; nothing was written\n` })
    expect(await sessionEnd(w)).toEqual({ code: 0, err: `agent-runs: ${why}; nothing was logged\n` })
    expect(existsSync(join(w.repo, LOG))).toBe(false)
  })

  it('a hand-written `after` that is not a time: named as skipped by both readers, not added', async () => {
    const w = world()
    mkdirSync(join(w.repo, 'docs', 'epics', EPIC, '_evidence'))
    const main = (over) => ({ time: t(0), agentId: SESSION, agentType: 'main', stage: null, model: MODEL, inTokens: 1, outTokens: 2, cacheRead: 3, cacheWrite: 4, minutes: 1, start: t(0), end: t(1), ...over })
    writeFileSync(join(w.repo, LOG), [main({}), main({ after: 'yesterday', inTokens: 50 })].map((l) => JSON.stringify(l)).join('\n') + '\n')
    const { lead, skipped } = await usageLead(w.repo)
    expect(skipped).toEqual([{ line: 2, why: 'after is not an ISO time' }])
    expect(lead).toMatchObject({ agents: 1, newInput: 5 })
    const { rows, unread } = mainRows(w, 1)
    expect(unread).toContain(`docs/epics/${EPIC}/_evidence/agent-runs.jsonl line 2: after is not an ISO time: skipped`)
    expect(rows.find((cells) => cells[0] === '**all**')).toEqual(['**all**', '1', '7', '3'])
  })

  it('one message on several transcript lines counts once, with its largest figures', async () => {
    const w = world()
    w.transcript([user(t(0)), said('m1', t(1), [1, 5, 0, 0]), said('m1', t(1, 1), [1, 9, 2, 0]), said('m1', t(1, 2), [1, 7, 0, 3]), user(t(2))])
    await soFar(w)
    expect(logLines(w.repo)[0]).toMatchObject({ inTokens: 1, outTokens: 9, cacheRead: 2, cacheWrite: 3 })
  })
})

describe('110.5: usage-lines.mjs', () => {
  it('stays within 500 lines and 40,960 bytes; importing runs nothing', async () => {
    const path = join(KIT, 'core', '.saen', 'usage-lines.mjs')
    const text = readFileSync(path, 'utf8')
    expect(text.split('\n').length).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40960)
    const module = await import(pathToFileURL(path).href)
    expect(typeof module.mergeRuns).toBe('function')
    expect(dirname(path)).toBe(join(KIT, 'core', '.saen'))
  })
})

describe('fix pass A (security review L12): the mark is written through a new file of a random name', () => {
  it('a link planted at the old guessable name <mark>.<pid>.new is never followed', async () => {
    const { writeMark, readMark } = await import(pathToFileURL(join(KIT, 'core', '.saen', 'usage-lines.mjs')).href)
    const common = scratch('usage-mark-')
    const victim = join(common, 'victim.txt')
    writeFileSync(victim, 'keep\n')
    mkdirSync(join(common, 'saen-agent-runs'), { mode: 0o700 })
    symlinkSync(victim, join(common, 'saen-agent-runs', `${SESSION}.json.${process.pid}.new`))
    expect(writeMark(common, SESSION, NOW, EPIC)).toBe(true)
    expect(readFileSync(victim, 'utf8')).toBe('keep\n')
    expect(readMark(common, SESSION)).toEqual({ end: NOW, epic: EPIC })
  })
})
