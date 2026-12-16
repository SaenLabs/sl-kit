/**
 * process-kit-approvals-newest-1-8-8.test.mjs: kit 1.8.8, the owner's newest words win
 * (`kit/core/.saen/approvals-transcript.mjs` readWords and `opens`, through `approvals.mjs` gate(), the guard's call).
 *
 * DW-1: a later typed owner message that starts with the record's words moves the record to it; one that only holds
 * the words inside other text does not. DW-2: a message that starts with a refusal word counts for nothing, also when
 * it is the newest. DW-3: the order Plan, UI, Ready holds with the newest messages, and a newer Plan answer after the
 * Ready message is named in the order refusal.
 *
 * Each case makes a real git repo in a temporary folder with epic `docs/epics/12-demo/` (first commit 2026-12-05) and a
 * session log in a temporary home. Mockup `new.png` is first committed at 10:05 on the day of the answers, so a UI
 * answer counts for it only when it is newer than 10:05. No case reads the real home or the real state folder.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as A from '../../kit/core/.saen/approvals.mjs'
import * as T from '../../kit/core/.saen/approvals-transcript.mjs'

const S1 = 'ccccccc1-0000-4000-8000-000000000001'
const FOLDER = '12-demo'
const EPIC = `docs/epics/${FOLDER}`
const PLAN = 'approve the demo plan'
const UI = 'the screens are approved'
const READY = 'ready to implement it now'
const OK = { allowed: true, why: 'approved' }

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-newest-')))
  scratch.push(d)
  return d
}
process.env.SAEN_STATE_DIR = temp() // never the real state folder
const ENV = { PATH: process.env.PATH ?? '', HOME: temp(), LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' }
function git(dir, args, env = {}) {
  const who = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false']
  const r = spawnSync('git', [...who, '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8', env: { ...ENV, ...env } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
}
function commitAt(root, files, date) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text))
  }
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'change'], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date })
}
const at = (m) => `2026-12-08T10:${String(m).padStart(2, '0')}:00.000Z`
const typed = (text, m) => ({ type: 'user', origin: { kind: 'human' }, timestamp: at(m), message: { role: 'user', content: text } })
const said = (text, m) => ({ type: 'assistant', timestamp: at(m), message: { content: [{ type: 'text', text }] } })
const asked = (id, m) => ({ type: 'assistant', timestamp: at(m), message: { content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: {} }] } })
const answer = (id, question, text, m) => ({
  type: 'user', timestamp: at(m), message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'answered' }] },
  toolUseResult: { answers: { [question]: text } },
})
const record = (title, words) => `- **${title}**: 2026-12-08, the owner: "${words}" (session ${S1})`
const README = ['# Epic 12', '', '## Approvals', '', record('Plan approved', PLAN), record('UI approved', UI), record('Ready to implement', READY), ''].join('\n')
const STORY = '# Story 12.1: a\n\n## Goal\n\nBuild it.\n\n## Screens and flow\n\n- the list\n- [list](../_evidence/mockups/list.png)\n' +
  '- [new](../_evidence/mockups/new.png)\n\n## Done When\n'
const LATE = ["approvals: UI approved: 12.1's mockup _evidence/mockups/new.png was added after the approval; " +
  'show it on the plan page and ask a new question that names what changed']

/** Epic 12 with screens; `verdict(lines)` writes the session log and runs the guard's gate() on it. */
function lab() {
  const base = temp()
  const [root, home] = [join(base, 'repo'), join(base, 'home')]
  mkdirSync(root)
  git(root, ['init', '-q', '-b', 'main'])
  commitAt(root, { [`${EPIC}/README.md`]: README, [`${EPIC}/stories/STORY-12.1-a.md`]: STORY, '.saen/process.json': { approvals: { since: '2026-12-01' } } }, '2026-12-05T12:00:00Z')
  commitAt(root, { '.saen/process-kit.lock.json': { schemaVersion: 1, kitVersion: '1.8.4', layers: ['core'], files: {} } }, '2026-12-06T12:00:00Z')
  commitAt(root, { [`${EPIC}/_evidence/mockups/list.png`]: 'a picture' }, '2026-12-07T12:00:00Z')
  commitAt(root, { [`${EPIC}/_evidence/mockups/new.png`]: 'a picture' }, '2026-12-08T10:05:00Z')
  const file = join(home, '.claude', 'projects', root.replace(/[^A-Za-z0-9]/g, '-'), `${S1}.jsonl`)
  const verdict = (lines) => {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(''))
    return A.gate({ repo: root, story: '12.1', transcriptPath: file }, { ...T.SYSTEM, home: () => home })
  }
  return { verdict }
}
const FIRST = [typed(PLAN, 1), typed(UI, 2)]

describe('DW-1: a typed message that starts with the words moves the record; one that only holds them does not', () => {
  it.each([
    `${UI}. Thanks, carry on`,
    `${UI}!`,
    `${UI}: both of them`,
    `  The Screens are approved;   build them`,
    `${UI}\nand the new one too`,
  ])('%j after the mockup: allowed', (text) => {
    expect(lab().verdict([...FIRST, typed(text, 7), typed(READY, 8)])).toMatchObject(OK)
  })
  it.each([
    `I said ${UI} yesterday, but wait`,
    `${UI}, I said`,
    `${UI}?`,
    `${UI}d by whom?`,
    `why did "${UI}" not count?`,
  ])('%j after the mockup: still refused', (text) => {
    expect(lab().verdict([...FIRST, typed(text, 7), typed(READY, 8)]).lines).toEqual(LATE)
  })
  it('an assistant line that starts with the words moves nothing; only owner messages count', () => {
    expect(lab().verdict([...FIRST, said(`${UI}. Noted.`, 7), typed(READY, 8)]).lines).toEqual(LATE)
  })
  it('opens(): after the normalising, the words then an end, `.`, `!`, `;`, `:` or a line break', () => {
    expect(T.opens(`\n  “The   SCREENS are approved.”`, UI)).toBe(false) // a quote mark first: it does not start with them
    expect(T.opens(`\n\nThe   SCREENS\tare approved.`, UI)).toBe(true)
    expect(T.opens(`${UI}\r\nmore`, UI)).toBe(true)
    expect(T.opens(`${UI} and more`, UI)).toBe(false)
    expect(T.opens(`${UI}, more`, UI)).toBe(false)
    expect(T.opens(`ok ${UI}`, UI)).toBe(false)
    expect(T.opens(UI, '')).toBe(false)
  })
})

describe('DW-2: a message that starts with a refusal word counts for nothing, also when it is the newest', () => {
  it.each(['no', 'not', 'wait', 'stop', 'change', 'hold'])('"%s, ..." as the newest UI message: still refused', (word) => {
    expect(lab().verdict([...FIRST, typed(`${word}, ${UI}.`, 7), typed(READY, 8)]).lines).toEqual(LATE)
  })
  it('a refusal as the only UI message: refused with the refusal reason', () => {
    expect(lab().verdict([typed(PLAN, 1), typed(`Stop. ${UI}.`, 6), typed(READY, 8)]).lines)
      .toEqual(['approvals: UI approved: the owner message starts with a refusal (no, not, wait, stop, change, hold)'])
  })
  it('a refusal after a newer good answer does not hide that answer', () => {
    expect(lab().verdict([...FIRST, typed(`${UI}. Yes.`, 6), typed(`hold on: ${UI}`, 7), typed(READY, 8)])).toMatchObject(OK)
  })
})

describe('DW-3: Plan before UI before Ready, with the newest messages', () => {
  it('a UI message that starts with the words but comes after Ready is not taken for UI', () => {
    expect(lab().verdict([...FIRST, typed(READY, 3), typed(`${UI}. Good.`, 7)]).lines).toEqual(LATE)
    expect(lab().verdict([...FIRST, typed(READY, 3), typed(`${UI}. Good.`, 7), typed(`${READY}.`, 8)])).toMatchObject(OK)
  })
  it('a newer Plan answer after Ready, with the order kept by an older one: allowed', () => {
    expect(lab().verdict([typed(PLAN, 1), typed(UI, 6), typed(READY, 8), typed(`${PLAN}.`, 9)])).toMatchObject(OK)
  })
  const NAMED = 'approvals: UI approved: before the plan approval; the newest Plan approved answer (2026-12-08T10:09:00.000Z) comes ' +
    'after the Ready to implement message (2026-12-08T10:08:00.000Z): ask again in order'
  it('an order refusal names a newer typed Plan answer after the Ready message', () => {
    expect(lab().verdict([typed(UI, 6), typed(PLAN, 7), typed(READY, 8), typed(`${PLAN}. Go.`, 9)]).lines).toEqual([NAMED])
  })
  it('and a newer Plan answer in a question box', () => {
    const box = [asked('q1', 9), answer('q1', 'Is the revised plan right?', `Yes, ${PLAN}`, 9)]
    expect(lab().verdict([typed(UI, 6), typed(PLAN, 7), typed(READY, 8), ...box]).lines).toEqual([NAMED])
  })
  it('one Plan message only: the refusal is the one before 1.8.8', () => {
    expect(lab().verdict([typed(UI, 6), typed(PLAN, 7), typed(READY, 8)]).lines).toEqual(['approvals: UI approved: before the plan approval'])
  })
})
