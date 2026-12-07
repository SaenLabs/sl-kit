/**
 * process-kit-story-scope.test.mjs — story 104.11: the scope check at READY, `kit/core/.saen/story-scope.mjs`.
 *
 * Each case makes a real git repo in a temporary folder, with an empty temporary home folder: a `main` with the
 * repo's settings, then a `story` branch with the story's changes. The story file sits beside the repo. The script
 * runs with node in the repo, as a lead runs it: `node .saen/story-scope.mjs --story <file> --base main`.
 *
 * KIT_STORY_SCOPE_SCRIPT can name another copy of the script (to show these tests failing on a broken one).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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
  constructor({ base = {}, settings = { schemaVersion: 1 }, files = [] } = {}) {
    this.dir = temp()
    this.repo = join(this.dir, 'repo')
    mkdirSync(this.repo)
    git(this.repo, 'init', '-q', '-b', 'main')
    const all = { 'README.md': 'readme\n', 'kit/kit.json': `${JSON.stringify(KIT_JSON, null, 2)}\n`, ...base }
    if (settings !== null) all['.saen/process.json'] = `${JSON.stringify(settings, null, 2)}\n`
    for (const [path, text] of Object.entries(all)) this.write(path, text)
    git(this.repo, 'add', '-A')
    git(this.repo, 'commit', '-q', '-m', 'base')
    git(this.repo, 'checkout', '-q', '-b', 'story')
    this.story = join(this.dir, 'STORY-9.1-a-story.md')
    writeFileSync(this.story, storyText(files))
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
    expect(r.stderr).toBe('')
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
