/**
 * process-kit-review-a-1-9-0.test.mjs: kit 1.9.0 release review fixes, group A (approvals and overrides).
 *
 * R111 (security H1): an owner quote must be newer than the newest approvals refusal of the epic; owner-only overrides
 * are named apart in the watchman's override line and listed in the PR report. M5 and R107 (final H2): after Ready an
 * added story passes with a `**Fixes batch check**` line or a ruling of BATCHES.md, an epic approved before the 1.9.0
 * lock is spared, and the PR report lists every story change. Final M1 (a refusal with no folder can be passed by the
 * owner's quote), M7 (a mark or a reworded line is no lost Done When line), M8 (the PR mockup check with no report or
 * no section), L1 (no override line beside the owner-away words), L4 (a held lease logs no override) and M16
 * (guard.warnAt is read). Every case works in temporary folders; none reads the real home, state folder or logs.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const KIT = join(__dirname, '..', '..', 'kit')
const lease = await import(join(KIT, 'core', '.saen', 'require-lease.mjs'))
const records = await import(join(KIT, 'guard', '.saen', 'guard-records.mjs'))
const checks = await import(join(KIT, 'core', '.saen', 'watchman-checks.mjs'))
const A = await import(join(KIT, 'core', '.saen', 'approvals.mjs'))
const T = await import(join(KIT, 'core', '.saen', 'approvals-transcript.mjs'))
const R = await import(join(KIT, 'core', '.saen', 'approvals-after-ready.mjs'))
const S = await import(join(KIT, 'core', '.saen', 'release-speed.mjs'))
const { repoOf } = await import(join(KIT, 'core', '.saen', 'broker-log.mjs'))

const scratch = []
afterAll(() => scratch.forEach((d) => rmSync(d, { recursive: true, force: true })))
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-review-a-')))
  scratch.push(d)
  return d
}
process.env.SAEN_STATE_DIR = temp() // never the real state folder
const ENV = { PATH: process.env.PATH ?? '', HOME: temp(), LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' }
const jsonl = (...lines) => lines.map((l) => `${JSON.stringify(l)}\n`).join('')

// ── R111 and M1: the owner's quote ───────────────────────────────────────────

describe('R111, M1: ownerPass takes the newest refusal of the epic, and a refusal that names only its number', () => {
  const WORDS = 'go ahead and merge the whole thing now'
  const REPO = '/nonexistent-review-repo'
  function setup(refusals, said) {
    const state = temp()
    writeFileSync(join(state, 'guard-refusals.jsonl'), jsonl(...refusals.map(([time, line]) => ({ time, repo: REPO, guard: 'command-guard', key: 'approvals', ms: 1, line, ownerOnly: true }))))
    const path = join(state, 'session.jsonl')
    writeFileSync(path, jsonl({ type: 'user', origin: { kind: 'human' }, timestamp: said, message: { role: 'user', content: `Please ${WORDS}.` } }))
    const Rmock = { stateDir: () => state, FILES: records.FILES, repoOf: () => REPO }
    return (pattern) => lease.ownerPass(Rmock, REPO, pattern, `the owner wrote: ${WORDS}`, path)
  }
  const LINE = 'command-guard: epic 7-lock is not approved for building.'
  it('a quote older than the newest refusal of the epic does not pass; one newer does', async () => {
    const between = setup([['2026-12-08T09:00:00.000Z', LINE], ['2026-12-08T14:00:00.000Z', LINE]], '2026-12-08T09:30:00.000Z')
    expect(await between('approvals 7-lock')).toBeNull()
    const after = setup([['2026-12-08T09:00:00.000Z', LINE], ['2026-12-08T14:00:00.000Z', LINE]], '2026-12-08T14:30:00.000Z')
    expect(await after('approvals 7-lock')).toEqual({ offset: expect.any(Number) })
  })
  it('M1: a refusal that could not name its folder (`approvals epic 7`) passes with a newer quote', async () => {
    const pass = setup([['2026-12-08T09:00:00.000Z', 'command-guard: the approvals of epic 7 cannot be checked, so building is refused.']], '2026-12-08T09:30:00.000Z')
    expect(await pass('approvals epic 7')).toEqual({ offset: expect.any(Number) })
    const other = setup([['2026-12-08T09:00:00.000Z', LINE]], '2026-12-08T09:30:00.000Z') // 7-lock's line is not epic 7's
    expect(await other('approvals epic 7')).toBeNull()
  })
})

// ── L1 and L4: the override lines ────────────────────────────────────────────

describe('L1: the owner-away words never stand beside an override line', () => {
  it('ownerAway drops the trailing "Override: SAEN_GUARD_OVERRIDE=<reason>, logged."', () => {
    const text = lease.ownerAway('epic 12-demo is not approved for building. Show the owner the plan. Override: SAEN_GUARD_OVERRIDE=<reason>, logged.')
    expect(text).not.toContain('Override: SAEN_GUARD_OVERRIDE')
    expect(text).toBe(`epic 12-demo is not approved for building. Show the owner the plan.\n${lease.OWNER_PUSH}\n${lease.OWNER_AWAY}`)
  })
})

describe('L4: a command a held lease covers logs no override', () => {
  const entry = { text: 'npm test', words: ['npm', 'test'], names: { needs: ['stack'] } }
  const systemOf = (env, logged) => ({
    env: () => env, cwd: () => '/x', now: () => 0, pid: 4242, repo: async () => null, append: async (v) => logged.push(v),
    grantOf: async () => ({}), entry: async (id) => ({ id, repo: null, pid: 4242, bootId: 'b', start: 1 }),
    identity: async () => ({ is: 'running', bootId: 'b', start: 1 }), missing: async () => null, parent: () => null,
  })
  it('SAEN_LEASE held and an override set: passes, nothing logged', async () => {
    const logged = []
    expect(await lease.unheld([{ entry, held: null }], systemOf({ SAEN_LEASE: 'lease-1', SAEN_GUARD_OVERRIDE: 'a good reason' }, logged))).toBeNull()
    expect(logged).toEqual([])
  })
  it('no SAEN_LEASE and an override set: passes, logged checked: false', async () => {
    const logged = []
    expect(await lease.unheld([{ entry, held: null }], systemOf({ SAEN_GUARD_OVERRIDE: 'a good reason' }, logged))).toBeNull()
    expect(logged).toEqual([expect.objectContaining({ pattern: 'npm test', reason: 'a good reason', checked: false })])
  })
})

// ── M16: guard.warnAt ────────────────────────────────────────────────────────

describe('M16: warnLine reads guard.warnAt', () => {
  const t = { ms: 6000, part: 'git log', partMs: 5000 }
  it('with guard.warnAt 0.9 a check at 6 of 8 s says nothing; without it, it warns at half', () => {
    const repo = temp()
    mkdirSync(join(repo, '.git'))
    mkdirSync(join(repo, '.saen'))
    expect(records.warnShare(repo)).toBe(0.5)
    expect(records.warnLine('command-guard', t, 8000, records.warnShare(repo))).toMatch(/took 6\.0 s of its 8 s limit/)
    writeFileSync(join(repo, '.saen', 'process.json'), JSON.stringify({ guard: { warnAt: 0.9 } }))
    expect(records.warnShare(join(repo, '.saen'))).toBe(0.9)
    expect(records.warnLine('command-guard', t, 8000, records.warnShare(repo))).toBeNull()
    writeFileSync(join(repo, '.saen', 'process.json'), JSON.stringify({ guard: { warnAt: 3 } }))
    expect(records.warnShare(repo)).toBe(0.5)
  })
})

// ── R111: the watchman's override line ───────────────────────────────────────

describe('R111: the watchman names owner-only overrides apart from the count', () => {
  it('"3 in 24 h; owner-only: approvals 7-lock"', async () => {
    const [state, top] = [temp(), temp()]
    const now = Date.parse('2026-12-10T12:00:00.000Z')
    const time = new Date(now - 60_000).toISOString()
    writeFileSync(join(state, 'guard-overrides.jsonl'), jsonl({ time, repo: 'app', pattern: 'require-lease', reason: 'r1' },
      { time, repo: 'app', pattern: 'approvals 7-lock', reason: 'owner: go', ownerOnly: true }, { time, repo: 'app', pattern: 'approvals 7-lock', reason: 'owner: go', ownerOnly: true },
      { time, repo: 'other', pattern: 'approvals 9-x', reason: 'r', ownerOnly: true }))
    const found = []
    const system = { exists: () => true, git: () => ({ ok: false }), settings: () => ({ ok: true, settings: { watchman: { enabled: true } } }), home: () => ENV.HOME, err: () => {}, node: () => null, here: () => KIT }
    const ctx = { system, now, flags: { dryRun: true }, state, io: { readJson: () => ({}) }, call: async () => [], find: (rules, list) => found.push(...list) }
    await checks.drift(ctx, new Map([['app', [top]]]))
    expect(found.find((f) => f.rule === 'guard-overrides')?.action).toBe('3 in 24 h; owner-only: approvals 7-lock')
  })
})

// ── M7 and R107: the stories after Ready, by rows ────────────────────────────

const storyText = (done, extra = '') => `# Story 12.1: a\n\n## Goal\n\nBuild it.\n${extra}\n## Done When\n\n${done.join('\n')}\n`
const DONE = ['- [ ] **DW-1** the form refuses an empty name', '- [ ] **DW-2** the list shows ten rows']

describe('M7: a mark or a reworded line is no lost Done When line', () => {
  const rows = (now, rulings = new Set()) => R.storyChanges(new Map([['12.1', storyText(DONE)]]), new Map([['12.1', now]]), rulings)
  it('the unverified mark of sl-verify-story reads as an open item', () => {
    expect(rows(storyText([DONE[0].replace('[ ]', '[⚠️ unverified — no test covers this]'), DONE[1].replace('[ ]', '[x]')]))).toEqual([])
  })
  it('a reworded line passes when the section names a new ruling of BATCHES.md; without one it needs a new answer', () => {
    const reworded = storyText([DONE[0], '- [ ] **DW-2** the list shows ten rows per page (R12)'])
    expect(rows(reworded, new Set(['R12']))).toEqual([{ id: '12.1', kind: 'changed', line: DONE[1], why: 'ruling R12' }])
    expect(rows(reworded, new Set())).toEqual([{ id: '12.1', kind: 'changed', line: DONE[1], why: null }])
  })
  it('a struck line is a removed line: it never passes, a ruling or not', () => {
    expect(rows(storyText([DONE[0], `- [ ] ~~${DONE[1].slice(6)}~~ (dropped, R12)`]), new Set(['R12']))).toEqual([{ id: '12.1', kind: 'changed', line: DONE[1], why: null }])
  })
})

// ── R107, M5, M8: a git lab (as process-kit-approvals-three-1-8-8.test.mjs) ──

const S1 = 'ccccccc1-0000-4000-8000-000000000001'
const FOLDER = '12-demo'
const EPIC = `docs/epics/${FOLDER}`
const MOCK = `${EPIC}/_evidence/mockups`
const [PLAN, UI, READY] = ['approve the demo plan', 'the screens are approved', 'ready to implement it now']
const BRIEF = '# Brief\n\n### In scope\n\n- one\n\n### Out of scope\n\n- not this\n'
const BATCHES = '# Batches\n\n## Rulings\n\n- **R5** (fix): story 12.3 carries the ruling.\n'
const UI_TIME = Date.parse('2026-12-08T10:02:00Z')
function git(dir, args, env = {}) {
  const who = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false']
  const r = spawnSync('git', [...who, '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8', env: { ...ENV, ...env } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
function commitAt(root, files, date) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text))
  }
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'change'], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date })
}
const typed = (text, m) => ({ type: 'user', origin: { kind: 'human' }, timestamp: `2026-12-08T10:0${m}:00.000Z`, message: { role: 'user', content: text } })
const story = (id, body = '') => `# Story ${id}: x\n\n## Goal\n\nBuild it.\n${body}\n## Screens and flow\n\n${id === '12.1' ? '- [x](../_evidence/mockups/list.png)' : 'No UI'}\n\n## Done When\n\n- [ ] **DW-1** one\n`
function lab() {
  const root = join(temp(), 'repo')
  const home = temp()
  mkdirSync(root)
  git(root, ['init', '-q', '-b', 'main'])
  const readme = ['# Epic 12', '', '## Approvals', '', `- **Plan approved**: 2026-12-08, the owner: "${PLAN}" (brief ${A.briefHash(BRIEF)}) (session ${S1})`,
    `- **UI approved**: 2026-12-08, the owner: "${UI}" (session ${S1})`, `- **Ready to implement**: 2026-12-08, the owner: "${READY}" (session ${S1})`, ''].join('\n')
  commitAt(root, {
    [`${EPIC}/README.md`]: readme, [`${EPIC}/BRIEF.md`]: BRIEF, [`${EPIC}/BATCHES.md`]: BATCHES,
    [`${EPIC}/stories/STORY-12.1-a.md`]: story('12.1'), [`${EPIC}/stories/STORY-12.2-b.md`]: story('12.2'),
    '.saen/process.json': { approvals: { since: '2026-12-01' } },
    '.saen/process-kit.lock.json': { schemaVersion: 1, kitVersion: '1.8.4', layers: ['core'], files: {} },
    [`${MOCK}/list.png`]: 'a picture',
  }, '2026-12-05T12:00:00Z')
  const file = join(home, '.claude', 'projects', root.replace(/[^A-Za-z0-9]/g, '-'), `${S1}.jsonl`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, jsonl(typed(PLAN, 1), typed(UI, 2), typed(READY, 3)))
  const system = { ...T.SYSTEM, home: () => home, env: () => undefined }
  return {
    root, system,
    verdict: () => A.gate({ repo: root, story: '12.1', transcriptPath: file }, { ...T.SYSTEM, home: () => home }),
    later: (files, minute) => commitAt(root, files, `2026-12-08T10:${String(minute).padStart(2, '0')}:00Z`),
    head: () => git(root, ['rev-parse', 'HEAD']),
  }
}
const ADDED = `${EPIC}/stories/STORY-12.3-c.md`

describe('R107: a story added after Ready', () => {
  it('with a `**Fixes batch check**` line, or naming a ruling of BATCHES.md: allowed', () => {
    const l = lab()
    l.later({ [ADDED]: story('12.3', '\n**Fixes batch check**: 0123456789ab\n') }, 5)
    expect(l.verdict()).toMatchObject({ allowed: true })
    const m = lab()
    m.later({ [ADDED]: story('12.3', '\nCarries ruling R5.\n') }, 5)
    expect(m.verdict()).toMatchObject({ allowed: true })
  })
  it('naming a ruling BATCHES.md does not hold, or none: refused as before', () => {
    const l = lab()
    l.later({ [ADDED]: story('12.3', '\nCarries ruling R9.\n') }, 5)
    expect(l.verdict().lines[0]).toMatch(/the stories changed after Ready \(was 12\.1, 12\.2; now 12\.1, 12\.2, 12\.3\)/)
  })
  it('an epic whose Ready answer is older than the 1.9.0 lock on the default ref is spared', () => {
    const l = lab()
    l.later({ '.saen/process-kit.lock.json': { schemaVersion: 1, kitVersion: '1.9.0', layers: ['core'], files: {} } }, 4)
    l.later({ [ADDED]: story('12.3') }, 5)
    expect(l.verdict()).toMatchObject({ allowed: true })
  })
})

describe('M5, R107: the PR report lists the story changes after Ready', () => {
  it('each added story with why it passed, and a story with no change gives the none line', () => {
    const l = lab()
    expect(R.storySection(l.root, [FOLDER], l.system)).toBe('No story changed after Ready.')
    l.later({ [ADDED]: story('12.3', '\nCarries ruling R5.\n'), [`${EPIC}/stories/STORY-12.4-d.md`]: story('12.4') }, 5)
    expect(R.storySection(l.root, [FOLDER], l.system).split('\n')).toEqual([
      '- story 12.3: added after Ready: passes (ruling R5)',
      '- story 12.4: added after Ready: needs a new plan answer',
    ])
  })
})

describe('M8: the PR mockup check with no report, or a report without the section', () => {
  it('no report names the epic: refused when a mockup changed, passed when none did', () => {
    const l = lab()
    expect(R.prMockupCheck({ repo: l.root, folder: FOLDER, head: l.head(), report: null, approvalTime: UI_TIME })).toEqual({ ok: true, lines: [] })
    l.later({ [`${MOCK}/list.png`]: 'a rewritten picture' }, 5)
    const got = R.prMockupCheck({ repo: l.root, folder: FOLDER, head: l.head(), report: null, approvalTime: UI_TIME })
    expect(got.ok).toBe(false)
    expect(got.lines[0]).toBe('refused: no PR report names the epic, and 1 mockup(s) changed after approval')
    expect(S.prMockups(l.root, FOLDER).ok).toBe(false) // check-gate pr's call: no report under docs/releases/ no longer passes
  })
  it('a report from an older template (no section) passes when no mockup changed', () => {
    const l = lab()
    expect(R.prMockupCheck({ repo: l.root, folder: FOLDER, head: l.head(), report: '## Review\n', approvalTime: UI_TIME })).toEqual({ ok: true, lines: [] })
  })
})

describe('R111: the PR report lists owner-only overrides', () => {
  it('a section of the window\'s owner-only lines of this repo, before ## Speed', () => {
    const l = lab()
    const state = temp()
    const repo = repoOf(l.root).repo
    writeFileSync(join(state, 'guard-overrides.jsonl'), jsonl(
      { time: '2026-12-08T11:00:00.000Z', repo, pattern: 'approvals 12-demo', reason: 'owner: ready to implement it now', ownerOnly: true, offset: 10 },
      { time: '2026-12-08T11:00:00.000Z', repo, pattern: 'require-lease', reason: 'a reason' },
      { time: '2026-12-08T11:00:00.000Z', repo: 'other', pattern: 'approvals 9-x', reason: 'r', ownerOnly: true }))
    const system = { now: () => Date.parse('2026-12-08T12:00:00.000Z'), stateDir: () => state, home: () => ENV.HOME, approvals: l.system }
    const parts = S.speedParts(l.root, { epics: [FOLDER], since: Date.parse('2026-12-08T00:00:00.000Z'), until: null }, system, '# x', [])
    expect(parts.owners).toBe('- 2026-12-08T11:00:00.000Z `approvals 12-demo`: "owner: ready to implement it now"')
    const report = S.withSpeed('# R\n\n## Brief changes after the plan\n\n## Speed\n\ntext\n', parts)
    expect(report.indexOf('## Owner-only overrides')).toBeGreaterThan(report.indexOf('## Stories changed after Ready'))
    expect(report.indexOf('## Owner-only overrides')).toBeLessThan(report.indexOf('## Speed'))
  })
})
