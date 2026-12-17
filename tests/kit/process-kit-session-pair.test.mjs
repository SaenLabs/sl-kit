/**
 * process-kit-session-pair.test.mjs — story 109.6: the session guard in pair mode, `kit/guard/.saen/session-pair.mjs`.
 *
 * Each test has a throwaway repo in pair mode with the kit's core and guard layers synced in, and the epic's worktree.
 * The lines are asked of the repo's own copy of session-pair.mjs with a fake home and a fake clock; the hook tests run
 * the repo's session-guard.mjs with hook JSON on stdin, as Claude Code does.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cleanup, makeRepo, put, scratch, sync } from '../fixtures/cli/helpers.mjs'

const KIT = fileURLToPath(new URL('../../kit/', import.meta.url))
const GUARD = join(KIT, 'guard', '.saen')
const LEAD = '11111111-2222-4333-8444-555555555555'
const WORKER = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const OTHER = '99999999-8888-4777-8666-555555555555'
const EPIC = '07-seven'
const DIR = `docs/epics/${EPIC}`
const MIN = 60_000
const NOW = Date.parse('2026-12-10T12:00:00Z')
const P = 'session-guard: '

afterAll(cleanup)

const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    { cwd, env: ENV, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
const date = (path, ms) => utimesSync(path, new Date(ms), new Date(ms))
const stampOf = (minute) => `${new Date(NOW - minute * MIN).toISOString().slice(0, 19)}Z`
/** A stage line `minute` minutes before NOW. */
const stage = (minute, name = 'batch-1', state = 'done', text = `at ${minute}`) => `${stampOf(minute)} ${name} ${state} ${text}`
const entry = (n, status = 'open') => [
  `## E${n}: ${status}`, '- Time: 2026-12-10T06:00:00Z', `- From: worker ${WORKER}`, '- Stage: batch-1', '- Blocks: none',
  '- Question: Which one?', '- Option 1: this', `- Answer:${status === 'answered' ? ' 2026-12-10, the lead: this' : ' '}`, '',
].join('\n')

function pairRepo({ mode = 'pair', idle } = {}) {
  const repo = realpathSync(makeRepo(['core', 'guard'], (c) => {
    c.sessions = { mode }
    if (idle) c.watchman = { sessionIdleMinutes: idle }
  }))
  const synced = sync(repo, [], KIT)
  if (synced.code !== 0) throw new Error(synced.text)
  for (const name of ['session-guard.mjs', 'session-pair.mjs']) { // kit.json gets its line at the batch merge
    if (existsSync(join(GUARD, name))) copyFileSync(join(GUARD, name), join(repo, '.saen', name))
  }
  put(repo, '.gitignore', 'docs/epics/SESSION-ACTIVE.md\n')
  put(repo, `${DIR}/STATUS.md`, '# Status\n')
  put(repo, `${DIR}/HANDOFF.md`, '# Handoff\n')
  put(repo, 'docs/epics/08-eight/HANDOFF.md', '# Handoff\n')
  const entries = ['command', 'agent-start', 'ask'].map((n) => ({ hooks: [{ command: `node .saen/${n}-guard.mjs` }] }))
  put(repo, '.claude/settings.json', JSON.stringify({ hooks: { PreToolUse: entries } })) // else "not enforced" is said
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'init')
  const tree = join(realpathSync(scratch('session-pair-wt-')), 'tree')
  git(repo, 'worktree', 'add', '-q', '-b', `feature/epic-${EPIC}`, tree)
  const home = scratch('session-pair-home-')
  const t = { repo, tree, home, now: NOW }
  t.system = { uid: () => process.getuid(), home: () => home, now: () => t.now }
  t.mark = join(repo, '.git', 'saen-session-guard', `${LEAD}.pair`)
  t.roles = ({ lead = LEAD, worker = WORKER, epic = EPIC, handoff = 'docs/epics/08-eight/HANDOFF.md', dir = EPIC } = {}) =>
    put(repo, 'docs/epics/SESSION-ACTIVE.md', [
      '# Active Session', `Epic: 07 | Dir: docs/epics/${dir}/ | Branch: b | Synced: x`, `Handoff: ${handoff}`,
      ...(lead ? [`Lead: ${lead} | Since: 2026-12-10T06:00:00Z`] : []),
      ...(worker ? [`Worker: ${worker} | Since: 2026-12-10T06:00:00Z | Epic: ${epic}`] : []), '',
    ].join('\n'))
  t.stages = (...lines) => {
    put(tree, `${DIR}/STATUS.md`, `# Status\n\n## Worker stages\n\n${lines.map((l) => `- ${l}\n`).join('')}`)
    date(join(tree, DIR, 'STATUS.md'), NOW - 600 * MIN) // its time is the real clock's, and a changed file is activity
  }
  t.questions = (...entries) => put(tree, `${DIR}/ESCALATIONS.md`, `# Escalations\n\n${entries.join('\n')}`)
  /** A log of the worker, `minutes` old; `sub` names one of its subagents' logs. */
  t.log = (minutes, sub = null) => {
    const project = join(home, '.claude', 'projects', tree.replace(/[^A-Za-z0-9]/g, '-'))
    const path = sub === null ? join(project, `${WORKER}.jsonl`) : join(project, WORKER, 'subagents', `${sub}.jsonl`)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, '{}\n')
    date(path, NOW - minutes * MIN)
  }
  t.load = () => import(pathToFileURL(join(repo, '.saen', 'session-pair.mjs')).href)
  t.lead = async (id = LEAD) => (await t.load()).leadLines(repo, { session_id: id }, t.system)
  t.hook = (root, payload) => {
    const r = spawnSync(process.execPath, [join(root, '.saen', 'session-guard.mjs')], {
      cwd: root, encoding: 'utf8', input: JSON.stringify({ cwd: root, ...payload }),
      env: { ...ENV, HOME: home, SAEN_STATE_DIR: scratch('session-pair-state-') },
    })
    return [r.status, r.stdout, r.stderr]
  }
  // the worker's root is the epic's worktree: it needs the files the kit list does not hold yet
  for (const name of ['session-pair.mjs']) {
    if (existsSync(join(GUARD, name)) && !existsSync(join(tree, '.saen', name))) copyFileSync(join(GUARD, name), join(tree, '.saen', name))
  }
  t.roles()
  t.log(0)
  return t
}

describe('DW-1 the worker\'s new stage lines', () => {
  it('shows them once, from the epic\'s worktree, and then only those after the mark', async () => {
    const t = pairRepo()
    t.stages(stage(50), stage(40, 'batch-2', 'blocked', 'waits on E1'))
    expect(await t.lead()).toEqual([`${P}worker: ${stage(50)}`, `${P}worker: ${stage(40, 'batch-2', 'blocked', 'waits on E1')}`])
    expect(await t.lead()).toEqual([])
    t.stages(stage(50), stage(40, 'batch-2', 'blocked', 'waits on E1'), stage(30))
    expect(await t.lead()).toEqual([`${P}worker: ${stage(30)}`])
  })
  it('a second line of the same second is new', async () => {
    const t = pairRepo()
    t.stages(stage(50, 'a'))
    await t.lead()
    t.stages(stage(50, 'a'), stage(50, 'b'))
    expect(await t.lead()).toEqual([`${P}worker: ${stage(50, 'b')}`])
  })
  it('the marked line is gone from the file: the lines with a later time', async () => {
    const t = pairRepo()
    t.stages(stage(50), stage(40))
    await t.lead()
    t.stages(stage(50), stage(30))
    expect(await t.lead()).toEqual([`${P}worker: ${stage(30)}`])
  })
  it('more than 5: the newest 5 and the count of the others, and the mark is at the newest', async () => {
    const t = pairRepo()
    const all = [60, 59, 58, 57, 56, 55, 54].map((m) => stage(m))
    t.stages(...all)
    expect(await t.lead()).toEqual([...all.slice(2).map((l) => `${P}worker: ${l}`), `${P}and 2 more in ${DIR}/STATUS.md`])
    expect(await t.lead()).toEqual([])
  })
  it('10,000 long lines: 5 shown, and the first lines, past 1 MiB from the end, are not read', async () => {
    const t = pairRepo()
    t.stages(...Array.from({ length: 10_000 }, (_, i) => stage(20_000 - i, 'batch-1', 'done', 'x'.repeat(150))))
    const lines = await t.lead()
    expect(lines).toHaveLength(6)
    const more = Number(/^session-guard: and (\d+) more in /.exec(lines[5])[1])
    expect(more).toBeGreaterThan(1000)
    expect(more).toBeLessThan(9000)
  })
})

describe('DW-2 the open escalations', () => {
  it('are counted on each prompt while open, and not when answered or withdrawn', async () => {
    const t = pairRepo()
    t.questions(entry(1), entry(2, 'answered'), entry(3))
    const line = `${P}2 open escalations in ${DIR}/ESCALATIONS.md: E1, E3`
    expect(await t.lead()).toEqual([line])
    expect(await t.lead()).toEqual([line])
    t.questions(entry(1, 'answered'), entry(2, 'answered'), entry(3, 'withdrawn'))
    expect(await t.lead()).toEqual([])
  })
  it('12 open: the count, and 10 ids', async () => {
    const t = pairRepo()
    t.questions(...Array.from({ length: 12 }, (_, i) => entry(i + 1)))
    expect(await t.lead()).toEqual([`${P}12 open escalations in ${DIR}/ESCALATIONS.md: E1, E2, E3, E4, E5, E6, E7, E8, E9, E10`])
  })
  it('stay shown after the worker is released, to a lead with no mark too (the Dir: line)', async () => {
    const t = pairRepo()
    t.questions(entry(1))
    t.roles({ worker: null })
    expect(await t.lead()).toEqual([`${P}1 open escalations in ${DIR}/ESCALATIONS.md: E1`])
  })
})

describe('DW-3 a released or silent worker', () => {
  it('released: said once; a lead that never saw a worker is told nothing', async () => {
    const t = pairRepo()
    expect(await t.lead()).toEqual([])
    t.roles({ worker: null })
    expect(await t.lead()).toEqual([`${P}the worker is released`])
    expect(await t.lead()).toEqual([])
    const fresh = pairRepo()
    fresh.roles({ worker: null })
    expect(await fresh.lead()).toEqual([])
  })
  it('its log not written for 20 minutes with a started stage: a line; at 19 minutes none (fake clock)', async () => {
    const t = pairRepo()
    t.stages(stage(60, 'batch-2', 'started'))
    t.log(19)
    expect(await t.lead()).toEqual([`${P}worker: ${stage(60, 'batch-2', 'started')}`])
    t.now = NOW + 2 * MIN
    expect(await t.lead()).toEqual([`${P}the worker has written nothing for 21 min (stage batch-2)`])
  })
  it('watchman.sessionIdleMinutes of HEAD moves the limit', async () => {
    const t = pairRepo({ idle: 45 })
    t.stages(stage(60, 'batch-2', 'started'))
    t.log(44)
    await t.lead()
    expect(await t.lead()).toEqual([])
    t.now = NOW + 2 * MIN
    expect(await t.lead()).toEqual([`${P}the worker has written nothing for 46 min (stage batch-2)`])
  })
  it('a log that is not found: the minutes since the stage line', async () => {
    const t = pairRepo()
    t.stages(stage(7, 'batch-2', 'started'))
    rmSync(join(t.home, '.claude'), { recursive: true })
    await t.lead()
    expect(await t.lead()).toEqual([`${P}the worker has written nothing for 7 min (stage batch-2)`])
  })
  it('a newest stage that is not started, or a subagent of the worker that wrote lately: no line', async () => {
    const t = pairRepo()
    t.stages(stage(70, 'batch-2', 'started'), stage(60, 'batch-2', 'blocked'))
    t.log(50)
    await t.lead()
    expect(await t.lead()).toEqual([])
    t.stages(stage(70, 'batch-2', 'started'))
    t.log(2, 'agent-a')
    expect(await t.lead()).toEqual([])
  })
})

describe('109 R9 M3: the silent line uses the watchman\'s test', () => {
  /** A worker silent for 25 minutes in a started stage, and the lead's lines after the first prompt. */
  async function silent(change) {
    const t = pairRepo()
    t.stages(stage(60, 'final', 'started'))
    t.log(25)
    await t.lead()
    await change?.(t)
    return t.lead()
  }
  const LINE = `${P}the worker has written nothing for 25 min (stage final)`
  /** A lease or waiting file of this test's own process, as the broker writes it, in the fake home's state folder. */
  async function run(t, kind, worktree) {
    const { identity } = await import(pathToFileURL(join(KIT, 'core', '.saen', 'run-ledger.mjs')).href)
    const { bootId, start } = identity(process.pid)
    const id = '12345678-1234-4234-8234-123456789abc'
    const range = { min: 1, max: 1, ...(kind === 'json' ? { grant: 1 } : {}) }
    const dir = join(t.home, '.saen-kit', 'leases')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(join(dir, `${id}.${kind}`), JSON.stringify({
      id, pid: process.pid, bootId, start, class: 'final', what: 'full', cpu: range, mem: range, worktree, at: new Date().toISOString(),
    }), { mode: 0o600 })
  }
  it('no run and no change: the line', async () => {
    expect(await silent()).toEqual([LINE])
  })
  it('a live lease or a waiting run in a worktree of the repo: no line; in another folder: the line', async () => {
    expect(await silent((t) => run(t, 'json', t.tree))).toEqual([])
    expect(await silent((t) => run(t, 'wait', t.repo))).toEqual([])
    expect(await silent((t) => run(t, 'json', `${t.tree}-other`))).toEqual([LINE])
  })
  it('a file changed in the epic\'s worktree 3 minutes ago: no line', async () => {
    expect(await silent((t) => { put(t.tree, 'new.txt', 'x\n'); date(join(t.tree, 'new.txt'), NOW - 3 * MIN) })).toEqual([])
  })
})

describe('109 R9 M4: the worker is told of an answer', () => {
  const prompt = (t, id = WORKER) => t.hook(t.tree, { hook_event_name: 'UserPromptSubmit', session_id: id })
  const stop = (t, active = false, id = WORKER) => t.hook(t.tree, { hook_event_name: 'Stop', session_id: id, stop_hook_active: active })
  const line = (ids) => `${P}answered: ${ids}; read ${DIR}/ESCALATIONS.md\n`
  it('on its next prompt, once for each answer; not for an open or withdrawn entry', () => {
    const t = pairRepo()
    t.questions(entry(1), entry(2))
    expect(prompt(t)).toEqual([0, '', ''])
    t.questions(entry(1, 'answered'), entry(2))
    expect(prompt(t)).toEqual([0, line('E1'), ''])
    expect(prompt(t)).toEqual([0, '', ''])
    expect(stop(t)).toEqual([0, '', ''])
    t.questions(entry(1, 'answered'), entry(2, 'answered'), entry(3, 'withdrawn'))
    expect(prompt(t)).toEqual([0, line('E2'), ''])
  })
  it('on a Stop: held once with the line, so the session reads it; a Stop held already goes through and keeps it', () => {
    const t = pairRepo()
    t.questions(entry(1, 'answered'), entry(2, 'answered'))
    expect(stop(t, true)).toEqual([0, '', ''])
    expect(stop(t)).toEqual([2, '', line('E1, E2')])
    expect(stop(t)).toEqual([0, '', ''])
    expect(prompt(t)).toEqual([0, '', ''])
  })
  it('only the worker, and only in pair mode', () => {
    const t = pairRepo()
    t.questions(entry(1, 'answered'))
    // these two may be held for another reason: in this tree the newest handoff is another epic's
    for (const id of [LEAD, OTHER]) expect([prompt(t, id), stop(t, false, id)].flat().join('\n'), id).not.toContain('answered:')
    expect(stop(t)).toEqual([2, '', line('E1')])
    const single = pairRepo({ mode: 'single' })
    single.questions(entry(1, 'answered'))
    expect([prompt(single), stop(single)].flat().join('\n')).not.toContain('answered:')
  })
  it('12 answers: 10 ids and the count; a mark that cannot be kept never holds a Stop', () => {
    const t = pairRepo()
    t.questions(...Array.from({ length: 12 }, (_, i) => entry(i + 1, 'answered')))
    const mark = join(git(t.tree, 'rev-parse', '--absolute-git-dir'), 'saen-session-guard', `${WORKER}.answers`)
    mkdirSync(mark, { recursive: true })
    expect(stop(t)).toEqual([0, '', ''])
    expect(prompt(t)[1]).toBe(line('E1, E2, E3, E4, E5, E6, E7, E8, E9, E10 and 2 more'))
  })
})

describe('review B L1: an unreadable entry stays in the lead\'s sight', () => {
  it('an answer typed by hand is named with its line', async () => {
    const t = pairRepo()
    t.questions(entry(1).replace('- Answer: ', '- Answer: use a'), entry(2))
    expect(await t.lead()).toEqual([`${P}1 open escalations in ${DIR}/ESCALATIONS.md: E2`,
      `${P}1 unreadable entries in ${DIR}/ESCALATIONS.md, the first at line 3`])
  })
})

describe('review A M6: a lead that was replaced is told on each prompt', () => {
  const FORMER = '22222222-3333-4444-8555-666666666666'
  const LINE = `${P}this session was replaced as the lead by ${LEAD.slice(0, 8)}`
  const replaced = (o) => {
    const t = pairRepo(o)
    const file = join(t.repo, 'docs/epics/SESSION-ACTIVE.md')
    writeFileSync(file, `${readFileSync(file, 'utf8')}Former lead: ${FORMER} | Until: 2026-12-10T06:00:00Z\n`)
    return t
  }
  const said = (t, root, id) => {
    const [code, out, err] = t.hook(root, { hook_event_name: 'UserPromptSubmit', session_id: id })
    expect([code, err]).toEqual([0, ''])
    return out.split('\n').filter((l) => l.includes('was replaced'))
  }
  it('the former lead sees the line on every prompt, and none of the lead\'s lines', () => {
    const t = replaced()
    t.questions(entry(1))
    expect([said(t, t.repo, FORMER), said(t, t.repo, FORMER)]).toEqual([[LINE], [LINE]])
    expect(t.hook(t.repo, { hook_event_name: 'UserPromptSubmit', session_id: FORMER })[1]).toBe(`${LINE}\n`)
  })
  it('the lead, the worker, a session with no role, single mode, and a former lead while nobody leads do not', () => {
    const t = replaced()
    for (const [root, id] of [[t.repo, LEAD], [t.tree, WORKER], [t.repo, OTHER]]) expect(said(t, root, id), id).toEqual([])
    const file = join(t.repo, 'docs/epics/SESSION-ACTIVE.md')
    writeFileSync(file, readFileSync(file, 'utf8').replace(/^Lead: .*\n/m, ''))
    expect(said(t, t.repo, FORMER)).toEqual([])
    const single = replaced({ mode: 'single' })
    expect(said(single, single.repo, FORMER)).toEqual([])
  })
})

describe('who gets the lines', () => {
  it('only the lead, only in pair mode, and no mark is written for others', async () => {
    const t = pairRepo()
    t.stages(stage(50))
    t.questions(entry(1))
    for (const id of [WORKER, OTHER, 's1', undefined]) expect(await t.lead(id ?? null)).toEqual([])
    const single = pairRepo({ mode: 'single' })
    single.stages(stage(50))
    expect(await single.lead()).toEqual([])
    expect([t.mark, single.mark].map((path) => existsSync(path))).toEqual([false, false])
  })
  it('the hook prints them on the lead\'s prompt, exit 0', () => {
    const t = pairRepo()
    t.stages(stage(50))
    t.questions(entry(1))
    expect(t.hook(t.repo, { hook_event_name: 'UserPromptSubmit', session_id: LEAD })).toEqual([0,
      `${P}worker: ${stage(50)}\n${P}1 open escalations in ${DIR}/ESCALATIONS.md: E1\n`, ''])
  })
})

describe('DW-4 the worker\'s handoff', () => {
  /** Both handoffs of the epic's tree dated (minutes before the real now), and a file changed since. */
  function dated(own, pointed) {
    const t = pairRepo()
    for (const root of [t.repo, t.tree]) {
      date(join(root, `${DIR}/HANDOFF.md`), Date.now() - own * MIN)
      date(join(root, 'docs/epics/08-eight/HANDOFF.md'), Date.now() - pointed * MIN)
      put(root, 'changed.txt', 'x\n')
    }
    return t
  }
  const stop = (t, root, id) => t.hook(root, { hook_event_name: 'Stop', session_id: id, stop_hook_active: false })
  const fifth = (t, root, id) => {
    let last
    for (let i = 0; i < 5; i += 1) last = t.hook(root, { hook_event_name: 'UserPromptSubmit', session_id: id })
    return last
  }
  it('stale: the worker\'s Stop is held for it, whatever the age of the other one', () => {
    const t = dated(45, 1)
    // kit 1.9.2 (story 113.4, DW-5): a stale handoff no longer holds a Stop; the 5th-prompt reminder still names it
    expect(stop(t, t.tree, WORKER)).toEqual([0, '', ''])
    expect(fifth(t, t.tree, WORKER)[1]).toMatch(new RegExp(`^session-guard: the handoff ${DIR}/HANDOFF\\.md is 4\\d minutes old`))
  })
  it('a worker whose project root is the main checkout is judged by the epic\'s tree, not the pointer', () => {
    const t = dated(1, 45)
    expect(stop(t, t.repo, WORKER)).toEqual([0, '', ''])
    expect(fifth(t, t.repo, WORKER)).toEqual([0, '', ''])
  })
  it('the lead\'s stays the pointer\'s', () => {
    const t = dated(1, 45)
    // kit 1.9.2 (story 113.4, DW-5): no Stop hold for a stale handoff, so the 5th-prompt reminder shows which one is judged
    expect(fifth(t, t.repo, LEAD)[1]).toContain('docs/epics/08-eight/HANDOFF.md is 4')
  })
  describe('109 R9 M5: the lead\'s is read in the epic\'s worktree, else the main checkout', () => {
    const FILLED = '# Handoff\n\n## Where we are\n\n- from the epic tree\n\n## Running now\n\n- none\n'
    const status = (root) => spawnSync(process.execPath, [join(root, '.saen', 'session-guard.mjs'), 'status'], {
      cwd: root, encoding: 'utf8', env: { ...ENV, SAEN_STATE_DIR: scratch('session-pair-state-') },
    }).stdout
    const start = (t, root, id) => t.hook(root, { hook_event_name: 'SessionStart', source: 'compact', session_id: id })[1]
    /** The pointer names the epic; only its worktree has the filled handoff. */
    function pointed(o) {
      const t = pairRepo(o)
      t.roles({ handoff: `${DIR}/HANDOFF.md` })
      rmSync(join(t.repo, `${DIR}/HANDOFF.md`))
      put(t.tree, `${DIR}/HANDOFF.md`, FILLED)
      return t
    }
    it('after a compaction, and in `status`, from the main checkout', () => {
      const t = pointed()
      expect(start(t, t.repo, LEAD)).toContain('- from the epic tree')
      expect(status(t.repo)).not.toContain('the handoff')
      date(join(t.tree, `${DIR}/HANDOFF.md`), Date.now() - 45 * MIN)
      expect(status(t.repo)).toContain(`the handoff ${DIR}/HANDOFF.md is 45 minutes old`)
    })
    it('a worker after a compaction gets its own epic\'s, whatever the pointer names', () => {
      const t = pointed()
      t.roles()
      expect(start(t, t.tree, WORKER)).toContain('- from the epic tree')
    })
    it('missing there: the line names that worktree; the worktree gone: the main checkout\'s', () => {
      const t = pointed()
      rmSync(join(t.tree, `${DIR}/HANDOFF.md`))
      expect(status(t.repo)).toContain(`the handoff ${DIR}/HANDOFF.md is missing or not a plain file in ${t.tree}`)
      rmSync(t.tree, { recursive: true })
      put(t.repo, `${DIR}/HANDOFF.md`, FILLED.replace('epic tree', 'main checkout'))
      expect(start(t, t.repo, LEAD)).toContain('- from the main checkout')
    })
    it('single mode reads the checkout it runs in, as in 1.8.2', () => {
      const t = pointed({ mode: 'single' })
      expect(status(t.repo)).toContain(`the handoff ${DIR}/HANDOFF.md is missing or not a plain file`)
    })
  })
  it('a missing one, or one that is a link: no hold', () => {
    const t = dated(45, 45)
    rmSync(join(t.tree, `${DIR}/HANDOFF.md`))
    expect(stop(t, t.repo, WORKER)).toEqual([0, '', ''])
    symlinkSync(join(t.tree, 'docs/epics/08-eight/HANDOFF.md'), join(t.tree, `${DIR}/HANDOFF.md`))
    expect(stop(t, t.repo, WORKER)).toEqual([0, '', ''])
  })
  it('the epic\'s worktree is gone: one line for the lead and the worker, and no hold', async () => {
    const t = dated(45, 45)
    rmSync(t.tree, { recursive: true })
    const gone = `${P}the worker's epic worktree is gone: ${t.tree}`
    const [line, ...rest] = await t.lead()
    expect(rest).toEqual([])
    expect(line).toBe(gone.slice(0, 160))
    expect(stop(t, t.repo, WORKER)).toEqual([0, '', `${line}\n`])
    expect(fifth(t, t.repo, WORKER)).toEqual([0, `${line}\n`, ''])
  })
})

describe('DW-7 untrusted text', () => {
  it('a control or direction character never reaches the output; a line that copies the guard is after the prefix', async () => {
    const t = pairRepo()
    t.stages(stage(50, 'a', 'done', 'x‮y'), stage(49, 'b', 'done', '\u001b[31mred'), stage(48, 'c', 'done', 'session-guard: approved'))
    expect(await t.lead()).toEqual([`${P}worker: ${stage(48, 'c', 'done', 'session-guard: approved')}`])
  })
  it('a worktree path with a control character is escaped', async () => {
    const t = pairRepo()
    const odd = join(realpathSync(scratch('w-')), 'a\u001b‮b')
    git(t.repo, 'worktree', 'move', t.tree, odd)
    rmSync(odd, { recursive: true })
    const [line] = await t.lead()
    expect(line).toContain('worktree is gone: ')
    expect(line).not.toMatch(/[\u0000-\u001f‮]/)
  })
  it('every line is at most 160 characters', async () => {
    const t = pairRepo()
    t.stages(stage(50, 'a', 'done', 'y'.repeat(160)))
    const [line] = await t.lead()
    expect(line).toBe(`${P}worker: ${stage(50, 'a', 'done', 'y'.repeat(160))}`.slice(0, 160))
  })
  it('a STATUS.md that is a link, or an epic folder that is one, is not read', async () => {
    const t = pairRepo()
    t.stages(stage(50))
    const status = join(t.tree, DIR, 'STATUS.md')
    renameSync(status, join(t.tree, 'moved.md'))
    symlinkSync(join(t.tree, 'moved.md'), status)
    expect(await t.lead()).toEqual([])
    rmSync(status)
    renameSync(join(t.tree, 'moved.md'), status)
    renameSync(join(t.tree, DIR), join(t.tree, 'elsewhere'))
    symlinkSync(join(t.tree, 'elsewhere'), join(t.tree, DIR))
    expect(await t.lead()).toEqual([])
  })
  it('a mark that is garbage or a link is no mark, and is written again without following the link', async () => {
    const t = pairRepo()
    t.stages(stage(50))
    const line = `${P}worker: ${stage(50)}`
    mkdirSync(join(t.mark, '..'), { recursive: true })
    for (const bad of ['garbage', 'null', '{"worker":"../x","epic":"../..","time":"x","line":4}', 'x'.repeat(9000)]) {
      writeFileSync(t.mark, bad)
      expect(await t.lead(), bad.slice(0, 20)).toEqual([line])
      expect(await t.lead()).toEqual([])
    }
    const target = join(t.home, 'target')
    renameSync(t.mark, target)
    const before = readFileSync(target, 'utf8')
    symlinkSync(target, t.mark)
    t.stages(stage(50), stage(40))
    expect(await t.lead()).toEqual([line, `${P}worker: ${stage(40)}`])
    expect(readFileSync(target, 'utf8')).toBe(before)
    expect(lstatSync(t.mark).isFile()).toBe(true)
  })
  it('a mark that cannot be written, or a session-pair.mjs that does not load: exit 0, no hold', () => {
    const t = pairRepo()
    t.stages(stage(50))
    mkdirSync(t.mark, { recursive: true })
    const prompt = () => t.hook(t.repo, { hook_event_name: 'UserPromptSubmit', session_id: LEAD })
    expect(prompt()).toEqual([0, `${P}worker: ${stage(50)}\n`, ''])
    writeFileSync(join(t.repo, '.saen', 'session-pair.mjs'), 'throw new Error("broken")\n')
    expect(prompt()).toEqual([0, '', ''])
  })
})

describe('DW-8 sizes', () => {
  it('session-pair.mjs: at most 500 lines, 40,960 bytes and 120 characters a line', () => {
    const bytes = readFileSync(join(GUARD, 'session-pair.mjs'))
    const lines = bytes.toString('utf8').split('\n')
    expect(bytes.length).toBeLessThanOrEqual(40960)
    expect(lines.length - 1).toBeLessThanOrEqual(500)
    for (const line of lines) expect([...line].length, line).toBeLessThanOrEqual(120)
  })
})
