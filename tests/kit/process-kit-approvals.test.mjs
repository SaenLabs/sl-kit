/**
 * process-kit-approvals.test.mjs: story 107.1, the approval records and their check against the session log,
 * `kit/core/.saen/approvals.mjs` and `approvals-transcript.mjs`.
 *
 * Each gate case makes a real git repo in a temporary folder, with an epic folder `docs/epics/12-demo/` and
 * `.saen/process.json` committed on `main` (the default ref), and a session log of JSONL lines written beside it.
 * `tests/fixtures/kit/approvals/owner-kinds.jsonl` holds one line of each kind of the "Owner message" contract.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, ftruncateSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as A from '../../kit/core/.saen/approvals.mjs'
import * as T from '../../kit/core/.saen/approvals-transcript.mjs'

const REPO = join(__dirname, '..', '..')
const SCRIPT = join(REPO, 'kit', 'core', '.saen', 'approvals.mjs')
const KINDS = join(__dirname, '..', 'fixtures', 'kit', 'approvals', 'owner-kinds.jsonl')
const S1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const S2 = 'aaaaaaaa-0000-4000-8000-000000000002'
const FOLDER = '12-demo'
const SYSTEM = { ...T.SYSTEM }

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-approvals-')))
  scratch.push(d)
  return d
}
// R10: the approvals gate records the exemption list it first sees for a repo in the state folder; this file's
// in-process calls and the scripts it starts use a temp one, never the real ~/.saen-kit
process.env.SAEN_STATE_DIR = temp()
const ENV = { PATH: process.env.PATH ?? '', HOME: temp(), TMPDIR: tmpdir(), LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', SAEN_STATE_DIR: process.env.SAEN_STATE_DIR }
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

// ── epics and logs ───────────────────────────────────────────────────────────

const story = (title, screens = 'No UI') => `# Story ${title}\n\n## Goal\n\nBuild it.\n\n${screens === null ? '' : `## Screens and flow\n\n${screens}\n\n`}## Done When\n`
const record = (key, words, date = '2026-12-08', tail = '') => `- **${key}**: ${date}, the owner: "${words}"${tail}`
const NO_SCREENS = '- **UI approved**: not needed: no screens'
const ONE = 'approve the demo plan now'
const README_R1 = ['# Epic 12', '', '## Approvals', '', record('Plan approved', ONE), NO_SCREENS, record('Ready to implement', ONE), ''].join('\n')

/** A repo with the epic committed on main at `date` (UTC), and `.saen/process.json` holding `settings`. */
function lab({ readme = README_R1, stories = { 'STORY-12.1-a.md': story('12.1: a') }, extra = {}, settings = { approvals: { since: '2026-12-01' } }, date = '2026-12-05T12:00:00Z' } = {}) {
  const root = join(temp(), 'repo')
  mkdirSync(root)
  git(root, ['init', '-q', '-b', 'main'])
  const epic = Object.fromEntries(Object.entries(stories).map(([name, text]) => [`docs/epics/${FOLDER}/stories/${name}`, text]))
  put(root, { [`docs/epics/${FOLDER}/README.md`]: readme, ...epic, ...extra, ...(settings ? { '.saen/process.json': JSON.stringify(settings) } : {}) })
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'epic'], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date })
  return root
}

const at = (m, day = '08') => `2026-12-${day}T10:${String(m).padStart(2, '0')}:00.000Z`
const typed = (text, m = 1, day) => ({ type: 'user', origin: { kind: 'human' }, timestamp: at(m, day), message: { role: 'user', content: text } })
const ask = (id, m = 1) => ({ type: 'assistant', timestamp: at(m), message: { content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: {} }] } })
const answer = (id, question, text, m = 2) => ({
  type: 'user', timestamp: at(m), message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'answered' }] }, toolUseResult: { answers: { [question]: text } },
})
/** Writes a session log of `lines` and returns its path. */
function session(lines, id = S1, dir = temp()) {
  const path = join(dir, `${id}.jsonl`)
  writeFileSync(path, lines.map((l) => `${JSON.stringify(l)}\n`).join(''))
  return path
}
const R1_LOG = () => session([ask('q1'), answer('q1', 'Approve the plan; ready to implement?', 'Approve the demo plan now.')])
const check = (repo, transcriptPath, extra = {}) => A.gate({ repo, story: '12.1', transcriptPath, ...extra }, SYSTEM)
const linesOf = (result) => result.lines

// ── DW-1: the record lines ───────────────────────────────────────────────────

describe('DW-1: parseRecords reads the Record lines contract', () => {
  it('reads the three records under ## Approvals, with a session', () => {
    const readme = ['## Approvals', record('Plan approved', 'a plan answer', '2026-12-08', ` (session ${S2})`), NO_SCREENS, record('Ready to implement', 'go ahead "now"')].join('\n')
    expect(A.parseRecords(readme)).toEqual({
      plan: { date: '2026-12-08', words: 'a plan answer', session: S2 },
      ui: { notNeeded: true },
      ready: { date: '2026-12-08', words: 'go ahead "now"', session: null }, // to the last quote
      problems: {},
    })
  })
  it('reads only under ## Approvals: the same lines elsewhere are missing', () => {
    const lines = [record('Plan approved', ONE), NO_SCREENS, record('Ready to implement', ONE)]
    const parsed = A.parseRecords(['## Notes', ...lines, '## Approvals', '', '## Later', ...lines].join('\n'))
    expect(parsed).toMatchObject({ plan: null, ui: null, ready: null, problems: { plan: 'missing', ui: 'missing', ready: 'missing' } })
  })
  it('a key given twice is twice', () => {
    const parsed = A.parseRecords(['## Approvals', record('Plan approved', ONE), record('Plan approved', 'another one')].join('\n'))
    expect(parsed.plan).toBeNull()
    expect(parsed.problems.plan).toBe('twice')
  })
  it.each([
    ['a session that is not a UUID', record('Plan approved', ONE, '2026-12-08', ' (session ../../x)')],
    ['an upper-case session', record('Plan approved', ONE, '2026-12-08', ` (session ${S1.toUpperCase()})`)],
    ['a date that is not real', record('Plan approved', ONE, '2026-02-30')],
    ['no quotes', '- **Plan approved**: 2026-12-08, the owner: approve the demo plan now'],
    ['one quote', '- **Plan approved**: 2026-12-08, the owner: "approve the demo plan now'],
    ['words under 3 characters', record('Plan approved', 'ok')],
    ['words over 500 characters', record('Plan approved', 'a'.repeat(501))],
    ['no date', '- **Plan approved**: the owner: "approve the demo plan now"'],
  ])('%s is a bad line', (_, line) => {
    const parsed = A.parseRecords(`## Approvals\n${line}\n`)
    expect(parsed.plan).toBeNull()
    expect(parsed.problems.plan).toBe('bad line')
  })
  it('a missing key is missing', () => {
    expect(A.parseRecords(`## Approvals\n${NO_SCREENS}\n`).problems).toEqual({ plan: 'missing', ready: 'missing' })
  })
})

// ── DW-2: owner messages ─────────────────────────────────────────────────────

describe('DW-2: ownerMessages returns typed and answer messages only', () => {
  const read = T.ownerMessages(KINDS, SYSTEM)
  it('the answer, then the typed messages (text parts joined)', () => {
    expect(read.ok).toBe(true)
    expect(read.messages.map(({ kind, text, question }) => ({ kind, text, question }))).toEqual([
      { kind: 'answer', text: 'the answer words of the owner', question: 'Approve the plan; ready to implement?' },
      { kind: 'typed', text: 'the typed words of the owner', question: undefined },
      { kind: 'typed', text: 'the typed words\nin two text parts', question: undefined },
    ])
    expect(read.messages[0].time).toBe(Date.parse('2026-12-08T10:02:00.000Z'))
  })
  it.each([
    'the assistant text', 'a Read tool result', 'a Bash tool result', 'an isMeta line', 'a compaction summary', 'a sidechain line',
    'an agentId line', 'a peer message', 'a task notification', 'a line with no origin', 'an answer to a sidechain question',
    'an answer before its question',
  ])('%s is not returned', (kind) => {
    expect(readFileSync(KINDS, 'utf8')).toContain(`the words of ${kind}`)
    expect(read.messages.some((m) => m.text.includes(`the words of ${kind}`))).toBe(false)
  })
})

// ── DW-3: words match ────────────────────────────────────────────────────────

describe('DW-3: matching as "Words match"', () => {
  const msg = (text, kind = 'typed', question) => ({ n: 0, time: 0, text, kind, question })
  it('normalises both sides: NFC, curly quotes, white space, case', () => {
    expect(T.normalise('  Caf\u0065\u0301 \u201cyes\u201d\n\tIt\u2019s  OK ')).toBe('caf\u00e9 "yes" it\'s ok')
    expect(T.wordsFit('It\u2019s the Caf\u00e9 plan', msg('it\'s   the cafe\u0301 PLAN, approved'), 'plan')).toBe(true)
  })
  it('the 3/12/500 limits', () => {
    expect(T.wordsFit('ok', msg('ok'), 'plan')).toBe(false)
    expect(T.wordsFit('yes', msg('Yes'), 'plan')).toBe(true)
    expect(T.wordsFit('yes', msg('yes please'), 'plan')).toBe(false)
    expect(T.wordsFit('go ahead now', msg('ok, go ahead now'), 'plan')).toBe(true) // 12 characters: contained
    expect(T.wordsFit('go ahead no', msg('ok, go ahead now'), 'plan')).toBe(false) // 11: the whole message only
    expect(T.wordsFit('a'.repeat(500), msg(`x ${'a'.repeat(500)}`), 'plan')).toBe(true)
    expect(T.wordsFit('a'.repeat(501), msg('a'.repeat(501)), 'plan')).toBe(false)
  })
  it("the message or the question it answers holds the record's key (R7 a)", () => {
    const a = (q) => msg('Approve it as written', 'answer', q)
    expect(T.keyFits(a('Use Postgres?'), 'plan')).toBe(false)
    expect(T.keyFits(a('Approve the plan?'), 'plan')).toBe(true)
    expect(T.keyFits(a('Approve the plan?'), 'ready')).toBe(false)
    expect(T.keyFits(a('Ready to implement?'), 'ready')).toBe(true)
    for (const q of ['Are the screens right?', 'Approve the mockups?', 'Is the UI right?']) expect(T.keyFits(a(q), 'ui'), q).toBe(true)
    expect(T.keyFits(a('Build it?'), 'ui')).toBe(false)
    expect(T.keyFits(a('Is the explanation clear?'), 'plan')).toBe(false) // a word that only holds "plan"
    expect(T.keyFits(msg('Approve it as written'), 'ui')).toBe(false) // typed, no key
    expect(T.keyFits(msg('The screens are right'), 'ui')).toBe(true)
  })
  it('the date is within one day of the message', () => {
    expect(T.dateFits('2026-12-08', Date.parse('2026-12-09T23:59:00Z'))).toBe(true)
    expect(T.dateFits('2026-12-08', Date.parse('2026-12-07T00:00:00Z'))).toBe(true)
    expect(T.dateFits('2026-12-08', Date.parse('2026-12-10T00:01:00Z'))).toBe(false)
    expect(T.dateFits('2026-12-08', Date.parse('2026-12-06T23:59:00Z'))).toBe(false)
    const repo = lab()
    const late = session([ask('q1'), { ...answer('q1', 'Approve the plan; ready to implement?', ONE), timestamp: '2026-12-11T10:00:00Z' }])
    expect(linesOf(check(repo, late))).toEqual([
      `approvals: Plan approved: words not found in an owner message of session ${S1}`,
      `approvals: Ready to implement: words not found in an owner message of session ${S1}`,
    ])
  })
  it('R1: with no screens one answer whose question holds plan and ready to implement fills both', () => {
    expect(check(lab(), R1_LOG())).toEqual({ allowed: true, why: 'approved', wordsChecked: true })
  })
  it('with no screens, an answer to "Approve the plan?" alone does not fill Ready', () => {
    const log = session([ask('q1'), answer('q1', 'Approve the plan?', ONE)])
    expect(linesOf(check(lab(), log))).toEqual(['approvals: Ready to implement: the owner message holds no "ready to implement", nor does the question it answers; Ready to implement takes "ready to implement" in the owner\'s own message or in the question the owner answered (an answer in the question box counts)']) // 119.19 DW-5
  })
  const SCREENS = { 'STORY-12.1-a.md': story('12.1: a page', '- the list page, empty and full') }
  const readme = (plan, ui, ready) => ['## Approvals', record('Plan approved', plan), record('UI approved', ui), record('Ready to implement', ready)].join('\n')
  it('with screens, Plan, UI and Ready in order, each its own message: approved', () => {
    const log = session([typed('approve the demo plan', 1), typed('the screens are approved', 2), typed('ready to implement now', 3)])
    expect(check(lab({ readme: readme('approve the demo plan', 'the screens are approved', 'ready to implement now'), stories: SCREENS }), log).allowed).toBe(true)
  })
  it('with screens, one answer quoted for Plan and Ready: same owner message as Plan approved', () => {
    const log = session([ask('q1', 1), answer('q1', 'Approve the plan; ready to implement?', 'Approve the plan; ready to implement', 2), typed('the screens are approved', 3)])
    const words = 'Approve the plan; ready to implement'
    expect(linesOf(check(lab({ readme: readme(words, 'the screens are approved', words), stories: SCREENS }), log))).toEqual([
      'approvals: Ready to implement: same owner message as Plan approved',
    ])
  })
  it('"yes" typed once and quoted in all three: it holds no key (R7 a)', () => {
    const log = session([typed('yes', 1)])
    expect(linesOf(check(lab({ readme: readme('yes', 'yes', 'yes'), stories: SCREENS }), log))).toEqual([
      'approvals: Plan approved: the owner message holds no "plan", nor does the question it answers; Plan approved takes "plan" in the owner\'s own message or in the question the owner answered (an answer in the question box counts)', // 119.19 DW-5
      'approvals: UI approved: the owner message holds no "screen", "mockup" or "ui", nor does the question it answers; UI approved takes "screen", "mockup" or "ui" in the owner\'s own message or in the question the owner answered (an answer in the question box counts)',
      'approvals: Ready to implement: the owner message holds no "ready to implement", nor does the question it answers; Ready to implement takes "ready to implement" in the owner\'s own message or in the question the owner answered (an answer in the question box counts)',
    ])
  })
  it('Ready before the UI answer, UI before the plan: before the UI approval, before the plan approval', () => {
    const log = session([typed('ready to implement now', 1), typed('approve the demo plan', 2), typed('the screens are approved', 3)])
    expect(linesOf(check(lab({ readme: readme('approve the demo plan', 'the screens are approved', 'ready to implement now'), stories: SCREENS }), log))).toEqual([
      'approvals: Ready to implement: before the UI approval',
    ])
    const early = session([typed('the screens are approved', 1), typed('approve the demo plan', 2)])
    expect(linesOf(check(lab({ readme: readme('approve the demo plan', 'the screens are approved', 'ready to implement now'), stories: SCREENS }), early))[0]).toBe(
      'approvals: UI approved: before the plan approval',
    )
  })
  it('a record of another session is read from that session, beside the main one', () => {
    const dir = temp()
    const main = session([ask('q1'), answer('q1', 'Approve the plan?', 'approve the plan as written')], S1, dir)
    session([ask('q2'), answer('q2', 'Ready to implement?', 'yes, ready to implement it', 3)], S2, dir) // later than the plan answer
    const two = ['## Approvals', record('Plan approved', 'approve the plan as written'), NO_SCREENS, record('Ready to implement', 'yes, ready to implement it', '2026-12-08', ` (session ${S2})`)].join('\n')
    expect(check(lab({ readme: two }), main).allowed).toBe(true)
    const forged = two.replace(S2, 'aaaaaaaa-0000-4000-8000-000000000009')
    expect(linesOf(check(lab({ readme: forged }), main))).toEqual(['approvals: Ready to implement: session log cannot be read (no such file)'])
  })
})

// ── DW-4: the verdict ────────────────────────────────────────────────────────

describe('DW-4: gate()', () => {
  it('off with approvals.since unset and no approvalsExempt in the kit lock', () => {
    expect(check(lab({ settings: {} }), null)).toEqual({ allowed: true, why: 'off' })
    expect(check(lab({ settings: null }), null)).toEqual({ allowed: true, why: 'off' })
  })
  it('R17 (M3): on when the kit lock holds approvalsExempt; only the epics it lists are exempt; a bad list is an error', () => {
    const lock = (exempt) => ({ '.saen/process-kit.lock.json': JSON.stringify({ schemaVersion: 1, kitVersion: '1.8.1', layers: [], files: {}, approvalsExempt: exempt }) })
    expect(A.readSettings(lab({ settings: {}, extra: lock([]) }))).toMatchObject({ on: true, exempt: [] })
    expect(check(lab({ settings: {}, extra: lock([]) }), null).allowed).toBe(false)
    expect(check(lab({ settings: {}, extra: lock(['3-old', FOLDER]) }), null)).toEqual({ allowed: true, why: A.EXEMPT_WHY })
    expect(check(lab({ extra: lock(['12-other']) }), null).allowed).toBe(false)
    for (const bad of ['12-demo', [12], ['../12-demo'], ['demo']]) {
      expect(check(lab({ settings: {}, extra: lock(bad) }), null), JSON.stringify(bad)).toMatchObject({ allowed: false, settingsError: true })
    }
    // a lock of an older kit that holds a date and no list: the date turns nothing on
    const dated = { '.saen/process-kit.lock.json': JSON.stringify({ schemaVersion: 1, kitVersion: '1.8.1', layers: [], files: {}, approvalsSince: '2026-12-01' }) }
    expect(check(lab({ settings: {}, extra: dated }), null)).toEqual({ allowed: true, why: 'off' })
  })
  it('review B L9: an approvals group that is not an object or holds an unknown key is a settings error, not off', () => {
    for (const approvals of ['2026-12-01', null, [], { sinse: '2026-12-01' }, { since: '2026-12-01', extra: 1 }]) {
      const verdict = check(lab({ settings: { approvals } }), null)
      expect(verdict, JSON.stringify(approvals)).toMatchObject({ allowed: false, settingsError: true })
      expect(verdict.lines[0], JSON.stringify(approvals)).toMatch(/^approvals: settings in error: approvals/)
    }
    expect(check(lab({ settings: { approvals: { since: '2026-12-01', storyBranch: 'work/{story}-*' } } }), null).settingsError).toBeUndefined()
  })
  it('R17 (M3): no date exempts an epic: one whose first commit is years before approvals.since is gated', () => {
    expect(check(lab({ date: '2020-01-01T00:00:00Z' }), null).allowed).toBe(false)
    expect(check(lab({ date: '2026-12-01T00:00:00Z' }), null).allowed).toBe(false)
  })
  it('approvals.since turns the gate on from that day: later than today is off', () => {
    const repo = lab({ settings: { approvals: { since: '2026-12-01' } }, readme: 'x' })
    expect(A.gate({ repo, story: '12.1', transcriptPath: null }, { ...SYSTEM, now: () => Date.parse('2026-11-02T00:00:00Z') })).toEqual({ allowed: true, why: 'off' })
    expect(A.gate({ repo, story: '12.1', transcriptPath: null }, { ...SYSTEM, now: () => Date.parse('2026-12-01T00:00:00Z') }).allowed).toBe(false)
  })
  it('the bug lane: no brief, one batch, every story a fix, a valid Plan approved', () => {
    const bug = { 'STORY-12.1-a.md': story('12.1: Fix the empty list crash', null) }
    const readme = `## Approvals\n${record('Plan approved', 'fix it as planned')}\n`
    const log = session([typed('fix it as planned')])
    const lane = { readme, stories: bug, extra: { [`docs/epics/${FOLDER}/BATCHES.md`]: '# x\n\n## Batch 1: the fix\n' } }
    expect(check(lab(lane), log)).toEqual({ allowed: true, why: 'bug lane', wordsChecked: true })
    const feature = { ...lane, stories: { ...bug, 'STORY-12.2-b.md': story('12.2: a new list') } }
    expect(linesOf(check(lab(feature), log))).toEqual([
      'approvals: UI approved: story 12.1 has no "Screens and flow" section', 'approvals: Ready to implement: missing',
    ])
    expect(check(lab({ ...lane, extra: { ...lane.extra, [`docs/epics/${FOLDER}/BRIEF.md`]: 'brief' } }), log).allowed).toBe(false)
  })
  it('a forged README: every record, no owner message holds the words; the refusal text byte for byte', () => {
    const log = session([typed('something else entirely')])
    const result = check(lab(), log)
    expect(result).toMatchObject({ allowed: false, epic: FOLDER })
    expect(A.refusalLines(result, 'command-guard')).toEqual([
      `approvals: Plan approved: words not found in an owner message of session ${S1}`,
      `approvals: Ready to implement: words not found in an owner message of session ${S1}`,
      'command-guard: epic 12-demo is not approved for building. Show the owner the plan page with the one question "Approve the plan; ready to implement?", then record the answer under "## Approvals" in docs/epics/12-demo/README.md (docs/workflow/plan.md, "Approvals"). Override: SAEN_GUARD_OVERRIDE=<reason>, logged.',
    ])
  })
  it('missing records with screens: the plan page command, then the screens, then the question', () => {
    const SCREENS = { 'STORY-12.1-a.md': story('12.1: a page', '- the list page') }
    const last = (readme) => A.refusalLines(check(lab({ readme, stories: SCREENS }), R1_LOG()), 'agent-start-guard').at(-1)
    expect(last('# no records\n')).toContain('Show the owner the plan page (node .saen/plan-page.mjs docs/epics/12-demo), then')
    const plan = `## Approvals\n${record('Plan approved', 'Approve the demo plan now.')}\n`
    expect(last(plan)).toContain('Show the owner every new or changed screen in each state, with the flow, then')
  })
  it('no epic folder, or two: refused, never guessed', () => {
    const none = check(lab(), null, { story: '13.1' })
    expect(none).toEqual({ allowed: false, epic: null, lines: ['approvals: no epic folder docs/epics/13-* found'] })
    expect(A.refusalLines(none, 'command-guard').at(-1)).toBe('command-guard: the approvals cannot be checked, so building is refused. Override: SAEN_GUARD_OVERRIDE=<reason>, logged.')
    const two = lab({ extra: { 'docs/epics/012-other/README.md': 'x' } })
    expect(linesOf(check(two, null))).toEqual(['approvals: two epic folders for epic 12: 012-other, 12-demo'])
  })
  it('a README with ## Approvals in a story worktree only is never read', () => {
    const repo = lab({ readme: '# Epic 12\n' })
    const wt = join(dirname(repo), '12.1')
    git(repo, ['worktree', 'add', '-q', '-b', 'story/12.1-a', wt])
    put(wt, { [`docs/epics/${FOLDER}/README.md`]: README_R1 })
    expect(linesOf(check(repo, R1_LOG()))).toEqual(['approvals: Plan approved: missing', 'approvals: UI approved: missing', 'approvals: Ready to implement: missing'])
    git(repo, ['branch', 'feature/epic-12-demo'])
    git(repo, ['worktree', 'add', '-q', join(dirname(repo), 'integration'), 'feature/epic-12-demo'])
    put(join(dirname(repo), 'integration'), { [`docs/epics/${FOLDER}/README.md`]: README_R1 })
    expect(check(repo, R1_LOG()).allowed).toBe(true)
  })
  it('words: false checks the records only', () => {
    expect(check(lab(), null, { words: false })).toEqual({ allowed: true, why: 'approved', wordsChecked: false })
    expect(linesOf(check(lab(), null))).toEqual([
      'approvals: Plan approved: session log cannot be read (no transcript path)',
      'approvals: Ready to implement: session log cannot be read (no transcript path)',
    ])
  })
  it('storyOf: a story branch, a branch holding a story id, a story worktree path', () => {
    const repo = lab()
    const settings = A.readSettings(repo)
    expect(A.storyOf('story/12.1-a', repo, settings)).toEqual({ story: '12.1', epic: 12 })
    expect(A.storyOf('wip/12.1-a', repo, settings)).toEqual({ story: '12.1', epic: 12 })
    expect(A.storyOf('wip/12.9-a', repo, settings)).toBeNull()
    expect(A.storyOf('fix/12.1-a', repo, settings)).toBeNull()
    expect(A.storyOf('feature/epic-12-kit-1.8.1', repo, settings)).toBeNull()
    expect(A.storyOf('/tmp/wt/12.1', repo, settings)).toEqual({ story: '12.1', epic: 12 })
  })
})

// ── DW-5: screens ────────────────────────────────────────────────────────────

describe('DW-5: hasScreens and "UI approved: not needed"', () => {
  it('reads the Screens and flow section', () => {
    expect(A.hasScreens(story('1.1: a'))).toBe(false)
    expect(A.hasScreens(story('1.1: a', '- the page'))).toBe(true)
    expect(A.hasScreens(story('1.1: a', 'No UI\n\n- the page'))).toBe(true)
    expect(A.hasScreens(story('1.1: a', 'A new page.'))).toBe(true)
    expect(A.hasScreens(story('1.1: a', null))).toBeNull()
  })
  it('a story with screens makes not needed fail', () => {
    const stories = { 'STORY-12.1-a.md': story('12.1: a'), 'STORY-12.2-b.md': story('12.2: b', '- the page') }
    // with screens, R1 does not let one answer fill Plan and Ready
    expect(linesOf(check(lab({ stories }), R1_LOG()))).toEqual([
      'approvals: UI approved: not needed, but story 12.2 has screens', 'approvals: Ready to implement: same owner message as Plan approved',
    ])
  })
  it('a story with no Screens and flow section fails', () => {
    expect(linesOf(check(lab({ stories: { 'STORY-12.1-a.md': story('12.1: a', null) } }), R1_LOG()))).toEqual([
      'approvals: UI approved: story 12.1 has no "Screens and flow" section', 'approvals: Ready to implement: same owner message as Plan approved',
    ])
  })
})

// ── DW-6: settings from the default ref ──────────────────────────────────────

describe('DW-6: readSettings reads the default ref\'s committed copy only', () => {
  it('an uncommitted approvals.since is ignored', () => {
    const repo = lab({ settings: {} })
    put(repo, { '.saen/process.json': JSON.stringify({ approvals: { since: '2026-12-01' } }) })
    expect(A.readSettings(repo)).toMatchObject({ since: null, storyBranch: 'story/{story}-*' })
    expect(check(repo, null)).toEqual({ allowed: true, why: 'off' })
  })
  it('origin/HEAD wins over local main; a bad committed value is an error', () => {
    const repo = lab({ settings: { approvals: { storyBranch: 'nope' } } })
    expect(A.readSettings(repo).error).toMatch(/^approvals\.storyBranch: must hold \{story\} exactly once/)
    git(repo, ['update-ref', 'refs/remotes/origin/trunk', git(repo, ['rev-parse', 'HEAD~0'])])
    put(repo, { '.saen/process.json': JSON.stringify({ approvals: { since: '2026-12-02' } }) })
    git(repo, ['commit', '-qam', 'since'])
    git(repo, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk'])
    expect(A.readSettings(repo).error).toMatch(/storyBranch/)
  })
  it('review A M5: origin/HEAD moved to an old branch does not turn the gate off; on from the earliest date', () => {
    const repo = lab({ settings: {} })
    const old = git(repo, ['rev-parse', 'HEAD'])
    put(repo, { '.saen/process.json': JSON.stringify({ approvals: { since: '2026-12-03' } }) })
    git(repo, ['commit', '-qam', 'since'])
    git(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
    git(repo, ['update-ref', 'refs/remotes/origin/old', old])
    git(repo, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/old'])
    expect(A.readSettings(repo)).toMatchObject({ on: true, since: '2026-12-03', ref: { branch: 'old' } })
    expect(check(repo, null).allowed).toBe(false)
    git(repo, ['checkout', '-q', '-b', 'later', old])
    put(repo, { '.saen/process.json': JSON.stringify({ approvals: { since: '2026-12-02' } }) })
    git(repo, ['commit', '-qam', 'earlier date'])
    git(repo, ['update-ref', 'refs/remotes/origin/master', 'HEAD'])
    expect(A.readSettings(repo)).toMatchObject({ since: '2026-12-02' })
  })
  it('review A M5: no default ref while the work tree holds a date is a settings error, not off', () => {
    const repo = lab({ settings: { approvals: { since: '2026-12-01' } } })
    git(repo, ['branch', '-q', '-m', 'main', 'develop'])
    expect(A.readSettings(repo)).toMatchObject({ noRef: true, error: 'no default ref to read the settings from' })
    expect(check(repo, null)).toMatchObject({ allowed: false, settingsError: true })
    const plain = lab({ settings: {} })
    git(plain, ['branch', '-q', '-m', 'main', 'develop'])
    expect(check(plain, null)).toEqual({ allowed: true, why: 'off' })
  })
})

// ── DW-7: the log's limits and the cache ─────────────────────────────────────

describe('DW-7: the transcript read: limits and cache', () => {
  const why = (path, system = SYSTEM) => T.ownerMessages(path, system)
  it('a missing file, a link, a folder or another user\'s file cannot be read; one cut mid-line is read to its last line break (L14); one over 256 MiB is read in a stream', () => {
    const dir = temp()
    const good = session([typed(ONE)], S1, dir)
    symlinkSync(good, join(dir, 'link.jsonl'))
    mkdirSync(join(dir, 'folder.jsonl'))
    writeFileSync(join(dir, 'cut.jsonl'), `${JSON.stringify(typed(ONE))}\n{"type":"us`)
    const big = join(dir, 'big.jsonl')
    const fd = openSync(big, 'w')
    ftruncateSync(fd, 300 * 1024 * 1024 - 1)
    closeSync(fd)
    writeFileSync(big, '\n', { flag: 'a' })
    expect(why(join(dir, 'none.jsonl'))).toEqual({ ok: false, why: 'no such file' })
    expect(why(join(dir, 'link.jsonl'))).toEqual({ ok: false, why: 'a link' })
    expect(why(join(dir, 'folder.jsonl'))).toEqual({ ok: false, why: 'not a regular file' })
    expect(why(good, { ...SYSTEM, uid: () => statSync(good).uid + 1 })).toEqual({ ok: false, why: "another user's file" })
    expect(why(join(dir, 'cut.jsonl')).messages.map((m) => m.text)).toEqual([ONE])
    expect(why(big)).toEqual({ ok: true, messages: [] }) // one line over 4 MiB, skipped (R8: long logs are read in a stream)
    expect(why(good).messages).toHaveLength(1)
  })
  it('a line over 4 MiB is skipped; the lines after it are read', () => {
    const long = typed(`${ONE} ${'x'.repeat(4 * 1024 * 1024)}`, 1)
    const read = why(session([long, typed('the owner after the long line', 2)]))
    expect(read.messages.map((m) => m.text)).toEqual(['the owner after the long line'])
  })
  it('lines but no owner message: no owner message found', () => {
    const log = session([{ type: 'user', timestamp: at(1), message: { content: ONE } }])
    expect(linesOf(check(lab(), log))[0]).toBe('approvals: Plan approved: no owner message found; if Claude Code changed its log format, use the override')
  })
  it('the cache holds offsets only, 0600 in a 0700 folder; a forged offset at a tool result counts for nothing', () => {
    const repo = lab()
    const log = session([ask('q1', 1), answer('q1', 'Approve the plan; ready to implement?', 'Approve the demo plan now.', 2)])
    expect(check(repo, log).allowed).toBe(true)
    const folder = join(repo, '.git', 'saen-approvals')
    const file = join(folder, `${S1}.json`)
    expect(readdirSync(folder)).toEqual([`${S1}.json`])
    expect(statSync(folder).mode & 0o777).toBe(0o700)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    const text = readFileSync(file, 'utf8')
    for (const word of ['approve', 'demo', 'plan', 'Approve']) expect(text.split(word).length - 1, word).toBe(0)
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(['dev', 'ino', 'mark', 'offsets', 'since', 'size', 'start']) // 1.8.8 (112.2 DW-5): the start offset and its time
    // the same log with a tool result holding the words: a forged cache points only at that line
    const tool = { type: 'user', timestamp: at(3), message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: ONE }] }, toolUseResult: { stdout: ONE } }
    const forged = session([typed('hello there', 1), tool])
    check(repo, forged) // a true cache of this log, with its mark
    const toolAt = readFileSync(forged, 'utf8').indexOf('\n') + 1
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), offsets: [0, toolAt] }))
    expect(linesOf(check(repo, forged))[0]).toBe(`approvals: Plan approved: words not found in an owner message of session ${S1}`)
  })
  it('a cache whose file changed reads from 0', () => {
    const repo = lab()
    const log = session([typed('nothing yet', 1)])
    expect(check(repo, log).allowed).toBe(false)
    writeFileSync(log, `${JSON.stringify(typed('nothing yet', 1))}\n`) // a new inode on some systems, a smaller size
    rmSync(log)
    writeFileSync(log, [typed('nothing', 1), ask('q1', 2), answer('q1', 'Approve the plan; ready to implement?', 'Approve the demo plan now.', 3)].map((l) => `${JSON.stringify(l)}\n`).join(''))
    expect(check(repo, log).allowed).toBe(true)
  })
  it('a log rewritten in place to the same size and mtime (the same dev and inode) reads from 0', () => {
    // CI's ext4 gives a log deleted and written again its old inode; a rewrite in place keeps it on every system
    const repo = lab()
    const lines = [ask('q1', 2), answer('q1', 'Approve the plan; ready to implement?', 'Approve the demo plan now.', 3)]
    const after = lines.map((l) => `${JSON.stringify(l)}\n`).join('')
    const pad = Buffer.byteLength(after) - Buffer.byteLength(`${JSON.stringify(typed('', 1))}\n`)
    const log = session([typed('n'.repeat(pad), 1)])
    const time = 1_796_000_000 // whole seconds, so the mtime set twice is the same to the nanosecond
    utimesSync(log, time, time)
    expect(statSync(log).size).toBe(Buffer.byteLength(after))
    expect(check(repo, log).allowed).toBe(false)
    const before = statSync(log)
    writeFileSync(log, after)
    utimesSync(log, time, time)
    const now = statSync(log)
    expect([now.dev, now.ino, now.size, now.mtimeMs]).toEqual([before.dev, before.ino, before.size, before.mtimeMs])
    expect(check(repo, log).allowed).toBe(true)
  })
})

// ── DW-9: the command line and the sizes ─────────────────────────────────────

describe('DW-9: node .saen/approvals.mjs check <epic folder> [--transcript <file>]', () => {
  const run = (cwd, args) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8', env: ENV })
    return { status: r.status, stdout: r.stdout, stderr: r.stderr }
  }
  it('exit 0 approved, 1 not, 2 usage, 3 settings in error', () => {
    const repo = lab()
    // kit 1.8.4 (story 110.7 DW-3): by hand with no --transcript, records that name no session and no
    // CLAUDE_CODE_SESSION_ID leave the words unread: exit 1, and approved is printed nowhere (it was exit 0, approved)
    expect(run(repo, ['check', `docs/epics/${FOLDER}`])).toEqual({
      status: 1,
      stdout: "approvals: the owner's words were not checked (no session named, and no CLAUDE_CODE_SESSION_ID); " +
        'whether mockups are needed, and their order, were not checked\n' +
        "approvals: run this in the session that holds the owner's answers, or give --transcript <its log>\n",
      stderr: '',
    })
    expect(run(repo, ['check', `docs/epics/${FOLDER}`, '--transcript', R1_LOG()])).toEqual({ status: 0, stdout: 'approvals: approved\n', stderr: '' })
    const no = run(repo, ['check', `docs/epics/${FOLDER}`, '--transcript', session([typed('no')])])
    expect(no.status).toBe(1)
    expect(no.stdout.split('\n')[2]).toMatch(/^approvals: epic 12-demo is not approved for building\. /)
    for (const args of [[], ['check'], ['check', 'docs/epics/x'], ['check', `docs/epics/${FOLDER}`, '--words', 'x'], ['show', `docs/epics/${FOLDER}`]]) {
      expect(run(repo, args).status, args.join(' ')).toBe(2)
    }
    expect(run(lab({ settings: { approvals: { since: '2026-1-1' } } }), ['check', `docs/epics/${FOLDER}`]).status).toBe(3)
    expect(run(lab({ settings: {} }), ['check', `docs/epics/${FOLDER}`])).toMatchObject({ status: 0, stdout: 'approvals: off (the kit lock has no approvalsExempt, and approvals.since is not set or is later than today)\n' })
  })
  it('the new files are at most 500 lines and 40,960 bytes', () => {
    for (const name of ['approvals.mjs', 'approvals-transcript.mjs', 'approvals-records.mjs']) {
      const text = readFileSync(join(REPO, 'kit', 'core', '.saen', name), 'utf8')
      expect(text.split('\n').length - 1, name).toBeLessThanOrEqual(500)
      expect(Buffer.byteLength(text), name).toBeLessThanOrEqual(40960)
    }
  })
})

// ── story 119.8 DW-6 and DW-8: the Ready record counts only on a plan the Ready gate passes ──

describe('119.8 DW-6: the Ready record under the 1.9.8 rules', () => {
  const REC = () => import('../../kit/core/.saen/review-record.mjs')
  const lock = (version) => JSON.stringify({ schemaVersion: 1, kitVersion: version, layers: ['core'], files: {} })
  const tight = [
    '# STORY-12.1: a', '', '**Model**: sonnet', '**Risk**: none', '', '## Goal', '', 'Build it.', '',
    '## Screens and flow', '', 'No UI', '',
    '## Tasks', '', '- **T1** it (~30 min). Files: `src/a.mjs`. Meets: DW-1.', '',
    '## Done When', '', '- [ ] **DW-1** it works (test: `tests/a.test.mjs`)', '',
    '## Files', '', '- Create: `src/a.mjs`', '',
  ].join('\n')
  const epicLab = (version = '1.9.8', stories = { 'STORY-12.1-a.md': tight }) =>
    lab({ stories, extra: { '.saen/process-kit.lock.json': lock(version) } })
  /** A done design attack (no guard layer: self-attested) on the repo's HEAD. */
  async function attack(repo) {
    const rec = await REC()
    let out = ''
    const system = { ...rec.SYSTEM, cwd: () => repo, out: (t) => (out += t), err: () => {} }
    const head = git(repo, ['rev-parse', 'HEAD'])
    expect(await rec.main(['start', '--kind', 'design-attack', '--epic', FOLDER, '--commit', head], system)).toBe(0)
    expect(await rec.main(['done', '--id', out.trim().split('\n').at(-1), '--findings', 'none'], system)).toBe(0)
  }
  const quiet = (fn) => {
    const write = process.stderr.write
    process.stderr.write = () => true // the self-attested note
    try { return fn() } finally { process.stderr.write = write }
  }

  it('B-8: a Ready record with no design attack on the plan is not counted; after the attack it is', async () => {
    const repo = epicLab()
    const refused = check(repo, R1_LOG())
    expect(refused.allowed).toBe(false)
    expect(refused.lines).toEqual([expect.stringMatching(/^approvals: Ready to implement: not counted: the Ready gate at its commit [0-9a-f]{12} has 1 problem\(s\): plan: no done design attack on this plan/)])
    await attack(repo)
    expect(quiet(() => check(repo, R1_LOG()))).toEqual({ allowed: true, why: 'approved', wordsChecked: true })
  })
  it('a plan that fails the spec check is not counted, the problems named', async () => {
    const repo = epicLab('1.9.8', { 'STORY-12.1-a.md': story('12.1: a') })
    await attack(repo)
    const result = quiet(() => check(repo, R1_LOG()))
    expect(result.allowed).toBe(false)
    expect(result.lines[0]).toMatch(/not counted: the Ready gate .* problem\(s\): spec: STORY-12\.1 Tasks: missing; .*spec: STORY-12\.1 Model: no \*\*Model\*\*: line/)
  })
  it('a Ready line in the work tree only, in no commit, is not counted', async () => {
    const readme = ['# Epic 12', '', '## Approvals', '', record('Plan approved', ONE), NO_SCREENS, ''].join('\n')
    const repo = lab({ readme, stories: { 'STORY-12.1-a.md': tight }, extra: { '.saen/process-kit.lock.json': lock('1.9.8') } })
    await attack(repo)
    writeFileSync(join(repo, 'docs', 'epics', FOLDER, 'README.md'), README_R1)
    const result = quiet(() => check(repo, R1_LOG()))
    expect(result.allowed).toBe(false)
    expect(result.lines).toEqual([expect.stringMatching(/^approvals: Ready to implement: the Ready record is in no commit of [0-9a-f]{12}: commit README\.md/)])
  })
  it('the record is judged at its first commit: a later plan edit does not change this verdict (119.9 owns it)', async () => {
    const repo = epicLab()
    await attack(repo)
    const added = tight.replace('(test: `tests/a.test.mjs`)', '(test: `tests/a.test.mjs`)\n- [ ] **DW-2** more, TBD')
    put(repo, { [`docs/epics/${FOLDER}/stories/STORY-12.1-a.md`]: added }) // a line added after Ready, loose (TBD, no test)
    git(repo, ['commit', '-q', '-am', 'later'])
    // The Ready record still counts: its gate is judged at its first commit, so the loose line at HEAD names no Ready
    // problem (119.8 DW-6). The added line is refused by 119.9's rule instead (119.9 DW-1: a Done When line added after
    // Ready needs a new owner answer), so the one line is the Plan line naming the change.
    const result = quiet(() => check(repo, R1_LOG()))
    expect(result.allowed).toBe(false)
    expect(result.lines).toEqual([expect.stringMatching(/^approvals: Plan approved: story 12\.1: a line of "## Done When" was added after Ready: "- \[ \] \*\*DW-2\*\* more, TBD"/)])
  })
  it('the build gates read it: a story\'s gate with words unchecked refuses too', () => {
    const repo = epicLab()
    const result = A.gate({ repo, story: '12.1', words: false }, SYSTEM)
    expect(result.allowed).toBe(false)
    expect(result.lines[0]).toMatch(/Ready to implement: not counted/)
  })
})

describe('119.8 DW-8: an epic under the 1.9.7 rules keeps them', () => {
  it('no default ref with a 1.9.8 lock: the Ready record counts with no design attack and a loose plan', () => {
    const repo = lab({ extra: { '.saen/process-kit.lock.json': JSON.stringify({ schemaVersion: 1, kitVersion: '1.9.7', layers: ['core'], files: {} }) } })
    expect(check(repo, R1_LOG())).toEqual({ allowed: true, why: 'approved', wordsChecked: true })
  })
  it('an epic whose Ready answer is older than the adopt commit keeps the 1.9.7 rules', () => {
    const repo = lab({ extra: { '.saen/process-kit.lock.json': JSON.stringify({ schemaVersion: 1, kitVersion: '1.9.7', layers: ['core'], files: {} }) } })
    put(repo, { '.saen/process-kit.lock.json': JSON.stringify({ schemaVersion: 1, kitVersion: '1.9.8', layers: ['core'], files: {} }) })
    git(repo, ['commit', '-q', '-am', 'adopt'], { GIT_COMMITTER_DATE: '2026-12-10T12:00:00Z', GIT_AUTHOR_DATE: '2026-12-10T12:00:00Z' })
    expect(check(repo, R1_LOG())).toEqual({ allowed: true, why: 'approved', wordsChecked: true })
  })
})
