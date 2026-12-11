/**
 * process-kit-1-8-4-rules.test.mjs — story 110.10: the docs, install steps and flow page of kit 1.8.4.
 *
 * Each Done When item DW-1 to DW-17 is pinned by phrases that must stand in the named files (joined: line breaks
 * become single spaces). Each check is a function of the texts it reads, so it also runs on a broken in-memory copy.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const REPO = join(__dirname, '..', '..')
const DOCS = join(REPO, 'kit', 'core', 'docs')
const WF = join(DOCS, 'workflow')
const F = {
  WORKFLOW: join(DOCS, 'WORKFLOW.md'),
  PLAN: join(WF, 'plan.md'),
  BUILD: join(WF, 'build.md'),
  FINISH: join(WF, 'finish-and-release.md'),
  SETTINGS: join(WF, 'settings.md'),
  BUG: join(WF, 'bug-path.md'),
  SESSIONS: join(WF, 'sessions.md'),
  BRIEF: join(DOCS, 'epics', '_brief-template.md'),
  EPICNEW: join(REPO, 'kit', 'skills', '.claude', 'skills', 'sl-epic-new', 'SKILL.md'),
  REFERENCE: join(REPO, 'docs', 'reference.md'),
  README: join(REPO, 'README.md'),
  CHANGELOG: join(REPO, 'CHANGELOG.md'),
  PAGE: join(REPO, 'docs', 'how-sl-kit-works.html'),
}
const name = (p) => relative(REPO, p)
const read = (p) => readFileSync(p, 'utf8')
const joined = (text) => text.split('\n').map((l) => l.trim().replace(/^>\s?/, '')).join(' ').replace(/ {2,}/g, ' ')
const texts = (over = {}) => new Map(Object.values(F).map((p) => [p, over[p] ?? read(p)]))

/** Pins: [id, file, phrase]. Each phrase must stand in the file once or more. */
const PINS = [
  ['DW-1', F.PLAN, "linked from each story's `## Screens and flow`, not from the brief"],
  ['DW-1', F.PLAN, 'BRIEF.md'],
  ['DW-1', F.EPICNEW, 'never from `BRIEF.md`'],
  ['DW-2', F.FINISH, 'node .saen/fail-before.mjs run --epic <folder>'],
  ['DW-2', F.FINISH, "passing tests inside a failing file stay the reviewer's job"],
  ['DW-2', F.FINISH, 'Only a green full run'],
  ['DW-2', F.FINISH, 'was built after the full run'],
  ['DW-2', F.FINISH, '`--allow-empty`'],
  ['DW-2', F.SETTINGS, '`--allow-empty`'],
  ['DW-2', F.SETTINGS, 'fail-before'],
  ['DW-2', F.REFERENCE, 'fail-before.mjs'],
  ['DW-3', F.FINISH, "`optIn.localGate`'s push rule still counts only a full pass"],
  ['DW-4', F.PLAN, 'exits 1'],
  ['DW-4', F.PLAN, 'before kit 1.8.4'],
  ['DW-4', F.PLAN, 'The one exception is the report'],
  ['DW-4', F.REFERENCE, 'exits 1'],
  ['DW-5', F.BUG, 'optIn.fixLane'],
  ['DW-5', F.BUG, 'fixLane.riskPaths'],
  ['DW-6', F.REFERENCE, 'agent-runs.mjs so-far'],
  ['DW-6', F.REFERENCE, 'epic-compare.mjs'],
  ['DW-6', F.FINISH, 'so-far --epic <folder>'],
  ['DW-6', F.FINISH, 'epic-data.json'],
  ['DW-6', F.FINISH, 'epic-compare.mjs'],
  ['DW-7', F.README, 'hooks.mjs check'],
  ['DW-7', F.README, 'hooks.mjs add'],
  ['DW-7', F.README, 'stops nothing'],
  ['DW-7', F.README, 'never edits Claude settings'],
  ['DW-8', F.SESSIONS, 'stays open until the release check has passed'],
  ['DW-8', F.FINISH, 'stays open until the release check has passed'],
  ['DW-10', F.CHANGELOG, 'Adopting:'],
  ['DW-12', F.SETTINGS, 'commands.skipList'],
  ['DW-12', F.SETTINGS, 'SAEN_REPORT_DIR'],
  ['DW-12', F.SETTINGS, 'skips-allowed.json'],
  ['DW-12', F.SETTINGS, 'exits non-zero'],
  ['DW-12', F.FINISH, 'skips-allowed.json'],
  ['DW-12', F.FINISH, 'skipped tests: not checked (commands.skipList is not set)'],
  ['DW-12', F.BUILD, 'skips-allowed.json'],
  ['DW-12', F.REFERENCE, 'skips-allowed.json'],
  ['DW-13', F.BUILD, '<script>: refused: <why>'],
  ['DW-13', F.FINISH, '<script>: refused: <why>; finish it, then run again'],
  ['DW-14', F.SETTINGS, '`broker.ports`'],
  ['DW-14', F.SETTINGS, '"20000-20999"'],
  ['DW-14', F.SETTINGS, 'every worktree has kit 1.8.4'],
  ['DW-14', F.REFERENCE, '`--ports <n>`'],
  ['DW-14', F.REFERENCE, 'SAEN_PORTS'],
  ['DW-14', F.REFERENCE, 'SAEN_PORT'],
  ['DW-14', F.REFERENCE, 'Move fixed test ports out of that range'],
  ['DW-15', F.REFERENCE, 'story-ready: no token line'],
  ['DW-15', F.BUILD, "READY needs the story's token line (by hand: a note)"],
  ['DW-15', F.BUILD, 'story-ready: token line not checked'],
  ['DW-16', F.WORKFLOW, 'question box'],
  ['DW-16', F.PLAN, 'question box'],
  ['DW-16', F.EPICNEW, 'with choices and the recommended one first'],
  ['DW-16', F.SESSIONS, 'was answered earlier in this session'],
  ['DW-17', F.SESSIONS, 'session-guard: no epic for this session, so no handoff is checked'],
]

/** The pins that do not hold in the given texts, as `DW-n: file: phrase`. */
function pinProblems(map) {
  const problems = []
  for (const [id, file, phrase] of PINS) {
    if (!joined(map.get(file)).includes(phrase)) problems.push(`${id}: ${name(file)}: missing "${phrase}"`)
  }
  return problems
}

/** DW-1: no kit text tells people to link mockups from the brief. */
function mockupProblems(map) {
  const problems = []
  for (const file of [F.PLAN, F.BRIEF, F.EPICNEW, F.WORKFLOW]) {
    for (const sentence of joined(map.get(file)).split(/(?<=[.:;])\s/)) {
      if (!/mockup/i.test(sentence) || !/\bbrief\b/i.test(sentence)) continue
      if (/\b(not|never|no)\b[^.]*\bbrief\b/i.test(sentence) || /\bbrief\b[^.]*\b(not|never)\b/i.test(sentence)) continue
      if (/link\w*[^.]*(from|in|to) (the )?(`?BRIEF\.md`?|brief)\b/i.test(sentence)) problems.push(`${name(file)}: ${sentence.slice(0, 80)}`)
    }
  }
  return problems
}

describe('the 1.8.4 texts say what the scripts do (DW-1 to DW-17)', () => {
  it('every pinned phrase stands in its file', () => {
    const problems = pinProblems(texts())
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy with a phrase removed', () => {
    for (const [, file, phrase] of PINS) {
      expect(pinProblems(texts({ [file]: joined(read(file)).split(phrase).join('') })).length, `${name(file)}: ${phrase}`).toBeGreaterThan(0)
    }
  })

  it('no kit text tells people to link mockups from the brief; a broken copy is found (DW-1)', () => {
    expect(mockupProblems(texts())).toEqual([])
    const bad = `${read(F.PLAN)}\nLink each story's mockups from the brief.\n`
    expect(mockupProblems(texts({ [F.PLAN]: bad })).length).toBe(1)
    const fine = `${read(F.PLAN)}\nDo not link mockups from the brief.\n`
    expect(mockupProblems(texts({ [F.PLAN]: fine }))).toEqual([])
  })

  it('the flow page keeps its kit version, light mode and no product names (DW-9)', () => {
    const page = read(F.PAGE)
    expect(page).toContain('kit 1.8.4')
    expect(page).toContain('fail-before.mjs')
    expect(page).toContain('hooks.mjs')
    expect(page).not.toMatch(/prefers-color-scheme:\s*dark|data-theme=.?dark|light-dark\(/)
    expect(page).toMatch(/color-scheme:\s*light/)
    const script = page.match(/<script>([\s\S]*?)<\/script>/)[1]
    expect(() => new Function(script)).not.toThrow()
  })

  it('the changelog has a 1.8.4 draft right above 1.8.3, with an Adopting part (DW-10)', () => {
    const log = read(F.CHANGELOG)
    const at = log.indexOf('## 1.8.4')
    expect(at).toBeGreaterThan(-1)
    expect(log.slice(at).split('\n').find((l, i) => i > 0 && l.startsWith('## '))).toMatch(/^## 1\.8\.3/)
    expect(log.slice(at, log.indexOf('## 1.8.3'))).toContain('Adopting:')
  })

  it('the 1.8.4 changelog lines are at most 120 characters (DW-11)', () => {
    const log = read(F.CHANGELOG)
    const part = log.slice(log.indexOf('## 1.8.4'), log.indexOf('## 1.8.3'))
    const long = part.split('\n').filter((l) => [...l].length > 120 && !l.startsWith('|'))
    expect(long).toEqual([])
  })
})
