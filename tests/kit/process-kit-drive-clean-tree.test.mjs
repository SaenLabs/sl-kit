/**
 * process-kit-drive-clean-tree.test.mjs: kit 1.9.5, found by the live proof of an unattended epic. (1) The token hook
 * (agent-runs.mjs) writes the line of a session drive.mjs started to <SAEN_STATE_DIR>/drive/session-lines.jsonl, never
 * into the session's worktree, so the session's end leaves a story worktree clean for the driver's next step there
 * (drive.mjs treeOf refuses a worktree with anything uncommitted); the retro adds those lines of the epic's own driven
 * sessions to the epic's log (retroLines). A session the driver did not start is logged in its epic as before. (2) A
 * worktree refused as not clean says its branch and at most 10 `git status --porcelain` lines (dirtyWhy). (3) No
 * script gets a SAEN_READY_* variable (READY's mark is its --driven argument), and a parent's is never passed on. (4) The handoff of a build or fix says what Bash
 * may run, that the driver makes the units record and runs story-ready, and the exact first line of the return.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, scratch } from '../fixtures/cli/helpers.mjs'
import { commitBooks, dirtyWhy, judgeBase, promptOf, retroLines, scriptEnvOf } from '../../kit/core/.saen/drive-steps.mjs'
import { main as closeMain, copyRetroLog, retroDone } from '../../kit/core/.saen/drive-close.mjs'

const SOURCE = fileURLToPath(new URL('../../kit/guard/.saen/agent-runs.mjs', import.meta.url))
const LOG = join('docs', 'epics', '12-live', '_evidence', 'agent-runs.jsonl')
const SESSION = '11111111-1111-4111-8111-111111111111'
afterAll(cleanup)

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd, stdio: 'pipe', encoding: 'utf8' })
const jsonLines = (path) => readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))

/** A repo with the hook and an open epic, and a story worktree of it. -> the worktree. */
function storyTree() {
  const root = scratch('drive-clean-')
  mkdirSync(join(root, '.saen'))
  copyFileSync(SOURCE, join(root, '.saen', 'agent-runs.mjs'))
  mkdirSync(join(root, 'docs', 'epics', '12-live'), { recursive: true })
  writeFileSync(join(root, 'docs', 'epics', '12-live', 'README.md'), '# e\n')
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'add', '-A')
  git(root, 'commit', '-qm', 'start')
  const path = join(scratch('drive-clean-wt-'), '12.1')
  git(root, 'worktree', 'add', '-q', '-b', 'story/12.1-sum', path)
  return path
}

/** The session end of a builder session in `tree`; `driven`: the driver's marks in the hook's environment. */
function sessionEnd(tree, driven) {
  const path = join(scratch('drive-clean-t-'), 't.jsonl')
  const at = { cwd: tree, gitBranch: 'story/12.1-sum', timestamp: '2026-12-18T10:00:00.000Z' }
  const items = [{ type: 'user', message: { role: 'user', content: 'Build story docs/epics/12-live/stories/STORY-12.1-sum.md' }, ...at },
    { type: 'assistant', message: { id: 'm', model: 'model-a', usage: { input_tokens: 1 } }, ...at }]
  writeFileSync(path, `${items.map((item) => JSON.stringify(item)).join('\n')}\n`)
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^SAEN_(DRIVE_SESSION|STATE_DIR)$/.test(name)))
  Object.assign(env, driven ?? {})
  const input = { hook_event_name: 'SessionEnd', session_id: SESSION, transcript_path: path, reason: 'other' }
  const ran = spawnSync(process.execPath, [join(tree, '.saen', 'agent-runs.mjs')], { cwd: tree, env, input: JSON.stringify(input), encoding: 'utf8', timeout: 20000 })
  expect(ran.status).toBe(0)
}

describe('1.9.5: a driven session keeps its token line out of its worktree', () => {
  it('the line goes to <state>/drive/session-lines.jsonl, and the story worktree stays clean', () => {
    const [tree, state] = [storyTree(), scratch('drive-clean-state-')]
    mkdirSync(join(state, 'drive'))
    sessionEnd(tree, { SAEN_DRIVE_SESSION: SESSION, SAEN_STATE_DIR: state })
    expect(existsSync(join(tree, LOG))).toBe(false)
    expect(git(tree, 'status', '--porcelain', '--untracked-files=all')).toBe('')
    const kept = jsonLines(join(state, 'drive', 'session-lines.jsonl'))
    expect(kept.map((l) => [l.agentId, l.agentType])).toEqual([[SESSION, 'main']])
  })

  it('a driven session with no absolute state folder writes nothing anywhere', () => {
    const tree = storyTree()
    sessionEnd(tree, { SAEN_DRIVE_SESSION: SESSION })
    expect(git(tree, 'status', '--porcelain', '--untracked-files=all')).toBe('')
  })

  it('a session the driver did not start is still logged: 1.9.8 (119.18), with no epic tree here, in the git common folder, never in its worktree', () => {
    const tree = storyTree()
    sessionEnd(tree, null)
    const common = git(tree, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim()
    expect(jsonLines(join(common, 'saen', 'agent-runs.jsonl')).map((l) => l.agentId)).toEqual([SESSION])
    expect(existsSync(join(tree, LOG))).toBe(false)
    expect(git(tree, 'status', '--porcelain', '--untracked-files=all')).toBe('')
  })
})

describe('1.9.5: the retro adds the hook lines of the epic\'s own driven sessions', () => {
  const state = { steps: { 'build:12.1': { ended: Date.parse('2026-12-18T10:00:00Z'), model: 'sonnet', tokens: 5, minutes: 1, session: 'x' } } }
  const [a, b, other] = ['aaaaaaaa-1111-4111-8111-111111111111', 'bbbbbbbb-1111-4111-8111-111111111111', 'cccccccc-1111-4111-8111-111111111111']
  const files = {
    'drive/sessions.jsonl': [{ session: a, driver: 'd1', epic: '12-live' }, { session: b, driver: 'd2', epic: '12-live' }, { session: other, driver: 'd9', epic: '12-live' }],
    'drive/session-lines.jsonl': [{ agentId: a, agentType: 'main' }, { agentId: other, agentType: 'main' }, { agentId: b, agentType: 'main' }],
  }
  it('one hook line per session of the epic\'s drivers, then the run lines', () => {
    const got = retroLines(state, (name) => files[name] ?? [], [{ type: 'start', driver: 'd1' }, { type: 'tick' }, { type: 'start', driver: 'd2' }])
    expect(got.filter((l) => l.agentId).map((l) => l.agentId)).toEqual([a, b])
    expect(got.filter((l) => l.note).map((l) => l.note)).toEqual(['drive build:12.1'])
  })
  it('no hook lines: the run lines only', () => {
    expect(retroLines(state, () => [], [])).toHaveLength(1)
  })
})

describe('1.9.5: a worktree refused as not clean says why', () => {
  it('the branch, the git status exit and at most 10 status lines', () => {
    const text = Array.from({ length: 12 }, (_, i) => `?? f${i}`).join('\n')
    const why = dirtyWhy('/wt/12.1', 'story/12.1-sum', 'story/12.1-sum', { code: 0, text })
    const shown = why.split('\n')
    expect(shown[0]).toBe('/wt/12.1 is not a clean worktree of story/12.1-sum: on story/12.1-sum, git status exit 0')
    expect(shown.slice(1).map((l) => l.trim())).toEqual(Array.from({ length: 10 }, (_, i) => `?? f${i}`))
    expect(dirtyWhy('/wt/12.1', 'story/12.1-sum', '', { code: 128, text: '' })).toBe('/wt/12.1 is not a clean worktree of story/12.1-sum: on (none), git status exit 128')
  })
})

describe('1.9.5: the driver commits the epic\'s escalations and rulings, and nothing else', () => {
  /** An integration-like repo: the epic folder committed on its branch. */
  const intTree = () => {
    const root = scratch('drive-books-')
    mkdirSync(join(root, 'docs', 'epics', '12-live'), { recursive: true })
    writeFileSync(join(root, 'docs', 'epics', '12-live', 'README.md'), '# e\n')
    writeFileSync(join(root, 'notes.md'), 'a\n')
    git(root, 'init', '-q', '-b', 'feature/epic-12-live')
    git(root, 'add', '-A')
    git(root, 'commit', '-qm', 'start')
    return root
  }
  const runner = (root) => (...args) => {
    const ran = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: root, encoding: 'utf8' })
    return { code: ran.status, text: `${ran.stdout}${ran.stderr}` }
  }
  it('the two bookkeeping files are committed; another change, staged or not, is left as it is', () => {
    const root = intTree()
    mkdirSync(join(root, 'docs', 'epics', '12-live', '_evidence'))
    writeFileSync(join(root, 'docs', 'epics', '12-live', 'ESCALATIONS.md'), '# Escalations\n')
    writeFileSync(join(root, 'docs', 'epics', '12-live', '_evidence', 'rulings.md'), '- a ruling\n')
    writeFileSync(join(root, 'notes.md'), 'b\n')
    git(root, 'add', 'notes.md')
    writeFileSync(join(root, 'docs', 'epics', '12-live', 'other.md'), 'x\n')
    expect(commitBooks(runner(root), '12-live')).toEqual(['docs/epics/12-live/ESCALATIONS.md', 'docs/epics/12-live/_evidence/rulings.md'])
    expect(git(root, 'show', '--name-only', '--format=%s', 'HEAD').trim().split('\n').filter(Boolean))
      .toEqual(['docs(12-live): escalations and rulings of the epic driver', 'docs/epics/12-live/ESCALATIONS.md', 'docs/epics/12-live/_evidence/rulings.md'])
    expect(git(root, 'status', '--porcelain', '--untracked-files=all')).toBe('M  notes.md\n?? docs/epics/12-live/other.md\n')
  })
  it('a changed ESCALATIONS.md (the lead\'s answer) is committed again; nothing to commit: null', () => {
    const root = intTree()
    writeFileSync(join(root, 'docs', 'epics', '12-live', 'ESCALATIONS.md'), '# Escalations\n## E1: open\n')
    expect(commitBooks(runner(root), '12-live')).toEqual(['docs/epics/12-live/ESCALATIONS.md'])
    writeFileSync(join(root, 'docs', 'epics', '12-live', 'ESCALATIONS.md'), '# Escalations\n## E1: answered\n')
    expect(commitBooks(runner(root), '12-live')).toEqual(['docs/epics/12-live/ESCALATIONS.md'])
    expect(commitBooks(runner(root), '12-live')).toBeNull()
    expect(git(root, 'status', '--porcelain', '--untracked-files=all')).toBe('')
  })
})

describe('1.9.5: judge-check gets the merge-base of the epic\'s base and the default branch', () => {
  const run = (root) => (...args) => {
    const ran = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: root, encoding: 'utf8' })
    return { code: ran.status, text: `${ran.stdout}${ran.stderr}` }
  }
  /** main with one commit (also as origin's main), then the epic branch with the plan's commit: { root, onMain, base }. */
  const epicRepo = () => {
    const root = scratch('drive-judge-')
    writeFileSync(join(root, 'a.md'), 'a\n')
    git(root, 'init', '-q', '-b', 'main')
    git(root, 'add', '-A')
    git(root, 'commit', '-qm', 'main')
    const onMain = git(root, 'rev-parse', 'HEAD').trim()
    git(root, 'update-ref', 'refs/remotes/origin/main', onMain)
    git(root, 'switch', '-q', '-c', 'feature/epic-12-live')
    writeFileSync(join(root, 'plan.md'), 'the plan\n')
    git(root, 'add', '-A')
    git(root, 'commit', '-qm', 'the plan on the epic branch')
    return { root, onMain, base: git(root, 'rev-parse', 'HEAD').trim() }
  }
  it('a base after the plan commits: the commit on the default branch it grew from', () => {
    const { root, onMain, base } = epicRepo()
    expect(base).not.toBe(onMain)
    expect(judgeBase(run(root), base)).toBe(onMain)
  })
  it('origin/HEAD names the default branch: that one is used', () => {
    const { root, onMain, base } = epicRepo()
    git(root, 'update-ref', '-d', 'refs/remotes/origin/main')
    git(root, 'update-ref', 'refs/remotes/origin/trunk', onMain)
    git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk')
    expect(judgeBase(run(root), base)).toBe(onMain)
  })
  it('no default branch known: the recorded base, so judge-check refuses with its own line', () => {
    const { root, base } = epicRepo()
    git(root, 'update-ref', '-d', 'refs/remotes/origin/main')
    expect(judgeBase(run(root), base)).toBe(base)
  })
})

describe('1.9.5: drive-close commits the report and the token log, those two paths only', () => {
  it('after the gate the worktree holds nothing of either; another change is left as it is', () => {
    const root = scratch('drive-close-')
    mkdirSync(join(root, 'docs', 'epics', '12-live', '_evidence'), { recursive: true })
    writeFileSync(join(root, 'docs', 'epics', '12-live', 'README.md'), '# Epic 12\n')
    writeFileSync(join(root, 'docs', 'epics', '12-live', '_evidence', 'agent-runs.jsonl'), '{"a":1}\n')
    writeFileSync(join(root, 'notes.md'), 'a\n')
    git(root, 'init', '-q', '-b', 'feature/epic-12-live')
    git(root, 'add', '-A')
    git(root, 'commit', '-qm', 'start')
    writeFileSync(join(root, 'notes.md'), 'b\n')
    const said = []
    const system = {
      cwd: () => root, out: (t) => said.push(t),
      git: (args, cwd) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd, encoding: 'utf8' }),
      node: (args) => {
        if (args[0].endsWith('failure-log.mjs')) return { status: 0, stdout: '', stderr: '' }
        if (args[0].endsWith('release-report.mjs') && args[1] === 'check') return { status: 0, stdout: 'release-report: ready (x)\n', stderr: '' }
        // writing the report also collects token lines into the epic's log
        mkdirSync(join(root, 'docs', 'releases'), { recursive: true })
        writeFileSync(join(root, 'docs', 'releases', 'unreleased-12-live.md'), '# Release report: unreleased-12-live\n\n**Epics in this release:** `12-live`\n')
        writeFileSync(join(root, 'docs', 'epics', '12-live', '_evidence', 'agent-runs.jsonl'), '{"a":1}\n{"b":2}\n')
        return { status: 1, stdout: '', stderr: 'could not read: CI minutes\n' }
      },
    }
    expect(closeMain(['--epic', '12-live', '--log', join(root, 'none.jsonl')], system)).toBe(0)
    expect(git(root, 'show', '--name-only', '--format=%s', 'HEAD').trim().split('\n').filter(Boolean)).toEqual([
      'docs(12-live): the release report unreleased-12-live and the token log, by the epic driver',
      'docs/epics/12-live/_evidence/agent-runs.jsonl', 'docs/releases/unreleased-12-live.md'])
    expect(git(root, 'status', '--porcelain', '--untracked-files=all')).toBe(' M notes.md\n')
    expect(said.join('')).toContain('drive-close: committed docs/releases/unreleased-12-live.md, docs/epics/12-live/_evidence/agent-runs.jsonl')
  })
})

describe('delta review L3: drive-close judges this epic\'s report only', () => {
  /** An integration tree whose committed README says `committed`; an older release's report of another epic is there. */
  const closeLab = (committed) => {
    const root = scratch('drive-close-l3-')
    mkdirSync(join(root, 'docs', 'epics', '12-live', '_evidence'), { recursive: true })
    mkdirSync(join(root, 'docs', 'releases'), { recursive: true })
    writeFileSync(join(root, 'docs', 'epics', '12-live', 'README.md'), committed)
    writeFileSync(join(root, 'docs', 'releases', '1.0.0.md'), '# Release report: 1.0.0\n\n**Epics in this release:** `3-old`\n')
    git(root, 'init', '-q', '-b', 'feature/epic-12-live')
    git(root, 'add', '-A')
    git(root, 'commit', '-qm', 'start')
    const l = { root, said: [], asked: [] }
    l.system = {
      cwd: () => root, out: (t) => l.said.push(t),
      git: (args, cwd) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd, encoding: 'utf8' }),
      node: (args) => {
        l.asked.push(args.slice(1))
        if (args[0].endsWith('failure-log.mjs')) return { status: 0, stdout: '', stderr: '' }
        if (args[1] === 'check') return { status: 0, stdout: 'release-report: ready (x)\n', stderr: '' }
        writeFileSync(join(root, 'docs', 'releases', `${args[2]}.md`), `# Release report\n\n**Epics in this release:** \`12-live\`\n`)
        return { status: 0, stdout: '', stderr: '' }
      },
    }
    l.close = () => closeMain(['--epic', '12-live', '--log', join(root, 'none.jsonl')], l.system)
    return l
  }
  it('a Release line set in the work tree only is not read: the committed README gives the version', () => {
    const l = closeLab('# Epic 12\n')
    writeFileSync(join(l.root, 'docs', 'epics', '12-live', 'README.md'), '# Epic 12\n\nRelease: 1.0.0\n')
    expect(l.close()).toBe(0)
    expect(l.asked.find((a) => a[0] === 'check')).toEqual(['check', '--version', 'unreleased-12-live', '--epic', '12-live', '--open-proposals-end-list'])
  })
  it('a committed Release line naming another epic\'s report: refused, and that report is never checked', () => {
    const l = closeLab('# Epic 12\n\nRelease: 1.0.0\n')
    expect(l.close()).toBe(1)
    expect(l.said.join('')).toContain('drive-close: refused: docs/releases/1.0.0.md does not name 12-live in its Epics in this release line')
    expect(l.asked.some((a) => a[0] === 'check')).toBe(false)
  })
})

describe('1.9.5: the retro, made robust by the driver', () => {
  const runner = (root) => (...args) => {
    const ran = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: root, encoding: 'utf8' })
    return { code: ran.status, text: `${ran.stdout}${ran.stderr}` }
  }
  const intTree = () => {
    const root = scratch('drive-retro-')
    mkdirSync(join(root, 'docs', 'epics', '12-live', '_evidence'), { recursive: true })
    writeFileSync(join(root, 'docs', 'epics', '12-live', 'README.md'), '# e\n')
    writeFileSync(join(root, 'notes.md'), 'a\n')
    git(root, 'init', '-q', '-b', 'feature/epic-12-live')
    git(root, 'add', '-A')
    git(root, 'commit', '-qm', 'start')
    return root
  }
  it('a retro that wrote its files and could not commit them still ends ok: the driver commits those paths only', () => {
    const root = intTree()
    const ev = join(root, 'docs', 'epics', '12-live', '_evidence')
    writeFileSync(join(root, 'docs', 'epics', '12-live', 'RETRO.md'), '# Retro\n\nwhat went well\n')
    writeFileSync(join(ev, 'pr-body.md'), 'body\n')
    writeFileSync(join(ev, 'drive-log.jsonl'), '{}\n')
    writeFileSync(join(ev, 'agent-runs.jsonl'), '{}\n')
    writeFileSync(join(root, 'notes.md'), 'b\n')
    writeFileSync(join(root, 'docs', 'epics', '12-live', 'other.md'), 'x\n')
    expect(retroDone({ tree: root, epic: '12-live', git: runner(root) })).toBe(true)
    expect(git(root, 'show', '--name-only', '--format=%s', 'HEAD').trim().split('\n').filter(Boolean)).toEqual(['docs(12-live): the retro, committed by the epic driver',
      'docs/epics/12-live/RETRO.md', 'docs/epics/12-live/_evidence/agent-runs.jsonl', 'docs/epics/12-live/_evidence/drive-log.jsonl', 'docs/epics/12-live/_evidence/pr-body.md'])
    expect(git(root, 'status', '--porcelain', '--untracked-files=all')).toBe(' M notes.md\n?? docs/epics/12-live/other.md\n')
    expect(retroDone({ tree: root, epic: '12-live', git: runner(root) })).toBe(true) // committed already: still done, nothing more
  })
  it('a retro that wrote nothing, or a blank RETRO.md, fails', () => {
    const root = intTree()
    expect(retroDone({ tree: root, epic: '12-live', git: runner(root) })).toBe(false)
    writeFileSync(join(root, 'docs', 'epics', '12-live', 'RETRO.md'), '  \n\n')
    expect(retroDone({ tree: root, epic: '12-live', git: runner(root) })).toBe(false)
    expect(git(root, 'status', '--porcelain', '--untracked-files=all')).toBe('?? docs/epics/12-live/RETRO.md\n')
  })
  it('the token lines copied at the retro\'s start are not added twice on a retry', () => {
    const root = intTree()
    const state = scratch('drive-retro-state-')
    mkdirSync(join(state, 'drive'))
    const session = 'aaaaaaaa-1111-4111-8111-111111111111'
    writeFileSync(join(state, 'drive', 'sessions.jsonl'), `${JSON.stringify({ session, driver: 'd1', epic: '12-live' })}\n`)
    writeFileSync(join(state, 'drive', 'session-lines.jsonl'), `${JSON.stringify({ agentId: session, agentType: 'main', inTokens: 3 })}\n`)
    const logPath = join(state, 'log.jsonl')
    writeFileSync(logPath, `${JSON.stringify({ type: 'start', driver: 'd1' })}\n`)
    const steps = { steps: { 'build:12.1': { ended: Date.parse('2026-12-18T10:00:00Z'), model: 'sonnet', tokens: 5, minutes: 1, session } } }
    const args = { tree: root, epic: '12-live', statePath: state, logPath, state: steps }
    expect(copyRetroLog(args)).toBe(2)
    expect(copyRetroLog(args)).toBe(0)
    const log = readFileSync(join(root, 'docs', 'epics', '12-live', '_evidence', 'agent-runs.jsonl'), 'utf8').split('\n').filter(Boolean)
    expect(log.map((l) => JSON.parse(l).agentId ?? JSON.parse(l).note)).toEqual([session, 'drive build:12.1'])
    expect(readFileSync(join(root, 'docs', 'epics', '12-live', '_evidence', 'drive-log.jsonl'), 'utf8')).toContain('"start"')
  })
})

describe('1.9.5: READY\'s mark', () => {
  it('no script step gets a SAEN_READY_* variable, set or taken from the parent (the mark is --driven, delta review L2)', () => {
    expect(scriptEnvOf({ SAEN_READY_DRIVEN: 'x', PATH: '/bin' }, '/s', false).SAEN_READY_DRIVEN).toBeUndefined()
    expect(Object.keys(scriptEnvOf({ PATH: '/bin' }, '/s', false, '12-live'))).toEqual(['PATH', 'SAEN_STATE_DIR'])
  })
})

describe('1.9.5: the handoff of a build or fix names what Bash may run', () => {
  const s = { epic: '12-live', branch: 'feature/epic-12-live', base: 'abc', runners: ['bash scripts/units.sh'], out: (id, ext = 'out') => `/steps/${id}.${ext}`,
    stories: [{ id: '12.1', file: 'docs/epics/12-live/stories/STORY-12.1-sum.md' }] }
  for (const [id, step] of [['build:12.1', { cwd: '/wt/12.1' }], ['fix:12.1.1', { cwd: '/wt/12.1', why: '/steps/review.reply' }]]) {
    it(id, () => {
      const text = promptOf(s, id, step)
      expect(text).toContain('one plain command a call, no shell variables')
      expect(text).toContain('(no node --check)')
      expect(text).toContain('A refused command does not end the step')
      expect(text).toContain('The driver makes the units record and runs story-ready at READY: run neither yourself.')
      expect(text).toContain('End your reply with exactly these five lines')
      expect(text).toContain('COMMIT: <the full id git rev-parse HEAD prints>')
      expect(text).toContain('--story <its file> --base feature/epic-12-live lists, the companion too')
      expect(text).toContain('CHECKS: <record id> own-tests <exit>')
      expect(text).toContain('Write no other file, no reply file')
      expect(text).not.toContain('approve')
    })
  }
})
