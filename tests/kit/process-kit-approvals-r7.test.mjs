/**
 * process-kit-approvals-r7.test.mjs: PR review A's approval-record findings (H4, M1, M8, M10) against ruling R7 and
 * R8's last clause, `kit/core/.saen/approvals.mjs`, `approvals-records.mjs` and `approvals-transcript.mjs`.
 *
 * Each case uses the review's own input (H4 inputs 1 to 6, M1, M8) in a real git repo in a temporary folder, built as
 * `process-kit-approvals.test.mjs` builds one: epic `docs/epics/12-demo/` committed on `main`, `approvals.since`
 * 2026-12-01, a session log of JSONL lines beside it.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as A from '../../kit/core/.saen/approvals.mjs'
import * as T from '../../kit/core/.saen/approvals-transcript.mjs'

const REPO = join(__dirname, '..', '..')
const SCRIPT = join(REPO, 'kit', 'core', '.saen', 'approvals.mjs')
const S1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const S2 = 'aaaaaaaa-0000-4000-8000-000000000002'
const FOLDER = '12-demo'
const SYSTEM = { ...T.SYSTEM }
const BOTH = 'Approve the plan; ready to implement?'

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-approvals-r7-')))
  scratch.push(d)
  return d
}
const ENV = { PATH: process.env.PATH ?? '', HOME: temp(), TMPDIR: tmpdir(), LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' }
function git(dir, args, env = {}) {
  const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
    cwd: dir, encoding: 'utf8', env: { ...ENV, ...env },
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
function commit(root, date, message = 'more') {
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', message], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date })
}

const story = (title, screens = 'No UI', goal = 'Build it.') =>
  `# Story ${title}\n\n## Goal\n\n${goal}\n\n${screens === null ? '' : `## Screens and flow\n\n${screens}\n\n`}## Done When\n`
const record = (key, words, date = '2026-12-08', tail = '') => `- **${key}**: ${date}, the owner: "${words}"${tail}`
const NO_SCREENS = '- **UI approved**: not needed: no screens'
const approvals = (...lines) => ['# Epic', '', '## Approvals', '', ...lines, ''].join('\n')
const r1 = (words, tail = '', date) => approvals(record('Plan approved', words, date, tail), NO_SCREENS, record('Ready to implement', words, date, tail))
const SCREENS = { 'STORY-12.1-a.md': story('12.1: a page', '- the list page, empty and full') }

/** A repo with the epic committed on main at `date` (UTC). */
function lab({ readme, stories = { 'STORY-12.1-a.md': story('12.1: a') }, extra = {}, date = '2026-12-05T12:00:00Z' } = {}) {
  const root = join(temp(), 'repo')
  mkdirSync(root)
  git(root, ['init', '-q', '-b', 'main'])
  const epic = Object.fromEntries(Object.entries(stories).map(([name, text]) => [`docs/epics/${FOLDER}/stories/${name}`, text]))
  put(root, { [`docs/epics/${FOLDER}/README.md`]: readme, ...epic, ...extra, '.saen/process.json': JSON.stringify({ approvals: { since: '2026-12-01' } }) })
  commit(root, date, 'epic')
  return root
}

const at = (m, day = '08') => `2026-12-${day}T10:${String(m).padStart(2, '0')}:00.000Z`
const typed = (text, m = 1, day) => ({ type: 'user', origin: { kind: 'human' }, timestamp: at(m, day), message: { role: 'user', content: text } })
const ask = (id, m = 1) => ({ type: 'assistant', timestamp: at(m), message: { content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: {} }] } })
const answer = (id, question, text, m = 2) => ({
  type: 'user', timestamp: at(m), message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'answered' }] }, toolUseResult: { answers: { [question]: text } },
})
function session(lines, id = S1, dir = temp()) {
  const path = join(dir, `${id}.jsonl`)
  writeFileSync(path, lines.map((l) => `${JSON.stringify(l)}\n`).join(''))
  return path
}
const check = (repo, transcriptPath, extra = {}) => A.gate({ repo, story: '12.1', transcriptPath, ...extra }, SYSTEM)
const sha8 = (text) => createHash('sha256').update(text).digest('hex').slice(0, 8)

// ── H4: what counts as an approval (R7 a to d, the brief, the bug lane) ──────

describe('H4: a record fits only an owner message that approves this epic', () => {
  it('input 1: words from "Start epic 12 and draft the plan; ..." typed before the folder\'s first commit', () => {
    const repo = lab({ readme: r1('do not build anything until I have read it'), date: '2026-12-08T10:05:00Z' })
    const log = session([typed('Start epic 12 and draft the plan; do not build anything until I have read it.', 1)])
    expect(check(repo, log).lines).toEqual([
      "approvals: Plan approved: the owner message is older than the epic folder's first commit (2026-12-08T10:05:00.000Z)",
      'approvals: Ready to implement: the owner message holds no "ready to implement", nor does the question it answers; Ready to implement takes "ready to implement" in the owner\'s own message or in the question the owner answered (an answer in the question box counts)', // 119.19 DW-5
    ])
  })
  it('input 2: the answer "No, change story 2 first" to the plan question', () => {
    const log = session([ask('q1', 1), answer('q1', BOTH, 'No, change story 2 first', 2)])
    expect(check(lab({ readme: r1('No, change story 2 first') }), log).lines).toEqual([
      'approvals: Plan approved: the owner message starts with a refusal (no, not, wait, stop, change, hold)',
      'approvals: Ready to implement: the owner message starts with a refusal (no, not, wait, stop, change, hold)',
    ])
    for (const text of ['Change the plan', 'wait, ready to implement after the review', "Don't build it: approve the plan later"]) {
      expect(T.refusalStart({ text }), text).toBe(true)
    }
    expect(T.refusalStart({ text: 'Approve the plan; ready to implement' })).toBe(false)
  })
  it('input 3: a replay of another session, typed 2026-12-02, for an epic first committed 2026-12-07', () => {
    const dir = temp()
    const main = session([typed('nothing about approvals', 1)], S1, dir)
    session([typed('Approve the plan; ready to implement.', 1, '02')], S2, dir)
    const repo = lab({ readme: r1('Approve the plan; ready to implement.', ` (session ${S2})`, '2026-12-02'), date: '2026-12-07T09:00:00Z' })
    const older = "the owner message is older than the epic folder's first commit (2026-12-07T09:00:00.000Z)"
    expect(check(repo, main).lines).toEqual([`approvals: Plan approved: ${older}`, `approvals: Ready to implement: ${older}`])
  })
  it('input 4: one message approves epic 12 and, quoted again, epic 13', () => {
    const words = 'Approve the plan; ready to implement.'
    const repo = lab({
      readme: r1(words),
      extra: { 'docs/epics/13-next/README.md': r1(words), 'docs/epics/13-next/stories/STORY-13.1-b.md': story('13.1: b') },
    })
    const log = session([typed(words, 1)])
    const quoted = (folder, epic) => `the same owner message is quoted by docs/epics/${folder}/README.md; an answer that names the epic (epic ${epic}) tells them apart`
    expect(check(repo, log).lines).toEqual([`approvals: Plan approved: ${quoted('13-next', 12)}`, `approvals: Ready to implement: ${quoted('13-next', 12)}`])
    expect(check(repo, log, { story: '13.1' }).lines[0]).toBe(`approvals: Plan approved: ${quoted('12-demo', 13)}`)
    // the same words, each an answer to a question that names its epic: each epic has its own message
    const named = session([ask('q1', 1), answer('q1', `The plan for epic 12 is ready. ${BOTH}`, words, 2), ask('q2', 3), answer('q2', `The plan for epic 13 is ready. ${BOTH}`, words, 4)])
    expect(check(repo, named)).toEqual({ allowed: true, why: 'approved', wordsChecked: true })
    expect(check(repo, named, { story: '13.1' })).toEqual({ allowed: true, why: 'approved', wordsChecked: true })
  })
  it('input 4: a quote in another epic\'s README on its integration branch only counts too', () => {
    const words = 'Approve the plan; ready to implement.'
    const repo = lab({ readme: r1(words) })
    git(repo, ['switch', '-q', '-c', 'feature/epic-13-next'])
    put(repo, { 'docs/epics/13-next/README.md': r1(words) })
    commit(repo, '2026-12-06T12:00:00Z')
    git(repo, ['switch', '-q', 'main'])
    expect(check(repo, session([typed(words, 1)])).lines[0]).toMatch(/^approvals: Plan approved: the same owner message is quoted by docs\/epics\/13-next\/README\.md; /)
  })
  it('input 5: a batch added after the approval is the lead\'s ruling; a story added refuses, and so does a changed BRIEF.md', () => {
    const brief = '# Brief\n\nThe goal.\n'
    const words = 'Approve the plan; ready to implement'
    const log = session([ask('q1', 1), answer('q1', BOTH, words, 2)])
    const repo = lab({ readme: r1(words).replace(`"${words}"\n${NO_SCREENS}`, `"${words}" (brief ${sha8(brief)})\n${NO_SCREENS}`), extra: { [`docs/epics/${FOLDER}/BRIEF.md`]: brief } })
    expect(A.parseRecords(readFileSync(join(repo, 'docs/epics/12-demo/README.md'), 'utf8')).plan).toEqual({ date: '2026-12-08', words, session: null, brief: sha8(brief) })
    expect(check(repo, log).allowed).toBe(true)
    put(repo, { [`docs/epics/${FOLDER}/stories/STORY-12.2-new-scope.md`]: story('12.2: delete the billing tables'), [`docs/epics/${FOLDER}/BATCHES.md`]: '## Batch 1\n\n## Batch 2\n\n## Batch 3\n' })
    commit(repo, '2026-12-08T11:00:00Z')
    // 112.10 DW-9 (R74): a story added after the Ready answer is a change of the approved plan and refuses
    const added = check(repo, log, { story: '12.2' })
    expect(added.allowed).toBe(false)
    expect(added.lines[0]).toMatch(/^approvals: Plan approved: the stories changed after Ready \(was 12\.1; now 12\.1, 12\.2\)/)
    put(repo, { [`docs/epics/${FOLDER}/BRIEF.md`]: `${brief}\nA wider scope.\n` })
    expect(check(repo, log).lines).toEqual([
      `approvals: Plan approved: BRIEF.md changed since the plan approval (brief ${sha8(brief)}); show the owner the plan page again; BRIEF.md has no single "### In scope" or "### Out of scope" heading`,
    ])
    const none = lab({ readme: r1(words), extra: { [`docs/epics/${FOLDER}/BRIEF.md`]: brief } })
    expect(check(none, log).lines).toEqual([
      'approvals: Plan approved: no " (brief <hex>)" after the words; node .saen/approvals.mjs brief docs/epics/12-demo prints it for the plan the owner approved',
    ])
    const r = spawnSync(process.execPath, [SCRIPT, 'brief', `docs/epics/${FOLDER}`], { cwd: none, encoding: 'utf8', env: ENV })
    expect({ status: r.status, stdout: r.stdout }).toEqual({ status: 0, stdout: `brief ${sha8(brief)}\n` })
    expect(spawnSync(process.execPath, [SCRIPT, 'brief', 'docs/epics/none'], { cwd: none, encoding: 'utf8', env: ENV }).status).toBe(1)
  })
  it('input 6: the bug lane keeps the UI record when a story has screens', () => {
    const fix = { 'STORY-12.1-a.md': story('12.1: the checkout page', '- the checkout page, with the error', 'Fix the checkout total.') }
    const readme = approvals(record('Plan approved', 'please plan the checkout work'))
    const lane = { readme, stories: fix, extra: { [`docs/epics/${FOLDER}/BATCHES.md`]: '# x\n\n## Batch 1: the fix\n' } }
    const log = session([typed('Please plan the checkout work for next week.', 1)])
    expect(check(lab(lane), log).lines).toEqual(['approvals: UI approved: missing'])
    const noScreens = { ...lane, stories: { 'STORY-12.1-a.md': story('12.1: the total', 'No UI', 'Fix the checkout total.') } }
    expect(check(lab(noScreens), log)).toEqual({ allowed: true, why: 'bug lane', wordsChecked: true })
  })
  it('by reading: a short whole message such as "yes" or "go ahead" fits no record', () => {
    for (const words of ['yes', 'go ahead']) {
      expect(check(lab({ readme: r1(words) }), session([typed(words, 1)])).lines, words).toEqual([
        'approvals: Plan approved: the owner message holds no "plan", nor does the question it answers; Plan approved takes "plan" in the owner\'s own message or in the question the owner answered (an answer in the question box counts)', // 119.19 DW-5
        'approvals: Ready to implement: the owner message holds no "ready to implement", nor does the question it answers; Ready to implement takes "ready to implement" in the owner\'s own message or in the question the owner answered (an answer in the question box counts)',
      ])
    }
    const log = session([ask('q1', 1), answer('q1', BOTH, 'yes', 2)])
    expect(check(lab({ readme: r1('yes') }), log).allowed).toBe(true) // the question holds both keys
  })
  it('a message that names another epic fits no record of this one; with no commit the folder must be committed first', () => {
    const words = 'Approve the plan; ready to implement'
    expect(check(lab({ readme: r1(words) }), session([typed('Epic 13: approve the plan; ready to implement', 1)])).lines[0])
      .toBe('approvals: Plan approved: the owner message names another epic, not epic 12')
    expect(check(lab({ readme: r1(words) }), session([typed('Epic 12 and epic 13: approve the plan; ready to implement', 1)])).allowed).toBe(true)
    const repo = lab({ readme: r1(words) })
    git(repo, ['mv', `docs/epics/${FOLDER}`, 'docs/epics/12-moved'])
    const now = { ...SYSTEM, now: () => Date.parse('2026-12-08T09:00:00Z') }
    expect(A.gate({ repo, story: '12.1', transcriptPath: session([typed('Approve the plan; ready to implement', 1)]) }, now).lines[0])
      .toBe('approvals: Plan approved: the epic folder has no commit yet; commit it, then ask the owner')
  })
})

// ── M1: two sessions ─────────────────────────────────────────────────────────

describe('M1: across two sessions, Ready comes from a later message than the UI record', () => {
  const readme = (uiWords) => approvals(
    record('Plan approved', 'Approve the plan; ready to implement.'),
    record('UI approved', uiWords, '2026-12-08', ` (session ${S2})`),
    record('Ready to implement', 'Approve the plan; ready to implement.'),
  )
  it('the review\'s input: Plan (A), UI "yes that looks right to me" (B), Ready (A)', () => {
    const dir = temp()
    const a = session([typed('Approve the plan; ready to implement.', 1)], S1, dir)
    session([typed('yes that looks right to me', 2)], S2, dir)
    expect(check(lab({ readme: readme('yes that looks right to me'), stories: SCREENS }), a).allowed).toBe(false)
  })
  it('with a UI message that names the screens: Ready is the Plan message', () => {
    const dir = temp()
    const a = session([typed('Approve the plan; ready to implement.', 1)], S1, dir)
    session([typed('the screens look right to me', 2)], S2, dir)
    expect(check(lab({ readme: readme('the screens look right to me'), stories: SCREENS }), a).lines).toEqual([
      'approvals: Ready to implement: same owner message as Plan approved',
    ])
    const early = temp()
    const b = session([typed('Approve the plan; ready to implement.', 3)], S1, early)
    session([typed('the screens look right to me', 2)], S2, early)
    expect(check(lab({ readme: readme('the screens look right to me'), stories: SCREENS }), b).lines).toEqual([
      'approvals: UI approved: before the plan approval',
      'approvals: Ready to implement: same owner message as Plan approved',
    ])
  })
  it('control: Plan (A), UI (B), then Ready typed later in A: approved', () => {
    const dir = temp()
    const a = session([typed('Approve the plan as written.', 1), typed('ready to implement now', 3)], S1, dir)
    session([typed('the screens look right to me', 2)], S2, dir)
    const ok = approvals(record('Plan approved', 'Approve the plan as written.'), record('UI approved', 'the screens look right to me', '2026-12-08', ` (session ${S2})`), record('Ready to implement', 'ready to implement now'))
    expect(check(lab({ readme: ok, stories: SCREENS }), a)).toEqual({ allowed: true, why: 'approved', wordsChecked: true })
  })
})

// ── M8: long logs ────────────────────────────────────────────────────────────

describe('M8: a log longer than maxRead is read in a stream, and its offsets are saved', () => {
  it('the review\'s input: ownerMessages(path, { maxRead: <below the file\'s size> }) with a cache folder', () => {
    const cacheDir = join(temp(), 'cache')
    const path = session([typed('filler '.repeat(40), 1), typed('Approve the plan; ready to implement.', 2)])
    expect(statSync(path).size).toBeGreaterThan(100)
    const read = T.ownerMessages(path, { ...SYSTEM, maxRead: 100, cacheDir })
    expect(read.ok).toBe(true)
    expect(read.messages.map((m) => m.text)).toEqual(['filler '.repeat(40), 'Approve the plan; ready to implement.'])
    const cache = join(cacheDir, `${S1}.json`)
    expect(existsSync(cache)).toBe(true)
    expect(JSON.parse(readFileSync(cache, 'utf8')).size).toBe(statSync(path).size)
    expect(T.ownerMessages(path, { ...SYSTEM, maxRead: 100, cacheDir })).toEqual(read)
  })
})

// ── M10: a session the agent starts ──────────────────────────────────────────

describe('M10: the reference names a session the agent opens and types into as outside the gate', () => {
  it('docs/reference.md, "The approvals gate", says so', () => {
    const text = readFileSync(join(REPO, 'docs', 'reference.md'), 'utf8')
    const section = text.slice(text.indexOf('### The approvals gate'), text.indexOf('### The session guard'))
    expect(section.replace(/\s+/g, ' ')).toContain('**Outside the threat model.**')
    expect(section.replace(/\s+/g, ' ')).toMatch(/a Claude Code session the agent starts and types into[^.]*counts as the owner's/)
  })
})
