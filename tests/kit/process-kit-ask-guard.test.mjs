/**
 * process-kit-ask-guard.test.mjs: story 109.4, the ask guard (`kit/guard/.saen/ask-guard.mjs`, a PreToolUse hook on
 * `AskUserQuestion`) over 109.1's `session-roles.mjs`; story 110.14, a question the owner answered in the session is
 * not asked again (over `approvals-transcript.mjs`).
 *
 * The cases run the script itself, with hook JSON on stdin, in throwaway git repos that hold the guard and the core
 * files it loads, with a throwaway home folder. No session is started.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import {
  appendFileSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, closeSync, readFileSync,
  readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync, writeSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { askLine, main, NO_ROLE } from '../../kit/guard/.saen/ask-guard.mjs'

const KIT = join(__dirname, '..', '..', 'kit')
const SOURCE = join(KIT, 'guard', '.saen', 'ask-guard.mjs')
const TRANSCRIPT = join(KIT, 'core', '.saen', 'approvals-transcript.mjs')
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
function lab({
  mode = 'pair', settings = JSON.stringify({ sessions: { mode } }), active = ALL, roles = true, transcript = true,
} = {}) {
  const dir = join(temp(), 'repo')
  mkdirSync(join(dir, '.saen'), { recursive: true })
  copyFileSync(SOURCE, join(dir, '.saen', 'ask-guard.mjs'))
  copyFileSync(join(KIT, 'core', '.saen', 'opt-in.mjs'), join(dir, '.saen', 'opt-in.mjs'))
  if (transcript) copyFileSync(TRANSCRIPT, join(dir, '.saen', 'approvals-transcript.mjs'))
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

// ── story 110.14: a question is asked once ──

const QUESTION = 'Which plan do we take?'
const ANSWER = 'the answer text of the owner'
const ASKED = (k, time = '2026-12-10T06:01:00Z') => `ask-guard: question ${k} was answered earlier in this session ` +
  `(${time}); use that answer, or ask what is still open in other words\n`
const asks = (id, questions, extra = {}) => ({
  type: 'assistant', timestamp: '2026-12-10T06:00:00.000Z', ...extra,
  message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'AskUserQuestion',
    input: { questions: questions.map((question) => ({ question, header: 'Q', options: [] })) } }] },
})
const answers = (id, given, extra = {}) => ({
  type: 'user', timestamp: '2026-12-10T06:01:00.000Z', ...extra,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'answered' }] },
  ...(given === null ? {} : { toolUseResult: { answers: given } }),
})
const typed = (text, origin = { kind: 'human' }) => ({
  type: 'user', timestamp: '2026-12-10T06:02:00.000Z', origin, message: { role: 'user', content: text },
})
/** A session log `<folder>/<id>.jsonl` with these lines. */
function sessionLog(lines, id = LEAD, folder = temp()) {
  const path = join(folder, `${id}.jsonl`)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, lines.map((line) => `${typeof line === 'string' ? line : JSON.stringify(line)}\n`).join(''))
  return path
}
const answered = (q = QUESTION, extra = {}) => [asks('toolu_1', [q]), answers('toolu_1', { [q]: ANSWER }, extra)]
const STATE = { SAEN_STATE_DIR: temp() }
const ask = (dir, path, questions = [QUESTION], id = LEAD) => hook(dir, askPayload(path, questions, id), STATE)
const single = lab({ mode: 'single' })

/** main() in this process, over the kit's own approvals-transcript.mjs; `given` overrides the system. */
async function inProcess(dir, input, given = {}) {
  const said = []
  const code = await main([], {
    stdin: async () => Buffer.from(typeof input === 'string' ? input : JSON.stringify(input)),
    err: (text) => said.push(text),
    repo: () => dir,
    roles: () => import(pathToFileURL(join(dir, '.saen', 'session-roles.mjs')).href),
    transcript: () => import(pathToFileURL(TRANSCRIPT).href),
    cacheDir: async () => null,
    ...given,
  })
  return [code, said.join('')]
}
const askPayload = (path, questions = [QUESTION], id = LEAD) =>
  payload(id, { transcript_path: path, tool_input: { questions: questions.map((question) => ({ question })) } })

describe('110.14 DW-1 an answered question is refused', () => {
  it('the same question again: exit 2 and the line, which never holds the question or the answer', () => {
    const path = sessionLog(answered())
    const [code, out, err] = ask(single, path)
    expect([code, out, err]).toEqual([2, '', ASKED(1)])
    expect(err).not.toContain(QUESTION)
    expect(err).not.toContain(ANSWER)
  })
  it('a question that was answered with typed text ("Other") counts as answered (break-it)', () => {
    const path = sessionLog([asks('toolu_1', [QUESTION]), answers('toolu_1', { [QUESTION]: 'something I typed' })])
    expect(ask(single, path)).toEqual([2, '', ASKED(1)])
  })
  it('a question not asked before passes', () => {
    expect(ask(single, sessionLog(answered()), ['Which screen comes first?'])).toEqual(PASS)
  })
})

describe('110.14 DW-2 the match is on normalised text', () => {
  const quoted = 'Is “plan A” the one?'
  it('case, curly quotes and white space are the same question', () => {
    const path = sessionLog(answered(quoted))
    expect(ask(single, path, ['  is "PLAN a"\tthe   ONE?  '])).toEqual([2, '', ASKED(1)])
  })
  it('another word is another question', () => {
    const path = sessionLog(answered(quoted))
    expect(ask(single, path, ['Is "plan B" the one?'])).toEqual(PASS)
    expect(ask(single, path, ['Change the answer to "plan A" the one?'])).toEqual(PASS)
  })
  it('with several questions in one call, the first answered one is named by its number', () => {
    const path = sessionLog([
      asks('toolu_1', ['First?', 'Second?']), answers('toolu_1', { 'First?': 'a', 'Second?': 'b' }),
    ])
    expect(ask(single, path, ['Something new?', 'second?', 'First?'])).toEqual([2, '', ASKED(2)])
  })
})

describe('110.14 DW-3 what is no answer', () => {
  it('a question asked and dismissed (no toolUseResult.answers) passes', () => {
    const path = sessionLog([asks('toolu_1', [QUESTION]), answers('toolu_1', null)])
    expect(ask(single, path)).toEqual(PASS)
  })
  it('an answer in another session\'s log passes', () => {
    const folder = temp()
    sessionLog(answered(), OTHER, folder)
    const mine = sessionLog([typed('go on')], LEAD, folder)
    expect(ask(single, mine)).toEqual(PASS)
  })
  it('a peer\'s line, a subagent\'s line and the owner\'s typed text are no answer', () => {
    const by = (extra) => answers('toolu_1', { [QUESTION]: ANSWER }, extra)
    for (const extra of [{ origin: { kind: 'peer' } }, { isSidechain: true }, { agentId: 'a1' }]) {
      expect(ask(single, sessionLog([asks('toolu_1', [QUESTION]), by(extra)]))).toEqual(PASS)
    }
    expect(ask(single, sessionLog([asks('toolu_1', [QUESTION], { isSidechain: true }), by()]))).toEqual(PASS)
    expect(ask(single, sessionLog([typed(QUESTION), typed(QUESTION, { kind: 'peer' })]))).toEqual(PASS)
  })
})

describe('110.14 DW-4 single and pair mode', () => {
  it('holds in single mode and, after the pair rules, for the lead in pair mode', () => {
    expect(ask(single, sessionLog(answered()))).toEqual([2, '', ASKED(1)])
    expect(ask(pair, sessionLog(answered()))).toEqual([2, '', ASKED(1)])
  })
  it('in pair mode the worker is still refused with today\'s line first', () => {
    expect(ask(pair, sessionLog(answered(), WORKER), [QUESTION], WORKER)).toEqual(REFUSED)
    expect(ask(pair, sessionLog(answered(), OTHER), [QUESTION], OTHER)).toEqual(REFUSED_NO_ROLE)
  })
  it('a subagent\'s call reads the main session\'s log', () => {
    const folder = temp()
    sessionLog(answered(), LEAD, folder)
    const sub = join(folder, LEAD, 'subagents', 'agent-a1.jsonl')
    mkdirSync(dirname(sub), { recursive: true })
    writeFileSync(sub, `${JSON.stringify(typed('nothing here'))}\n`)
    expect(ask(single, sub)).toEqual([2, '', ASKED(1)])
    expect(ask(pair, sub)).toEqual([2, '', ASKED(1)])
  })
})

describe('110.14 DW-5 any doubt passes', () => {
  it('no transcript_path, a missing log, a link, or a file that is not a log', () => {
    const real = sessionLog(answered())
    expect(hook(single, payload(LEAD, { transcript_path: undefined }), STATE)).toEqual(PASS)
    expect(ask(single, join(temp(), `${LEAD}.jsonl`))).toEqual(PASS)
    const folder = temp()
    symlinkSync(real, join(folder, `${LEAD}.jsonl`))
    expect(ask(single, join(folder, `${LEAD}.jsonl`))).toEqual(PASS)
    const junk = join(temp(), `${LEAD}.jsonl`)
    writeFileSync(junk, `not a log\n${QUESTION}\n{"type":"user"\n`)
    expect(ask(single, junk)).toEqual(PASS)
    const folderLog = join(temp(), `${LEAD}.jsonl`)
    mkdirSync(folderLog)
    expect(ask(single, folderLog)).toEqual(PASS)
  })
  it('another user\'s log', async () => {
    const path = sessionLog(answered())
    expect(await inProcess(single, askPayload(path))).toEqual([2, ASKED(1)])
    expect(await inProcess(single, askPayload(path), { uid: () => process.getuid() + 1 })).toEqual([0, ''])
  })
  it('a read cut short: more of the log unread than the 64 MiB a call reads', async () => {
    const path = sessionLog(answered())
    const size = lstatSync(path).size
    expect(await inProcess(single, askPayload(path), { maxRead: size })).toEqual([2, ASKED(1)])
    expect(await inProcess(single, askPayload(path), { maxRead: size - 1 })).toEqual([0, ''])
    const { SYSTEM } = await import('../../kit/guard/.saen/ask-guard.mjs')
    expect(SYSTEM.maxRead).toBe(64 * 1024 * 1024)
  })
  it('approvals-transcript.mjs missing or throwing', async () => {
    const path = sessionLog(answered())
    expect(ask(lab({ mode: 'single', transcript: false }), path)).toEqual(PASS)
    const thrown = async () => { throw new Error('x') }
    expect(await inProcess(single, askPayload(path), { transcript: thrown })).toEqual([0, ''])
    const broken = async () => ({
      ...(await import(pathToFileURL(TRANSCRIPT).href)), ownerMessages: () => { throw new Error('x') },
    })
    expect(await inProcess(single, askPayload(path), { transcript: broken })).toEqual([0, ''])
    const broke = lab({ mode: 'single', transcript: false })
    writeFileSync(join(broke, '.saen', 'approvals-transcript.mjs'), "throw new Error('broken')\n")
    expect(ask(broke, path)).toEqual(PASS)
  })
  it('no questions, or questions that are not a list of texts', () => {
    const path = sessionLog(answered())
    for (const tool_input of [{}, { questions: [] }, { questions: QUESTION }, { questions: [{ question: 7 }, null] }]) {
      expect(hook(single, payload(LEAD, { transcript_path: path, tool_input }), STATE)).toEqual(PASS)
    }
  })
})

/** Every file under `dir` that holds `text`. */
function holding(dir, text) {
  const found = []
  const walk = (at) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile() && readFileSync(path).includes(text)) found.push(path)
    }
  }
  walk(dir)
  return found
}

describe('110.14 DW-6 the cache approvals.mjs keeps', () => {
  const PAD = (n) => JSON.stringify({ type: 'user', timestamp: '2026-12-10T06:00:00.000Z', pad: 'x'.repeat(n) })
  it('lives in <git common folder>/saen-approvals; a second call reads only the bytes added since', () => {
    const dir = lab({ mode: 'single' })
    const middle = PAD(6000)
    const path = sessionLog([PAD(5000), asks('toolu_1', [QUESTION]), middle, PAD(5000)])
    expect(ask(dir, path)).toEqual(PASS)
    const cache = join(dir, '.git', 'saen-approvals', `${LEAD}.json`)
    const read = () => JSON.parse(readFileSync(cache, 'utf8'))
    expect(read().size).toBe(lstatSync(path).size)
    // a forged answer written over the middle line, in place, the same length: before the size read, so not read again
    const forged = JSON.stringify(answers('toolu_1', { [QUESTION]: ANSWER }))
    const line = `${forged.slice(0, -1)},"pad":"${'y'.repeat(middle.length - forged.length - 9)}"}`
    expect(line.length).toBe(middle.length)
    const at = readFileSync(path, 'utf8').indexOf(middle)
    const fd = openSync(path, 'r+')
    writeSync(fd, line, at)
    closeSync(fd)
    expect(ask(dir, path)).toEqual(PASS)
    expect(read().size).toBe(lstatSync(path).size)
    // the bytes added since are read
    const later = answers('toolu_1', { [QUESTION]: ANSWER }, { timestamp: '2026-12-10T07:00:00.000Z' })
    appendFileSync(path, `${JSON.stringify(later)}\n`)
    expect(ask(dir, path)).toEqual([2, '', ASKED(1, '2026-12-10T07:00:00Z')])
    expect(read().size).toBe(lstatSync(path).size)
    // with no cache the whole log is read again, the forged line too: the cache is what kept the first read
    rmSync(cache)
    expect(ask(dir, path)).toEqual([2, '', ASKED(1, '2026-12-10T07:00:00Z')])
  })
  it('a call in a linked worktree uses the same cache folder', () => {
    const dir = lab({ mode: 'single' })
    const tree = join(dirname(dir), 'tree')
    git(dir, 'worktree', 'add', '-q', '-b', 'feature/epic-07-seven', tree)
    copyFileSync(TRANSCRIPT, join(tree, '.saen', 'approvals-transcript.mjs'))
    const path = sessionLog(answered())
    expect(ask(tree, path)).toEqual([2, '', ASKED(1)])
    expect(existsSync(join(dir, '.git', 'saen-approvals', `${LEAD}.json`))).toBe(true)
  })
  it('no question or answer text is written anywhere', () => {
    const dir = lab({ mode: 'single' })
    const folder = temp()
    const path = sessionLog(answered(), LEAD, folder)
    expect(ask(dir, path)).toEqual([2, '', ASKED(1)])
    expect(ask(dir, path, ['Something new?'])).toEqual(PASS)
    for (const where of [dirname(dir), STATE.SAEN_STATE_DIR]) {
      expect(holding(where, QUESTION)).toEqual([])
      expect(holding(where, ANSWER)).toEqual([])
      expect(holding(where, 'Something new?')).toEqual([])
    }
    expect(holding(folder, ANSWER)).toEqual([path]) // the log itself, and nothing beside it
  })
})

describe('110.14 DW-7 a log of 64 MiB (recorded timing, not pinned)', () => {
  it('ends within the 10 s timeout with no cache, and is quick with it', () => {
    const dir = lab({ mode: 'single' })
    const path = join(temp(), `${LEAD}.jsonl`)
    const filler = `${JSON.stringify({ type: 'assistant', timestamp: '2026-12-10T06:00:00.000Z',
      message: { role: 'assistant', content: [{ type: 'text', text: 'z'.repeat(1900) }] } })}\n`
    const tail = answered().map((line) => `${JSON.stringify(line)}\n`).join('')
    const count = Math.floor((64 * 1024 * 1024 - tail.length) / filler.length)
    const fd = openSync(path, 'w')
    const block = filler.repeat(1024)
    for (let i = 0; i < Math.floor(count / 1024); i += 1) writeSync(fd, block)
    writeSync(fd, filler.repeat(count % 1024))
    writeSync(fd, tail)
    closeSync(fd)
    expect(lstatSync(path).size).toBeLessThanOrEqual(64 * 1024 * 1024)
    const timed = () => {
      const started = performance.now()
      const result = ask(dir, path)
      return [result, Math.round(performance.now() - started)]
    }
    const [cold, coldMs] = timed()
    const [warm, warmMs] = timed()
    const size = lstatSync(path).size
    console.log(`ask-guard 110.14 DW-7: a log of ${size} bytes, no cache ${coldMs} ms, cached ${warmMs} ms`)
    expect(cold).toEqual([2, '', ASKED(1)])
    expect(warm).toEqual([2, '', ASKED(1)])
  }, 60_000)
})

// ── story 119.8 DW-5, DW-8 and B-7: the Ready question under the 1.9.8 rules ──

describe('119.8 DW-5: "Ready to implement?" waits for the Ready gate', () => {
  const READY_Q = 'Epic 7: Ready to implement?'
  const readyLab = () => {
    const dir = lab({ mode: 'single' })
    mkdirSync(join(dir, 'docs', 'epics', '7-seven'), { recursive: true })
    mkdirSync(join(dir, 'docs', 'epics', '8-eight'), { recursive: true })
    return dir
  }
  const dir = readyLab()
  const ready = (question = READY_Q, extra = {}) => payload(LEAD, { tool_input: { questions: [{ question, header: 'Ready', options: [] }] }, ...extra })
  const SEVEN = Array.from({ length: 7 }, (_, n) => `spec: STORY-7.${n + 1} Goal: a vague word: "tbd"`)
  const gate = (lines, extra = {}) => ({ rules198: async () => true, readyLines: async () => lines, ...extra })

  it('refused while readyLines prints a line for the epic: the first 5 lines and the count', async () => {
    const [code, said] = await inProcess(dir, ready(), gate(SEVEN))
    expect(code).toBe(2)
    expect(said.split('\n')).toEqual([
      'ask-guard: epic 7-seven is not ready for "Ready to implement?" (kit 1.9.8): 7 problem(s), the first 5:',
      ...SEVEN.slice(0, 5).map((line) => `  ${line}`), 'Fix the plan (or start its design attack), then ask again', ''])
  })
  it('passes when readyLines prints nothing; the epic is named by its folder or "Epic <NN>"; the words may be in an option', async () => {
    const asked = []
    const seen = gate([], { readyLines: async (repo, epic) => (asked.push(epic), []) })
    expect(await inProcess(dir, ready(), seen)).toEqual([0, ''])
    expect(await inProcess(dir, ready('Is 8-eight READY  to implement?'), seen)).toEqual([0, ''])
    const option = payload(LEAD, { tool_input: { questions: [{ question: 'Epic 7: go?', header: 'Go', options: [{ label: 'Ready to implement', description: 'yes' }] }] } })
    expect(await inProcess(dir, option, seen)).toEqual([0, ''])
    expect(asked).toEqual(['7-seven', '8-eight', '7-seven'])
  })
  it('a question that is not the Ready question is not judged here', async () => {
    const asked = []
    expect(await inProcess(dir, ready('Epic 7: which plan?'), gate(SEVEN, { rules198: async () => asked.push(1) }))).toEqual([0, ''])
    expect(asked).toEqual([])
  })
  it('B-7: a question that names no epic, or two, is refused (name the epic)', async () => {
    const [none, saidNone] = await inProcess(dir, ready('Ready to implement?'), gate([]))
    expect([none, saidNone]).toEqual([2, expect.stringMatching(/names its one epic .* it names none\. Name the epic and ask again\n$/)])
    const [two, saidTwo] = await inProcess(dir, ready('Epic 7 and 8-eight: ready to implement?'), gate([]))
    expect([two, saidTwo]).toEqual([2, expect.stringMatching(/it names 2: 7-seven, 8-eight\./)])
  })
  it('F-H4: an epic only on its integration branch, in a linked worktree, is named and judged in that tree', async () => {
    const main = lab({ mode: 'single' }) // the lead's main worktree on main: no docs/epics/9-nine here
    const tree = join(temp(), 'epic-9')
    git(main, 'worktree', 'add', '-q', '-b', 'feature/epic-9-nine', tree)
    mkdirSync(join(tree, 'docs', 'epics', '9-nine'), { recursive: true })
    const judged = []
    const seen = gate([], { rules198: async (repo, epic) => (judged.push(['rules198', repo, epic]), true), readyLines: async (repo, epic) => (judged.push(['readyLines', repo, epic]), []) })
    for (const question of ['Epic 9: Ready to implement?', 'Is 9-nine ready to implement?']) {
      judged.length = 0
      expect(await inProcess(main, ready(question), seen), question).toEqual([0, ''])
      expect(judged.map(([what, repo, epic]) => [what, realpathSync(repo), epic])).toEqual([['rules198', realpathSync(tree), '9-nine'], ['readyLines', realpathSync(tree), '9-nine']])
    }
    const [code, said] = await inProcess(main, ready('Epic 9: Ready to implement?'), gate(SEVEN))
    expect([code, said]).toEqual([2, expect.stringMatching(/^ask-guard: epic 9-nine is not ready for "Ready to implement\?"/)])
  })
  it('B-7: asked by a subagent (an agent_id, or a subagent\'s log): refused', async () => {
    const sub = `/nowhere/.claude/projects/-work-app/${LEAD}/subagents/agent-a1.jsonl`
    for (const extra of [{ agent_id: 'a1' }, { transcript_path: sub }]) {
      const [code, said] = await inProcess(dir, ready(READY_Q, extra), gate([]))
      expect([code, said], JSON.stringify(extra)).toEqual([2, expect.stringMatching(/only the main session asks the owner "Ready to implement\?"/)])
    }
  })
  it('M15: fails closed: a rules switch or gate that cannot load or answer refuses, with the reason', async () => {
    const broken = await inProcess(dir, ready(), gate([], { rules198: async () => { throw new Error('no such module') } }))
    expect(broken).toEqual([2, expect.stringMatching(/the Ready question cannot be judged \(no such module\); it is refused/)])
    const odd = await inProcess(dir, ready(), gate(null))
    expect(odd[0]).toBe(2)
  })

  describe('when readyLines throws', () => {
    const THROWS = { readyLines: async () => { throw new Error('the review store cannot be read') } }
    const now = Date.parse('2026-12-10T06:30:00.000Z') // typed() writes at 06:02
    const logged = []
    const pass = (extra = {}) => gate([], { ...THROWS, now: () => now, logPass: async (epic, m) => (logged.push([epic, m.text]), true), ...extra })
    it('refused with the error', async () => {
      const [code, said] = await inProcess(dir, ready(READY_Q, { transcript_path: sessionLog([]) }), pass())
      expect(code).toBe(2)
      expect(said).toMatch(/the Ready gate cannot be judged for epic 7-seven \(the review store cannot be read\); the question is refused/)
    })
    it('an owner message within the hour holding "ask ready anyway" and naming the epic passes it, logged', async () => {
      const path = sessionLog([typed('ask ready anyway for epic 7, please')])
      expect(await inProcess(dir, ready(READY_Q, { transcript_path: path }), pass())).toEqual([0, ''])
      expect(logged).toEqual([['7-seven', 'ask ready anyway for epic 7, please']])
    })
    it('not over an hour later, not for another epic, not from a peer\'s text, and not when the pass cannot be logged', async () => {
      const path = sessionLog([typed('ask ready anyway for epic 7')])
      expect((await inProcess(dir, ready(READY_Q, { transcript_path: path }), pass({ now: () => now + 60 * 60 * 1000 })))[0]).toBe(2)
      expect((await inProcess(dir, ready(READY_Q, { transcript_path: sessionLog([typed('ask ready anyway for epic 8')]) }), pass()))[0]).toBe(2)
      expect((await inProcess(dir, ready(READY_Q, { transcript_path: sessionLog([typed('ask ready anyway, epic 7', { kind: 'peer' })]) }), pass()))[0]).toBe(2)
      const unlogged = await inProcess(dir, ready(READY_Q, { transcript_path: path }), pass({ logPass: async () => false }))
      expect(unlogged).toEqual([2, expect.stringMatching(/an owner pass was found, but it cannot be logged/)])
    })
  })
})

describe('119.8 DW-8 and R6: the hook itself, with the kit\'s own modules', () => {
  /** A repo with the whole core layer and the guard in .saen/, kit lock `version` on main, and a loose epic 7. */
  function kitLab(version) {
    const dir = join(temp(), 'repo')
    mkdirSync(join(dir, '.saen'), { recursive: true })
    for (const name of readdirSync(join(KIT, 'core', '.saen')).filter((n) => n.endsWith('.mjs'))) {
      copyFileSync(join(KIT, 'core', '.saen', name), join(dir, '.saen', name))
    }
    copyFileSync(SOURCE, join(dir, '.saen', 'ask-guard.mjs'))
    put(dir, '.saen/process.json', JSON.stringify({ sessions: { mode: 'single' } }))
    put(dir, '.saen/process-kit.lock.json', JSON.stringify({ schemaVersion: 1, kitVersion: version, layers: ['core'], files: {} }))
    put(dir, 'docs/epics/7-seven/README.md', '# Epic 7\n')
    put(dir, 'docs/epics/7-seven/stories/STORY-7.1-a.md', '# STORY-7.1\n\n**Model**: sonnet\n\n## Goal\n\nIt, TBD.\n')
    git(dir, 'init', '-q', '-b', 'main')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'kit')
    return dir
  }
  const question = payload(LEAD, { tool_input: { questions: [{ question: 'Epic 7: Ready to implement?' }] } })
  it('under 1.9.8 the hook refuses the Ready question and names the spec problems and the missing design attack', () => {
    const [code, out, err] = hook(kitLab('1.9.8'), question, STATE)
    expect([code, out]).toEqual([2, ''])
    expect(err).toMatch(/^ask-guard: epic 7-seven is not ready for "Ready to implement\?" \(kit 1\.9\.8\): \d+ problem\(s\)/)
    expect(err).toContain('spec: STORY-7.1 Risk: no **Risk**: line')
    expect(err).toContain('spec: STORY-7.1 Goal: a vague word: "tbd"')
  })
  it('under 1.9.7 (no default ref with a 1.9.8 lock) the same question passes', () => {
    expect(hook(kitLab('1.9.7'), question, STATE)).toEqual(PASS)
  })
  it('F-H4: the hook in the main worktree judges an epic that is only in the worktree of its integration branch', () => {
    const dir = kitLab('1.9.8')
    git(dir, 'rm', '-q', '-r', 'docs/epics/7-seven')
    git(dir, 'commit', '-q', '-m', 'no epic 7 on main') // the epic lives on its integration branch only
    const tree = join(temp(), 'epic-7')
    git(dir, 'worktree', 'add', '-q', '-b', 'feature/epic-7-seven', tree, 'HEAD~1')
    const [code, out, err] = hook(dir, question, STATE)
    expect([code, out]).toEqual([2, ''])
    expect(err).not.toContain('it names none')
    expect(err).toMatch(/^ask-guard: epic 7-seven is not ready for "Ready to implement\?" \(kit 1\.9\.8\)/)
    expect(err).toContain('spec: STORY-7.1 Goal: a vague word: "tbd"')
  })
})
