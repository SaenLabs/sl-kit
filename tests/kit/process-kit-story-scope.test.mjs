/**
 * process-kit-story-scope.test.mjs — story 104.11: the scope check at READY, `kit/core/.saen/story-scope.mjs`.
 *
 * Each case makes a real git repo in a temporary folder, with an empty temporary home folder: a `main` with the
 * repo's settings, then a `story` branch with the story's changes. The story file sits beside the repo. The script
 * runs with node in the repo, as a lead runs it: `node .saen/story-scope.mjs --story <file> --base main`.
 *
 * Story 106.14 adds the last describe blocks (Sync entries, split siblings, changed tests, `## Files` read from the base
 * commit, bracketed paths). Their repos hold the story file at `docs/STORY-9.1.md` on `main` (the `storyAt` option), so
 * the script reads it from the base and prints no "read from disk" line; a story beside the repo is read from disk.
 *
 * KIT_STORY_SCOPE_SCRIPT can name another copy of the script (to show these tests failing on a broken one).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_STORY_SCOPE_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'story-scope.mjs')

// ── helpers ──────────────────────────────────────────────────────────────────

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-story-scope-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}

const HOME = temp('kit-story-scope-home-')
const ENV = { PATH: process.env.PATH ?? '', HOME, XDG_CONFIG_HOME: HOME, TMPDIR: tmpdir(), LC_ALL: 'C' }

function git(dir, ...args) {
  const r = spawnSync(
    'git',
    ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: dir, encoding: 'utf8', env: { ...ENV, GIT_CONFIG_NOSYSTEM: '1' } },
  )
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

const KIT_JSON = { schemaVersion: 1, kitVersion: '1.7.0', layers: { core: { files: ['.saen/a.mjs', '.saen/b.mjs'] }, skills: { files: ['skills/x.md'] } } }

/** A story file whose `## Files` section is `files` (a list of lines), or none at all when `files` is null. */
function storyText(files) {
  const head = ['# Story 9.1: a story', '', '**Batch**: 1', '', '## Goal', '', 'Something.', '']
  const tail = ['', '## Test Evidence', '', 'Later.', '']
  return [...head, ...(files === null ? [] : ['## Files', '', ...files]), ...tail].join('\n')
}

/**
 * A repo with `base` (path -> text) committed on main, then a `story` branch with `change` applied: a text writes
 * the file, null deletes it, and { from } renames. `settings` is the repo's .saen/process.json (null: none).
 */
class Lab {
  constructor({ base = {}, settings = { schemaVersion: 1 }, files = [], storyAt = null } = {}) {
    this.dir = temp()
    this.repo = join(this.dir, 'repo')
    mkdirSync(this.repo)
    git(this.repo, 'init', '-q', '-b', 'main')
    const all = { 'README.md': 'readme\n', 'kit/kit.json': `${JSON.stringify(KIT_JSON, null, 2)}\n`, ...base }
    if (settings !== null) all['.saen/process.json'] = `${JSON.stringify(settings, null, 2)}\n`
    if (storyAt !== null) all[storyAt] = storyText(files) // the story is in the repo and in the base commit
    for (const [path, text] of Object.entries(all)) this.write(path, text)
    git(this.repo, 'add', '-A')
    git(this.repo, 'commit', '-q', '-m', 'base')
    git(this.repo, 'checkout', '-q', '-b', 'story')
    this.story = storyAt === null ? join(this.dir, 'STORY-9.1-a-story.md') : join(this.repo, storyAt)
    if (storyAt === null) writeFileSync(this.story, storyText(files))
  }

  write(path, text) {
    mkdirSync(dirname(join(this.repo, path)), { recursive: true })
    writeFileSync(join(this.repo, path), text)
  }

  /** Applies the changes and commits them on the story branch. */
  change(changes) {
    for (const [path, what] of Object.entries(changes)) {
      if (what === null) git(this.repo, 'rm', '-q', '--', path)
      else if (typeof what === 'object') {
        mkdirSync(dirname(join(this.repo, path)), { recursive: true })
        git(this.repo, 'mv', '--', what.from, path)
      } else this.write(path, what)
    }
    git(this.repo, 'add', '-A')
    git(this.repo, 'commit', '-q', '--allow-empty', '-m', 'story')
    return this
  }

  run(args = ['--story', this.story, '--base', 'main'], cwd = this.repo) {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8', env: ENV, timeout: 30_000 })
    expect(r.error, 'the script ended on its own').toBeUndefined()
    expect(r.stderr, 'the script loads').not.toMatch(/Cannot find module|ERR_MODULE_NOT_FOUND|SyntaxError: |at file:\/\//)
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, lines: r.stdout.split('\n').filter((l) => /^(listed|companion|outside): /.test(l)) }
  }
}

const kitJson = (mutate) => {
  const value = structuredClone(KIT_JSON)
  mutate(value)
  return `${JSON.stringify(value, null, 2)}\n`
}

// ── DW-1: listed, companion, outside ─────────────────────────────────────────

describe('story 104.11, DW-1: story-scope.mjs sorts the branch\'s changed paths', () => {
  it('only listed paths and companions: exit 0, and a companion line with its reason for each companion', () => {
    const lab = new Lab({
      files: ['- Create: `src/new.mjs`, `tests/new.test.mjs`', '- Modify: `src/old.mjs` (the one function)'],
      base: { 'src/old.mjs': 'old\n', 'tests/fixtures/kit/size-budget.json': '{}\n', '.saen/process-kit.lock.json': '{}\n' },
    }).change({
      'src/new.mjs': 'new\n',
      'tests/new.test.mjs': 'test\n',
      'src/old.mjs': 'changed\n',
      'tests/fixtures/story/input.json': '{}\n',
      'tests/fixtures/kit/size-budget.json': '{ "a": 1 }\n',
      'src/__snapshots__/new.test.mjs.snap': 'snap\n',
      '.saen/process-kit.lock.json': '{ "b": 1 }\n',
      'kit/kit-hashes.json': '{}\n',
      'package-lock.json': '{}\n',
      'pnpm-lock.yaml': 'x\n',
      'kit/kit.json': kitJson((k) => k.layers.core.files.push('.saen/new.mjs')),
    })
    const r = lab.run()
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.lines).toEqual([
      'listed: src/new.mjs',
      'listed: src/old.mjs',
      'listed: tests/new.test.mjs',
      'companion: .saen/process-kit.lock.json (a generated lock file)',
      'companion: kit/kit-hashes.json (a generated hash file)',
      'companion: kit/kit.json (a manifest entry for a new file)',
      'companion: package-lock.json (a generated lock file)',
      'companion: pnpm-lock.yaml (a generated lock file)',
      'companion: src/__snapshots__/new.test.mjs.snap (a test snapshot)',
      'companion: tests/fixtures/kit/size-budget.json (a test fixture)',
      'companion: tests/fixtures/story/input.json (a test fixture)',
    ])
    expect(r.stdout).toMatch(/^result: nothing outside \(3 listed, 8 companion\)$/m)
    expect(r.stderr).toBe(`story-scope: ${lab.story} is not in main; read from disk\n`) // this story sits beside the repo (106.14 DW-5)
  })

  it('an unlisted source file: exit 1, named as outside', () => {
    const lab = new Lab({ files: ['- Modify: `src/a.mjs`'], base: { 'src/a.mjs': 'a\n' } }).change({ 'src/a.mjs': 'b\n', 'src/stray.mjs': 'x\n' })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['listed: src/a.mjs', 'outside: src/stray.mjs'])
    expect(r.stdout).toMatch(/^result: 1 outside \(1 listed, 0 companion\)$/m)
  })

  it('a glob in ## Files matches every path under it, and a folder entry matches by its prefix', () => {
    const lab = new Lab({ files: ['- Modify: `process-kit/**`, `docs/guide/`, `src/*.mjs`'] }).change({
      'process-kit/a.md': 'a\n',
      'process-kit/deep/b/c.mjs': 'c\n',
      'docs/guide/one.md': '1\n',
      'src/x.mjs': 'x\n',
      'src/sub/y.mjs': 'y\n',
      'process-kitx/z.md': 'z\n',
    })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual([
      'listed: docs/guide/one.md',
      'listed: process-kit/a.md',
      'listed: process-kit/deep/b/c.mjs',
      'listed: src/x.mjs',
      'outside: process-kitx/z.md',
      'outside: src/sub/y.mjs',
    ])
  })

  it('## Files is read as collision-check.mjs reads it: braces, continuation lines, notes in parentheses, Read only and Not items', () => {
    const lab = new Lab({
      files: [
        '- Create: `lib/{one,two}.mjs`, `tests/lib.test.mjs:12-40`',
        '  and on the next line `lib/three.mjs`',
        '- Modify: `lib/four.mjs` (not `lib/in-a-note.mjs`)',
        '- Read only: `lib/read.mjs`',
        '- Not touched: `lib/not.mjs`',
        '',
        'A paragraph under the list with `lib/paragraph.mjs` is not read.',
      ],
    }).change(Object.fromEntries(['one', 'two', 'three', 'four', 'in-a-note', 'read', 'not', 'paragraph'].map((n) => [`lib/${n}.mjs`, `${n}\n`]).concat([['tests/lib.test.mjs', 't\n']])))
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual([
      'listed: lib/four.mjs',
      'listed: lib/one.mjs',
      'listed: lib/three.mjs',
      'listed: lib/two.mjs',
      'listed: tests/lib.test.mjs',
      'outside: lib/in-a-note.mjs',
      'outside: lib/not.mjs',
      'outside: lib/paragraph.mjs',
      'outside: lib/read.mjs',
    ])
  })

  it('story 115.7: .saen/process.json is listed when ## Files names it, and outside when it does not', () => {
    const settings = `${JSON.stringify({ schemaVersion: 1, commands: { unitAll: 'npx vitest run' } }, null, 2)}\n`
    const listed = new Lab({ files: ['- Modify: `.saen/process.json` (commands.unitAll)', '- Modify: `src/a.mjs`'], base: { 'src/a.mjs': 'a\n' } })
      .change({ '.saen/process.json': settings, 'src/a.mjs': 'b\n' }).run()
    expect([listed.status, listed.lines], listed.stderr).toEqual([0, ['listed: .saen/process.json', 'listed: src/a.mjs']])
    const not = new Lab({ files: ['- Modify: `src/a.mjs`'], base: { 'src/a.mjs': 'a\n' } }).change({ '.saen/process.json': settings, 'src/a.mjs': 'b\n' }).run()
    expect([not.status, not.lines]).toEqual([1, ['listed: src/a.mjs', 'outside: .saen/process.json']])
  })

  it('a story file without ## Files: exit 2, and nothing is sorted', () => {
    const lab = new Lab({ files: null }).change({ 'src/a.mjs': 'a\n' })
    const r = lab.run()
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('story-scope: the story file has no ## Files section')
    expect(r.lines).toEqual([])
  })

  it('a listed path that is also a companion is listed, not a companion', () => {
    const lab = new Lab({ files: ['- Modify: `tests/fixtures/kit/opt-in/settings-contract.md`'] }).change({ 'tests/fixtures/kit/opt-in/settings-contract.md': 'x\n' })
    expect(lab.run().lines).toEqual(['listed: tests/fixtures/kit/opt-in/settings-contract.md'])
  })

  it('a deleted listed file is listed; a deleted unlisted file is outside', () => {
    const lab = new Lab({ files: ['- Modify: `src/gone.mjs`'], base: { 'src/gone.mjs': 'g\n', 'src/other.mjs': 'o\n' } }).change({ 'src/gone.mjs': null, 'src/other.mjs': null })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['listed: src/gone.mjs', 'outside: src/other.mjs'])
  })

  it('a branch with no change: exit 0, nothing listed', () => {
    const lab = new Lab({ files: ['- Modify: `src/a.mjs`'] }).change({})
    const r = lab.run()
    expect(r.status).toBe(0)
    expect(r.lines).toEqual([])
    expect(r.stdout).toMatch(/^result: nothing outside \(0 listed, 0 companion\)$/m)
  })

  it('the changes are counted from the merge base: a later commit on the base branch is not the story\'s', () => {
    const lab = new Lab({ files: ['- Modify: `src/a.mjs`'] }).change({ 'src/a.mjs': 'a\n' })
    git(lab.repo, 'checkout', '-q', 'main')
    lab.write('src/on-main.mjs', 'm\n')
    git(lab.repo, 'add', '-A')
    git(lab.repo, 'commit', '-q', '-m', 'main moves on')
    git(lab.repo, 'checkout', '-q', 'story')
    const r = lab.run()
    expect(r.status).toBe(0)
    expect(r.lines).toEqual(['listed: src/a.mjs'])
  })
})

// ── DW-2: the companion patterns ─────────────────────────────────────────────

describe('story 104.11, DW-2: the companion patterns are BATCHES.md\'s list, plus story.companions', () => {
  it('the header states exactly the contracted patterns', () => {
    const header = readFileSync(SCRIPT, 'utf8').split('\nimport ')[0]
    for (const pattern of ['tests/fixtures/**', '**/__snapshots__/**', '**/size-budget.json', '**/*.lock.json', '**/kit-hashes.json', 'package-lock.json', 'pnpm-lock.yaml', 'kit/kit.json', 'story.companions']) {
      expect(header, pattern).toContain(`\`${pattern}\``)
    }
  })

  it('each pattern is anchored: a path that only looks like a companion is outside (break-it)', () => {
    const lab = new Lab({ files: ['- Modify: `README.md`'] }).change({
      'src/fixtures.ts': 'source\n',
      'src/tests/fixtures/a.json': '{}\n',
      'size-budget.json.bak': 'x\n',
      'src/__snapshots__.ts': 'x\n',
      'app/package-lock.json': '{}\n',
      'sub/pnpm-lock.yaml': 'x\n',
      'a.lock.json.txt': 'x\n',
      'kit-hashes.json.md': 'x\n',
      'sub/kit/kit.json': '{}\n',
      'docs/size-budget.json': '{}\n',
    })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual([
      'companion: docs/size-budget.json (a size-budget row)',
      'outside: a.lock.json.txt',
      'outside: app/package-lock.json',
      'outside: kit-hashes.json.md',
      'outside: size-budget.json.bak',
      'outside: src/__snapshots__.ts',
      'outside: src/fixtures.ts',
      'outside: src/tests/fixtures/a.json',
      'outside: sub/kit/kit.json',
      'outside: sub/pnpm-lock.yaml',
    ])
  })

  it.each([
    ['an entry removed', (k) => k.layers.core.files.pop()],
    ['an entry changed', (k) => (k.layers.core.files[0] = '.saen/renamed.mjs')],
    ['the version changed beside an added entry', (k) => { k.kitVersion = '1.8.0'; k.layers.core.files.push('.saen/new.mjs') }],
    ['a new layer', (k) => (k.layers.guard = { files: ['.saen/g.mjs'] })],
    ['an entry added twice over (already there)', (k) => k.layers.core.files.push('.saen/a.mjs')],
  ])('kit/kit.json with %s: outside', (_, mutate) => {
    const lab = new Lab({ files: ['- Modify: `README.md`'] }).change({ 'kit/kit.json': kitJson(mutate) })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['outside: kit/kit.json'])
  })

  it('kit/kit.json with entries added in two layers and nothing else: a companion', () => {
    const lab = new Lab({ files: ['- Modify: `README.md`'] }).change({
      'kit/kit.json': kitJson((k) => { k.layers.core.files.splice(1, 0, '.saen/mid.mjs'); k.layers.skills.files.push('skills/y.md') }),
    })
    expect(lab.run()).toMatchObject({ status: 0, lines: ['companion: kit/kit.json (a manifest entry for a new file)'] })
  })

  it('kit/kit.json only reformatted, or not JSON at the head: outside', () => {
    const same = new Lab({ files: ['- Modify: `README.md`'] }).change({ 'kit/kit.json': JSON.stringify(KIT_JSON) })
    expect(same.run().lines).toEqual(['outside: kit/kit.json'])
    const broken = new Lab({ files: ['- Modify: `README.md`'] }).change({ 'kit/kit.json': '{ not json' })
    expect(broken.run().lines).toEqual(['outside: kit/kit.json'])
  })

  it('story.companions in the base\'s .saen/process.json adds patterns, each with its reason', () => {
    const lab = new Lab({ files: ['- Modify: `README.md`'], settings: { schemaVersion: 1, story: { companions: ['generated/**', '**/*.golden'] } } }).change({
      'generated/api/types.d.ts': 'x\n',
      'src/a.golden': 'g\n',
      'src/a.mjs': 'a\n',
    })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual([
      'companion: generated/api/types.d.ts (story.companions: generated/**)',
      'companion: src/a.golden (story.companions: **/*.golden)',
      'outside: src/a.mjs',
    ])
  })

  it('story.companions that the branch itself adds does not count: the base\'s settings are read', () => {
    const lab = new Lab({ files: ['- Modify: `README.md`'] }).change({
      '.saen/process.json': `${JSON.stringify({ schemaVersion: 1, story: { companions: ['**'] } })}\n`,
      'src/a.mjs': 'a\n',
    })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['outside: .saen/process.json', 'outside: src/a.mjs'])
  })

  it('settings in error at the base: one line says so, and only the kit\'s own patterns count', () => {
    const lab = new Lab({ files: ['- Modify: `README.md`'], settings: { schemaVersion: 1, story: { companions: [] } } }).change({ 'generated/a.ts': 'x\n', 'package-lock.json': '{}\n' })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/^story-scope: the settings at the base are in error, so story\.companions is not read: .*story\.companions/m)
    expect(r.lines).toEqual(['companion: package-lock.json (a generated lock file)', 'outside: generated/a.ts'])
  })
})

// ── break-it ─────────────────────────────────────────────────────────────────

describe('story 104.11, break-it list', () => {
  it('F9b: a rename is placed by both paths: the old one is a deletion that must be listed too', () => {
    const lab = new Lab({ files: ['- Create: `src/new-name.mjs`'], base: { 'src/old-name.mjs': 'the same text, long enough to be a rename\n' } }).change({
      'src/new-name.mjs': { from: 'src/old-name.mjs' },
    })
    const r = lab.run()
    expect(r.status, r.stdout).toBe(1)
    expect(r.lines).toEqual(['listed: src/new-name.mjs', 'outside: src/old-name.mjs'])
    const both = new Lab({ files: ['- Modify: `src/`'], base: { 'src/old-name.mjs': 'the same text, long enough to be a rename\n' } }).change({
      'src/new-name.mjs': { from: 'src/old-name.mjs' },
    })
    expect(both.run().lines).toEqual(['listed: src/new-name.mjs', 'listed: src/old-name.mjs'])
  })

  it('a rename to an unlisted path is outside by that new path', () => {
    const lab = new Lab({ files: ['- Modify: `src/old-name.mjs`'], base: { 'src/old-name.mjs': 'the same text, long enough to be a rename\n' } }).change({
      'lib/moved.mjs': { from: 'src/old-name.mjs' },
    })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['listed: src/old-name.mjs', 'outside: lib/moved.mjs'])
  })

  it('F9b: a file moved into a companion folder does not hide its deletion outside the list', () => {
    const lab = new Lab({ files: ['- Modify: `README.md`'], base: { 'src/important.ts': 'export const important = "a file that matters, long enough"\n' } }).change({
      'tests/fixtures/important.ts': { from: 'src/important.ts' },
    })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['companion: tests/fixtures/important.ts (a test fixture)', 'outside: src/important.ts'])
  })

  it('a path with spaces is placed whole, by a folder entry or as outside', () => {
    const lab = new Lab({ files: ['- Modify: `docs/notes/`'], base: { 'docs/notes/old name.md': 'a note with spaces in its name, kept long\n' } }).change({
      'docs/notes/new name.md': { from: 'docs/notes/old name.md' },
      'other dir/a b.md': 'x\n',
    })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['listed: docs/notes/new name.md', 'listed: docs/notes/old name.md', 'outside: other dir/a b.md'])
  })

  it('a path with a control character is printed escaped', () => {
    const lab = new Lab({ files: ['- Modify: `README.md`'] }).change({ 'src/a\u001bb.mjs': 'x\n' })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('outside: src/a\\x1bb.mjs\n')
    expect(r.stdout).not.toContain('\u001b')
  })
})

// ── the command line ─────────────────────────────────────────────────────────

describe('story 104.11: the arguments', () => {
  it.each([
    ['no arguments', []],
    ['no --base', ['--story', 'x.md']],
    ['no --story', ['--base', 'main']],
    ['--story twice', ['--story', 'a.md', '--story', 'b.md', '--base', 'main']],
    ['an unknown option', ['--story', 'a.md', '--base', 'main', '--all']],
    ['a base that is an option', ['--story', 'a.md', '--base', '-x']],
    ['a base with shell text', ['--story', 'a.md', '--base', '$(id)']],
  ])('%s: exit 2 with the usage', (_, args) => {
    const lab = new Lab({ files: ['- Modify: `README.md`'] })
    const r = lab.run(args)
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('usage: node .saen/story-scope.mjs --story <story file> --base <ref>')
  })

  it('a base that is no commit, or a story file that is not there: exit 2, naming it', () => {
    const lab = new Lab({ files: ['- Modify: `README.md`'] })
    const nobase = lab.run(['--story', lab.story, '--base', 'no-such-branch'])
    expect(nobase.status).toBe(2)
    expect(nobase.stderr).toContain('no-such-branch is not a commit in this repo')
    const nostory = lab.run(['--story', join(lab.dir, 'missing.md'), '--base', 'main'])
    expect(nostory.status).toBe(2)
    expect(nostory.stderr).toContain('the story file cannot be read')
  })

  it('outside a git repo: exit 2', () => {
    const lab = new Lab({ files: ['- Modify: `README.md`'] })
    const r = lab.run(['--story', lab.story, '--base', 'main'], lab.dir)
    expect(r.status).toBe(2)
  })
})

// ── story 106.14: Sync entries, narrow companions, ## Files read from the base, bracketed paths ──────────────────

const STORY_AT = 'docs/STORY-9.1.md'
const LOCK = '.saen/process-kit.lock.json'
const sha = (text) => `sha256-${createHash('sha256').update(text).digest('hex')}`
/** A lock file's text: `files` is path -> the text whose hash it holds. */
const lockText = (version, files) =>
  `${JSON.stringify({ schemaVersion: 1, kitVersion: version, layers: ['core'], files: Object.fromEntries(Object.entries(files).map(([path, text]) => [path, sha(text)])) }, null, 2)}\n`
/** A Lab whose story file is committed on main at STORY_AT, so the branch's `## Files` is read from the base. */
const lab14 = (files, base = {}) => new Lab({ files, base, storyAt: STORY_AT })

describe('story 106.14, DW-1: a Sync item lists the kit paths the branch\'s sync changed, proved by the lock', () => {
  const KIT = { '.saen/a.mjs': 'a v1\n', '.saen/b.mjs': 'b v1\n', '.saen/gone.mjs': 'gone\n' }
  const SYNC = ['- Sync: the kit paths this branch\'s sync changed', '- Modify: `README.md`']
  const syncLab = () => lab14(SYNC, { ...KIT, [LOCK]: lockText('1.7.0', KIT) })

  it('a sync: a changed, an added and a removed kit path are listed, the lock is a companion, one stderr line', () => {
    const lab = syncLab().change({
      '.saen/a.mjs': 'a v2\n',
      '.saen/gone.mjs': null,
      '.saen/new.mjs': 'new\n',
      [LOCK]: lockText('1.8.0', { '.saen/a.mjs': 'a v2\n', '.saen/b.mjs': 'b v1\n', '.saen/new.mjs': 'new\n' }),
    })
    const r = lab.run()
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.lines).toEqual(['listed: .saen/a.mjs', 'listed: .saen/gone.mjs', 'listed: .saen/new.mjs', 'companion: .saen/process-kit.lock.json (a generated lock file)'])
    expect(r.stdout).toMatch(/^result: nothing outside \(3 listed, 1 companion\)$/m)
    expect(r.stderr).toBe('story-scope: Sync lists 3 kit paths (kit 1.7.0 to 1.8.0)\n')
  })

  it('a path the sync did not change is outside, and so is a path the lock does not hold', () => {
    const lab = syncLab().change({ '.saen/a.mjs': 'a v2\n', 'src/stray.mjs': 'x\n', [LOCK]: lockText('1.8.0', { ...KIT, '.saen/a.mjs': 'a v2\n' }) })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['listed: .saen/a.mjs', 'companion: .saen/process-kit.lock.json (a generated lock file)', 'outside: src/stray.mjs'])
    expect(r.stderr).toBe('story-scope: Sync lists 1 kit paths (kit 1.7.0 to 1.8.0)\n')
  })

  it('a removed path: its lock entry gone and its file deleted is listed; a file deleted with its lock entry kept is outside', () => {
    const lab = syncLab().change({ '.saen/gone.mjs': null, '.saen/b.mjs': null, [LOCK]: lockText('1.8.0', { '.saen/a.mjs': 'a v1\n', '.saen/b.mjs': 'b v1\n' }) })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['listed: .saen/gone.mjs', 'companion: .saen/process-kit.lock.json (a generated lock file)', 'outside: .saen/b.mjs'])
    expect(r.stderr).toBe('story-scope: Sync lists 1 kit paths (kit 1.7.0 to 1.8.0)\n')
  })

  it('first adoption: with no lock at the merge base, every path of the lock at HEAD counts', () => {
    const adopted = { '.saen/x.mjs': 'x\n', '.claude/skills/y.md': 'y\n' }
    const lab = lab14(SYNC).change({ ...adopted, 'src/stray.mjs': 'x\n', [LOCK]: lockText('1.8.0', adopted) })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['listed: .claude/skills/y.md', 'listed: .saen/x.mjs', 'companion: .saen/process-kit.lock.json (a generated lock file)', 'outside: src/stray.mjs'])
    expect(r.stderr).toBe('story-scope: Sync lists 2 kit paths (kit none to 1.8.0)\n')
  })

  it('the spans of a Sync item are not read for paths, and without a Sync item the lock lists nothing', () => {
    const named = lab14(['- Sync: the kit paths, not `src/ghost.mjs`', '- Modify: `README.md`'], { ...KIT, [LOCK]: lockText('1.7.0', KIT) }).change({ 'src/ghost.mjs': 'g\n' })
    expect(named.run().lines).toEqual(['outside: src/ghost.mjs'])
    const none = lab14(['- Modify: `README.md`'], { ...KIT, [LOCK]: lockText('1.7.0', KIT) }).change({ '.saen/a.mjs': 'a v2\n', [LOCK]: lockText('1.8.0', { ...KIT, '.saen/a.mjs': 'a v2\n' }) })
    const r = none.run()
    expect(r.lines).toEqual(['companion: .saen/process-kit.lock.json (a generated lock file)', 'outside: .saen/a.mjs'])
    expect(r.stderr).toBe('')
  })
})

describe('story 106.14, DW-2: a Sync item needs a good lock, and a hand edit stays outside', () => {
  const KIT = { '.saen/a.mjs': 'a v1\n' }
  const SYNC = ['- Sync: the kit paths this branch\'s sync changed', '- Modify: `README.md`']
  const lockOnly = (text) => ({ [LOCK]: text })

  it('no lock at HEAD: exit 2, one line naming the lock, nothing sorted', () => {
    const lab = lab14(SYNC, { ...KIT, ...lockOnly(lockText('1.7.0', KIT)) }).change({ [LOCK]: null, '.saen/a.mjs': 'a v2\n' })
    const r = lab.run()
    expect(r.status).toBe(2)
    expect(r.stderr).toBe(`story-scope: ${LOCK} is not at HEAD, so a Sync item lists nothing\n`)
    expect(r.lines).toEqual([])
  })

  it('a lock that is not JSON at HEAD, or one with no files list: exit 2, naming it', () => {
    for (const text of ['{ not json', '[]\n', '{"kitVersion":"1.8.0"}\n']) {
      const lab = lab14(SYNC).change({ [LOCK]: text, '.saen/a.mjs': 'a\n' })
      const r = lab.run()
      expect(r.status, text).toBe(2)
      expect(r.stderr, text).toBe(`story-scope: ${LOCK} at HEAD is not JSON with a files object, so a Sync item lists nothing\n`)
      expect(r.lines).toEqual([])
    }
  })

  it('a lock at the merge base that is not JSON: exit 2 as well (it is not "no lock")', () => {
    const lab = lab14(SYNC, lockOnly('{ not json')).change({ [LOCK]: lockText('1.8.0', KIT), '.saen/a.mjs': 'a v1\n' })
    const r = lab.run()
    expect(r.status).toBe(2)
    expect(r.stderr).toBe(`story-scope: ${LOCK} at the merge base is not JSON with a files object, so a Sync item lists nothing\n`)
  })

  it('a kit path edited by hand after the sync (its blob does not match the lock) stays outside', () => {
    const lab = lab14(SYNC, { ...KIT, ...lockOnly(lockText('1.7.0', KIT)) })
      .change({ '.saen/a.mjs': 'a v2\n', [LOCK]: lockText('1.8.0', { '.saen/a.mjs': 'a v2\n' }) })
      .change({ '.saen/a.mjs': 'a v2, edited by hand\n' })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['companion: .saen/process-kit.lock.json (a generated lock file)', 'outside: .saen/a.mjs'])
    expect(r.stderr).toBe('story-scope: Sync lists 0 kit paths (kit 1.7.0 to 1.8.0)\n')
  })

  it('a hand edit with the lock\'s hash for it unchanged is outside too', () => {
    const lab = lab14(SYNC, { ...KIT, ...lockOnly(lockText('1.7.0', KIT)) }).change({ '.saen/a.mjs': 'edited\n' })
    expect(lab.run().lines).toEqual(['outside: .saen/a.mjs'])
  })

  it('the stated limit: a hand edit together with the same edit of its lock hash looks listed', () => {
    const lab = lab14(SYNC, { ...KIT, ...lockOnly(lockText('1.7.0', KIT)) }).change({ '.saen/a.mjs': 'edited\n', [LOCK]: lockText('1.7.0', { '.saen/a.mjs': 'edited\n' }) })
    expect(lab.run().lines).toEqual(['listed: .saen/a.mjs', 'companion: .saen/process-kit.lock.json (a generated lock file)'])
  })
})

describe('story 106.14, DW-3: a split sibling of a listed file that shrank is a companion', () => {
  const BIG = Array.from({ length: 10 }, (_, i) => `line ${i}`).join('\n') + '\n'
  const SMALL = 'line 0\nline 1\nline 2\n'
  const files = ['- Modify: `src/big.mjs`, `tests/big.test.mjs`']
  const base = { 'src/big.mjs': BIG, 'tests/big.test.mjs': BIG, 'src/other.mjs': BIG }

  it('a split: the new sibling beside the shrunk listed file', () => {
    const lab = lab14(files, base).change({ 'src/big.mjs': SMALL, 'src/big-helpers.mjs': 'moved\n' })
    const r = lab.run()
    expect(r.status, r.stdout).toBe(0)
    expect(r.lines).toEqual(['listed: src/big.mjs', 'companion: src/big-helpers.mjs (a split sibling of src/big.mjs)'])
    expect(r.stderr).toBe('')
  })

  it('a part with hyphens, and a test file split beside its test file (a longer extension)', () => {
    const lab = lab14(files, base).change({ 'src/big.mjs': SMALL, 'src/big-more-parts.mjs': 'm\n', 'tests/big.test.mjs': SMALL, 'tests/big-more.test.mjs': 't\n' })
    expect(lab.run().lines).toEqual([
      'listed: src/big.mjs',
      'listed: tests/big.test.mjs',
      'companion: src/big-more-parts.mjs (a split sibling of src/big.mjs)',
      'companion: tests/big-more.test.mjs (a split sibling of tests/big.test.mjs)',
    ])
  })

  it('the listed file grown, or only changed with as many lines: the sibling is outside', () => {
    const grown = lab14(files, base).change({ 'src/big.mjs': `${BIG}more\n`, 'src/big-helpers.mjs': 'x\n' })
    expect(grown.run().lines).toEqual(['listed: src/big.mjs', 'outside: src/big-helpers.mjs'])
    const same = lab14(files, base).change({ 'src/big.mjs': BIG.replace('line 3', 'LINE 3'), 'src/big-helpers.mjs': 'x\n' })
    expect(same.run().lines).toEqual(['listed: src/big.mjs', 'outside: src/big-helpers.mjs'])
  })

  it('another folder, another extension, an unlisted original, an empty part, or a file that was already there: outside', () => {
    const lab = lab14(files, { ...base, 'src/big-old.mjs': 'old\n' }).change({
      'src/big.mjs': SMALL,
      'lib/big-helpers.mjs': 'x\n',
      'src/big-helpers.txt': 'x\n',
      'src/other-helpers.mjs': 'x\n',
      'src/big-.mjs': 'x\n',
      'src/big-old.mjs': 'changed\n',
    })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['listed: src/big.mjs', 'outside: lib/big-helpers.mjs', 'outside: src/big-.mjs', 'outside: src/big-helpers.txt', 'outside: src/big-old.mjs', 'outside: src/other-helpers.mjs'])
  })

  it('R57 M4: a sibling of unrelated text beside a listed file that lost one line is outside', () => {
    const unrelated = Array.from({ length: 300 }, (_, i) => `unrelated ${i}`).join('\n') + '\n'
    const lab = lab14(files, base).change({ 'src/big.mjs': BIG.replace('line 9\n', ''), 'src/big-extra.mjs': unrelated })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['listed: src/big.mjs', 'outside: src/big-extra.mjs'])
  })

  it("R57 M4: a sibling that copies more of the original's lines than the original lost is outside", () => {
    const lab = lab14(files, base).change({ 'src/big.mjs': BIG.replace('line 9\n', ''), 'src/big-copy.mjs': BIG })
    expect(lab.run().lines).toEqual(['listed: src/big.mjs', 'outside: src/big-copy.mjs'])
  })

  it('R57 M4: moved text, with a few new lines of its own (an import, an export), is a split sibling', () => {
    const moved = ['import { x } from "./big.mjs"', 'line 3', 'line 4', '', 'line 5', 'line 6', 'line 7', 'line 8', 'line 9', 'export {}'].join('\n') + '\n'
    const lab = lab14(files, base).change({ 'src/big.mjs': SMALL, 'src/big-helpers.mjs': moved })
    const r = lab.run()
    expect(r.status, r.stdout).toBe(0)
    expect(r.lines).toEqual(['listed: src/big.mjs', 'companion: src/big-helpers.mjs (a split sibling of src/big.mjs)'])
  })

  it('a listed file that is not changed at all has not shrunk', () => {
    const lab = lab14(files, base).change({ 'src/big-helpers.mjs': 'x\n' })
    expect(lab.run().lines).toEqual(['outside: src/big-helpers.mjs'])
  })
})

describe('story 106.14, DW-4: a Changed test item quotes the lines a test change may touch', () => {
  const TEST = ['import { f } from "../src/f.mjs"', '', "it('f', () => {", '  expect(f()).toBe(1)', '})', ''].join('\n')
  const CHANGED = TEST.replace('toBe(1)', 'toBe(2)')
  const ITEM = '- Changed test: `tests/f.test.mjs`, old: `expect(f()).toBe(1)`, new: `expect(f()).toBe(2)`'
  const lab = (item, base = { 'tests/f.test.mjs': TEST }) => lab14([item, '- Modify: `README.md`'], base)
  const WHY = 'companion: tests/f.test.mjs (a changed test, old and new lines quoted)'

  it('exact: every removed and every added line is a quoted old or new line', () => {
    const r = lab(ITEM).change({ 'tests/f.test.mjs': CHANGED }).run()
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.lines).toEqual([WHY])
    expect(r.stderr).toBe('')
  })

  it('one extra changed line: outside, and one stderr line says a changed line is not quoted', () => {
    const r = lab(ITEM).change({ 'tests/f.test.mjs': CHANGED.replace("it('f'", "it('g'") }).run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['outside: tests/f.test.mjs'])
    expect(r.stderr).toBe('story-scope: tests/f.test.mjs: a changed line is not quoted in the story\n')
  })

  it('a non-test path named: it stays outside, and the line says it is not a test file', () => {
    const item = '- Changed test: `src/f.mjs`, old: `export const f = () => 1`, new: `export const f = () => 2`'
    const r = lab(item, { 'src/f.mjs': 'export const f = () => 1\n' }).change({ 'src/f.mjs': 'export const f = () => 2\n' }).run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['outside: src/f.mjs'])
    expect(r.stderr).toBe('story-scope: src/f.mjs is named in a Changed test item but is not a test file\n')
  })

  it('lines are compared trimmed, blank lines are free, and a double-backtick span quotes a line that holds backticks', () => {
    const item = '- Changed test: `tests/f.test.mjs`, old: `` const s = `a` ``, new: `` const s = `b` ``'
    const before = { 'tests/f.test.mjs': 'x\n    const s = `a`\ny\n' }
    const r = lab(item, before).change({ 'tests/f.test.mjs': 'x\n\n  const s = `b`  \n\ny\n' }).run()
    expect(r.lines).toEqual([WHY])
  })

  it('several items for one file add their quotes; a quoted line may be an old or a new line', () => {
    const items = ['- Changed test: `tests/f.test.mjs`, old: `expect(f()).toBe(1)`', '- Changed test: `tests/f.test.mjs` (new: `expect(f()).toBe(2)`)']
    const r = lab14([...items, '- Modify: `README.md`'], { 'tests/f.test.mjs': TEST }).change({ 'tests/f.test.mjs': CHANGED }).run()
    expect(r.lines).toEqual([WHY])
    const alone = lab14([items[0], '- Modify: `README.md`'], { 'tests/f.test.mjs': TEST }).change({ 'tests/f.test.mjs': CHANGED }).run()
    expect(alone.lines).toEqual(['outside: tests/f.test.mjs'])
  })

  it('a quoted line is no path, another test file is not covered, and a listed test file is listed', () => {
    const item = '- Changed test: `tests/list.test.mjs`, old: `src/g.mjs`, new: `src/h.mjs`'
    const r = lab(item, { 'tests/list.test.mjs': 'src/g.mjs\n', 'tests/g.test.mjs': 'g\n' })
      .change({ 'tests/list.test.mjs': 'src/h.mjs\n', 'src/g.mjs': 'x\n', 'tests/g.test.mjs': 'gg\n' })
      .run()
    expect(r.lines).toEqual(['companion: tests/list.test.mjs (a changed test, old and new lines quoted)', 'outside: src/g.mjs', 'outside: tests/g.test.mjs'])
    const listed = lab14([ITEM, '- Modify: `tests/f.test.mjs`'], { 'tests/f.test.mjs': TEST }).change({ 'tests/f.test.mjs': `${CHANGED}extra\n` }).run()
    expect(listed.lines).toEqual(['listed: tests/f.test.mjs'])
    expect(listed.stderr).toBe('')
  })

  it('a change with no text line (a mode change only) is not quoted, so it is outside', () => {
    const l = lab(ITEM)
    git(l.repo, 'update-index', '--chmod=+x', 'tests/f.test.mjs')
    git(l.repo, 'commit', '-q', '-m', 'mode')
    const r = l.run()
    expect(r.lines).toEqual(['outside: tests/f.test.mjs'])
    expect(r.stderr).toBe('story-scope: tests/f.test.mjs: a changed line is not quoted in the story\n')
  })
})

describe('story 106.14, DW-5: ## Files is read from the base commit', () => {
  const files = ['- Modify: `src/a.mjs`']

  // 110.4 DW-5: the story's own file changed in place is now a companion; what its edit adds stays outside
  it('a branch that adds a path to its own story file gets outside for that path; the story file is a companion', () => {
    const lab = lab14(files, { 'src/a.mjs': 'a\n' }).change({
      [STORY_AT]: storyText([`- Modify: \`src/a.mjs\`, \`src/b.mjs\`, \`${STORY_AT}\``]),
      'src/a.mjs': 'a2\n',
      'src/b.mjs': 'b\n',
    })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['listed: src/a.mjs', `companion: ${STORY_AT} (the story's own file)`, 'outside: src/b.mjs'])
    expect(r.stderr).toBe('')
  })

  it('a branch that adds a Sync item or a Changed test item to its own story file gets outside for what they would list', () => {
    const KIT = { '.saen/a.mjs': 'a v1\n' }
    const sync = lab14(files, { ...KIT, 'src/a.mjs': 'a\n', [LOCK]: lockText('1.7.0', KIT), 'tests/f.test.mjs': 'old\n' }).change({
      [STORY_AT]: storyText([...files, '- Sync: the kit paths', '- Changed test: `tests/f.test.mjs`, old: `old`, new: `new`']),
      '.saen/a.mjs': 'a v2\n',
      [LOCK]: lockText('1.8.0', { '.saen/a.mjs': 'a v2\n' }),
      'tests/f.test.mjs': 'new\n',
    })
    const r = sync.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['companion: .saen/process-kit.lock.json (a generated lock file)', `companion: ${STORY_AT} (the story's own file)`, 'outside: .saen/a.mjs', 'outside: tests/f.test.mjs'])
    expect(r.stderr).toBe('')
  })

  it('the base copy is read from a folder inside the repo too, with the path as given', () => {
    const lab = lab14(files, { 'src/a.mjs': 'a\n' }).change({ 'src/a.mjs': 'a2\n' })
    writeFileSync(lab.story, storyText(['- Modify: `src/zzz.mjs`'])) // an uncommitted edit on disk is not read
    const r = lab.run(['--story', 'STORY-9.1.md', '--base', 'main'], join(lab.repo, 'docs'))
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.lines).toEqual(['listed: src/a.mjs'])
    expect(r.stderr).toBe('')
  })

  it('a story file that is in the repo but not in the base commit: read from disk, with one stderr line', () => {
    const lab = new Lab({ files, base: { 'src/a.mjs': 'a\n' } })
    lab.write(STORY_AT, storyText(files))
    lab.change({ 'src/a.mjs': 'a2\n' })
    const r = lab.run(['--story', join(lab.repo, STORY_AT), '--base', 'main'])
    expect(r.status, r.stdout).toBe(1)
    expect(r.lines).toEqual(['listed: src/a.mjs', `outside: ${STORY_AT}`])
    expect(r.stderr).toBe(`story-scope: ${join(lab.repo, STORY_AT)} is not in main; read from disk\n`)
  })

  it('a story file beside the repo: read from disk, with the same line', () => {
    const lab = new Lab({ files })
    const r = lab.run()
    expect(r.status).toBe(0)
    expect(r.stderr).toBe(`story-scope: ${lab.story} is not in main; read from disk\n`)
  })
})

describe('story 106.14, DW-6: the header and the size of the script', () => {
  it('the header describes Sync, split siblings and changed tests, and states the limit', () => {
    const header = readFileSync(SCRIPT, 'utf8').split('\nimport ')[0].replace(/\n\/\/\s*/g, ' ') // a phrase may wrap onto the next comment line
    for (const text of ['SYNC', 'Sync', 'a split sibling', 'a changed test', 'Changed test', 'merge base', 'the lock', 'saenlabs-kit check', 'looks listed', '--base']) expect(header, text).toContain(text)
    expect(header).toMatch(/the script trusts the lock, so a hand edit together with the same edit of its lock hash looks listed; `saenlabs-kit check` is the judge/)
  })

  it('the script stays within 500 lines and 40,960 bytes', () => {
    const text = readFileSync(join(REPO, 'kit', 'core', '.saen', 'story-scope.mjs'))
    expect(text.toString('utf8').split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(text.length).toBeLessThanOrEqual(40_960)
  })
})

describe('story 106.14, DW-7: paths in a bracket or after a comma count as listed', () => {
  it('the adopter\'s case: paths in brackets and short names after commas, all listed', () => {
    const lab = lab14(
      [
        '- Modify: `src/a.mjs` (and `src/b.mjs`, `src/c.mjs`)',
        '- Modify: `public/js/live-link.js` (and its split files `public/js/live-link*.js`), `public/js/live-audio.js`',
        '- Create: `lib/tests/test_x.py`, `test_y.py`, `test_z.py` (all in `lib/tests/`)',
      ],
    ).change(Object.fromEntries(['src/a.mjs', 'src/b.mjs', 'src/c.mjs', 'public/js/live-link.js', 'public/js/live-link-wire.js', 'public/js/live-link-voice.js', 'public/js/live-audio.js', 'lib/tests/test_x.py', 'lib/tests/test_y.py', 'lib/tests/test_z.py'].map((p) => [p, 'x\n'])))
    const r = lab.run()
    expect(r.status, r.stdout).toBe(0)
    expect(r.lines.every((l) => l.startsWith('listed: '))).toBe(true)
    expect(r.lines).toHaveLength(10)
    expect(r.stderr).toBe('')
  })

  it('a bracket holding words only adds no path, and a nested bracket still counts', () => {
    const lab = lab14(['- Modify: `src/a.mjs` (calls only)', '- Modify: `src/b.mjs` (the one function, `only`)', '- Modify: `src/c.mjs` (and `src/d.mjs` (see `src/e.mjs`))']).change({
      'src/a.mjs': 'x\n',
      'calls.mjs': 'x\n',
      'src/d.mjs': 'x\n',
      'src/e.mjs': 'x\n',
      'only': 'x\n',
    })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['listed: src/a.mjs', 'listed: src/d.mjs', 'listed: src/e.mjs', 'outside: calls.mjs', 'outside: only'])
  })

  it('a bracket that opens with a negation lists nothing, as before', () => {
    const lab = lab14(['- Modify: `src/a.mjs` (not `src/n.mjs`, never `src/m.mjs`, except `src/x.mjs` (and `src/y.mjs`))']).change(
      Object.fromEntries(['src/a.mjs', 'src/n.mjs', 'src/m.mjs', 'src/x.mjs', 'src/y.mjs'].map((p) => [p, 'x\n'])),
    )
    expect(lab.run().lines).toEqual(['listed: src/a.mjs', 'outside: src/m.mjs', 'outside: src/n.mjs', 'outside: src/x.mjs', 'outside: src/y.mjs'])
  })
})

// ── story 110.4: the story's own file and the epic's evidence ────────────────

describe('story 110.4, DW-5: the story\'s own file and the epic\'s evidence are companions', () => {
  const EPIC = 'docs/epics/12-twelve'
  const MINE = `${EPIC}/stories/STORY-12.1-mine.md`
  const files = ['- Modify: `src/a.mjs`']
  const base = {
    'src/a.mjs': 'a\n',
    [`${EPIC}/stories/STORY-12.2-other.md`]: 'other\n',
    [`${EPIC}/BRIEF.md`]: 'brief\n',
    [`${EPIC}/BATCHES.md`]: 'batches\n',
    [`${EPIC}/README.md`]: 'readme\n',
    [`${EPIC}/_evidence/old.md`]: 'old\n',
    'docs/epics/13-other/_evidence/x.md': 'x\n',
  }
  const lab = () => new Lab({ files, base, storyAt: MINE })

  it('the story file of --story and files under the epic\'s _evidence/: companions, exit 0', () => {
    const one = lab().change({ 'src/a.mjs': 'a2\n', [MINE]: storyText([...files, '- [x] DW-1 ticked']), [`${EPIC}/_evidence/old.md`]: 'old 2\n', [`${EPIC}/_evidence/stories/12.1-evidence.md`]: 'new\n' })
    const r = one.run()
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.lines).toEqual([
      'listed: src/a.mjs',
      `companion: ${EPIC}/_evidence/old.md (the epic's evidence)`,
      `companion: ${EPIC}/_evidence/stories/12.1-evidence.md (the epic's evidence)`,
      `companion: ${MINE} (the story's own file)`,
    ])
    expect(r.stdout).toMatch(/result: nothing outside \(1 listed, 3 companion\)/)
  })

  it('the story given as an absolute path, through a link, or from another folder: the same file is recognised', () => {
    const one = lab().change({ 'src/a.mjs': 'a2\n', [MINE]: 'ticked\n' })
    const link = join(one.dir, 'story-link.md')
    symlinkSync(one.story, link)
    for (const [args, cwd] of [[['--story', one.story, '--base', 'main'], one.repo], [['--story', link, '--base', 'main'], one.repo], [['--story', 'stories/STORY-12.1-mine.md', '--base', 'main'], join(one.repo, EPIC)]]) {
      const r = one.run(args, cwd)
      expect(r.status, `${args[1]}: ${r.stdout}${r.stderr}`).toBe(0)
      expect(r.lines).toEqual(['listed: src/a.mjs', `companion: ${MINE} (the story's own file)`])
    }
  })

  it('another story\'s file, the epic\'s BRIEF.md, BATCHES.md and README.md, and another epic\'s evidence: outside, exit 1', () => {
    const changes = {
      [`${EPIC}/stories/STORY-12.2-other.md`]: 'other 2\n',
      [`${EPIC}/BRIEF.md`]: 'brief 2\n',
      [`${EPIC}/BATCHES.md`]: 'batches 2\n',
      [`${EPIC}/README.md`]: 'readme 2\n',
      'docs/epics/13-other/_evidence/x.md': 'x 2\n',
      [`${EPIC}/evidence-not/y.md`]: 'y\n',
      [`${EPIC}/stories/_evidence/z.md`]: 'z\n',
    }
    for (const [path, text] of Object.entries(changes)) {
      const r = lab().change({ [path]: text }).run()
      expect(r.status, path).toBe(1)
      expect(r.lines, path).toEqual([`outside: ${path}`])
    }
  })

  it('a story file outside a stories/ folder has no evidence companion; a path with .. never matches', () => {
    const one = new Lab({ files, base: { 'src/a.mjs': 'a\n' }, storyAt: 'docs/STORY-9.1.md' }).change({ 'docs/_evidence/e.md': 'e\n', [STORY_AT]: 'ticked\n' })
    const r = one.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual([`companion: ${STORY_AT} (the story's own file)`, 'outside: docs/_evidence/e.md'])
    const dots = lab().change({ 'src/a.mjs': 'a2\n', [MINE]: 'ticked\n', 'docs/epics/_evidence/e.md': 'e\n' })
    const viaDots = dots.run(['--story', `${dots.repo}/${EPIC}/stories/../stories/STORY-12.1-mine.md`, '--base', 'main'])
    expect(viaDots.status).toBe(1)
    expect(viaDots.lines).toEqual(['listed: src/a.mjs', `companion: ${MINE} (the story's own file)`, 'outside: docs/epics/_evidence/e.md'])
  })
})

describe('story 110.4, DW-6: a story file moved or deleted by the story\'s branch is outside', () => {
  const MINE = 'docs/epics/12-twelve/stories/STORY-12.1-mine.md'
  const files = ['- Modify: `src/a.mjs`']
  const lab = () => new Lab({ files, base: { 'src/a.mjs': 'a\n' }, storyAt: MINE })

  it('deleted: outside, exit 1', () => {
    const one = lab()
    const text = readFileSync(one.story, 'utf8')
    one.change({ 'src/a.mjs': 'a2\n', [MINE]: null })
    mkdirSync(dirname(one.story), { recursive: true })
    writeFileSync(one.story, text) // the file is back on disk, uncommitted: the branch still deleted it
    const r = one.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['listed: src/a.mjs', `outside: ${MINE}`])
  })

  it('moved: both paths are outside, whichever path --story names', () => {
    const moved = 'docs/epics/12-twelve/stories/STORY-12.1-moved.md'
    const one = lab().change({ 'src/a.mjs': 'a2\n', [moved]: { from: MINE } })
    const lines = ['listed: src/a.mjs', `outside: ${MINE}`, `outside: ${moved}`]
    expect(one.run(['--story', join(one.repo, moved), '--base', 'main'])).toMatchObject({ status: 1, lines })
    writeFileSync(one.story, storyText(files)) // the old path back on disk, uncommitted
    expect(one.run()).toMatchObject({ status: 1, lines })
  })
})
