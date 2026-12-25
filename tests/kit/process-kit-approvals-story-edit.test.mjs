/**
 * process-kit-approvals-story-edit.test.mjs: story 119.9 (kit 1.9.8), the commit guard refuses a commit that changes
 * an approved story's spec, or BATCHES.md's plan tables, after the Ready answer (approvals-story-edit.mjs storyEdit).
 *
 * DW-4: storyEdit reads the commit's texts before the command runs (the index; with `-a`, a pathspec or a staging step,
 * the work tree too) and refuses with one line naming the story, the section and the `git diff` that shows it; a new
 * Ready answer recorded in the README lifts it. DW-5: approvals-guard.mjs gate point (b) calls it for a docs-only commit
 * on a story branch (the real command guard, hook JSON on stdin). B-5: `git commit -a`, `git commit <path>` and
 * `git commit --amend`. B-6 (the guard's part): a merge is not seen here. H11: rules198 false, the commit passes.
 *
 * Each case makes a real git repo in a temporary folder: a kit lock at 1.9.8 on `main`, epic `docs/epics/12-demo/`
 * approved at 10:03 on 2026-12-08 (the README's records are committed at 10:04), and a session log in a temporary home.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const KIT = join(__dirname, '..', '..', 'kit')
const S1 = 'eeeeeeee-0000-4000-8000-000000000001'
const FOLDER = '12-demo'
const EPIC = `docs/epics/${FOLDER}`
const PLAN = 'approve the demo plan'
const READY = 'ready to implement it now'

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-story-edit-')))
  scratch.push(d)
  return d
}
process.env.SAEN_STATE_DIR = temp() // never the real state folder
const ENV = { PATH: process.env.PATH ?? '', HOME: temp(), LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' }
function git(dir, args, env = {}) {
  const who = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false']
  const r = spawnSync('git', [...who, '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8', env: { ...ENV, ...env } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
function put(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text))
  }
}
function commitAt(root, files, date) {
  put(root, files)
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'change'], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date })
}
const at = (m) => `2026-12-08T10:${String(m).padStart(2, '0')}:00.000Z`
const typed = (text, m) => ({ type: 'user', origin: { kind: 'human' }, timestamp: at(m), message: { role: 'user', content: text } })

const DONE = ['- [ ] **DW-1** one thing works (test: `tests/a.test.mjs`)', '- [ ] **DW-2** two things work (test: `tests/b.test.mjs`)']
const FILES = ['- Create: `src/a.mjs`', '- Modify: `src/b.mjs`']
const story = ({ id = '12.1', done = DONE, files = FILES } = {}) => [
  `# Story ${id}: a`, '', '**Model**: sonnet', '**Risk**: none', '', '## Goal', '', 'Build it.', '', '## Screens and flow', '', 'No UI', '',
  '## Done When', '', ...done, '', '## Break-it list', '', '- [ ] **B-1** a bad input: refused.', '', '## Files', '', ...files, '',
].join('\n')
const batches = (limit = '10 min') => `# Epic 12: batches\n\n## Contracts fixed by this plan\n\n| A | B |\n|---|---|\n| x | y |\n\n## Limits shared across stories\n\n| Limit | Value |\n|---|---|\n| A limit | ${limit} |\n`
const readme = (ready = READY) => [
  '# Epic 12', '', '## Approvals', '',
  `- **Plan approved**: 2026-12-08, the owner: "${PLAN}" (session ${S1})`, '- **UI approved**: not needed: no screens',
  `- **Ready to implement**: 2026-12-08, the owner: "${ready}" (session ${S1})`, '',
].join('\n')
const STORY = `${EPIC}/stories/STORY-12.1-a.md`
const GUARD = ['command-guard.mjs', 'approvals-guard.mjs', 'approvals-git.mjs', 'logs-guard.mjs', 'guard-timing.mjs', 'override-first.mjs', 'guard-records.mjs', 'approvals-story-edit.mjs']
const ADDED = `- [ ] **DW-3** three (test: \`tests/c.test.mjs\`)`

/** The core and guard layers in one .saen/ folder, as a repo holds them (the guard loads the core files beside it). */
function kitCopy(dir) {
  mkdirSync(dir, { recursive: true })
  for (const name of readdirSync(join(KIT, 'core', '.saen')).filter((n) => n.endsWith('.mjs'))) copyFileSync(join(KIT, 'core', '.saen', name), join(dir, name))
  for (const name of GUARD) copyFileSync(join(KIT, 'guard', '.saen', name), join(dir, name))
}
const KIT_COPY = join(temp(), '.saen')
kitCopy(KIT_COPY)
const { storyEdit } = await import(pathToFileURL(join(KIT_COPY, 'approvals-story-edit.mjs')).href)

/** Epic 12 approved under a kit lock of `kit`; `withKit` copies the core and guard layers into .saen/ (the command guard). */
function lab({ kit = '1.9.8', withKit = false } = {}) {
  const base = temp()
  const [root, home] = [join(base, 'repo'), join(base, 'home')]
  mkdirSync(join(root, '.saen'), { recursive: true })
  if (withKit) kitCopy(join(root, '.saen'))
  git(root, ['init', '-q', '-b', 'main'])
  put(root, { '.gitignore': '.saen/*.mjs\n' })
  commitAt(root, {
    '.saen/process.json': { approvals: { since: '2026-12-01' } },
    '.saen/process-kit.lock.json': { schemaVersion: 1, kitVersion: kit, layers: ['core'], files: {} },
  }, '2026-12-04T12:00:00Z')
  commitAt(root, { [`${EPIC}/README.md`]: '# Epic 12\n\n## Approvals\n\n', [`${EPIC}/BATCHES.md`]: batches(), [STORY]: story(), [`${EPIC}/stories/STORY-12.2-b.md`]: story({ id: '12.2' }) }, '2026-12-05T12:00:00Z')
  commitAt(root, { [`${EPIC}/README.md`]: readme() }, at(4))
  const transcript = join(home, '.claude', 'projects', root.replace(/[^A-Za-z0-9]/g, '-'), `${S1}.jsonl`)
  const log = (lines) => {
    mkdirSync(dirname(transcript), { recursive: true })
    writeFileSync(transcript, lines.map((l) => `${JSON.stringify(l)}\n`).join(''))
  }
  log([typed(PLAN, 1), typed(READY, 3)])
  git(root, ['switch', '-q', '-c', 'story/12.1-a'])
  const point = (more = {}) => ({ verb: 'commit', all: false, include: false, amend: false, unknown: false, pathspecs: [], ...more })
  const check = (more = {}, stages = 0) => storyEdit({ cwd: root, staged: { on: true, point: point(more), here: root, stages, transcript } })
  return { root, home, transcript, log, check, stage: (files) => (put(root, files), git(root, ['add', '-A'])) }
}
const line = (refusals) => (refusals.length === 1 && refusals[0].lines.length === 1 ? refusals[0].lines[0] : refusals)

describe('DW-4: a commit that changes the approved spec is refused', () => {
  it('a Done When line added, staged: refused in one line naming the story, the section and the command', () => {
    const l = lab()
    l.stage({ [STORY]: story({ done: [...DONE, ADDED] }) })
    const refused = l.check()
    expect(refused).toHaveLength(1)
    expect(refused[0].pattern).toBe(`approvals ${FOLDER}`)
    expect(line(refused)).toMatch(new RegExp(`^command-guard: story 12\\.1: a line of "## Done When" was added after Ready: .*\\(epic ${FOLDER}\\).*git diff --cached [0-9a-f]{12} -- ${STORY.replace(/[.]/g, '\\.')}$`))
  })
  it('a tick with its evidence line passes; the Files reordered passes', () => {
    const l = lab()
    l.stage({ [STORY]: story({ done: [DONE[0].replace('- [ ]', '- [x]'), '      - → tests/a.test.mjs passes', DONE[1]], files: [FILES[1], FILES[0]] }) })
    expect(l.check()).toEqual([])
  })
  it('a limits value changed in BATCHES.md is refused', () => {
    const l = lab()
    l.stage({ [`${EPIC}/BATCHES.md`]: batches('20 min') })
    expect(line(l.check())).toContain(`BATCHES.md: a line of "## Limits shared across stories" was removed after Ready: "| A limit | 10 min |" (epic ${FOLDER})`)
  })
  it('a change in the work tree that the plain commit does not take is not judged', () => {
    const l = lab()
    put(l.root, { [STORY]: story({ done: [...DONE, ADDED] }) })
    expect(l.check()).toEqual([])
  })
  it('with no Ready record yet, or off a story or integration branch, nothing is refused', () => {
    const l = lab()
    l.stage({ [STORY]: story({ done: [...DONE, ADDED] }) })
    expect(storyEdit({ cwd: l.root, staged: { on: false, point: { verb: 'commit', pathspecs: [] }, here: l.root, stages: 0, transcript: l.transcript } })).toEqual([])
  })
})

describe('B-5: commit -a, commit <path> and commit --amend', () => {
  it('git commit -a of a story edit: refused (the work tree is read)', () => {
    const l = lab()
    put(l.root, { [STORY]: story({ files: [...FILES, '- Create: `src/c.mjs`'] }) })
    expect(line(l.check({ all: true }))).toMatch(/^command-guard: story 12\.1: a line of "## Files" was added after Ready: .*git diff [0-9a-f]{12} -- /)
  })
  it('git commit <path> of a story edit: refused; a pathspec elsewhere does not take it', () => {
    const l = lab()
    put(l.root, { [STORY]: story({ done: [DONE[0]] }) })
    expect(line(l.check({ pathspecs: [STORY] }))).toContain('story 12.1: a line of "## Done When" was removed after Ready')
    expect(line(l.check({ pathspecs: [`${EPIC}/stories`] }))).toContain('story 12.1: a line of "## Done When" was removed after Ready')
    expect(l.check({ pathspecs: ['src/a.mjs'] })).toEqual([])
  })
  it('git add then git commit in one text (a staging step): refused', () => {
    const l = lab()
    put(l.root, { [STORY]: story({ done: [...DONE, ADDED] }) })
    expect(line(l.check({}, 1))).toContain('was added after Ready')
  })
  it('git commit --amend of a commit that holds the story edit: refused', () => {
    const l = lab()
    commitAt(l.root, { [STORY]: story({ done: [...DONE, ADDED] }) }, at(6)) // made with the guard off
    expect(l.check()).toEqual([]) // a plain commit with nothing staged changes no story
    expect(line(l.check({ amend: true }))).toContain('story 12.1: a line of "## Done When" was added after Ready')
  })
  it('an added story file staged with no exemption: refused', () => {
    const l = lab()
    l.stage({ [`${EPIC}/stories/STORY-12.3-c.md`]: story({ id: '12.3' }) })
    expect(line(l.check())).toContain('story 12.3 was added after Ready')
  })
})

describe('the lift: a new Ready answer recorded in the README', () => {
  it('the owner answered again after the record: the change and the new record pass together', () => {
    const l = lab()
    const again = 'ready to implement with DW-3 added'
    l.log([typed(PLAN, 1), typed(READY, 3), typed(again, 8)])
    l.stage({ [STORY]: story({ done: [...DONE, ADDED] }), [`${EPIC}/README.md`]: readme(again) })
    expect(l.check()).toEqual([])
  })
  it('a new Ready line whose words the owner never typed, or typed before the record, does not lift it', () => {
    const l = lab()
    l.stage({ [STORY]: story({ done: [...DONE, ADDED] }), [`${EPIC}/README.md`]: readme('ready to implement as the agent says') })
    expect(line(l.check())).toContain('was added after Ready')
    const m = lab()
    m.stage({ [STORY]: story({ done: [...DONE, ADDED] }), [`${EPIC}/README.md`]: readme('ready to implement it') }) // a part of the 10:03 message
    expect(line(m.check())).toContain('was added after Ready')
  })
  it('no session log to read: the new record does not lift it', () => {
    const l = lab()
    l.stage({ [STORY]: story({ done: [...DONE, ADDED] }), [`${EPIC}/README.md`]: readme('ready to implement with DW-3 added') })
    expect(line(storyEdit({ cwd: l.root, staged: { on: true, point: { verb: 'commit', all: false, unknown: false, amend: false, pathspecs: [] }, here: l.root, stages: 0, transcript: null } }))).toContain('was added after Ready')
  })
})

describe('any doubt refuses', () => {
  it('without the core files beside it (the guard layer alone), a commit on a story branch is refused, never passed', async () => {
    const alone = join(temp(), '.saen')
    mkdirSync(alone)
    copyFileSync(join(KIT, 'guard', '.saen', 'approvals-story-edit.mjs'), join(alone, 'approvals-story-edit.mjs'))
    const lone = await import(pathToFileURL(join(alone, 'approvals-story-edit.mjs')).href)
    const l = lab()
    expect(line(lone.storyEdit({ cwd: l.root, staged: { on: true, point: { verb: 'commit', pathspecs: [] }, here: l.root, stages: 0, transcript: l.transcript } })))
      .toBe('command-guard: the approvals files of the core layer cannot be loaded, so a story edited after Ready cannot be checked')
  })
  it('a folder that is not a git repo: refused', () => {
    const dir = temp()
    expect(line(storyEdit({ cwd: dir, staged: { on: true, point: { verb: 'commit', all: false, unknown: false, amend: false, pathspecs: [] }, here: dir, stages: 0, transcript: null } })))
      .toContain('cannot be read for story edits after Ready')
  })
})

describe('H11 and B-6: rules198 false, and edits the guard does not see', () => {
  it('with a 1.9.7 kit lock (rules198 false) the same commit passes', () => {
    const l = lab({ kit: '1.9.7' })
    l.stage({ [STORY]: story({ done: [...DONE, ADDED] }) })
    expect(l.check()).toEqual([])
  })
  it('a merge brings the edit in: storyEdit is not called for a merge, and a later plain commit of other paths passes it', () => {
    const l = lab()
    git(l.root, ['switch', '-q', '-c', 'other'])
    commitAt(l.root, { [STORY]: story({ done: [...DONE, ADDED] }) }, at(6))
    git(l.root, ['switch', '-q', 'story/12.1-a'])
    git(l.root, ['merge', '-q', '--no-ff', '-m', 'merge', 'other'], { GIT_COMMITTER_DATE: at(7), GIT_AUTHOR_DATE: at(7) })
    l.stage({ 'src/a.mjs': 'code\n' })
    expect(l.check()).toEqual([]) // left to the core gate (process-kit-approvals-after-ready.test.mjs, B-6)
  })
})

describe('DW-5: the command guard calls it for a docs-only commit on a story branch', () => {
  /** Runs the repo's command guard on `command` with the hook's cwd at the repo. */
  function guard(l, command) {
    return new Promise((done, fail) => {
      const child = spawn(process.execPath, [join(l.root, '.saen', 'command-guard.mjs')], {
        cwd: l.root, env: { PATH: process.env.PATH, HOME: l.home, SAEN_STATE_DIR: join(l.home, 'state') }, stdio: ['pipe', 'pipe', 'pipe'],
      })
      let [out, err] = ['', '']
      child.stdout.on('data', (d) => (out += d))
      child.stderr.on('data', (d) => (err += d))
      child.on('error', fail)
      child.on('close', (status) => done({ status, text: out + err }))
      child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: S1, tool_name: 'Bash', tool_input: { command }, cwd: l.root, transcript_path: l.transcript }))
    })
  }
  it('git commit of a staged Done When line: refused by the guard; a tick: allowed', async () => {
    const l = lab({ withKit: true })
    l.stage({ [STORY]: story({ done: [...DONE, ADDED] }) })
    const refused = await guard(l, 'git commit -m "docs: story"')
    expect([refused.status, refused.text]).toEqual([2, expect.stringContaining('command-guard: story 12.1: a line of "## Done When" was added after Ready')])
    l.stage({ [STORY]: story({ done: [DONE[0].replace('- [ ]', '- [x]'), '      - → tests/a.test.mjs passes', DONE[1]] }) })
    const allowed = await guard(l, 'git commit -m "docs: tick"')
    expect([allowed.status, allowed.text]).toEqual([0, ''])
  }, 120_000)
})
