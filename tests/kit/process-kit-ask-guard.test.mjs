/**
 * process-kit-ask-guard.test.mjs: story 109.4, the ask guard (`kit/guard/.saen/ask-guard.mjs`, a PreToolUse hook on
 * `AskUserQuestion`) over 109.1's `session-roles.mjs`.
 *
 * The cases run the script itself, with hook JSON on stdin, in throwaway git repos that hold the guard and the core
 * files it loads, with a throwaway home folder. No session is started.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { askLine, main, NO_ROLE } from '../../kit/guard/.saen/ask-guard.mjs'

const KIT = join(__dirname, '..', '..', 'kit')
const SOURCE = join(KIT, 'guard', '.saen', 'ask-guard.mjs')
const LEAD = '11111111-2222-4333-8444-555555555555'
const WORKER = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const FORMER = '99999999-8888-4777-8666-555555555555'
const OTHER = '12345678-1234-4234-8234-123456789abc'
const T = '2026-12-10T06:00:00Z'
const ASK = 'ask-guard: in pair mode the worker does not ask the owner. Write the question with ' +
  'node .saen/escalate.mjs add --epic 07-seven ... and send the lead the line it prints.\n'
const ASK_NO_ROLE = 'ask-guard: in pair mode only the lead asks the owner; this session has no role. If this is the ' +
  'lead after a clear, claim the lead first (docs/workflow/sessions.md).\n'
const SECRET = 'the text of the question'

const made = []
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true })
})
const temp = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-ask-guard-')))
  made.push(dir)
  return dir
}
const CLEAN = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=/dev/null', ...args],
  { cwd, env: { ...CLEAN, GIT_CONFIG_GLOBAL: '/dev/null' }, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
}
const put = (dir, path, text) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), text)
}

const ROLES = {
  lead: `Lead: ${LEAD} | Since: ${T}`,
  former: `Former lead: ${FORMER} | Until: ${T}`,
  worker: `Worker: ${WORKER} | Since: ${T} | Epic: 07-seven`,
}
const ALL = [ROLES.lead, ROLES.former, ROLES.worker]
const ACTIVE = 'docs/epics/SESSION-ACTIVE.md'

/** A repo on main with the guard and sessions.mode committed; `active` the role lines (null: no file). */
function lab({ mode = 'pair', settings = JSON.stringify({ sessions: { mode } }), active = ALL, roles = true } = {}) {
  const dir = join(temp(), 'repo')
  mkdirSync(join(dir, '.saen'), { recursive: true })
  copyFileSync(SOURCE, join(dir, '.saen', 'ask-guard.mjs'))
  copyFileSync(join(KIT, 'core', '.saen', 'opt-in.mjs'), join(dir, '.saen', 'opt-in.mjs'))
  if (roles) copyFileSync(join(KIT, 'core', '.saen', 'session-roles.mjs'), join(dir, '.saen', 'session-roles.mjs'))
  put(dir, '.saen/process.json', settings)
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'kit')
  if (active !== null) put(dir, ACTIVE, `# Active Session\n${active.join('\n')}\n`)
  return dir
}

const logOf = (id) => `/nowhere/.claude/projects/-work-app/${id}.jsonl`
const payload = (id, extra = {}) => ({
  hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: SECRET }] },
  session_id: id, transcript_path: logOf(id), cwd: '/', ...extra,
})
/** The script run as the hook: [exit code, stdout, stderr]. */
function hook(dir, input, env = {}) {
  const r = spawnSync(process.execPath, [join(dir, '.saen', 'ask-guard.mjs')], {
    cwd: '/', env: { ...CLEAN, HOME: dirname(dir), ...env }, encoding: 'utf8', timeout: 30_000,
    input: typeof input === 'string' ? input : JSON.stringify(input),
  })
  return [r.status, r.stdout, r.stderr]
}
const PASS = [0, '', '']
const REFUSED = [2, '', ASK]
const REFUSED_NO_ROLE = [2, '', ASK_NO_ROLE]

const pair = lab()

describe('109.4 DW-1 the worker does not ask', () => {
  it('the named worker is refused with the ask line and its epic folder', () => {
    expect(hook(pair, payload(WORKER))).toEqual(REFUSED)
  })
  it('a subagent of the worker is the worker', () => {
    const path = `/nowhere/.claude/projects/-work-app/${WORKER}/subagents/agent-a1.jsonl`
    expect(hook(pair, payload(WORKER, { transcript_path: path }))).toEqual(REFUSED)
  })
  it('also with no lead named, and from another worktree of the repo', () => {
    const dir = lab({ active: [ROLES.worker] })
    expect(hook(dir, payload(WORKER))).toEqual(REFUSED)
    const tree = join(dirname(dir), 'tree')
    git(dir, 'worktree', 'add', '-q', '-b', 'feature/epic-07-seven', tree)
    expect(hook(tree, payload(WORKER))).toEqual(REFUSED)
  })
  it('takes no override', () => {
    expect(hook(pair, payload(WORKER), { SAEN_GUARD_OVERRIDE: 'a good reason' })).toEqual(REFUSED)
  })
  it('a transcript_path that is a link: the session is the name of the path, and no log is opened', () => {
    const folder = temp()
    symlinkSync(join(folder, `${LEAD}.jsonl`), join(folder, `${WORKER}.jsonl`)) // the target is not there
    const path = join(folder, `${WORKER}.jsonl`)
    expect(hook(pair, payload(WORKER, { transcript_path: path }))).toEqual(REFUSED)
  })
  it('the folder is escaped and cut to 120 characters (break-it)', () => {
    expect(askLine('07\n\u001b[31m‮x')).toContain('--epic 07\\u{a}\\u{1b}[31m\\u{202e}x ... and')
    expect(askLine('a'.repeat(300))).toContain(`--epic ${'a'.repeat(120)} ... and`)
  })
})

describe('109.4 DW-2 who may ask', () => {
  it('the lead passes, and so does its subagent', () => {
    expect(hook(pair, payload(LEAD))).toEqual(PASS)
    const path = `/nowhere/.claude/projects/-work-app/${LEAD}/subagents/agent-a1.jsonl`
    expect(hook(pair, payload(LEAD, { transcript_path: path }))).toEqual(PASS)
  })
  it('while a lead is named, a session with no role and a former lead are refused with the no-role line', () => {
    expect(hook(pair, payload(OTHER))).toEqual(REFUSED_NO_ROLE)
    expect(hook(pair, payload(FORMER))).toEqual(REFUSED_NO_ROLE)
    expect(ASK_NO_ROLE).toBe(`${NO_ROLE}\n`)
  })
  it('a worker that released its role is refused while a lead is named (break-it)', () => {
    expect(hook(lab({ active: [ROLES.lead] }), payload(WORKER))).toEqual(REFUSED_NO_ROLE)
  })
  it('a call whose session is not known, or whose two ids differ, is not the lead', () => {
    expect(hook(pair, payload('x', { transcript_path: undefined }))).toEqual(REFUSED_NO_ROLE)
    expect(hook(pair, payload(LEAD, { transcript_path: logOf(OTHER) }))).toEqual(REFUSED_NO_ROLE)
  })
  it('while no lead is named, a session with no role passes', () => {
    expect(hook(lab({ active: [ROLES.former, ROLES.worker] }), payload(OTHER))).toEqual(PASS)
  })
  it.each([
    ['single mode', { mode: 'single' }],
    ['no sessions setting', { settings: '{}' }],
    ['no role file', { active: null }],
    ['a role file in error', { active: [...ALL, `Lead: ${OTHER} | Since: ${T}`] }],
    ['a worker line whose epic is not a folder name', { active: [ROLES.lead, `${ROLES.worker}${'x'.repeat(300)}`] }],
    ['settings that are not JSON', { settings: '{' }],
    ['a bad sessions.mode', { mode: 'both' }],
    ['no session-roles.mjs', { roles: false }],
  ])('%s: the worker and a session with no role pass', (_what, options) => {
    const dir = lab(options)
    expect(hook(dir, payload(WORKER))).toEqual(PASS)
    expect(hook(dir, payload(OTHER))).toEqual(PASS)
  })
  it('a payload that is not JSON, not an object, not PreToolUse, or over 1 MiB passes', () => {
    for (const input of ['', '{', 'null', '[]', '"x"']) expect(hook(pair, input)).toEqual(PASS)
    expect(hook(pair, payload(WORKER, { hook_event_name: 'PostToolUse' }))).toEqual(PASS)
    const big = payload(WORKER, { tool_input: { text: 'x'.repeat(1024 * 1024) } })
    expect(hook(pair, big)).toEqual(PASS)
  })
  it('stdin that does not end within 5 s passes', async () => {
    const started = Date.now()
    const child = spawn(process.execPath, [join(pair, '.saen', 'ask-guard.mjs')], { cwd: '/', env: CLEAN })
    let said = ''
    child.stderr.on('data', (chunk) => { said += chunk })
    child.stdin.write(JSON.stringify(payload(WORKER))) // and no end
    const code = await new Promise((done) => child.on('exit', done))
    expect([code, said]).toEqual([0, ''])
    expect(Date.now() - started).toBeGreaterThanOrEqual(4900)
  }, 30_000)
  it('another tool name passes, whatever its case or spaces, and loads and reads nothing', async () => {
    for (const name of ['Bash', 'askuserquestion', 'AskUserQuestion ', undefined]) {
      const touched = []
      const code = await main([], {
        stdin: async () => Buffer.from(JSON.stringify(payload(WORKER, { tool_name: name }))),
        err: (text) => touched.push(text), repo: () => touched.push('repo'), roles: async () => touched.push('roles'),
      })
      expect([code, touched]).toEqual([0, []])
    }
  })
})

describe('109 review A M2, M3: a session opened outside the main worktree never asks', () => {
  const inTree = (options) => {
    const dir = lab(options)
    const tree = join(dirname(dir), 'tree')
    git(dir, 'worktree', 'add', '-q', '-b', 'feature/epic-07-seven', tree)
    return { dir, tree }
  }
  it.each([
    ['the role file is gone', null],
    ['it holds one bad role line', [...ALL, `Lead: ${OTHER} | Since: ${T}`]],
    ['it names the worker the lead', [`Lead: ${WORKER} | Since: ${T}`]],
    ['it names nobody', []],
  ])('%s', (_what, active) => {
    const { dir, tree } = inTree({ active })
    expect(hook(tree, payload(WORKER))).toEqual(REFUSED_NO_ROLE)
    if (active?.length !== 1) expect(hook(dir, payload(LEAD))).toEqual(PASS) // the lead is never blocked by the file
  })
  it('single mode and a mode that cannot be read pass there too', () => {
    for (const mode of ['single', 'both']) expect(hook(inTree({ mode }).tree, payload(WORKER))).toEqual(PASS)
  })
})

describe('109.4 DW-3 what it prints and how long it takes', () => {
  it('never the question; under 2 s for a refusal', () => {
    const started = performance.now()
    const [code, out, err] = hook(pair, payload(WORKER))
    const ms = Math.round(performance.now() - started)
    console.log(`ask-guard: one refusal took ${ms} ms`)
    expect(code).toBe(2)
    expect(out + err).not.toContain(SECRET)
    expect(ms).toBeLessThan(2000)
  })
})

describe('109.4 DW-6 the file', () => {
  it('is at most 500 lines and 40,960 bytes, with lines of at most 120 characters', () => {
    const bytes = readFileSync(SOURCE)
    const lines = bytes.toString().split('\n')
    expect(bytes.length).toBeLessThanOrEqual(40_960)
    expect(lines.length).toBeLessThanOrEqual(500)
    expect(lines.filter((line) => line.length > 120)).toEqual([])
  })
})
