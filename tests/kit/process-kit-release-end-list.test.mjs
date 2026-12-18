/**
 * process-kit-release-end-list.test.mjs — story 115.4 (kit 1.9.4) DW-4: the release report prints "Owner's end list",
 * "Decisions taken in the owner's absence", "Judge files changed on this branch" and the guard override and refusal
 * counts (always), from `kit/core/.saen/release-end-list.mjs`.
 *
 * Fixtures are files in the shapes the stories share (BATCHES.md): the guard's `guard-end-list.jsonl` ({ time, repo,
 * branch, path, change }) and `check-records/judge-writes.jsonl` ({ time, repo, branch, path, via, epic }; 1.9.4's
 * `guard-judge-writes.jsonl` before the 1.9.5 fix round), the rulings log
 * (`- <date> <key> = <value>: <reason> (by the lead)`), an ESCALATIONS.md, the watchman's incidents and decisions, and
 * the guards' override and refusal lines. Each test builds a throwaway git repo and state folder.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const KIT = join(__dirname, '..', '..', 'kit', 'core')
const CORE = join(KIT, '.saen')
const TEMPLATE = readFileSync(join(KIT, 'docs', 'epics', '_release-report-template.md'), 'utf8')
const EPIC = '115-kit-x'
const WRITES = join('check-records', 'judge-writes.jsonl') // judge-writes.mjs THE RECORD (1.9.5 fix round)
/** Writes the records in the check-records folder, made 0700 as the kit makes it (other readers check its mode). */
const putWrites = (w, text) => (mkdirSync(join(w.state, 'check-records'), { recursive: true, mode: 0o700 }), writeFileSync(join(w.state, WRITES), text, { mode: 0o600 }))

const scratch = []
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
function temp(prefix = 'kit-end-list-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}
const GIT_BIN = temp('kit-end-list-git-')
symlinkSync(spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim(), join(GIT_BIN, 'git'))
const git = (dir, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: dir, encoding: 'utf8', env: { PATH: GIT_BIN, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
const put = (path, text) => (mkdirSync(dirname(path), { recursive: true }), writeFileSync(path, text))
const jsonl = (list) => `${list.map((one) => JSON.stringify(one)).join('\n')}\n`

let E, repoOf
beforeAll(async () => {
  E = await import(pathToFileURL(join(CORE, 'release-end-list.mjs')).href)
  repoOf = (await import(pathToFileURL(join(CORE, 'broker-log.mjs')).href)).repoOf
})

const ESCALATIONS = [
  '# Escalations', '',
  '## E1: answered', '- Time: 2026-12-17T10:00:00Z', '- From: worker w1', '- Stage: drive', '- Blocks: none',
  '- Question: Raise the worker cap to 6?', '- Option 1: yes (Recommended)', '- Answer: 2026-12-17, the lead: raised to 6, the load is low', '',
  '## E2: answered', '- Time: 2026-12-17T11:00:00Z', '- From: worker w2', '- Stage: drive', '- Blocks: none',
  '- Question: Spend more?', '- Option 1: yes', '- Answer: 2026-12-17, the owner: "yes"', '',
  '## E3: open', '- Time: 2026-12-17T12:00:00Z', '- From: worker w3', '- Stage: drive', '- Blocks: none',
  '- Question: Still open?', '- Option 1: yes', '- Answer:', '',
].join('\n')
const RULINGS = [
  '# Rulings', '',
  '- 2026-12-17 workers.max = 6: the machine had room (by the lead)',
  '- 2026-12-17 drive.maxCpu = 12: two builders waited on CPU (by the lead)',
  '- a line of another shape',
  '',
].join('\n')

/** A repo with the epic folder committed, an origin/main ref, and a state folder; `now`: a time after the commit. */
function world({ originRef = true } = {}) {
  const top = temp('kit-end-list-repo-')
  git(top, 'init', '-q', '-b', 'main')
  put(join(top, '.saen', 'process.json'), '{ "schemaVersion": 1 }\n')
  put(join(top, 'docs', 'epics', EPIC, 'README.md'), '# Epic\n')
  git(top, 'add', '-A')
  git(top, 'commit', '-q', '-m', 'epic')
  if (originRef) git(top, 'update-ref', 'refs/remotes/origin/main', git(top, 'rev-parse', 'HEAD'))
  git(top, 'commit', '-q', '--allow-empty', '-m', 'work on the branch')
  const state = temp('kit-end-list-state-')
  const id = repoOf(top).repo
  const nowMs = Date.now() // after the commits: inside the window, and never later than the report's run
  const now = new Date(nowMs).toISOString()
  const old = '2020-01-01T00:00:00.000Z'
  // agent-lock-ready.mjs writes `time: Date.now()` (a number) to guard-end-list.jsonl and check-records/judge-writes.jsonl
  return { top, state, id, now, old, nowMs, oldMs: Date.parse(old) }
}

/** Every fixture file of the shapes above, this repo's lines and others'. */
function fixtures(w) {
  put(join(w.top, 'docs', 'epics', EPIC, '_evidence', 'rulings.md'), RULINGS)
  put(join(w.top, 'docs', 'epics', EPIC, 'ESCALATIONS.md'), ESCALATIONS)
  put(join(w.state, 'guard-end-list.jsonl'), jsonl([
    { time: w.nowMs, repo: w.id, branch: 'feature/epic-115-kit-x', path: '.github/workflows/ci.yml', change: 'add a job: units' },
    { time: w.nowMs, repo: w.top, branch: 'story/115.4-x', path: '.claude/settings.json', change: 'a hook entry' },
    { time: w.nowMs, repo: 'other-repo-0123456789ab', branch: 'main', path: 'x', change: 'not this repo' },
    { time: w.oldMs, repo: w.id, branch: 'main', path: 'old.json', change: 'before the window' },
  ]))
  putWrites(w, jsonl([
    { time: w.nowMs, repo: w.id, branch: 'feature/epic-115-kit-x', path: '.saen/process.json', via: 'lock', epic: EPIC },
    { time: w.nowMs, repo: w.top, branch: 'story/115.2-y', path: '.saen/kit-hashes.json', via: 'watch', epic: EPIC },
    { time: w.nowMs, repo: w.id, branch: 'feature/epic-999-z', path: '.saen/other.json', via: 'lock', epic: '999-z' },
    { time: w.oldMs, repo: w.id, branch: 'feature/epic-115-kit-x', path: '.saen/before.json', via: 'lock', epic: EPIC },
  ]))
  put(join(w.state, 'guard-overrides.jsonl'), jsonl([
    { time: w.now, repo: w.id, pattern: 'p1', reason: 'r' },
    { time: w.now, repo: w.id, pattern: 'approvals x', reason: 'the owner said', ownerOnly: true },
    { time: w.now, repo: 'other-repo-0123456789ab', pattern: 'p', reason: 'r' },
    { time: w.old, repo: w.id, pattern: 'p', reason: 'r' },
  ]))
  put(join(w.state, 'guard-overrides.jsonl.1'), jsonl([{ time: w.now, repo: w.id, pattern: 'p0', reason: 'r' }]))
  put(join(w.state, 'guard-refusals.jsonl'), jsonl([
    { time: w.now, repo: w.top, guard: 'command-guard', key: 'k', ms: 1, line: 'l', ownerOnly: false },
    { time: w.now, repo: w.top, guard: 'command-guard', key: 'k2', ms: 1, line: 'l', ownerOnly: true },
    { time: w.now, repo: '/elsewhere/repo', guard: 'command-guard', key: 'k', ms: 1, line: 'l', ownerOnly: false },
  ]))
  put(join(w.state, 'incidents', `${w.id}.jsonl`), jsonl([
    { id: 'hooks-missing-aaaaaaaaaaaa', time: w.now, level: 'owner', rule: 'hooks-missing', subject: 'hidden-subject-text', action: 'hidden-action-text', state: 'open' },
    { id: 'wait-queue-bbbbbbbbbbbb', time: w.now, level: 'owner', rule: 'wait-queue', subject: 's', action: 'a', state: 'open' },
    { id: 'wait-queue-bbbbbbbbbbbb', time: w.now, level: 'lead', rule: 'wait-queue', subject: 's', action: 'a', state: 'open' },
    { id: 'fix-failed-cccccccccccc', time: w.now, level: 'owner', rule: 'fix-failed', subject: 's', action: 'a', state: 'done' },
  ]))
  put(join(w.state, 'incidents', 'machine.jsonl'), jsonl([{ id: 'disk-low-dddddddddddd', time: w.now, level: 'owner', rule: 'disk-low', subject: 's', action: 'a', state: 'acked' }]))
  put(join(w.state, 'watchman', 'decisions.jsonl'), jsonl([
    { time: w.now, repo: w.id, id: 'wait-long-eeeeeeeeeeee', rule: 'wait-long', state: 'open' },
    { time: w.now, repo: 'other-repo-0123456789ab', id: 'wait-long-ffffffffffff', rule: 'wait-long', state: 'open' },
  ]))
}

const systemOf = (w, runNode) => ({ now: () => Date.now() + 60_000, stateDir: () => w.state, home: () => w.state, ...(runNode ? { runNode } : {}) })

describe('DW-4: the four sections from fixture files', () => {
  it("Owner's end list: the owner's steps, the writes the lock still refused, and the incidents still typed owner", () => {
    const w = world()
    fixtures(w)
    const unread = []
    const parts = E.endListParts(w.top, [EPIC], systemOf(w, () => ({ code: 0, stdout: '', stderr: '' })), unread)
    expect(unread).toEqual([])
    for (const step of ['Merge the epic PR to the default branch', 'npm publish', 'spends money', 'Any secret']) expect(parts.end).toContain(step)
    // security review M3: the change meant stays in the state file; the report gives a fixed phrase in its place
    expect(parts.end).toContain(`- ${w.now} \`.github/workflows/ci.yml\` on \`feature/epic-115-kit-x\`: the write meant is in the state file`)
    expect(parts.end).toContain('`.claude/settings.json` on `story/115.4-x`: the write meant is in the state file')
    expect(parts.end).not.toMatch(/add a job: units|a hook entry/)
    expect(parts.end).not.toContain('not this repo')
    expect(parts.end).not.toContain('old.json')
    expect(parts.end).toContain('- incident `hooks-missing-aaaaaaaaaaaa`, rule `hooks-missing`, open')
    expect(parts.end).toContain('- incident `disk-low-dddddddddddd`, rule `disk-low`, acked (machine)')
    expect(parts.end).not.toContain('wait-queue-bbbbbbbbbbbb') // its newest line is the lead's
    expect(parts.end).not.toContain('fix-failed-cccccccccccc') // done
    expect(parts.end).not.toMatch(/hidden-(subject|action)-text/) // subjects and actions are never printed (R23)
  })

  it("Decisions taken in the owner's absence: the rulings, the lead's escalation answers and the watchman's open decisions", () => {
    const w = world()
    fixtures(w)
    const parts = E.endListParts(w.top, [EPIC], systemOf(w, () => ({ code: 0 })), [])
    expect(parts.decisions).toContain('- 2026-12-17 workers.max = 6: the machine had room (by the lead)')
    expect(parts.decisions).toContain('- 2026-12-17 drive.maxCpu = 12: two builders waited on CPU (by the lead)')
    expect(parts.decisions).toContain('- 1 list lines of rulings.md are not of the ruling shape and are left out.')
    expect(parts.decisions).not.toContain('a line of another shape')
    expect(parts.decisions).toContain('- E1 2026-12-17, the lead answered: raised to 6, the load is low (question: Raise the worker cap to 6?)')
    expect(parts.decisions).not.toMatch(/E2|E3/)
    expect(parts.decisions).toContain('incident `wait-long-eeeeeeeeeeee`, rule `wait-long`')
    expect(parts.decisions).not.toContain('ffffffffffff')
  })

  it('Judge files changed on this branch: the allowed writes of this repo and epic, then judge-check changed against the merge base', () => {
    const w = world()
    fixtures(w)
    const calls = []
    const runNode = (args, cwd) => (calls.push([args, cwd]), { code: 1, stdout: 'M .saen/process.json\nA .saen/kit-hashes.json\n', stderr: 'judge-check: 2 judge files changed\n' })
    const parts = E.endListParts(w.top, [EPIC], systemOf(w, runNode), [])
    expect(parts.judge).toContain(`- ${w.now} \`.saen/process.json\` on \`feature/epic-115-kit-x\` (via lock, epic ${EPIC})`)
    expect(parts.judge).toContain('`.saen/kit-hashes.json` on `story/115.2-y` (via watch, epic 115-kit-x)')
    expect(parts.judge).not.toContain('other.json') // another epic's
    expect(parts.judge).not.toContain('before.json') // a number time before the window
    const base = git(w.top, 'rev-parse', 'refs/remotes/origin/main')
    expect(calls).toEqual([[[join(CORE, 'judge-check.mjs'), 'changed', '--base', base], w.top]])
    expect(parts.judge).toContain(`- \`judge-check changed --base ${base.slice(0, 12)}\` lists:\n  - M .saen/process.json\n  - A .saen/kit-hashes.json`)
  })

  it('story 115.7: a time as ms (the writer\'s shape) and as ISO text both count, printed as ISO; any other time is left out', () => {
    const w = world()
    putWrites(w, jsonl([
      { time: w.nowMs, repo: w.id, branch: 'b', path: '.saen/ms.json', via: 'lock', epic: EPIC },
      { time: w.now, repo: w.id, branch: 'b', path: '.saen/iso.json', via: 'watch', epic: EPIC },
      { time: true, repo: w.id, branch: 'b', path: '.saen/bool.json', via: 'lock', epic: EPIC },
      { repo: w.id, branch: 'b', path: '.saen/none.json', via: 'lock', epic: EPIC },
    ]))
    put(join(w.state, 'guard-end-list.jsonl'), jsonl([{ time: w.nowMs, repo: w.id, branch: 'b', path: '.github/x.yml', change: 'c' }]))
    const parts = E.endListParts(w.top, [EPIC], systemOf(w, () => ({ code: 0 })), [])
    expect(parts.judge).toContain(`- ${w.now} \`.saen/ms.json\` on \`b\` (via lock, epic ${EPIC})`)
    expect(parts.judge).toContain(`- ${w.now} \`.saen/iso.json\` on \`b\` (via watch, epic ${EPIC})`)
    expect(parts.judge).not.toMatch(/bool\.json|none\.json/)
    expect(parts.end).toContain(`- ${w.now} \`.github/x.yml\` on \`b\`: the write meant is in the state file`)
  })

  it('judge-check: no judge file changed, a refusal, and no default ref are each said in one line', () => {
    const w = world()
    expect(E.endListParts(w.top, [EPIC], systemOf(w, () => ({ code: 0, stdout: 'judge-check: no judge file changed\n' })), []).judge).toMatch(/: no judge file changed\.$/m)
    expect(E.endListParts(w.top, [EPIC], systemOf(w, () => ({ code: 1, stdout: '', stderr: 'judge-check: refused: a shallow clone\n' })), []).judge).toContain('gave no list: judge-check: refused: a shallow clone')
    const bare = world({ originRef: false })
    let ran = 0
    expect(E.endListParts(bare.top, [EPIC], systemOf(bare, () => (ran += 1, { code: 0 })), []).judge).toContain('not run: no default ref')
    expect(ran).toBe(0)
  })

  it('the real judge-check.mjs runs when no runNode is given (a repo without judgeFromMain: exit 0)', () => {
    const w = world()
    const parts = E.endListParts(w.top, [EPIC], { now: () => Date.now() + 60_000, stateDir: () => w.state }, [])
    expect(parts.judge).toMatch(/`judge-check changed --base [0-9a-f]{12}`: no judge file changed\.$/m)
  })

  it('Guard overrides and refusals: the counts of this repo in the window, the .1 file too, always printed', () => {
    const w = world()
    fixtures(w)
    const parts = E.endListParts(w.top, [EPIC], systemOf(w, () => ({ code: 0 })), [])
    expect(parts.guard).toContain('| Guard overrides (`guard-overrides.jsonl`) | 3 | 1 |')
    expect(parts.guard).toContain('| Guard refusals (`guard-refusals.jsonl`) | 2 | 1 |')
    const empty = world()
    const none = E.endListParts(empty.top, [EPIC], systemOf(empty, () => ({ code: 0 })), [])
    expect(none.guard).toContain('| Guard overrides (`guard-overrides.jsonl`) | 0 | 0 |')
    expect(none.guard).toContain('| Guard refusals (`guard-refusals.jsonl`) | 0 | 0 |')
    expect(none.end).toContain('Merge the epic PR')
    expect(none.decisions).toContain('- No ruling in `_evidence/rulings.md`.')
    expect(none.judge).toContain('- No allowed judge-file write was logged.')
  })

  it('a record that is a link is named in unread and not read; text from a file is made safe', () => {
    const w = world()
    const real = join(w.state, 'elsewhere.jsonl')
    put(real, jsonl([{ time: w.now, repo: w.id, pattern: 'p', reason: 'r' }]))
    symlinkSync(real, join(w.state, 'guard-overrides.jsonl'))
    put(join(w.state, 'guard-end-list.jsonl'), jsonl([{ time: w.nowMs, repo: w.id, branch: 'b', path: 'a`b|c', change: 'line\nnext <script> [x](y)' }]))
    const unread = []
    const parts = E.endListParts(w.top, [EPIC], systemOf(w, () => ({ code: 0 })), unread)
    expect(unread).toEqual(["the state folder's guard-overrides.jsonl is a symbolic link"])
    expect(parts.guard).toContain('| Guard overrides (`guard-overrides.jsonl`) | 0 | 0 |')
    expect(parts.end).toContain('`a?b?c` on `b`: the write meant is in the state file')
  })

  it('security review M3: a refused command with a secret-looking token never reaches the report, only time, path and branch', () => {
    const w = world()
    const token = ['ghp', 'FAKE0FAKE0FAKE0FAKE0FAKE0FAKE0FAKE0F'].join('_')
    put(join(w.state, 'guard-end-list.jsonl'), jsonl([
      { time: w.nowMs, repo: w.id, branch: 'story/115.4-x', path: '.claude/settings.json', change: `{"env":{"GH_TOKEN":"${token}"}}` },
      { time: w.nowMs, repo: w.id, branch: 'story/115.4-x', path: '', change: `curl -H "Authorization: token ${token}" https://example.invalid` },
    ]))
    const parts = E.endListParts(w.top, [EPIC], systemOf(w, () => ({ code: 0 })), [])
    const report = Object.values(parts).join('\n')
    expect(report).not.toContain(token)
    expect(report).not.toContain('FAKE0FAKE0')
    expect(report).not.toMatch(/Authorization|GH_TOKEN/)
    expect(parts.end).toContain(`- ${w.now} \`.claude/settings.json\` on \`story/115.4-x\`: the write meant is in the state file`)
  })

  it('security review M1: the allowed writes come from the chained check-records store; a line in the old root file is not read', () => {
    const w = world()
    put(join(w.state, 'guard-judge-writes.jsonl'), jsonl([{ time: w.nowMs, repo: w.id, branch: 'b', path: 'package.json', via: 'lock', epic: EPIC }]))
    const parts = E.endListParts(w.top, [EPIC], systemOf(w, () => ({ code: 0 })), [])
    expect(parts.judge).not.toContain('package.json')
    expect(parts.judge).toContain('`check-records/judge-writes.jsonl`')
  })

  it('two epics: each epic\'s rulings under its name', () => {
    const w = world()
    put(join(w.top, 'docs', 'epics', '116-y', '_evidence', 'rulings.md'), '- 2026-12-18 workers.max = 4: back to the default (by the lead)\n')
    git(w.top, 'add', '-A')
    git(w.top, 'commit', '-q', '-m', 'epic 116')
    const parts = E.endListParts(w.top, [EPIC, '116-y'], systemOf(w, () => ({ code: 0 })), [])
    expect(parts.decisions).toMatch(/\*\*115-kit-x\*\*\n\n- No ruling[^\n]*\n\n\*\*116-y\*\*\n\n- 2026-12-18 workers\.max = 4/)
  })
})

describe('DW-4: withEndList and the report', () => {
  const parts = { end: 'END', decisions: 'DEC', judge: 'JUDGE', guard: 'GUARD' }

  it('the template holds the four headings, after the brief changes and before the speed section', () => {
    const heads = TEMPLATE.split('\n').filter((line) => line.startsWith('## '))
    const at = (heading) => heads.indexOf(heading)
    expect(Object.values(E.HEADINGS).map(at)).toEqual([2, 3, 4, 5])
    expect(at('## Brief changes after the plan')).toBe(1)
    expect(at('## Speed')).toBe(6)
  })

  it('fills each heading of the report; a heading the report lacks goes before ## Speed, else at the end', () => {
    const filled = E.withEndList(`# R\n\n${Object.values(E.HEADINGS).join('\n\n')}\n\n## Speed\n`, parts)
    expect(filled).toBe(`# R\n\n## Owner's end list\n\nEND\n\n## Decisions taken in the owner's absence\n\nDEC\n\n## Judge files changed on this branch\n\nJUDGE\n\n## Guard overrides and refusals\n\nGUARD\n\n## Speed\n`)
    expect(E.withEndList('# R\n\n## Speed\n\nS\n', parts)).toBe(`# R\n\n## Owner's end list\n\nEND\n\n## Decisions taken in the owner's absence\n\nDEC\n\n## Judge files changed on this branch\n\nJUDGE\n\n## Guard overrides and refusals\n\nGUARD\n\n## Speed\n\nS\n`)
    expect(E.withEndList('# R\n', { guard: 'GUARD' })).toBe('# R\n\n## Guard overrides and refusals\n\nGUARD\n')
  })

  it('release-report.mjs --print shows the four sections from the state folder and the epic', () => {
    const w = world()
    put(join(w.top, 'docs', 'epics', '_release-report-template.md'), TEMPLATE)
    put(join(w.top, 'docs', 'epics', EPIC, '_evidence', 'agent-runs.jsonl'), jsonl([{ date: '2026-12-17', story: '115.4', stage: 'build', model: 'opus', tokens: 10, minutes: 1, kind: 'agent', note: null }]))
    git(w.top, 'add', '-A')
    git(w.top, 'commit', '-q', '-m', 'template and log')
    fixtures(w)
    const r = spawnSync(process.execPath, [join(CORE, 'release-report.mjs'), '--version', '1.9.4', '--epic', EPIC, '--print'],
      { cwd: w.top, encoding: 'utf8', env: { PATH: GIT_BIN, HOME: w.state, SAEN_STATE_DIR: w.state, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' }, timeout: 120_000 })
    expect(r.status, r.stderr).toBe(0)
    const out = r.stdout
    const order = [...Object.values(E.HEADINGS), '## Speed'].map((heading) => out.indexOf(`\n${heading}\n`))
    expect(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), JSON.stringify(order)).toBe(true)
    expect(out).toContain('- Merge the epic PR to the default branch of each repo.')
    expect(out).toContain('- 2026-12-17 workers.max = 6: the machine had room (by the lead)')
    expect(out).toContain('`.saen/process.json` on `feature/epic-115-kit-x` (via lock, epic 115-kit-x)')
    expect(out).toContain('| Guard overrides (`guard-overrides.jsonl`) | 3 | 1 |')
  })
})
