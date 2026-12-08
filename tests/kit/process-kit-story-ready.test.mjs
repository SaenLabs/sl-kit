/**
 * process-kit-story-ready.test.mjs: the READY check of a story's Done When, `kit/core/.saen/story-ready.mjs`.
 *
 * Each case makes a real git repo in a temporary folder (an empty temporary home, so no real git config is read),
 * writes a story file and some evidence paths, and runs the script there, as a lead runs it:
 * `node .saen/story-ready.mjs --story <file>`.
 *
 * KIT_STORY_READY_SCRIPT can name another copy of the script (to show these tests failing on a missing one).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_STORY_READY_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'story-ready.mjs')

// ── helpers ──────────────────────────────────────────────────────────────────

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-story-ready-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}

const HOME = temp('kit-story-ready-home-')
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

/** A repo with `files` (path -> text) committed on main; the story file sits beside it, in `dir`. */
function lab(files = {}) {
  const dir = temp()
  const repo = join(dir, 'repo')
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  for (const [path, text] of Object.entries({ 'README.md': 'readme\n', ...files })) {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'base')
  return { dir, repo, story: join(dir, 'STORY-9.1-a-story.md') }
}

/** A story whose `## Done When` section is `lines`; null leaves the section out. */
function storyText(lines) {
  const head = ['# Story 9.1: a story', '', '**Batch**: 1', '', '## Goal', '', 'Something.', '']
  const tail = ['', '## Files', '', '- `src/a.mjs`', '- [ ] a box outside Done When', '']
  return [...head, ...(lines === null ? [] : ['## Done When', '', ...lines]), ...tail].join('\n')
}

/** Writes the story, runs the script in the repo; the exit code, stdout lines and stderr. */
function ready(made, lines, extra = []) {
  writeFileSync(made.story, storyText(lines))
  return runScript(made.repo, ['--story', made.story, ...extra])
}

function runScript(cwd, args, options = {}) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8', env: ENV, ...options })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, lines: r.stdout.split('\n').filter((l) => l !== '') }
}

const FILES = { 'src/a.mjs': 'export {}\n', 'docs/e.md': 'evidence\n', 'tests/t.test.mjs': 'export {}\n' }

// ── DW-1: ready ──────────────────────────────────────────────────────────────

describe('story-ready: a story that is ready', () => {
  it('DW-1: every box ticked, each with an evidence line whose paths exist, prints ready with the count and exits 0', () => {
    const made = lab(FILES)
    const r = ready(made, [
      '**Must pass (all stories):**',
      '',
      '- [x] The story\'s own tests pass',
      '      - → `npx vitest run tests/t.test.mjs`: 4 passed; `docs/e.md`',
      '- [x] **DW-1** a thing',
      '      that goes on a second line',
      '  - → ran it: `tests/t.test.mjs:12` and `src/a.mjs:3-9`',
      '- [X] **DW-2** another',
      '  - → the folder `src/` and `docs/`',
    ])
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.lines).toEqual(['story-ready: ready (3 items)'])
    expect(r.stderr).toBe('')
  })

  it('DW-1: the section ends at the next ## heading, so a box after it is not read', () => {
    const made = lab(FILES)
    const r = ready(made, ['- [x] **DW-1** a thing', '  - → `docs/e.md`'])
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.lines).toEqual(['story-ready: ready (1 items)'])
  })

  it('DW-1: --base <ref> is accepted and changes nothing; a badly shaped one exits 2', () => {
    const made = lab(FILES)
    const lines = ['- [x] **DW-1** a thing', '  - → `docs/e.md`']
    const ok = ready(made, lines, ['--base', 'main'])
    expect(ok.status, ok.stdout + ok.stderr).toBe(0)
    expect(ok.lines).toEqual(['story-ready: ready (1 items)'])
    for (const bad of ['-x', '$(id)', 'a b']) {
      const r = ready(made, lines, ['--base', bad])
      expect(r.status, bad).toBe(2)
      expect(r.stdout).toBe('')
    }
  })
})

// ── DW-1: unticked ───────────────────────────────────────────────────────────

describe('story-ready: unticked boxes', () => {
  it('DW-1: an unticked box prints its ID, or its first 60 characters when it has none; exit 1', () => {
    const made = lab(FILES)
    const long = "`commands.verifyCommit` passes in the story's worktree and nothing else is needed at all"
    const r = ready(made, [
      `- [ ] ${long}`,
      '- [ ] **DW-1** the first',
      '- [x] **DW-2** done',
      '  - → `docs/e.md`',
      '- [ ] DW-3 a plain ID',
    ])
    expect(r.status, r.stdout + r.stderr).toBe(1)
    expect(r.lines).toEqual([`story-ready: unticked: ${long.slice(0, 60)}`, 'story-ready: unticked: DW-1', 'story-ready: unticked: DW-3'])
    expect(long.slice(0, 60)).toHaveLength(60)
  })

  it('DW-1: a box whose text goes on over lines gets its 60 characters from the joined text', () => {
    const made = lab(FILES)
    const r = ready(made, ['- [ ] Test catalogue updated: say which test files were', '      added, and where the catalogue is kept in this repo'])
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['story-ready: unticked: Test catalogue updated: say which test files were added, and'])
    expect('Test catalogue updated: say which test files were added, and').toHaveLength(60)
  })
})

// ── DW-1: no evidence ────────────────────────────────────────────────────────

describe('story-ready: ticked boxes with no evidence', () => {
  it('DW-1: a ticked box with no indented "- →" line beneath prints no evidence with its ID; exit 1', () => {
    const made = lab(FILES)
    const r = ready(made, [
      '- [x] **DW-1** nothing under it',
      '- [x] **DW-2** an evidence line that is not indented',
      '- → `docs/e.md`',
      '- [x] **DW-3** a sub-item that is not evidence',
      '  - done, I think',
      '- [x] **DW-4** fine',
      '  - → `docs/e.md`',
    ])
    expect(r.status, r.stdout + r.stderr).toBe(1)
    expect(r.lines).toEqual(['story-ready: no evidence: DW-1', 'story-ready: no evidence: DW-2', 'story-ready: no evidence: DW-3'])
  })

  it("DW-1: evidence under the next item, after a blank line, does not count for this one; under it, across a blank line, it does", () => {
    const made = lab(FILES)
    const r = ready(made, ['- [x] **DW-1** first', '', '- [x] **DW-2** second', '', '  - → `docs/e.md`'])
    expect(r.lines).toEqual(['story-ready: no evidence: DW-1'])
    expect(r.status).toBe(1)
  })

  it('DW-1: a ticked box without an ID is named by its first 60 characters', () => {
    const made = lab(FILES)
    const r = ready(made, ['- [x] No new console errors on any page this story touches, and none anywhere else either'])
    expect(r.lines).toEqual(['story-ready: no evidence: No new console errors on any page this story touches, and no'])
    expect('No new console errors on any page this story touches, and no').toHaveLength(60)
  })
})

// ── DW-1: missing paths ──────────────────────────────────────────────────────

describe('story-ready: evidence paths that do not exist', () => {
  it('DW-1: a code span with a / and none of the excluded characters that is no file or folder prints missing, with :N and :N-M dropped', () => {
    const made = lab(FILES)
    const r = ready(made, [
      '- [x] **DW-1** a',
      '  - → `docs/gone.md` and `src/gone.mjs:12` and `src/gone2.mjs:3-9` and `docs/e.md:5`',
      '- [x] third item has no ID and its path is missing',
      '  - → `tests/nowhere/`',
    ])
    expect(r.status, r.stdout + r.stderr).toBe(1)
    expect(r.lines).toEqual([
      'story-ready: missing: docs/gone.md (DW-1)',
      'story-ready: missing: src/gone.mjs (DW-1)',
      'story-ready: missing: src/gone2.mjs (DW-1)',
      'story-ready: missing: tests/nowhere/ (third item has no ID and its path is missing)',
    ])
  })

  it('DW-1: spans with no /, a space, <, >, *, or :// are not paths and are skipped', () => {
    const made = lab(FILES)
    const r = ready(made, [
      '- [x] **DW-1** a',
      '  - → `npm test` `node .saen/x.mjs --story <file>` `docs/<n>.md` `tests/*.mjs` `https://example.invalid/a/b`',
      '    `story-ready.mjs` `docs/a b.md` `a>b/c` `3 passed` `exit 0`',
    ])
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.lines).toEqual(['story-ready: ready (1 items)'])
  })

  it('DW-1: a span in the item text, not in an evidence line, is not read (a file the story asks for need not exist yet)', () => {
    const made = lab(FILES)
    const r = ready(made, ['- [x] **DW-1** creates `kit/core/.saen/new-file.mjs` and `docs/other/path.md`', '  - → `docs/e.md`'])
    expect(r.status, r.stdout + r.stderr).toBe(0)
  })

  it('DW-1: spans on the lines that continue an evidence line, and under it, are read; spans of a sibling note are not', () => {
    const made = lab(FILES)
    const r = ready(made, [
      '- [x] **DW-1** a',
      '  - → first line `docs/e.md`',
      '    second line `docs/lost-a.md`',
      '    - failing run: `docs/lost-b.md`',
      '  - a note, not evidence: `docs/not-read.md`',
    ])
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['story-ready: missing: docs/lost-a.md (DW-1)', 'story-ready: missing: docs/lost-b.md (DW-1)'])
  })

  it('DW-1: a path that leaves the top folder is missing, even when it exists; so is a link out of the repo', () => {
    const made = lab(FILES)
    writeFileSync(join(made.dir, 'outside.md'), 'x\n')
    symlinkSync(join(made.dir, 'outside.md'), join(made.repo, 'docs', 'link.md'))
    const r = ready(made, [
      '- [x] **DW-1** a',
      `  - → \`../outside.md\` \`${join(made.dir, 'outside.md')}\` \`docs/link.md\` \`${join(made.repo, 'docs/e.md')}\``,
    ])
    expect(r.status).toBe(1)
    expect(r.lines).toEqual([
      'story-ready: missing: ../outside.md (DW-1)',
      `story-ready: missing: ${join(made.dir, 'outside.md')} (DW-1)`,
      'story-ready: missing: docs/link.md (DW-1)',
    ])
  })

  it('DW-1: a path named twice in one item is listed once', () => {
    const made = lab(FILES)
    const r = ready(made, ['- [x] **DW-1** a', '  - → `docs/gone.md`', '  - → `docs/gone.md` again'])
    expect(r.lines).toEqual(['story-ready: missing: docs/gone.md (DW-1)'])
  })
})

// ── DW-1: every finding listed ───────────────────────────────────────────────

describe('story-ready: every finding is listed, in the order of the items', () => {
  it('DW-1: unticked, no evidence and missing together: all of them, exit 1', () => {
    const made = lab(FILES)
    const r = ready(made, [
      '- [ ] **DW-1** a',
      '- [x] **DW-2** b',
      '- [x] **DW-3** c',
      '  - → `docs/gone.md`',
      '- [ ] **DW-4** d',
      '- [x] **DW-5** e',
      '  - → `docs/e.md`',
    ])
    expect(r.status).toBe(1)
    expect(r.lines).toEqual([
      'story-ready: unticked: DW-1',
      'story-ready: no evidence: DW-2',
      'story-ready: missing: docs/gone.md (DW-3)',
      'story-ready: unticked: DW-4',
    ])
  })
})

// ── DW-1: exit 2 ─────────────────────────────────────────────────────────────

describe('story-ready: what it cannot read', () => {
  it('DW-1: a story with no ## Done When exits 2 with one stderr line and nothing on stdout', () => {
    const made = lab(FILES)
    const r = ready(made, null)
    expect(r.status).toBe(2)
    expect(r.stdout).toBe('')
    expect(r.stderr.split('\n').filter((l) => l !== '')).toHaveLength(1)
    expect(r.stderr).toContain('story-ready: ')
    expect(r.stderr).toContain('## Done When')
  })

  it('DW-1: a missing story file, a folder, a file that is not UTF-8 and a file over 1 MiB each exit 2', () => {
    const made = lab(FILES)
    const bad = join(made.dir, 'bad.md')
    writeFileSync(bad, Buffer.from([0x23, 0x23, 0xff, 0xfe, 0x00, 0x80]))
    const big = join(made.dir, 'big.md')
    writeFileSync(big, `## Done When\n\n- [x] a\n  - → ${'x'.repeat(1024 * 1024)}\n`)
    for (const story of [join(made.dir, 'nowhere.md'), made.dir, bad, big]) {
      const r = runScript(made.repo, ['--story', story])
      expect(r.status, story).toBe(2)
      expect(r.stdout).toBe('')
    }
  })

  it('DW-1: no --story, an unknown option, a second --story, and a folder that is no repo each exit 2', () => {
    const made = lab(FILES)
    writeFileSync(made.story, storyText(['- [x] **DW-1** a', '  - → `docs/e.md`']))
    for (const args of [[], ['--story'], ['--story', made.story, '--what'], ['--story', made.story, '--story', made.story], ['--base', 'main']]) {
      const r = runScript(made.repo, args)
      expect(r.status, JSON.stringify(args)).toBe(2)
      expect(r.stdout).toBe('')
    }
    const nowhere = temp('kit-story-ready-norepo-')
    const r = runScript(nowhere, ['--story', made.story], { env: { ...ENV, GIT_CEILING_DIRECTORIES: dirname(nowhere) } })
    expect(r.status).toBe(2)
  })

  it('DW-1: started through stdin, not from its file: exit 2 with the usage line', () => {
    // run in the kit's folder, so the script's own imports resolve against it
    const r = spawnSync(process.execPath, ['-', '--story', 'x.md'], {
      cwd: join(REPO, 'kit', 'core', '.saen'),
      encoding: 'utf8',
      env: ENV,
      input: spawnSync('cat', [SCRIPT], { encoding: 'utf8' }).stdout,
    })
    expect(r.status, r.stderr).toBe(2)
    expect(r.stdout).toBe('')
    expect(r.stderr).toContain('usage: node .saen/story-ready.mjs --story <story file> [--base <ref>]')
  })
})

// ── output safety ────────────────────────────────────────────────────────────

describe('story-ready: what it prints', () => {
  it('a control character in an item or a path is printed escaped, never raw', () => {
    const made = lab(FILES)
    const esc = String.fromCharCode(27)
    const r = ready(made, [`- [ ] ${esc}[31mRED item without an ID`, `- [x] **DW-2** a`, `  - → \`docs/${esc}[31mgone.md\``])
    expect(r.status).toBe(1)
    expect(r.stdout).not.toContain(esc)
    expect(r.lines).toEqual(['story-ready: unticked: \\x1b[31mRED item without an ID', 'story-ready: missing: docs/\\x1b[31mgone.md (DW-2)'])
  })
})

// ── conventions ──────────────────────────────────────────────────────────────

describe('story-ready: script conventions', () => {
  it('importing it runs nothing and exports main and a frozen SYSTEM; main takes a system and returns the exit code', async () => {
    const quiet = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(SCRIPT).href)})`], { encoding: 'utf8', env: ENV })
    expect(quiet.status, quiet.stderr).toBe(0)
    expect(quiet.stdout).toBe('')
    expect(quiet.stderr).toBe('')

    const made = lab(FILES)
    writeFileSync(made.story, storyText(['- [x] **DW-1** a', '  - → `docs/e.md`']))
    const mod = await import(pathToFileURL(SCRIPT).href)
    expect(Object.isFrozen(mod.SYSTEM)).toBe(true)
    const out = []
    const err = []
    const code = await mod.main(['--story', made.story], { cwd: () => made.repo, out: (t) => out.push(t), err: (t) => err.push(t) })
    expect(code).toBe(0)
    expect(out.join('')).toBe('story-ready: ready (1 items)\n')
    expect(err).toEqual([])
  })
})
