/**
 * process-kit-approvals-pair.test.mjs: story 109.5, the approvals of a lead and a worker session (`sessions.mode`
 * "pair"), `kit/core/.saen/approvals-sessions.mjs` through approvals.mjs `gate()` and its command.
 *
 * Each case makes a real git repo with a linked worktree, and a throwaway home whose project folders are named for
 * them: the lead's log is in the main worktree's folder, the worker's in the linked one's. That a worker cannot make an
 * id the `Lead:` or a `Former lead:` is story 109.3's DW-10 (who may claim a role); here the role file is set by hand.
 * In-process calls pass `home`; one case leaves it out, to show that $HOME is not read (it finds no log).
 */
import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as A from '../../kit/core/.saen/approvals.mjs'
import * as T from '../../kit/core/.saen/approvals-transcript.mjs'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const id = (n) => `aaaaaaa${n}-0000-4000-8000-00000000000${n}`
const [LEAD, WORKER, FORMER, STRANGER] = [1, 2, 3, 4].map(id)
const README = 'docs/epics/12-demo/README.md'
const ACTIVE = 'docs/epics/SESSION-ACTIVE.md'
const LOCK = '.saen/process-kit.lock.json'
const WORKER_LINE = "approvals: pair mode: the worker's log never counts as the owner"
const noSession = (title) => `approvals: pair mode: the ${title} record names no session; add (session <the lead's id>)`
const unread = (why) => ['Plan approved', 'Ready to implement'].map((t) =>
  `approvals: ${t}: session log cannot be read (${why})`)

const NOT_MAIN = 'it is not a session of the main worktree, where the lead is opened'

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-approvals-pair-')))
  scratch.push(d)
  return d
}
process.env.SAEN_STATE_DIR = temp() // never the real state folder
const ENV = {
  PATH: process.env.PATH ?? '', HOME: temp(), TMPDIR: tmpdir(), LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1',
  SAEN_STATE_DIR: process.env.SAEN_STATE_DIR,
}
function git(dir, args, env = {}) {
  const who = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false']
  const r = spawnSync('git', [...who, ...args], { cwd: dir, encoding: 'utf8', env: { ...ENV, ...env } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
function put(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text))
  }
}
function commit(root, date = '2026-12-05T12:00:00Z') {
  git(root, ['add', '-A', '--', '.', `:!${ACTIVE}`])
  git(root, ['commit', '-q', '-m', 'epic'], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date })
}

// ── records, roles and logs ──────────────────────────────────────────────────

const PLAN = 'approve the demo plan'
const READY = 'ready to implement it now'
const record = (title, words, tail = '') => `- **${title}**: 2026-12-08, the owner: "${words}"${tail}`
const named = (session) => (session ? ` (session ${session})` : '')
/** A README whose Plan and Ready records name the sessions `plan` and `ready` (null for none). */
const readme = (plan, ready = plan, words = [PLAN, READY]) => ['# Epic', '', '## Approvals', '',
  record('Plan approved', words[0], named(plan)), '- **UI approved**: not needed: no screens',
  record('Ready to implement', words[1], named(ready)), ''].join('\n')

const SINCE = '2026-12-07T00:00:00Z'
const ROLES = [
  '# Active Session', `Lead: ${LEAD} | Since: ${SINCE}`, `Former lead: ${FORMER} | Until: 2026-12-08T10:30:00Z`,
  `Worker: ${WORKER} | Since: ${SINCE} | Epic: 12-demo`, '',
].join('\n')

const at = (m) => `2026-12-08T10:${String(m).padStart(2, '0')}:00.000Z`
const typed = (text, m, extra = {}) => ({
  type: 'user', origin: { kind: 'human' }, timestamp: at(m), message: { role: 'user', content: text }, ...extra,
})
const APPROVED = [typed(PLAN, 1), typed(READY, 2)]
const nameOf = (path) => path.replace(/[^A-Za-z0-9]/g, '-')

/** A repo on main with epic 12, its worktree `tree`, a home with both project folders, and the role file. */
function lab({ text = readme(LEAD), roles = ROLES, mode = 'pair', files = {} } = {}) {
  const base = temp()
  const root = join(base, 'repo')
  const tree = join(base, 'epic')
  const home = join(base, 'home')
  const projects = join(home, '.claude', 'projects')
  mkdirSync(root)
  git(root, ['init', '-q', '-b', 'main'])
  put(root, {
    [README]: text,
    'docs/epics/12-demo/stories/STORY-12.1-a.md': '# Story 12.1: a\n\n## Screens and flow\n\nNo UI\n\n## Done When\n',
    '.saen/process.json': { approvals: { since: '2026-12-01' }, ...(mode ? { sessions: { mode } } : {}) },
    ...files,
  })
  commit(root)
  git(root, ['worktree', 'add', '-q', '-b', 'feature/epic-12-demo', tree])
  if (roles !== null) put(root, { [ACTIVE]: roles })
  const folders = { main: nameOf(root), tree: nameOf(tree), other: '-another-repo' }
  for (const name of Object.values(folders)) mkdirSync(join(projects, name), { recursive: true })
  const pathOf = (folder, session) => join(projects, folders[folder], `${session}.jsonl`)
  const log = (folder, session, lines) => {
    writeFileSync(pathOf(folder, session), lines.map((l) => `${JSON.stringify(l)}\n`).join(''))
    return pathOf(folder, session)
  }
  const worker = log('tree', WORKER, [typed('start the work', 1)])
  const system = { ...T.SYSTEM, home: () => home }
  const gate = (extra = {}, sys = {}) =>
    A.gate({ repo: tree, story: '12.1', transcriptPath: worker, ...extra }, { ...system, ...sys })
  return { base, root, tree, home, projects, folders, pathOf, log, worker, gate }
}
/** lab() with the owner's words in the lead's log, in the main worktree's project folder. */
function approved(options) {
  const t = lab(options)
  t.log('main', LEAD, APPROVED)
  return t
}
const OK = { allowed: true, why: 'approved', wordsChecked: true }

// ── the cases ────────────────────────────────────────────────────────────────

describe('109.5 DW-1: the lead\'s log, in another project folder than the caller\'s', () => {
  it('the worker and its subagent are allowed, from either worktree', () => {
    const t = approved()
    expect(t.gate()).toEqual(OK)
    expect(t.gate({ repo: t.root })).toEqual(OK)
    const agent = join(dirname(t.worker), WORKER, 'subagents', 'agent-1.jsonl')
    expect(t.gate({ transcriptPath: agent })).toEqual(OK)
    expect(t.gate({ transcriptPath: t.pathOf('main', LEAD) })).toEqual(OK) // the lead itself
  })
  it('M5, M7: the mode and the role file are those of the repo asked for, not of the current folder', () => {
    const pair = approved()
    const single = lab({ mode: null, roles: null, text: readme(null) })
    const both = single.log('main', LEAD, APPROVED)
    const before = process.cwd
    try {
      process.cwd = () => single.root
      expect(pair.gate()).toEqual(OK)
      expect(pair.gate({ transcriptPath: both })).toEqual(OK)
      process.cwd = () => pair.root
      expect(single.gate({ transcriptPath: both })).toEqual(OK)
    } finally {
      process.cwd = before
    }
  })
})

describe('109.5 DW-2 and DW-3: the record\'s session', () => {
  it('a record that names no session is refused, each with its line', () => {
    const t = approved({ text: readme(null) })
    const result = t.gate()
    expect(result).toMatchObject({ allowed: false, epic: '12-demo', first: 'plan', noScreens: true })
    expect(result.lines).toEqual([noSession('Plan approved'), noSession('Ready to implement')])
    expect(approved({ text: readme(LEAD, null) }).gate().lines).toEqual([noSession('Ready to implement')])
  })
  it('two session parts name none; a path or an upper-case id is a bad line', () => {
    const two = readme(LEAD).replaceAll(named(LEAD), named(STRANGER) + named(LEAD))
    expect(approved({ text: two }).gate().lines).toEqual([noSession('Plan approved'), noSession('Ready to implement')])
    for (const bad of ['../../x', LEAD.toUpperCase()]) {
      expect(approved({ text: readme(bad) }).gate().lines, bad).toEqual([
        'approvals: Plan approved: bad line', 'approvals: Ready to implement: bad line',
      ])
    }
  })
  it('the worker\'s log holds the owner\'s words: refused, whoever asks', () => {
    const t = lab({ text: readme(WORKER) })
    t.log('tree', WORKER, APPROVED)
    expect(t.gate().lines).toEqual([WORKER_LINE])
    expect(t.gate({ transcriptPath: t.pathOf('main', LEAD) }).lines).toEqual([WORKER_LINE])
  })
  it('the caller\'s own session, with no role; a former lead\'s verdict does not depend on who asks (L7)', () => {
    const t = lab({ text: readme(STRANGER) })
    expect(t.gate({ transcriptPath: t.log('tree', STRANGER, APPROVED) }).lines).toEqual([WORKER_LINE])
    const former = lab({ text: readme(FORMER) })
    const own = former.log('main', FORMER, APPROVED)
    expect([former.gate(), former.gate({ transcriptPath: own })]).toEqual([OK, OK])
  })
  it('review A M1, M3: a role file that names the worker the lead, or a former lead, approves nothing', () => {
    const forged = [ROLES.replace(`Lead: ${LEAD}`, `Lead: ${WORKER}`).replace(/^Worker: .*\n/m, ''),
      ROLES.replace(`Former lead: ${FORMER}`, `Former lead: ${WORKER}`).replace(/^Worker: .*\n/m, '')]
    for (const roles of forged) {
      const t = lab({ text: readme(WORKER), roles })
      t.log('tree', WORKER, APPROVED)
      for (const extra of [{}, { transcriptPath: t.pathOf('main', LEAD) }]) {
        expect(t.gate(extra).lines).toEqual(unread(NOT_MAIN))
      }
    }
  })
  it('an id that is the worker and a lead puts the file in error: no record passes', () => {
    const t = approved({ roles: ROLES.replace(WORKER, LEAD) })
    const { lines } = t.gate()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^approvals: pair mode: docs\/epics\/SESSION-ACTIVE\.md is in error: line 4: /)
  })
})

describe('109.5 DW-4: former leads, and ids with no role', () => {
  it('a former lead\'s owner line counts only before its Until: (a claim by a worker: 109.3 DW-10)', () => {
    const t = lab({ text: readme(FORMER) })
    t.log('main', FORMER, APPROVED)
    expect(t.gate()).toEqual(OK)
    t.log('main', FORMER, [typed(PLAN, 1), typed(READY, 30)])
    expect(t.gate().lines).toEqual(['approvals: Ready to implement: the owner message is not older than the former ' +
      "lead's Until: (2026-12-08T10:30:00.000Z)"])
  })
  it('an id in no role is not a lead session; neither is any id with no role file', () => {
    const t = lab({ text: readme(STRANGER) })
    t.log('main', STRANGER, APPROVED)
    expect(t.gate().lines).toEqual(['approvals: pair mode: session aaaaaaa4 is not a lead session'])
    expect(approved({ roles: null }).gate().lines).toEqual([
      'approvals: pair mode: session aaaaaaa1 is not a lead session',
    ])
  })
  it('a role file that is a link refuses every record', () => {
    const t = approved({ roles: null })
    put(t.base, { roles: ROLES })
    symlinkSync(join(t.base, 'roles'), join(t.root, ACTIVE))
    expect(t.gate().lines).toEqual([`approvals: pair mode: ${ACTIVE} is a link`])
  })
})

describe('109.5 DW-5: the log is one of this repo', () => {
  it('a log elsewhere is not a session of this repo, and does not make "found twice"', () => {
    const t = lab()
    t.log('other', LEAD, APPROVED)
    expect(t.gate().lines).toEqual(unread('not a session of this repo'))
    t.log('main', LEAD, APPROVED)
    expect(t.gate()).toEqual(OK)
    t.log('tree', LEAD, APPROVED)
    expect(t.gate().lines).toEqual(unread('found twice'))
  })
  it('none, a link, a project folder that is a link, or another user\'s file cannot be read', () => {
    const t = lab()
    expect(t.gate().lines).toEqual(unread('not found'))
    const real = join(t.base, 'elsewhere')
    put(real, { [`${LEAD}.jsonl`]: APPROVED.map((l) => `${JSON.stringify(l)}\n`).join('') })
    symlinkSync(join(real, `${LEAD}.jsonl`), t.pathOf('main', LEAD))
    expect(t.gate().lines).toEqual(unread('not found'))
    rmSync(join(t.projects, t.folders.main), { recursive: true })
    symlinkSync(real, join(t.projects, t.folders.main))
    expect(t.gate().lines).toEqual(unread('not found'))
    const other = approved()
    let calls = 0 // the role file is this user's, the log is not
    expect(other.gate({}, { uid: () => (calls++ === 0 ? process.getuid() : 4242) }).lines).toEqual(unread('not found'))
  })
  it('over 1000 project folders is a refusal when the log is not in this repo\'s', () => {
    const t = lab()
    for (let i = 0; i < 1000; i += 1) mkdirSync(join(t.projects, `-p${i}`))
    expect(t.gate().lines[0]).toMatch(/session log cannot be read \(.*over 1000/)
  })
  it('$HOME is not read: the user record\'s home is', () => {
    const t = approved()
    const before = process.env.HOME
    try {
      process.env.HOME = t.home
      const { lines } = t.gate({}, { home: undefined })
      expect(lines).toHaveLength(2)
      for (const line of lines) expect(line).toMatch(/session log cannot be read \(not found/)
    } finally {
      process.env.HOME = before
    }
  })
})

describe('109.5 DW-6: the 1.8.1 checks hold on the lead\'s log', () => {
  const assistant = (text, m) =>
    ({ type: 'assistant', timestamp: at(m), message: { content: [{ type: 'text', text }] } })
  it.each([
    ['a peer message', (text, m) => typed(text, m, { origin: { kind: 'peer' } })],
    ['a task notification', (text, m) => typed(text, m, { origin: { kind: 'task-notification' } })],
    ['assistant text', assistant],
    ['a sidechain line', (text, m) => typed(text, m, { isSidechain: true })],
  ])('the words in %s do not count', (_, line) => {
    const t = lab()
    t.log('main', LEAD, [typed('hello there', 0), line(PLAN, 1), line(READY, 2)])
    expect(t.gate().lines).toEqual(['Plan approved', 'Ready to implement'].map((title) =>
      `approvals: ${title}: words not found in an owner message of session ${LEAD}`))
  })
  it('words older than the epic folder\'s first commit do not count', () => {
    const t = lab({ text: readme(LEAD).replaceAll('2026-12-08', '2026-12-04') })
    t.log('main', LEAD, APPROVED.map((l) => ({ ...l, timestamp: l.timestamp.replace('12-08', '12-04') })))
    for (const line of t.gate().lines) expect(line).toMatch(/is older than the epic folder's first commit/)
    expect(t.gate().allowed).toBe(false)
  })
  it('Plan before Ready across two sessions is judged by time', () => {
    const t = lab({ text: readme(FORMER, LEAD) })
    t.log('main', FORMER, [typed(PLAN, 10)])
    t.log('main', LEAD, [typed('hello there', 0), typed(READY, 11)])
    expect(t.gate()).toEqual(OK)
    t.log('main', LEAD, [typed('hello there', 0), typed(READY, 9)])
    expect(t.gate().lines).toEqual(['approvals: Ready to implement: before the plan approval'])
  })
  it('M10: a message another epic quotes fits no record, whichever session the two name', () => {
    const files = { 'docs/epics/13-next/README.md': readme(FORMER) }
    const t = approved({ files })
    t.log('main', FORMER, APPROVED) // one message in two logs: a fork repeats the lines
    expect(t.gate().lines).toEqual(['Plan approved', 'Ready to implement'].map((title) => expect.stringContaining(
      `approvals: ${title}: the same owner message is quoted by docs/epics/13-next/README.md`)))
    // single mode keeps 1.8.2's rule: only a record of the same session, or of none, quotes it
    const single = approved({ files, mode: 'single' })
    expect(single.gate({ transcriptPath: single.pathOf('main', LEAD) })).toEqual(OK)
  })
})

describe('109 live gate O4: which README holds the records', () => {
  const EMPTY = '# Epic\n\n## Approvals\n\n- none yet\n'
  it('an empty ## Approvals in the main checkout does not hide the records in the epic worktree', () => {
    const t = approved({ text: EMPTY })
    expect(t.gate().lines).toHaveLength(3)
    put(t.tree, { [README]: readme(LEAD) })
    expect([t.gate(), t.gate({ repo: t.root })]).toEqual([OK, OK])
  })
  it('records in the main checkout still come first', () => {
    const t = approved()
    put(t.tree, { [README]: readme(WORKER) })
    expect(t.gate()).toEqual(OK)
  })
})

describe('109.5 DW-7: single mode, and a mode that cannot be known', () => {
  const lockOf = (names) => ({ kitVersion: '1.9.7', files: Object.fromEntries(names.map((n) => [`.saen/${n}.mjs`, 'sha256-x'])) })
  it('single mode: a record\'s session is found in any folder of the repo\'s worktrees; twice is refused', () => {
    for (const mode of ['single', null]) {
      const t = approved({ mode })
      expect(t.gate()).toEqual(OK)
      t.log('tree', LEAD, APPROVED)
      expect(t.gate().lines).toEqual(unread('found twice'))
    }
  })
  it('a bad sessions group, or no default ref with pair in the work tree, is settings in error', () => {
    const bad = approved({ mode: 'both' }).gate()
    expect(bad).toMatchObject({ allowed: false, settingsError: true })
    expect(bad.lines).toEqual(['approvals: settings in error: sessions.mode is in error on main'])
    const t = approved()
    git(t.root, ['branch', '-q', '-m', 'main', 'develop'])
    expect(t.gate()).toMatchObject({ allowed: false, settingsError: true })
  })
  it('a git failure in the mode is a refusal, never single', async () => {
    const { pairOf } = await import('../../kit/core/.saen/approvals-sessions.mjs')
    const t = approved({ mode: 'single', text: readme(null) })
    const lead = t.pathOf('main', LEAD)
    expect(t.gate({ transcriptPath: lead })).toEqual(OK)
    const states = {}
    const tsys = { ...T.SYSTEM, top: join(t.base, 'gone'), words: true }
    expect(T.checkWords({}, [], false, lead, tsys, states, {})).toMatchObject({ allowed: false, settingsError: true })
    expect(pairOf(tsys, lead)).toEqual({ error: expect.any(String) })
  })

  /** A repo that runs its own copy of the scripts, with a lock that lists `names`; `gone` are moved away. */
  const own = (names, gone, { where = 'commit', broken } = {}) => {
    const t = lab({ mode: 'single', text: readme(null), files: where === 'commit' ? { [LOCK]: lockOf(names) } : {} })
    for (const name of readdirSync(CORE).filter((n) => n.endsWith('.mjs'))) {
      copyFileSync(join(CORE, name), join(t.root, '.saen', name))
    }
    put(t.root, { '.saen/pair-guard.mjs': '' })
    if (where === 'tree') put(t.root, { [LOCK]: lockOf(names) })
    else rmSync(join(t.root, LOCK), { force: true })
    for (const name of gone) renameSync(join(t.root, '.saen', `${name}.mjs`), join(t.base, name))
    if (broken) writeFileSync(join(t.root, '.saen', `${broken}.mjs`), 'export const =\n')
    const log = t.log('main', LEAD, APPROVED)
    const args = [join(t.root, '.saen', 'approvals.mjs'), 'check', 'docs/epics/12-demo', '--transcript', log]
    const r = spawnSync(process.execPath, args, { cwd: t.root, encoding: 'utf8', env: ENV })
    return { status: r.status, first: r.stdout.split('\n')[0], stderr: r.stderr }
  }
  const PAIR = ['session-roles', 'sessions', 'pair-guard', 'approvals-sessions']
  const APPROVED_RUN = { status: 0, first: 'approvals: approved', stderr: '' }
  it.each(PAIR)('M6: %s.mjs is gone and a lock lists it: refused; not listed: as 1.8.2', (name) => {
    const refused = {
      status: 3, stderr: '',
      first: `approvals: settings in error: the kit lock lists .saen/${name}.mjs, and it cannot be loaded`,
    }
    expect(own(PAIR, [name])).toEqual(refused)
    expect(own([name], [name], { where: 'tree' })).toEqual(refused)
    expect(own([], [name])).toEqual(APPROVED_RUN)
  })
  it('M6: a listed script that does not parse is refused', () => {
    expect(own(PAIR, [], { broken: 'session-roles' })).toMatchObject({ status: 3, stderr: '' })
  })
  it('M6: nothing gone, single mode: approved', () => {
    expect(own(PAIR, [])).toEqual(APPROVED_RUN)
  })
})

describe('109.5 DW-8: the command, no log read, the cache and the sizes', () => {
  const run = (t, args = []) => {
    const r = spawnSync(process.execPath, [join(CORE, 'approvals.mjs'), 'check', 'docs/epics/12-demo', ...args], {
      cwd: t.root, encoding: 'utf8', env: ENV,
    })
    return { status: r.status, lines: r.stdout.split('\n') }
  }
  it('check --transcript <worker log> prints the pair lines', () => {
    for (const [session, line] of [
      [null, noSession('Plan approved')], [WORKER, WORKER_LINE],
      [STRANGER, 'approvals: pair mode: session aaaaaaa4 is not a lead session'],
    ]) {
      const t = lab({ text: readme(session) })
      expect(run(t, ['--transcript', t.worker])).toMatchObject({ status: 1, lines: expect.arrayContaining([line]) })
      expect(run(t)).toMatchObject({ status: 1, lines: expect.arrayContaining([line]) })
    }
  })
  it('words: false: a lead or a former lead passes with no log read; the role checks still refuse', () => {
    const none = { transcriptPath: null, words: false }
    for (const session of [LEAD, FORMER]) {
      expect(lab({ text: readme(session) }).gate(none)).toEqual({ ...OK, wordsChecked: false })
    }
    expect(lab({ text: readme(null) }).gate(none).lines).toEqual([
      noSession('Plan approved'), noSession('Ready to implement'),
    ])
    expect(lab({ text: readme(WORKER) }).gate(none).lines).toEqual([WORKER_LINE])
  })
  it('M7: no repo known is a refusal', () => {
    for (const words of [true, false]) {
      expect(T.checkWords({}, [], false, null, { ...T.SYSTEM, words }, {}, {})).toEqual({
        allowed: false, epic: null, settingsError: true,
        lines: ['approvals: settings in error: no repo is known to read sessions.mode from'],
      })
    }
  })
  it('the offsets cache of a log in another folder holds no text', () => {
    const t = approved()
    expect(t.gate()).toEqual(OK)
    const text = readFileSync(join(t.root, '.git', 'saen-approvals', `${LEAD}.json`), 'utf8')
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(['dev', 'ino', 'mark', 'offsets', 'since', 'size', 'start']) // 1.8.8 (112.2 DW-5): the start offset and its time
    for (const word of ['approve', 'plan', 'ready', 'user']) expect(text, word).not.toContain(word)
  })
  it('approvals.mjs stays 497 lines; the others are at most 500 lines and 40,960 bytes', () => {
    const size = (name) => {
      const text = readFileSync(join(CORE, name), 'utf8')
      return { lines: text.split('\n').length - 1, bytes: Buffer.byteLength(text) }
    }
    expect(size('approvals.mjs').lines).toBe(497)
    for (const name of ['approvals-transcript.mjs', 'approvals-sessions.mjs']) {
      expect(size(name).lines, name).toBeLessThanOrEqual(500)
      expect(size(name).bytes, name).toBeLessThanOrEqual(40960)
    }
  })
})
