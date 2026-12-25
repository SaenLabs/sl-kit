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
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
// R10: the approvals gate records the exemption list it first sees for a repo in the state folder; this file's
// in-process calls and the scripts it starts use a temp one, never the real ~/.saen-kit
process.env.SAEN_STATE_DIR = temp('kit-story-ready-state-')
const ENV = { PATH: process.env.PATH ?? '', HOME, XDG_CONFIG_HOME: HOME, TMPDIR: tmpdir(), LC_ALL: 'C', SAEN_STATE_DIR: process.env.SAEN_STATE_DIR }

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

describe('R57 M3: a final-gate item is skipped at READY', () => {
  const TEMPLATE = join(REPO, 'kit', 'core', 'docs', 'epics', '_story-template.md')

  it('an unticked `**Final gate:**` item is no finding; it is named on its own line and not counted', () => {
    const made = lab(FILES)
    const r = ready(made, [
      '- [x] **DW-1** a thing',
      '      - → `docs/e.md`',
      "- [ ] **Final gate:** The epic's lean checks pass on the integration branch",
    ])
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.lines).toEqual(["story-ready: final gate, not checked at READY: The epic's lean checks pass on the integration branch", 'story-ready: ready (1 items)'])
  })

  it('every other unticked item is still a finding', () => {
    const made = lab(FILES)
    const r = ready(made, ['- [ ] **DW-1** a thing', '- [ ] Final gate: not bold, so not marked'])
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['story-ready: unticked: DW-1', 'story-ready: unticked: Final gate: not bold, so not marked'])
  })

  it("the kit's story template, every other box ticked with evidence, is ready", () => {
    const made = lab(FILES)
    const text = readFileSync(TEMPLATE, 'utf8')
    const done = text.slice(text.indexOf('## Done When'), text.indexOf('\n## ', text.indexOf('## Done When') + 1))
    const lines = done.split('\n').slice(1)
    const ticked = []
    for (const line of lines) {
      if (/^- \[ \]/.test(line) && !line.includes('**Final gate:**')) ticked.push(line.replace('- [ ]', '- [x]'), '      - → `docs/e.md`')
      else ticked.push(line)
    }
    const r = ready(made, ticked)
    expect(r.status, r.stdout).toBe(0)
    expect(r.lines.filter((l) => l.startsWith('story-ready: final gate'))).toHaveLength(1)
  })
})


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

// ── story 106.21, R39: two fixes to the READY check ──────────────────────────

describe('story 106.21, R39: a Done When with no boxes, and a package name in evidence', () => {
  it('a ## Done When with no check box at all is exit 2, not `ready (0 items)`', () => {
    const made = lab(FILES)
    for (const lines of [[], ['Nothing to tick here.', '', '- a plain list item', '- another']]) {
      const r = ready(made, lines)
      expect(r.status, r.stdout).toBe(2)
      expect(r.stdout).toBe('')
      expect(r.stderr).toBe('story-ready: the ## Done When section has no check boxes\n')
    }
  })

  it('a code span that starts with @ (a package name) is not an evidence path; a path that holds one is still read', () => {
    const made = lab(FILES)
    const r = ready(made, [
      '- [x] **DW-1** a',
      '  - → built `@acme/ui-kit` and `@acme/ui-kit/dist` and `@/src/a.mjs` with `docs/e.md`',
      '  - → and `src/@acme/gone.mjs`',
    ])
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['story-ready: missing: src/@acme/gone.mjs (DW-1)'])
    const ok = ready(made, ['- [x] **DW-1** a', '  - → `@acme/ui-kit` 3 passed'])
    expect(ok.status, ok.stdout + ok.stderr).toBe(0)
    expect(ok.lines).toEqual(['story-ready: ready (1 items)'])
  })
})

// ── story 106.21, DW-3: open questions between stories ───────────────────────

describe('story 106.21, DW-3: story-ready.mjs open-questions --epic <folder>', () => {
  /** An epic folder: stories (id -> the text of its `## Issues` section), and BATCHES.md text (null: no file). */
  function epic(stories, batches = null, name = '9-the-epic') {
    const dir = join(temp(), name)
    mkdirSync(join(dir, 'stories'), { recursive: true })
    for (const [id, issues] of Object.entries(stories)) {
      const text = `# Story ${id}: a story\n\n## Goal\n\nSomething.\n\n## Issues\n\n${issues}\n\n## What Didn't Work\n\nnone\n`
      writeFileSync(join(dir, 'stories', `STORY-${id}-a-story.md`), text)
    }
    if (batches !== null) writeFileSync(join(dir, 'BATCHES.md'), batches)
    return dir
  }
  const table = (...rows) => ['| Issue | Status | Fix |', '|-------|--------|-----|', ...rows.map(([a, b, c = 'Builder']) => `| ${a} | ${b} | ${c} |`)].join('\n')
  const BATCHES = '# Batches\n\n| # | Ruling |\n|---|---|\n| R3 | the loader is 9.1\'s |\n| R12 | another |\n'
  const asked = (dir, extra = []) => runScript(temp('kit-story-ready-cwd-'), ['open-questions', '--epic', dir, ...extra])
  const NONE = ['story-ready: no open questions between stories']

  it("the adopter's pair, unruled: each story's row names the other; both are listed, exit 1", () => {
    const dir = epic({
      '9.1': table(['9.2 draws the loader, this story calls it', 'Open']),
      '9.2': table(['the loader belongs to STORY-9.1', 'Open']),
    })
    const r = asked(dir)
    expect(r.status, r.stdout + r.stderr).toBe(1)
    expect(r.lines).toEqual([
      'story-ready: open question between STORY-9.1 and STORY-9.2: 9.2 draws the loader, this story calls it',
      'story-ready: open question between STORY-9.2 and STORY-9.1: the loader belongs to STORY-9.1',
    ])
    expect(r.stderr).toBe('')
  })

  it('ruled: a row with `Ruled: R<n>` whose `| R<n> |` row is in BATCHES.md passes; none: the fixed line, exit 0', () => {
    const dir = epic({ '9.1': table(['9.2 draws the loader', 'Open. Ruled: R3']), '9.2': table(['the loader belongs to 9.1', 'Open', 'Ruled: R12 (lead)']) }, BATCHES)
    const r = asked(dir)
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.lines).toEqual(NONE)
  })

  it.each([
    ['BATCHES.md has no row for that ruling', BATCHES, 'Open. Ruled: R4'],
    ['R1 is not the row of R12 or R13', BATCHES.replace('R3', 'R13'), 'Open. Ruled: R1'],
    ['a row of the text but not of the table is no ruling', `${BATCHES}\nR4 is mentioned here\n- **R4.** a bullet\n`, 'Open. Ruled: R4'],
    ['there is no BATCHES.md', null, 'Open. Ruled: R3'],
    ['the ruling is named without `Ruled:`', BATCHES, 'Open, see R3'],
  ])('unruled: %s', (_, batches, status) => {
    const r = asked(epic({ '9.1': table(['9.2 draws it', status]), '9.2': 'none' }, batches))
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['story-ready: open question between STORY-9.1 and STORY-9.2: 9.2 draws it'])
  })

  it('only a row whose status is Open counts: Closed, Fixed, Blocked and the template placeholder do not', () => {
    const dir = epic({
      '9.1': table(['9.2 draws it', 'Closed. Ruled: R3'], ['belongs to 9.2', 'Fixed'], ['belongs to 9.2', 'Blocked'], ['9.2 again', 'Open / Fixed / Blocked'], ['9.2 once more', 'open']),
      '9.2': 'none',
    })
    const r = asked(dir)
    expect(r.lines).toEqual(['story-ready: open question between STORY-9.1 and STORY-9.2: 9.2 once more'])
  })

  it('a bullet row reads `Status: Open`, with the lines that continue it; a Closed one does not count', () => {
    const dir = epic({
      '9.1': [
        '- The loader: 9.2 draws it and this story',
        '  calls it. Status: Open. Fix: a ruling.',
        '- Another one for 9.2. Status: Closed. Ruled: R3. Fix: done.',
        '- No status at all, 9.2 is named.',
        '- Third. Status: Open. Ruled: R3. Fix: ruled.',
        '  Names STORY-9.2 too.',
      ].join('\n'),
      '9.2': 'none',
    }, BATCHES)
    const r = asked(dir)
    expect(r.lines).toEqual(['story-ready: open question between STORY-9.1 and STORY-9.2: The loader: 9.2 draws it and this story calls it. Status: Open. Fix: a ruling.'])
  })

  it('a row that names two other stories is listed once for each; the text escapes a control character and ends at 200 characters', () => {
    const esc = String.fromCharCode(27)
    const long = `${esc}[31m 9.3 and 9.2 ${'x'.repeat(300)}`
    const dir = epic({ '9.1': table([long, 'Open']), '9.2': 'none', '9.3': 'none' })
    const r = asked(dir)
    const text = long.slice(0, 200).replace(esc, '\\x1b').trim()
    expect(r.stdout).not.toContain(esc)
    expect(r.lines).toEqual([
      `story-ready: open question between STORY-9.1 and STORY-9.2: ${text}…`,
      `story-ready: open question between STORY-9.1 and STORY-9.3: ${text}…`,
    ])
  })

  it('names: STORY-<x>.<y> or <x>.<y> of this epic and a story that is there; nothing else', () => {
    const dir = epic({
      '9.1': table(
        ['STORY-8.2 and 8.2 are another epic', 'Open'],
        ['9.7 has no story file', 'Open'],
        ['this is 9.1 itself', 'Open'],
        ['19.2 and 9.20 and 9.2.1 and v9.2 and x9.2', 'Open'],
        ['no story is named here', 'Open'],
        ['the end of a sentence: see 9.2.', 'Open'],
      ),
      '9.2': 'none',
    })
    const r = asked(dir)
    expect(r.lines).toEqual(['story-ready: open question between STORY-9.1 and STORY-9.2: the end of a sentence: see 9.2.'])
  })

  it('## Open questions is read like ## Issues; an Open row in any other section is not', () => {
    const dir = epic({ '9.1': 'none', '9.2': 'none' })
    const path = join(dir, 'stories', 'STORY-9.1-a-story.md')
    writeFileSync(path, `${readFileSync(path, 'utf8')}\n## Open questions\n\n${table(['belongs to 9.2', 'Open'])}\n`)
    const other = join(dir, 'stories', 'STORY-9.2-a-story.md')
    writeFileSync(other, `${readFileSync(other, 'utf8')}\n## Platform notes\n\n${table(['belongs to 9.1', 'Open'])}\n`)
    expect(asked(dir).lines).toEqual(['story-ready: open question between STORY-9.1 and STORY-9.2: belongs to 9.2'])
  })

  it('a story whose x differs from the folder number still counts by its own file names; no Issues anywhere: none', () => {
    const dir = epic({ '8.1': table(['8.2 draws it', 'Open']), '8.2': 'none' }, null, '08-live')
    expect(asked(dir).lines).toEqual(['story-ready: open question between STORY-8.1 and STORY-8.2: 8.2 draws it'])
    expect(asked(epic({ '9.1': 'none', '9.2': 'none' })).lines).toEqual(NONE)
  })

  it('needs no repo and no --story: a folder given relative to the working folder works too', () => {
    const dir = epic({ '9.1': table(['9.2 draws it', 'Open']), '9.2': 'none' })
    const r = runScript(dirname(dir), ['open-questions', '--epic', `./${dir.split('/').pop()}`])
    expect(r.status).toBe(1)
    expect(r.lines).toHaveLength(1)
  })

  it('cannot read: exit 2 with one stderr line and nothing on stdout', () => {
    const none = temp('kit-story-ready-empty-')
    const noStories = join(temp(), 'e')
    mkdirSync(noStories)
    const emptyStories = join(temp(), 'e')
    mkdirSync(join(emptyStories, 'stories'), { recursive: true })
    const badBatches = epic({ '9.1': 'none' })
    mkdirSync(join(badBatches, 'BATCHES.md'))
    const badStory = epic({ '9.1': 'none' })
    writeFileSync(join(badStory, 'stories', 'STORY-9.1-a-story.md'), Buffer.from([0x23, 0xff, 0xfe]))
    for (const dir of [join(none, 'nowhere'), noStories, emptyStories, badBatches, badStory]) {
      const r = asked(dir)
      expect(r.status, dir).toBe(2)
      expect(r.stdout).toBe('')
      expect(r.stderr.split('\n').filter(Boolean)).toHaveLength(1)
      expect(r.stderr).toContain('story-ready: ')
    }
  })

  it('arguments: no --epic, no value, a second --epic, --story with it, an extra word: exit 2 with the usage', () => {
    const dir = epic({ '9.1': 'none' })
    for (const args of [['open-questions'], ['open-questions', '--epic'], ['open-questions', '--epic', dir, '--epic', dir], ['open-questions', '--story', dir], ['open-questions', '--epic', dir, 'x'], ['open-questions', '--epic', '']]) {
      const r = runScript(dir, args)
      expect(r.status, JSON.stringify(args)).toBe(2)
      expect(r.stdout).toBe('')
      expect(r.stderr).toContain('usage: node .saen/story-ready.mjs --story <story file> [--base <ref>]')
      expect(r.stderr).toContain('       node .saen/story-ready.mjs open-questions --epic <epic folder>')
    }
  })

  it('main takes a system for open-questions too, and openQuestions is exported for local-gate.mjs', async () => {
    const mod = await import(pathToFileURL(SCRIPT).href)
    const dir = epic({ '9.1': table(['9.2 draws it', 'Open']), '9.2': 'none' })
    const out = []
    expect(await mod.main(['open-questions', '--epic', dir], { cwd: () => dir, out: (t) => out.push(t), err: () => {} })).toBe(1)
    expect(out.join('')).toBe('story-ready: open question between STORY-9.1 and STORY-9.2: 9.2 draws it\n')
    expect(mod.openQuestions(dir)).toEqual({ code: 1, lines: ['story-ready: open question between STORY-9.1 and STORY-9.2: 9.2 draws it'] })
    expect(mod.openQuestions(epic({ '9.1': 'none' }))).toEqual({ code: 0, lines: NONE })
  })
})

// ── story 107.1, DW-8: the approvals lines ───────────────────────────────────

describe('story 107.1, DW-8: story-ready prints the approvals verdict', () => {
  const S1 = 'aaaaaaaa-0000-4000-8000-000000000001'
  const STORY = ['# Story 9.1: a story', '', '## Screens and flow', '', 'No UI', '', '## Done When', '', '- [x] **DW-1** a thing', '      - → `docs/e.md`', ''].join('\n')
  const README = ['# Epic 9', '', '## Approvals', '', '- **Plan approved**: 2026-12-08, the owner: "approve the nine plan; ready to implement"', '- **UI approved**: not needed: no screens', '- **Ready to implement**: 2026-12-08, the owner: "approve the nine plan; ready to implement"', ''].join('\n')
  /** A repo whose epic 9 folder and settings are committed on main, the epic's first commit on `date`. */
  function epicLab(readme, settings = { approvals: { since: '2026-12-01' } }, date = '2026-12-05T12:00:00Z', exempt) {
    const lock = exempt ? { '.saen/process-kit.lock.json': JSON.stringify({ schemaVersion: 1, kitVersion: '1.8.1', layers: [], files: {}, approvalsExempt: exempt }) } : {}
    const made = lab({ ...FILES, ...lock, '.saen/process.json': JSON.stringify(settings), 'docs/epics/9-nine/README.md': readme, 'docs/epics/9-nine/stories/STORY-9.1-a-story.md': STORY })
    const amend = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '--amend', '--no-edit', '--date', date]
    const r = spawnSync('git', amend, { cwd: made.repo, encoding: 'utf8', env: { ...ENV, GIT_CONFIG_NOSYSTEM: '1', GIT_COMMITTER_DATE: date } })
    if (r.status !== 0) throw new Error(r.stderr)
    return { ...made, story: join(made.repo, 'docs/epics/9-nine/stories/STORY-9.1-a-story.md') }
  }
  const run = (made, extra = []) => runScript(made.repo, ['--story', made.story, ...extra])
  // kit 1.8.4 (story 110.7 DW-4): with no --transcript the words are read by hand; records that name no session and no
  // CLAUDE_CODE_SESSION_ID leave them unread. With no dated record, nothing is to be read and no line says so.
  const WORDS = "approvals: the owner's words were not checked (no session named, and no CLAUDE_CODE_SESSION_ID); " +
    'whether mockups are needed, and their order, were not checked'
  const RUN_THERE = "story-ready: run this in the session that holds the owner's answers, or give --transcript <its log>"

  it('not approved: the approvals lines and no ready line, no override offered, exit 1 (review B L2, L3)', () => {
    const r = run(epicLab('# Epic 9\n'))
    expect(r.status).toBe(1)
    expect(r.lines).toEqual([
      'approvals: Plan approved: missing',
      'approvals: UI approved: missing',
      'approvals: Ready to implement: missing',
      'story-ready: epic 9-nine is not approved for building. Show the owner the plan page with the one question "Approve the plan; ready to implement?", then record the answer under "## Approvals" in docs/epics/9-nine/README.md (docs/workflow/plan.md, "Approvals").',
      // Epic 112 (DW-4, R89): an approvals refusal ends with the owner-away words, the push ask before them (R118)
      'Send the owner one push notification now if this session has a tool for it, naming what waits, once for each wait, with no private text.',
      'Only the owner can pass this. Tell the owner in your next message with this line, then go on with the stories that are not blocked. Do not set SAEN_GUARD_OVERRIDE for the owner.',
    ])
    expect(r.stdout).not.toContain('ready (')
    expect(r.stdout).not.toContain('SAEN_GUARD_OVERRIDE=')
  })
  it('the override is the guard\'s: a free-text reason does not pass (R89), so the exit stays 1 and nothing is logged (review B L3)', () => {
    const made = epicLab('# Epic 9\n')
    const r = runScript(made.repo, ['--story', made.story], { env: { ...ENV, SAEN_GUARD_OVERRIDE: 'a reason' } })
    expect(r.status).toBe(1)
    expect(r.stdout).not.toContain('SAEN_GUARD_OVERRIDE=')
    expect(r.stdout).not.toContain('ready (')
  })
  it('a finding and an unapproved epic: the findings, the approvals lines, no ready line, exit 1', () => {
    const made = epicLab('# Epic 9\n')
    writeFileSync(made.story, STORY.replace('- [x]', '- [ ]'))
    const r = run(made)
    expect(r.status).toBe(1)
    expect(r.lines.slice(0, 2)).toEqual(['story-ready: unticked: DW-1', 'approvals: Plan approved: missing'])
    expect(r.stdout).not.toContain('ready (')
  })
  it('approvals settings in error: the refusal line without an override, exit 3, not 1 (review B L3)', () => {
    const made = epicLab('# Epic 9\n', { approvals: { since: 'not a date' } })
    const r = run(made)
    expect(r.status).toBe(3)
    expect(r.lines).toEqual([
      'approvals: settings in error: approvals.since: must be a real date, YYYY-MM-DD, found "not a date"',
      'story-ready: the approvals cannot be checked, so building is refused.',
    ])
  })
  it('approved records with no --transcript and no log to read: not checked, exit 1 with no guard layer, no ready line', () => {
    expect(run(epicLab(README))).toMatchObject({ status: 1, lines: [WORDS, RUN_THERE] })
  })
  it('with --transcript the words are checked', () => {
    const made = epicLab(README)
    const log = join(made.dir, `${S1}.jsonl`)
    const line = (text) => `${JSON.stringify({ type: 'user', origin: { kind: 'human' }, timestamp: '2026-12-08T10:00:00Z', message: { content: text } })}\n`
    writeFileSync(log, line('approve the nine plan; ready to implement'))
    expect(run(made, ['--transcript', log])).toMatchObject({ status: 0, lines: ['story-ready: ready (1 items)', 'approvals: approved'] })
    writeFileSync(log, line('something else'))
    const r = run(made, ['--transcript', log])
    expect(r.status).toBe(1)
    // no ready line for an unapproved epic (review B L2), so the records' lines come first, in the gate's order (plan,
    // ui, ready); both records quote the same words, and the words test is the first a message must pass (R7)
    expect(r.lines.slice(0, 2)).toEqual([
      `approvals: Plan approved: words not found in an owner message of session ${S1}`,
      `approvals: Ready to implement: words not found in an owner message of session ${S1}`,
    ])
    expect(r.lines[2]).toMatch(/^story-ready: epic 9-nine is not approved for building\. Show the owner the plan page /)
  })
  it('exempt, or off: exit 0; off prints nothing more', () => {
    // R17 (review C M3): the kit lock's approvalsExempt exempts the epic, not its date
    const why = "approvals: exempt (the kit lock's approvalsExempt lists it)"
    expect(run(epicLab('# Epic 9\n', {}, undefined, ['9-nine']))).toMatchObject({ status: 0, lines: ['story-ready: ready (1 items)', why] })
    expect(run(epicLab('# Epic 9\n', {}))).toMatchObject({ status: 0, lines: ['story-ready: ready (1 items)'] })
  })
})

// ── story 108.4, DW-1: with checks.ready off, no record is read ──────────────

describe('story 108.4, DW-1: with checks.ready off the READY check reads no check record', () => {
  const settingsOff = [
    null,
    { schemaVersion: 1, layers: ['core'] },
    { schemaVersion: 1, layers: ['core', 'guard'], checks: { ready: false } },
  ]
  for (const settings of settingsOff) {
    it(`settings ${JSON.stringify(settings)}: ready as before, and the reader is never called`, async () => {
      const made = lab(settings === null ? FILES : { ...FILES, '.saen/process.json': JSON.stringify(settings) })
      writeFileSync(made.story, storyText(['- [x] **DW-1** a', '  - → `docs/e.md`']))
      const mod = await import(pathToFileURL(SCRIPT).href)
      let reads = 0
      expect(typeof mod.SYSTEM.records?.readRecords).toBe('function') // the reader counted below is the one main uses
      const count = { readRecords: () => (reads += 1, []), stateDir: () => ((reads += 1), HOME) }
      const records = { ...mod.SYSTEM.records, ...count }
      const out = []
      const system = { cwd: () => made.repo, out: (t) => out.push(t), err: (t) => out.push(t), records }
      expect(await mod.main(['--story', made.story, '--base', 'main'], system)).toBe(0)
      expect(out.join('')).toBe('story-ready: ready (1 items)\n')
      expect(reads).toBe(0)
    })
  }
})

// ── story 119.8 DW-7 and DW-8: READY runs the spec check and needs each break-it item ticked with evidence ──

describe('119.8 DW-7: READY under the 1.9.8 rules', () => {
  const lock = (version) => `${JSON.stringify({ schemaVersion: 1, kitVersion: version, layers: ['core'], files: {} })}\n`
  const PATH = 'docs/epics/9-demo/stories/STORY-9.1-a.md'
  const story = ({ doneWhen = '- [x] **DW-1** it works (test: tests/a.test.mjs)\n      - → 1 passed', breaks = null, risk = 'none' } = {}) => [
    '# STORY-9.1: a', '', `**Model**: ${risk === 'none' ? 'sonnet' : 'opus (the sign-in code path)'}`, `**Risk**: ${risk}`, '',
    '## Goal', '', 'Return one.', '', '## Tasks', '', '- **T1** it (~30 min). Files: `src/a.mjs`. Meets: DW-1.', '',
    '## Done When', '', doneWhen, '', ...(breaks === null ? [] : ['## Break-it list', '', ...breaks, '']),
    '## Files', '', '- Create: `src/a.mjs`', '',
  ].join('\n')
  const TICKED = ['- [x] **B-1** empty: refused.', '  - → the empty case passes', '- [x] **B-2** a link: refused.', '  - → the link case passes',
    '- [x] **B-3** huge: refused.', '  - → the size case passes']
  /** A repo whose main holds the kit lock `version` and the story; READY run on it. */
  function readyOn(text, version = '1.9.8', extra = {}) {
    const made = lab({ '.saen/process-kit.lock.json': lock(version), [PATH]: text, ...extra })
    return runScript(made.repo, ['--story', join(made.repo, PATH)])
  }

  it('a tight story with every item and break-it item ticked with evidence: ready', () => {
    expect(readyOn(story())).toMatchObject({ status: 0, lines: ['story-ready: ready (1 items)'] })
    expect(readyOn(story({ risk: 'risky — auth', breaks: TICKED }))).toMatchObject({ status: 0, lines: ['story-ready: ready (1 items)'] })
  })
  it('a break-it item unticked, or ticked with no evidence line: refused, named', () => {
    const breaks = ['- [x] **B-1** empty: refused.', '  - → the empty case passes', '- [ ] **B-2** a link: refused.', '- [x] **B-3** huge: refused.', '  a note, no evidence']
    const r = readyOn(story({ risk: 'risky — auth', breaks }))
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['story-ready: break-it item B-2: unticked', 'story-ready: break-it item B-3: no evidence'])
  })
  it('B-9: a story added after Ready with a bare (test) item: READY refused by the spec check', () => {
    const r = readyOn(story({ doneWhen: '- [x] **DW-1** it works (test)\n      - → 1 passed' }))
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['story-ready: spec: STORY-9.1 Done When: DW-1: names no evidence: (test: <path>), (screenshot: <path>), (log line: <text>), (live row R<n>) or (manual: <text>)'])
  })
  it('a risky story with too few break-it items, and a story file in no commit: refused', () => {
    const few = readyOn(story({ risk: 'risky — auth', breaks: TICKED.slice(0, 2) }))
    expect(few.lines).toEqual(['story-ready: spec: STORY-9.1 Break-it list: 1 items: a risky story has at least 3'])
    const made = lab({ '.saen/process-kit.lock.json': lock('1.9.8'), 'docs/epics/9-demo/README.md': '# 9\n' })
    mkdirSync(join(made.repo, 'docs/epics/9-demo/stories'), { recursive: true })
    writeFileSync(join(made.repo, PATH), story())
    const r = runScript(made.repo, ['--story', join(made.repo, PATH)])
    expect(r.status).toBe(1)
    expect(r.lines).toEqual([expect.stringMatching(/^story-ready: spec: STORY-9\.1 file: no story file at [0-9a-f]{12}$/)])
  })
})

describe('119.8 DW-8: READY under the 1.9.7 rules keeps them', () => {
  it('the same loose story, with no 1.9.8 lock on the default ref: ready', () => {
    const made = lab({ '.saen/process-kit.lock.json': `${JSON.stringify({ schemaVersion: 1, kitVersion: '1.9.7', layers: ['core'], files: {} })}\n`,
      'docs/epics/9-demo/stories/STORY-9.1-a.md': ['# STORY-9.1', '', '## Done When', '', '- [x] **DW-1** it works (test)', '  - → ran', '',
        '## Break-it list', '', '- [ ] **B-1** not ticked', ''].join('\n') })
    expect(runScript(made.repo, ['--story', join(made.repo, 'docs/epics/9-demo/stories/STORY-9.1-a.md')])).toMatchObject({ status: 0, lines: ['story-ready: ready (1 items)'] })
  })
})

// ── story 119.20 DW-11 (A2-M26, ruling R13): a story added after Ready that sets a limit owes a design attack ──

describe('119.20 DW-11, B-12: an added story that sets a limit or accepts a numbered risk owes a design attack before READY', () => {
  const GATE = () => import(pathToFileURL(join(REPO, 'kit', 'core', '.saen', 'rereview-gate.mjs')).href)
  const REC = () => import(pathToFileURL(join(REPO, 'kit', 'core', '.saen', 'review-record.mjs')).href)
  const DIR = 'docs/epics/9-demo'
  const lock = (version) => `${JSON.stringify({ schemaVersion: 1, kitVersion: version, layers: ['core'], files: {} })}\n`
  const story = (id, done = 'it returns one', extra = []) => [
    `# STORY-${id}: a`, '', '**Model**: sonnet', '**Risk**: none', '', '## Goal', '', 'Return one.', '', '## Tasks', '',
    '- **T1** it (~30 min). Files: `src/a.mjs`. Meets: DW-1.', '', '## Done When', '', `- [x] **DW-1** ${done} (test: tests/a.test.mjs)`,
    '      - → 1 passed', '', '## Files', '', '- Create: `src/a.mjs`', '', ...extra,
  ].join('\n')
  const BATCHES = ['# Epic 9: batches', '', '## Lead rulings', '', '- R4: the limit is accepted.', '', '## Limits shared across stories', '',
    '| Limit | Value | The test that pins it |', '|---|---|---|', '| Fail-before limit | 10 min | `tests/a.test.mjs` |', ''].join('\n')
  /** A repo under `version` whose epic's Ready record is committed with story 9.1; story 9.2 (`text`) committed after it. */
  function added(text, { version = '1.9.8', batches = BATCHES } = {}) {
    const made = lab({ '.saen/process-kit.lock.json': lock(version), [`${DIR}/BATCHES.md`]: BATCHES,
      [`${DIR}/README.md`]: '# 9\n\n## Approvals\n\n- **Ready to implement**: 2026-12-20, the owner: "yes, ready to implement"\n',
      [`${DIR}/stories/STORY-9.1-a.md`]: story('9.1', 'a 90 s limit') })
    const path = join(made.repo, DIR, 'stories', 'STORY-9.2-b.md')
    writeFileSync(path, text)
    writeFileSync(join(made.repo, DIR, 'BATCHES.md'), batches)
    git(made.repo, 'add', '-A')
    git(made.repo, 'commit', '-q', '-m', 'story 9.2 after Ready')
    return { ...made, path, head: git(made.repo, 'rev-parse', 'HEAD') }
  }
  const owed = (made) => `design attack owed: story 9.2 was added after Ready and sets a limit or accepts a numbered risk: ` +
    `node .saen/review-record.mjs start --kind design-attack --epic 9-demo --commit ${made.head.slice(0, 12)}`

  it('B-12: a fix story added after Ready whose Done When says a 90 s limit: READY refused; a design attack on a commit holding it: READY passes', async () => {
    const made = added(story('9.2', 'it stops after a 90 s limit'))
    const refused = runScript(made.repo, ['--story', made.path])
    expect([refused.status, refused.lines]).toEqual([1, [owed(made)]])
    const R = await REC()
    const system = { ...R.SYSTEM, stateDir: () => process.env.SAEN_STATE_DIR, cwd: () => made.repo, out: () => {}, err: () => {} }
    let id = ''
    expect(await R.main(['start', '--kind', 'design-attack', '--epic', '9-demo', '--commit', made.head], { ...system, out: (t) => (id += t) })).toBe(0)
    expect(await R.main(['done', '--id', id.trim().split('\n').at(-1), '--findings', 'none'], system)).toBe(0)
    expect(runScript(made.repo, ['--story', made.path])).toMatchObject({ status: 0, lines: ['story-ready: ready (1 items)'] })
  })
  it('B-12: an added story with no number and unit, no limit row and no ruling: no attack owed; the story at Ready owes none either', async () => {
    const made = added(story('9.2'))
    expect(runScript(made.repo, ['--story', made.path])).toMatchObject({ status: 0, lines: ['story-ready: ready (1 items)'] })
    const G = await GATE()
    expect(G.attackOwed(made.repo, null, join(made.repo, DIR, 'stories', 'STORY-9.1-a.md'), 'HEAD')).toEqual([]) // in the Ready commit's tree
  })
  it('each trigger: a unit in the Risk line, accepted risk, a ruling of BATCHES.md, a new limits row naming its test; not under 1.9.7', async () => {
    const G = await GATE()
    const cases = [
      story('9.2').replace('**Risk**: none', '**Risk**: risky — a 64 KiB cap'),
      story('9.2', 'it works', ['## Notes', '', 'An accepted risk: the cache.', '']),
      story('9.2', 'it follows R4'),
    ]
    for (const text of cases) {
      const made = added(text)
      expect(G.attackOwed(made.repo, null, made.path, 'HEAD'), text).toEqual([owed(made)])
    }
    const row = added(story('9.2'), { batches: BATCHES.replace('| Fail-before limit |', '| New cap | 5 | `src/a.mjs` |\n| Fail-before limit |') })
    expect(G.attackOwed(row.repo, null, row.path, 'HEAD')).toEqual([owed(row)])
    const names = added(story('9.2', 'it names R9 and 5 apples'))
    expect(G.attackOwed(names.repo, null, names.path, 'HEAD')).toEqual([]) // R9 is no ruling of BATCHES.md; 5 apples is no unit
    const old = added(story('9.2', 'it stops after a 90 s limit'), { version: '1.9.7' })
    expect(G.attackOwed(old.repo, null, old.path, 'HEAD')).toEqual([])
  })
})
