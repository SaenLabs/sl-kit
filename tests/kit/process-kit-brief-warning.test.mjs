/**
 * process-kit-brief-warning.test.mjs — the core layer's early warning on story files written into an epic folder
 * that has no BRIEF.md (story 107.3).
 *
 * The hook runs from a copy inside a throwaway git repo, as Claude Code starts it: `node .saen/brief-warning.mjs`
 * with the PostToolUse JSON on stdin. It reads no other script of the kit.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cleanup, scratch } from '../fixtures/cli/helpers.mjs'
import { BUG_WORDS as GATE_WORDS, isBugLane } from '../../kit/core/.saen/approvals-records.mjs'
import { BUG_WORDS, isFixText } from '../../kit/core/.saen/brief-warning.mjs'

const KIT = fileURLToPath(new URL('../../kit/', import.meta.url))
const SOURCE = join(KIT, 'core', '.saen', 'brief-warning.mjs')
const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
const STORY = ['# Story 42.1: A new screen', '', '**Status**: Pending', '', '## Goal', '', 'Show the new screen.', '', '## Done When', '', '- [ ] DW-1 It shows.', ''].join('\n')

// The names are cut into pieces, one to a line, so that this file does not hold the names it looks for.
const PRODUCTS = new RegExp(
  [
    ['qk',
      'fill'],
    ['saen-',
      'platform'],
    ['@saen',
      'labs'],
  ]
    .map((pieces) => pieces.join(''))
    .join('|'),
  'i',
)

afterAll(cleanup)

function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    env: ENV,
    encoding: 'utf8',
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

const put = (path, text) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

/** A repo with the hook in .saen, and one story in the epic folder `folder` (with a BRIEF.md when `brief`). */
function epicRepo({ folder = '42-demo', brief = false, story = STORY } = {}) {
  const repo = realpathSync(scratch('brief-warning-'))
  git(repo, 'init', '-q', '-b', 'main')
  mkdirSync(join(repo, '.saen'))
  copyFileSync(SOURCE, join(repo, '.saen', 'brief-warning.mjs'))
  const dir = join(repo, 'docs', 'epics', folder)
  const file = join(dir, 'stories', 'STORY-42.1-first.md')
  put(file, story)
  if (brief) put(join(dir, 'BRIEF.md'), '# Brief\n')
  return { repo, dir, file, script: join(repo, '.saen', 'brief-warning.mjs') }
}

/** Runs the hook with `stdin` (an object is sent as JSON; null leaves stdin open) in `cwd`. */
function hook(t, stdin, { cwd = t.repo, env = ENV } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const child = spawn(process.execPath, [t.script], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c) => (stdout += c))
    child.stderr.on('data', (c) => (stderr += c))
    child.stdin.on('error', () => {})
    child.on('error', reject)
    child.on('close', (status) => resolve({ status, stdout, stderr, ms: Date.now() - started }))
    if (stdin !== null) child.stdin.end(typeof stdin === 'string' ? stdin : JSON.stringify(stdin))
  })
}

/** The PostToolUse payload of a write to `file`. */
const post = (t, file, extra = {}) => ({
  hook_event_name: 'PostToolUse',
  session_id: 's1',
  cwd: t.repo,
  tool_name: 'Write',
  tool_input: { file_path: file, content: 'x' },
  tool_response: { filePath: file, type: 'create' },
  ...extra,
})

const CONTRACT = (folder) =>
  `brief-warning: docs/epics/${folder}/ has no BRIEF.md; start an epic with /sl-epic-new (the brief, then the stories, then the plan approval)`

/** The one result a warning gives: the contract line as the event's extra context, exit 0, nothing on stderr. */
function expectWarned(r, folder) {
  expect(r.status).toBe(0)
  expect(r.stderr).toBe('')
  expect(r.stdout).toBe(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: CONTRACT(folder) } })}\n`)
}

const expectSilent = (r) => expect({ status: r.status, stdout: r.stdout, stderr: r.stderr }).toEqual({ status: 0, stdout: '', stderr: '' })

describe('brief-warning: the warning (DW-1)', () => {
  it('prints the contract line as the extra context of the event, exit 0', async () => {
    const t = epicRepo()
    expectWarned(await hook(t, post(t, t.file)), '42-demo')
  })

  it.each(['Edit', 'MultiEdit'])('warns after an %s too', async (tool) => {
    const t = epicRepo()
    expectWarned(await hook(t, post(t, t.file, { tool_name: tool, tool_input: { file_path: t.file } })), '42-demo')
  })

  it('makes a relative path absolute from the payload cwd', async () => {
    const t = epicRepo()
    expectWarned(await hook(t, post(t, 'docs/epics/42-demo/stories/STORY-42.1-first.md')), '42-demo')
  })

  it('resolves links first and names the real folder, not the link', async () => {
    const t = epicRepo({ folder: '43-real' })
    symlinkSync(join(t.dir, 'stories'), join(t.repo, 'shortcut'))
    expectWarned(await hook(t, post(t, join(t.repo, 'shortcut', 'STORY-42.1-first.md'))), '43-real')
  })
})

describe('brief-warning: when it says nothing (DW-2)', () => {
  it('says nothing when the folder has a BRIEF.md', async () => {
    const t = epicRepo({ brief: true })
    expectSilent(await hook(t, post(t, t.file)))
  })

  it.each([
    'docs/epics/42-demo/README.md',
    'docs/epics/42-demo/stories/notes.md',
    'docs/epics/42-demo/stories/STORY-1.1.txt',
    'docs/epics/42-demo/stories/old/STORY-1.1.md',
    'docs/epics/42-demo/STORY-1.1.md',
    'docs/epics/_template/stories/STORY-1.1.md',
    'docs/other/42-demo/stories/STORY-1.1.md',
    'src/docs/epics/42-demo/stories/STORY-1.1.md',
    'STORY-1.1.md',
  ])('says nothing for %s, which is not a story file of an epic folder', async (rel) => {
    const t = epicRepo()
    put(join(t.repo, rel), STORY)
    expectSilent(await hook(t, post(t, join(t.repo, rel))))
  })

  it('judges the real path of docs/epics/../../x/stories/STORY-1.1.md, which is outside docs/epics', async () => {
    const t = epicRepo()
    put(join(t.repo, 'x', 'stories', 'STORY-1.1.md'), STORY)
    expectSilent(await hook(t, post(t, `${t.repo}/docs/epics/../../x/stories/STORY-1.1.md`)))
  })

  it('says nothing for a link that leaves the repo', async () => {
    const t = epicRepo()
    const outside = realpathSync(scratch('brief-warning-outside-'))
    put(join(outside, 'ext', 'stories', 'STORY-1.1.md'), STORY)
    symlinkSync(join(outside, 'ext'), join(t.repo, 'docs', 'epics', 'ext'))
    expectSilent(await hook(t, post(t, join(t.repo, 'docs', 'epics', 'ext', 'stories', 'STORY-1.1.md'))))
  })

  it('says nothing for a path outside any git repo', async () => {
    const t = epicRepo()
    const outside = realpathSync(scratch('brief-warning-nogit-'))
    const file = join(outside, 'docs', 'epics', '42-demo', 'stories', 'STORY-1.1.md')
    put(file, STORY)
    expectSilent(await hook(t, post(t, file, { cwd: outside }), { cwd: outside }))
  })

  it.each([
    ['another tool', { tool_name: 'Read' }],
    ['a shell command', { tool_name: 'Bash' }],
    ['another event', { hook_event_name: 'PreToolUse' }],
  ])('says nothing for %s', async (_what, extra) => {
    const t = epicRepo()
    expectSilent(await hook(t, post(t, t.file, extra)))
  })
})

describe('brief-warning: bad input and failures (DW-3)', () => {
  it.each([
    ['text that is not JSON', 'not json'],
    ['no input', ''],
    ['a JSON array', '[]'],
    ['null', 'null'],
    ['a number', '5'],
    ['a payload cut short', '{"hook_event_name":"PostToolUse","tool_name":"Write"'],
  ])('says nothing for %s', async (_what, stdin) => {
    const t = epicRepo()
    expectSilent(await hook(t, stdin))
  })

  it.each([
    ['tool_input missing', { tool_input: undefined }],
    ['tool_input null', { tool_input: null }],
    ['tool_input a text', { tool_input: 'docs/epics/42-demo/stories/STORY-42.1-first.md' }],
    ['file_path missing', { tool_input: { content: 'x' } }],
    ['file_path a number', { tool_input: { file_path: 5 } }],
    ['file_path empty', { tool_input: { file_path: '' } }],
    ['file_path holding a NUL byte', { tool_input: { file_path: 'docs/epics/42-demo/stories/STORY-42.1-first.md\0' } }],
    ['file_path a folder', { tool_input: { file_path: 'docs/epics/42-demo/stories' } }],
    ['file_path a file that is not there', { tool_input: { file_path: 'docs/epics/42-demo/stories/STORY-9.9-gone.md' } }],
    ['a relative file_path and no cwd', { cwd: undefined, tool_input: { file_path: 'docs/epics/42-demo/stories/STORY-42.1-first.md' } }],
    ['a relative file_path and a relative cwd', { cwd: 'docs', tool_input: { file_path: 'epics/42-demo/stories/STORY-42.1-first.md' } }],
  ])('says nothing when %s', async (_what, extra) => {
    const t = epicRepo()
    expectSilent(await hook(t, post(t, t.file, extra)))
  })

  it('says nothing for an input of more than 4 MiB', async () => {
    const t = epicRepo()
    expectSilent(await hook(t, post(t, t.file, { tool_input: { file_path: t.file, content: 'x'.repeat(5 * 1024 * 1024) } })))
  })

  it.each([
    ['a number', 5],
    ['missing', undefined],
    ['null', null],
    ['empty', ''],
    ['holding a slash', 'a/b'],
    ['holding two dots', '..'],
    ['a path up', '../escape'],
    ['holding a space', 'a b'],
    ['holding a NUL byte', 'a\0b'],
    ['129 characters', 'a'.repeat(129)],
  ])('says nothing for a session id that is %s', async (_what, id) => {
    const t = epicRepo()
    expectSilent(await hook(t, post(t, t.file, { session_id: id })))
  })

  it.each(['abc', 'A_b-9', 'a'.repeat(128), '0f8b2c3e-1d4a-4b5c-9e6f-7a8b9c0d1e2f'])('still warns for the session id %s', async (id) => {
    const t = epicRepo()
    expectWarned(await hook(t, post(t, t.file, { session_id: id })), '42-demo')
  })

  it('says nothing, exit 0, when there is no input for 5 seconds', async () => {
    const t = epicRepo()
    const r = await hook(t, null)
    expectSilent(r)
    expect(r.ms).toBeGreaterThanOrEqual(4500)
    expect(r.ms).toBeLessThan(9000)
  })

  it('says nothing, exit 0, when git cannot start', async () => {
    const t = epicRepo()
    const nothing = realpathSync(scratch('brief-warning-path-'))
    expectSilent(await hook(t, post(t, t.file), { env: { ...ENV, PATH: nothing } }))
  })

  it('returns 0 with no output when its input, its output or anything in between throws', async () => {
    const t = epicRepo()
    const { main } = await import(pathToFileURL(t.script).href)
    const written = []
    const write = (text) => written.push(text)
    const good = () => Promise.resolve(post(t, t.file))
    expect(await main([], { readPayload: () => Promise.reject(new Error('stdin broke')), write })).toBe(0)
    expect(await main([], { readPayload: () => { throw new Error('stdin broke') }, write })).toBe(0)
    expect(await main([], { readPayload: () => Promise.resolve({ tool_name: 'Write', get tool_input() { throw new Error('crash') } }), write })).toBe(0)
    expect(await main([], { readPayload: good, write: () => { throw new Error('stdout closed') } })).toBe(0)
    expect(written).toEqual([])
    // the mark of session s1 is used up by now: another session shows that the hook still works, with an argument it ignores
    const again = () => Promise.resolve(post(t, t.file, { session_id: 'again' }))
    expect(await main(['--unknown', 'argument'], { readPayload: again, write })).toBe(0)
    expect(written).toHaveLength(1)
  })

  it('runs nothing when it is imported', () => {
    const t = epicRepo()
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(t.script).href)})`], {
      cwd: t.repo,
      env: ENV,
      encoding: 'utf8',
      input: '',
      timeout: 4000,
    })
    expect({ status: r.status, stdout: r.stdout, stderr: r.stderr }).toEqual({ status: 0, stdout: '', stderr: '' })
  })
})

/** A story in the template's shape, with the given title and Goal. */
const storyWith = (title, goal, done = '- [ ] DW-1 It shows.') =>
  [`# ${title}`, '', '**Status**: Pending', '', '## Goal', '', goal, '', '## Done When', '', done, ''].join('\n')

describe('brief-warning: a bug-fix story gets no warning (DW-2)', () => {
  it.each([
    ['fix in the title', 'Story 42.2: Fix the date picker', 'Show the new screen.'],
    ['fixes in the title', 'Story 42.2: Fixes for the date picker', 'Show the new screen.'],
    ['bug in the title', 'Story 42.2: Bug in the date picker', 'Show the new screen.'],
    ['regression in the title', 'Story 42.2: Sorting regression', 'Show the new screen.'],
    ['fix in the Goal', 'Story 42.2: The date picker', 'Fix the date that shows one day early.'],
    ['bug in the Goal', 'Story 42.2: The date picker', 'A bug drops the last row of the list.'],
    ['regression in the Goal', 'Story 42.2: The date picker', 'Undo a regression of release 4.'],
    ['a hyphenated bug-fix in the Goal', 'Story 42.2: The date picker', 'This is a bug-fix.'],
    ['capitals', 'Story 42.2: The date picker', 'REGRESSION: the list is empty.'],
  ])('says nothing for %s', async (_what, title, goal) => {
    const t = epicRepo({ story: storyWith(title, goal) })
    expectSilent(await hook(t, post(t, t.file)))
  })

  it('warns when the words are in another section, or come inside other words', async () => {
    const t = epicRepo({
      story: storyWith('Story 42.2: The date picker', 'Show a prefix and a debug line in the new screen.', '- [ ] DW-1 It fixes the bug and the regression.'),
    })
    expectWarned(await hook(t, post(t, t.file)), '42-demo')
  })

  // review B L5, ruling R18: the warning carries its own copy of the gate's whole-word bug-lane test (isBugLane,
  // approvals-records.mjs; brief-warning.mjs may not import it), and these tests pin the two equal
  const GATE_COPY = { read: (path) => (path.endsWith('/BATCHES.md') ? '## Batch 1\n' : null) }
  const gateSaysFix = (story) => isBugLane(GATE_COPY, '42-demo', [{ text: story }])
  it.each([
    ['a title with Fixture', 'Story 42.2: Fixture loader', 'Load the data.', false],
    ['a title with bugle', 'Story 42.2: Bugle call', 'Play it.', false],
    ['a title with Hotfix', 'Story 42.2: Hotfix the export', 'Ship it.', true],
    ['a title with prefix', 'Story 42.2: Prefix the names', 'Add it.', false],
    ['a title with debug', 'Story 42.2: Debug panel', 'Show it.', false],
    ['a Goal with fixture', 'Story 42.2: The loader', 'Use a fixture for the data.', false],
    ['a Goal with Hotfix', 'Story 42.2: The export', 'A hotfix of the export.', true],
    ['a Goal with bug-fix', 'Story 42.2: The export', 'This is a bug-fix.', true],
    ['a title after an accented letter', 'Story 42.2: Éfix the list', 'Show it.', false],
    ['a title with fix after a digit', 'Story 42.2: Step 2fix', 'Show it.', false],
    ['a title with Fixes', 'Story 42.2: Fixes for the picker', 'Show it.', true],
    ['a title with regressions', 'Story 42.2: Sorting regressions', 'Show it.', true],
    ['108.9 DW-7: a title with Bugfix:', 'Story 42.2: Bugfix: the loader', 'Show it.', true],
    ['108.9 DW-7: a title with Fixing', 'Story 42.2: Fixing the loader', 'Show it.', true],
    ['108.9 DW-7: a title with Fixtures', 'Story 42.2: Fixtures for the loader', 'Show it.', false],
    ['a title with Fixed', 'Story 42.2: Fixed the picker', 'Show it.', true],
    ['a title with Bug:', 'Story 42.2: Bug: the picker', 'Show it.', true],
    ['no such word', 'Story 42.2: A new screen', 'Show the new screen.', false],
  ])('%s: the warning is silent exactly when the gate counts a fix', async (_what, title, goal, fix) => {
    const story = storyWith(title, goal)
    expect(gateSaysFix(story)).toBe(fix)
    const t = epicRepo({ story })
    const r = await hook(t, post(t, t.file))
    if (fix) expectSilent(r)
    else expectWarned(r, '42-demo')
  })

  it('isFixText and the gate give the same answer on every title of one list (ruling R18)', () => {
    const titles = [
      'fix login', 'Fix login', 'FIX LOGIN', 'fixes', 'Fixes for the picker', 'fixed', 'FIXED the export', 'bug', 'Bug: the list',
      'bugs', 'Two bugs', 'regression', 'A regression of 4.0', 'bug-fix', 'fix-up', 'fix_it', '(fix)', 'fix.', 'fixture',
      'Fixture loader', 'FIXTURES', 'bugle', 'Bugle call', 'bugfix', 'regressions', 'prefix', 'Hotfix', 'debug', 'fixing',
      'unfixed', 'Éfix', 'Step 2fix', 'fix2', 'fixé', 'a new screen', '',
    ]
    for (const title of titles) {
      const gate = isBugLane(GATE_COPY, '42-demo', [{ text: `# ${title}\n\n## Goal\n\nShow it.\n` }])
      expect(isFixText(title), JSON.stringify(title)).toBe(gate)
    }
    expect(titles.filter(isFixText)).toEqual(['fix login', 'Fix login', 'FIX LOGIN', 'fixes', 'Fixes for the picker', 'fixed', 'FIXED the export', 'bug', 'Bug: the list', 'bugs', 'Two bugs', 'regression', 'A regression of 4.0', 'bug-fix', 'fix-up', 'fix_it', '(fix)', 'fix.', 'bugfix', 'regressions', 'Hotfix', 'fixing'])
  })

  it('108.9 DW-7 (review C L12): the gate and the warning hold one whole-word list', () => {
    const words = ['fix', 'fixes', 'fixed', 'fixing', 'hotfix', 'bug', 'bugs', 'bugfix', 'regression', 'regressions']
    expect(BUG_WORDS).toEqual(words)
    expect(GATE_WORDS).toEqual(BUG_WORDS)
    for (const title of ['Fixtures', 'Bugle', 'Bugfix: the loader', 'Fixing the loader', 'Two regressions in the loader']) {
      const gate = isBugLane(GATE_COPY, '42-demo', [{ text: `# ${title}\n\n## Goal\n\nShow it.\n` }])
      expect(gate, title).toBe(!/^(?:Fixtures|Bugle)$/.test(title))
      expect(isFixText(title), title).toBe(gate)
    }
  })

  it('does not use up the warning: the next story of the folder gets it, once', async () => {
    const t = epicRepo({ story: storyWith('Story 42.2: Fix the picker', 'Fix it.') })
    const other = join(t.dir, 'stories', 'STORY-42.3-next.md')
    put(other, STORY)
    expectSilent(await hook(t, post(t, t.file)))
    expectWarned(await hook(t, post(t, other)), '42-demo')
    expectSilent(await hook(t, post(t, other)))
  })
})

describe('brief-warning: once per session and folder (DW-2)', () => {
  const MARKS = (t) => join(t.repo, '.git', 'saen-brief-warning')

  it('warns once; a second write in the same session and folder says nothing', async () => {
    const t = epicRepo()
    const other = join(t.dir, 'stories', 'STORY-42.2-second.md')
    put(other, STORY)
    expectWarned(await hook(t, post(t, t.file)), '42-demo')
    expectSilent(await hook(t, post(t, t.file)))
    expectSilent(await hook(t, post(t, other, { tool_name: 'Edit' })))
  })

  it('keeps the mark under the git common folder, one file for the session, 0600 in a 0700 folder', async () => {
    const t = epicRepo()
    await hook(t, post(t, t.file, { session_id: 'sess-1' }))
    expect(readdirSync(MARKS(t))).toEqual(['sess-1'])
    expect(statSync(join(MARKS(t), 'sess-1')).mode & 0o777).toBe(0o600)
    expect(statSync(MARKS(t)).mode & 0o777).toBe(0o700)
    expect(readFileSync(join(MARKS(t), 'sess-1'), 'utf8')).toMatch(/^42-demo\t[0-9a-f]{16}\n$/)
  })

  it('warns again for another session, and for another folder of the same session', async () => {
    const t = epicRepo()
    const second = join(t.repo, 'docs', 'epics', '43-next', 'stories', 'STORY-43.1-first.md')
    put(second, STORY)
    expectWarned(await hook(t, post(t, t.file, { session_id: 'one' })), '42-demo')
    expectWarned(await hook(t, post(t, t.file, { session_id: 'two' })), '42-demo')
    expectWarned(await hook(t, post(t, second, { session_id: 'one' })), '43-next')
    expectSilent(await hook(t, post(t, second, { session_id: 'one' })))
  })

  it('shares the mark between the worktrees of a repo: it is in the common folder', async () => {
    const t = epicRepo()
    git(t.repo, 'add', '-A')
    git(t.repo, 'commit', '-q', '-m', 'init')
    const tree = join(realpathSync(scratch('brief-warning-tree-')), 'wt')
    git(t.repo, 'worktree', 'add', '-q', tree, '-b', 'story/x')
    const inTree = join(tree, 'docs', 'epics', '42-demo', 'stories', 'STORY-42.1-first.md')
    expectWarned(await hook(t, post(t, inTree, { cwd: tree }), { cwd: tree }), '42-demo')
    expect(readdirSync(MARKS(t))).toEqual(['s1'])
    expectSilent(await hook(t, post(t, t.file)))
  })

  it('warns once when several writes of one session arrive at the same moment', async () => {
    const t = epicRepo()
    const files = [1, 2, 3, 4, 5, 6].map((n) => {
      const file = join(t.dir, 'stories', `STORY-42.${n + 1}-parallel.md`)
      put(file, STORY)
      return file
    })
    const results = await Promise.all(files.map((file) => hook(t, post(t, file))))
    expect(results.map((r) => r.status)).toEqual([0, 0, 0, 0, 0, 0])
    expect(results.filter((r) => r.stdout !== '')).toHaveLength(1)
    expect(results.map((r) => r.stderr)).toEqual(['', '', '', '', '', ''])
  })

  it('writes no mark when it says nothing: a folder with a BRIEF.md, a bad session id', async () => {
    const withBrief = epicRepo({ brief: true })
    expectSilent(await hook(withBrief, post(withBrief, withBrief.file)))
    expect(existsSync(MARKS(withBrief))).toBe(false)
    const t = epicRepo()
    for (const id of ['../escape', 'a/b', '..', '', 5]) expectSilent(await hook(t, post(t, t.file, { session_id: id })))
    expect(existsSync(MARKS(t))).toBe(false)
    expect(readdirSync(join(t.repo, '.git')).filter((name) => /escape|brief/.test(name))).toEqual([])
  })

  it('says nothing when the mark cannot be kept, so it never repeats itself', async () => {
    const t = epicRepo()
    writeFileSync(MARKS(t), 'a file where the folder should be')
    expectSilent(await hook(t, post(t, t.file)))
    expectSilent(await hook(t, post(t, t.file)))
  })

  it('does not follow a link planted as the mark', async () => {
    const t = epicRepo()
    const victim = join(t.repo, 'victim.txt')
    writeFileSync(victim, 'untouched\n')
    mkdirSync(MARKS(t), { mode: 0o700 })
    symlinkSync(victim, join(MARKS(t), 's1'))
    expectSilent(await hook(t, post(t, t.file)))
    expect(readFileSync(victim, 'utf8')).toBe('untouched\n')
  })

  it('does not write through a link planted as the mark folder', async () => {
    const t = epicRepo()
    const elsewhere = realpathSync(scratch('brief-warning-elsewhere-'))
    symlinkSync(elsewhere, MARKS(t))
    expectSilent(await hook(t, post(t, t.file)))
    expect(readdirSync(elsewhere)).toEqual([])
  })

  it('removes marks older than a week when a session keeps its first one', async () => {
    const t = epicRepo()
    mkdirSync(MARKS(t), { mode: 0o700 })
    const old = join(MARKS(t), 'old-session')
    const recent = join(MARKS(t), 'recent-session')
    writeFileSync(old, '42-demo\tabc\n')
    writeFileSync(recent, '42-demo\tabc\n')
    const eightDays = new Date(Date.now() - 8 * 24 * 3600 * 1000)
    utimesSync(old, eightDays, eightDays)
    expectWarned(await hook(t, post(t, t.file, { session_id: 'new-session' })), '42-demo')
    expect(readdirSync(MARKS(t)).sort()).toEqual(['new-session', 'recent-session'])
  })
})

describe('brief-warning: the file (DW-4)', () => {
  it('is at most 500 lines and 40,960 bytes, with lines of at most 120 characters', () => {
    const text = readFileSync(SOURCE, 'utf8')
    expect(text.split('\n').length).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40960)
    for (const line of text.split('\n')) expect(line.length).toBeLessThanOrEqual(120)
  })

  it('names no product and imports nothing from the approval record', () => {
    const text = readFileSync(SOURCE, 'utf8')
    expect(text).not.toMatch(PRODUCTS)
    expect(text.split('\n').filter((line) => line.includes('approvals')).length).toBe(0)
    for (const line of text.split('\n').filter((l) => /^import/.test(l))) expect(line).toMatch(/ from 'node:[a-z_/]+'$/)
  })

  it('cites the hooks reference page and date for the output field it uses', () => {
    const text = readFileSync(SOURCE, 'utf8')
    const header = text.slice(0, text.indexOf('*/'))
    expect(header).toContain('https://code.claude.com/docs/en/hooks')
    expect(header).toMatch(/read on 2026-12-08/)
    for (const word of ['PostToolUse', 'hookSpecificOutput', 'hookEventName', 'additionalContext', 'tool_input', 'file_path', 'session_id']) {
      expect(header, word).toContain(word)
    }
  })
})
