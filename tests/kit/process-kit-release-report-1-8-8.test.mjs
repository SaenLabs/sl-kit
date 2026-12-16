/**
 * process-kit-release-report-1-8-8.test.mjs: story 112.10 (kit 1.9.0), T5.
 *
 * DW-3: `release-report.mjs` puts the list of mockups changed after the owner's UI answer first in the report, each with
 * its story, before and after; none gives "No mockup changed after approval."; the PR template and the release-report
 * template carry the section first.
 *
 * Each case makes a git repo in a temporary folder (an empty home, so no real git config is read) with the kit's
 * template, epic `docs/epics/12-demo/` whose README records `UI approved` in its first commit, a session log holding the
 * owner's answer just after it (R85), and runs its main on it with --print (the log's home is the test's, through
 * `system.approvals`).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const REPO = join(__dirname, '..', '..')
const CORE = join(REPO, 'kit', 'core')
const SCRIPT = join(CORE, '.saen', 'release-report.mjs')
const TEMPLATE = join(CORE, 'docs', 'epics', '_release-report-template.md')
const PR_TEMPLATE = join(CORE, 'docs', 'epics', '_pr-template.md')
const HEADING = '## Mockups changed after approval'
const NONE = 'No mockup changed after approval.'
const FOLDER = '12-demo'
const EPIC = `docs/epics/${FOLDER}`
const MOCK = `${EPIC}/_evidence/mockups`

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-rr-three-')))
  scratch.push(d)
  return d
}
const HOME = temp()
const ENV = { PATH: process.env.PATH ?? '', HOME, XDG_CONFIG_HOME: HOME, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' }
const SESSION = 'ccccccc1-0000-4000-8000-000000000001'
function git(dir, args, env = {}) {
  const who = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false']
  const r = spawnSync('git', [...who, '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8', env: { ...ENV, ...env } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
}
function commitAt(root, files, date) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'change'], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date })
}
const STORY = '# Story 12.1: a\n\n## Screens and flow\n\n- [x](../_evidence/mockups/a.png)\n\n## Done When\n'
const README = ['# Epic 12', '', '## Approvals', '', '- **UI approved**: 2026-12-05, the owner: "the screens are approved" (session ' + SESSION + ')', ''].join('\n')

const { main, SYSTEM } = await import(SCRIPT)

/** A repo whose first commit records `UI approved` with mockup a.png; `after` commits follow. Returns the --print output. */
async function report(after = []) {
  const root = join(temp(), 'repo')
  mkdirSync(root)
  git(root, ['init', '-q', '-b', 'main'])
  commitAt(root, {
    'docs/epics/_release-report-template.md': readFileSync(TEMPLATE, 'utf8'),
    '.saen/process.json': JSON.stringify({ schemaVersion: 1, approvals: { since: '2026-12-01' } }),
    [`${EPIC}/README.md`]: README, [`${EPIC}/stories/STORY-12.1-a.md`]: STORY, [`${MOCK}/a.png`]: 'A',
  }, '2026-12-05T12:00:00Z')
  const log = join(HOME, '.claude', 'projects', root.replace(/[^A-Za-z0-9]/g, '-'), `${SESSION}.jsonl`)
  mkdirSync(dirname(log), { recursive: true })
  const answer = { type: 'user', origin: { kind: 'human' }, timestamp: '2026-12-05T12:01:00.000Z', message: { role: 'user', content: 'the screens are approved' } }
  writeFileSync(log, `${JSON.stringify(answer)}\n`)
  after.forEach((files, i) => commitAt(root, files, `2026-12-06T12:0${i}:00Z`))
  mkdirSync(join(root, EPIC, '_evidence'), { recursive: true })
  const line = { date: '2026-12-01', story: '12.1', stage: 'build', model: 'sonnet', tokens: 100, minutes: 5, kind: 'agent', note: 'n' }
  writeFileSync(join(root, EPIC, '_evidence', 'agent-runs.jsonl'), `${JSON.stringify(line)}\n`)
  const out = []
  const system = {
    ...SYSTEM, cwd: () => root, home: () => HOME, stateDir: () => HOME, out: (t) => out.push(t), err: () => {},
    runGh: () => ({ missing: true, code: null, stdout: '', stderr: '' }),
    approvals: { home: () => HOME, env: () => undefined },
  }
  await main(['--version', '1.9.0', '--epic', FOLDER, '--print'], system)
  return out.join('')
}
const firstHeading = (text) => text.split('\n').find((l) => l.startsWith('## '))

describe('DW-3: the changed mockups come first in the report', () => {
  it('a changed mockup: one line with its story, before and after, in the first section', async () => {
    const out = await report([{ [`${MOCK}/a.png`]: 'A2' }])
    expect(firstHeading(out)).toBe(HEADING)
    const section = out.slice(out.indexOf(HEADING), out.indexOf('\n## ', out.indexOf(HEADING) + 1))
    const rows = section.split('\n').filter((l) => l.startsWith('- '))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatch(/^- `_evidence\/mockups\/a\.png` \(story 12\.1\): before `_evidence\/mockups\/a\.png` \([0-9a-f]{8}\), after `_evidence\/mockups\/a\.png` \([0-9a-f]{8}\)$/)
    expect(section).not.toContain(NONE)
  })
  it('a new mockup has before none; a removed one has after none', async () => {
    const out = await report([{ [`${MOCK}/b.png`]: 'B' }])
    expect(out).toMatch(/^- `_evidence\/mockups\/b\.png` \(story none\): before none, after `_evidence\/mockups\/b\.png` \(/m)
  })
  it('none changed: "No mockup changed after approval."', async () => {
    const out = await report([{ 'unrelated.txt': 'x' }])
    expect(out).toContain(`${HEADING}\n\n${NONE}\n`)
  })
  it('the report template and the PR template carry the section first', () => {
    for (const path of [TEMPLATE, PR_TEMPLATE]) {
      const text = readFileSync(path, 'utf8')
      expect(firstHeading(text), path).toBe(HEADING)
      expect(text.split(HEADING).length - 1, path).toBe(1)
    }
  })
})
