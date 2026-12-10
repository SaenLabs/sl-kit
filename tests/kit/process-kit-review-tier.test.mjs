/**
 * process-kit-review-tier.test.mjs — story 106.13: review tiers, `kit/core/.saen/review-tier.mjs`, and the kit's PR
 * template `kit/core/docs/epics/_pr-template.md`. (`local-gate.mjs pr-check` is tested in process-kit-local-gate.)
 *
 * Each case makes a real git repo in a temporary folder, with an empty temporary home folder: a `main` with the
 * repo's settings, then a `story` branch with the changes. The script runs with node in the repo, as a lead runs it:
 * `node .saen/review-tier.mjs --base main`. The rule table imports the script's pathTier and versionOnly.
 *
 * KIT_REVIEW_TIER_SCRIPT can name another copy of the script (to show these tests failing on a broken one).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_REVIEW_TIER_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'review-tier.mjs')
const TEMPLATE = join(REPO, 'kit', 'core', 'docs', 'epics', '_pr-template.md')
const GITHUB_TEMPLATE = join(REPO, '.github', 'pull_request_template.md')
const DEFAULTS = { tierA: [], rules: ['docs/WORKFLOW.md', 'docs/workflow/**', 'docs/process/**', '.saen/**', 'CLAUDE.md', '.claude/agents/**'] } // review C M5 (R57)

// ── helpers ──────────────────────────────────────────────────────────────────

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-review-tier-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}

const HOME = temp('kit-review-tier-home-')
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

const json = (value) => `${JSON.stringify(value, null, 2)}\n`
const PACKAGE = { name: 'demo', version: '1.0.0', scripts: { test: 'vitest run' } }
const LOCK = { name: 'demo', version: '1.0.0', lockfileVersion: 3, packages: { '': { name: 'demo', version: '1.0.0' }, 'node_modules/x': { version: '2.0.0' } } }

/**
 * A repo with `base` (path -> text) committed on main, then a `story` branch with `change` applied: a text writes the
 * file, null deletes it, { from } renames. `settings` is the repo's .saen/process.json text or value.
 */
class Lab {
  constructor({ base = {}, settings = { schemaVersion: 1 } } = {}) {
    this.repo = join(temp(), 'repo')
    mkdirSync(this.repo)
    git(this.repo, 'init', '-q', '-b', 'main')
    const all = { 'README.md': 'readme\n', 'src/a.mjs': 'a\n', 'package.json': json(PACKAGE), 'package-lock.json': json(LOCK), ...base }
    all['.saen/process.json'] = typeof settings === 'string' ? settings : json(settings)
    for (const [path, text] of Object.entries(all)) this.write(path, text)
    git(this.repo, 'add', '-A')
    git(this.repo, 'commit', '-q', '-m', 'base')
    git(this.repo, 'checkout', '-q', '-b', 'story')
  }

  write(path, text) {
    mkdirSync(dirname(join(this.repo, path)), { recursive: true })
    writeFileSync(join(this.repo, path), text)
  }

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

  run(args = ['--base', 'main']) {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: this.repo, encoding: 'utf8', env: ENV, timeout: 30_000 })
    expect(r.error, 'the script ended on its own').toBeUndefined()
    expect(r.stderr, 'the script loads').not.toMatch(/Cannot find module|ERR_MODULE_NOT_FOUND|SyntaxError: |at file:\/\//)
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, lines: r.stdout.split('\n').filter(Boolean) }
  }
}

const load = () => import(pathToFileURL(SCRIPT).href)

// ── DW-1: what it prints, and its exit codes ─────────────────────────────────

describe('story 106.13, DW-1: review-tier.mjs prints the tier and the paths that set it', () => {
  it('prints `tier: <X>` then one because line per path of that tier, in path order; exit 0', () => {
    const r = new Lab().change({ 'src/b.mjs': 'b\n', 'src/a.mjs': 'changed\n', 'README.md': 'more\n' }).run()
    expect(r.status, r.stderr).toBe(0)
    expect(r.lines).toEqual(['tier: B', 'because: src/a.mjs (code)', 'because: src/b.mjs (code)'])
    expect(r.stderr).toBe('')
  })

  it('at most 20 because lines, then `because: … and <k> more (…)`', () => {
    const many = Object.fromEntries(Array.from({ length: 23 }, (_, i) => [`src/f${String(i).padStart(2, '0')}.mjs`, 'x\n']))
    const r = new Lab().change(many).run()
    expect(r.status).toBe(0)
    expect(r.lines).toHaveLength(22)
    expect(r.lines[0]).toBe('tier: B')
    expect(r.lines[20]).toBe('because: src/f19.mjs (code)')
    expect(r.lines[21]).toBe('because: … and 3 more (run with --paths <file> to list all 23)')
  })

  it('R57 M2: --paths <file> writes every path of the tier, one per line, past the 20 on the screen', () => {
    const many = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`src/f${String(i).padStart(2, '0')}.mjs`, 'x\n']))
    const lab = new Lab().change({ ...many, 'README.md': 'more\n' })
    const list = join(temp(), 'paths.txt')
    const r = lab.run(['--base', 'main', '--paths', list])
    expect(r.status, r.stderr).toBe(0)
    expect(r.lines).toHaveLength(22)
    expect(r.lines[21]).toBe(`because: … and 5 more (all 25 in ${list})`)
    expect(readFileSync(list, 'utf8')).toBe(Object.keys(many).map((path) => `${path}\n`).join(''))
  })

  it('R57 M2: without --paths the capped line says how to list them all', () => {
    const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`src/f${String(i).padStart(2, '0')}.mjs`, 'x\n']))
    const r = new Lab().change(many).run()
    expect(r.lines[21]).toBe('because: … and 1 more (run with --paths <file> to list all 21)')
  })

  it('R57 M2: --paths writes the list also when it is short, and refuses a link', () => {
    const lab = new Lab().change({ 'src/b.mjs': 'b\n' })
    const dir = temp()
    const list = join(dir, 'paths.txt')
    expect(lab.run(['--base', 'main', '--paths', list]).lines).toEqual(['tier: B', 'because: src/b.mjs (code)'])
    expect(readFileSync(list, 'utf8')).toBe('src/b.mjs\n')
    const link = join(dir, 'link.txt')
    symlinkSync(join(dir, 'elsewhere.txt'), link)
    const r = lab.run(['--base', 'main', '--paths', link])
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('is a link or not a regular file')
    expect(existsSync(join(dir, 'elsewhere.txt'))).toBe(false)
  })

  it.each([
    ['no arguments', []],
    ['an unknown option', ['--bass', 'main']],
    ['--base without a value', ['--base']],
    ['a base that is an option (`--output=x`)', ['--base', '--output=x']],
    ['a base with a space', ['--base', 'main x']],
    ['an extra argument', ['--base', 'main', 'x']],
  ])('bad arguments: %s, exit 2, git never sees them', (_, args) => {
    const lab = new Lab()
    const r = lab.run(args)
    expect(r.status).toBe(2)
    expect(r.stdout).toBe('')
    expect(r.stderr).toContain('review-tier: the arguments are missing, unknown or badly shaped')
    expect(existsSync(join(lab.repo, 'x')), 'no file written by a --output option').toBe(false)
  })

  it('a base that is no commit: exit 2, named', () => {
    const r = new Lab().change({ 'src/b.mjs': 'b\n' }).run(['--base', 'no-such-branch'])
    expect(r.status).toBe(2)
    expect(r.stderr).toBe('review-tier: no-such-branch is not a commit in this repo\n')
  })

  it('settings in error at the merge base: exit 3, each error named', () => {
    const r = new Lab({ settings: { schemaVersion: 1, reviewTiers: { tierA: 'src/**' } } }).change({ 'src/b.mjs': 'b\n' }).run()
    expect(r.status).toBe(3)
    expect(r.stdout).toBe('')
    expect(r.stderr).toMatch(/^review-tier: the settings at the merge base are in error: .*reviewTiers\.tierA/)
  })

  it('settings that are not JSON at the merge base: exit 3', () => {
    const r = new Lab({ settings: '{ not json' }).change({ 'src/b.mjs': 'b\n' }).run()
    expect(r.status).toBe(3)
    expect(r.stderr).toContain('review-tier: the settings at the merge base are in error: .saen/process.json is not valid JSON')
  })

  it('a path with a control or a direction character is printed escaped', () => {
    const r = new Lab().change({ 'src/bad\u001b[31m.mjs': 'x\n', 'src/rtl‮.mjs': 'y\n' }).run()
    expect(r.status).toBe(0)
    expect(r.lines).toEqual(['tier: B', 'because: src/bad\\x1b[31m.mjs (code)', 'because: src/rtl\\u202e.mjs (code)'])
  })

  it('on a system that is not Linux or macOS: exit 3', async () => {
    const { main } = await load()
    const said = []
    const system = { platform: 'win32', cwd: () => REPO, out: (t) => said.push(t), err: (t) => said.push(t) }
    expect(await main(['--base', 'main'], system)).toBe(3)
    expect(said.join('')).toBe('review-tier: this runs on Linux and macOS only\n')
  })

  it('importing the script runs nothing', async () => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(SCRIPT).href)})`], { cwd: REPO, encoding: 'utf8', env: ENV })
    expect(r.status).toBe(0)
    expect(r.stdout + r.stderr).toBe('')
  })
})

// ── DW-2: the rules ──────────────────────────────────────────────────────────

describe('story 106.13, DW-2: the rules, highest first (a table)', () => {
  const tiers = { tierA: ['src/auth/**', 'db/*.sql'], rules: DEFAULTS.rules }
  it.each([
    ['src/auth/login.mjs', 'A', 'reviewTiers.tierA: src/auth/**'],
    ['db/001.sql', 'A', 'reviewTiers.tierA: db/*.sql'],
    ['src/auth/NOTES.md', 'A', 'reviewTiers.tierA: src/auth/**'], // Markdown, but tier A first
    ['docs/epics/12-x/stories/STORY-12.1-a.md', 'A', 'epic story'],
    ['docs/epics/12-x/stories/deep/note.txt', 'A', 'epic story'],
    ['docs/WORKFLOW.md', 'B', 'reviewTiers.rules: docs/WORKFLOW.md'],
    ['docs/process/RULES.md', 'B', 'reviewTiers.rules: docs/process/**'],
    ['.saen/process.json', 'B', 'reviewTiers.rules: .saen/**'],
    ['.saen/CHANGELOG.md', 'B', 'reviewTiers.rules: .saen/**'], // a rule file before a version file
    ['docs/workflow/build.md', 'B', 'reviewTiers.rules: docs/workflow/**'], // review C M5: the kit's own rule files
    ['CLAUDE.md', 'B', 'reviewTiers.rules: CLAUDE.md'],
    ['.claude/agents/sl-reviewer.md', 'B', 'reviewTiers.rules: .claude/agents/**'],
    ['src/a.mjs', 'B', 'code'],
    ['README.txt', 'B', 'code'],
    ['docs/epics/12-x/BATCHES.md', 'C', 'docs only'],
    ['README.md', 'C', 'docs only'],
    ['docs/Guide.MD', 'C', 'docs only'],
    ['CHANGELOG.md', 'C', 'version'],
    ['packages/x/CHANGELOG.md', 'C', 'version'],
  ])('%s gives tier %s (%s)', async (path, tier, rule) => {
    const { pathTier } = await load()
    expect(pathTier(path, tiers)).toEqual({ tier, rule })
  })

  it('package.json and package-lock.json: C (version) only when the change is a version change, else B (code)', async () => {
    const { pathTier } = await load()
    expect(pathTier('package.json', DEFAULTS, () => true)).toEqual({ tier: 'C', rule: 'version' })
    expect(pathTier('package-lock.json', DEFAULTS, () => true)).toEqual({ tier: 'C', rule: 'version' })
    expect(pathTier('package.json', DEFAULTS, () => false)).toEqual({ tier: 'B', rule: 'code' })
    expect(pathTier('src/version.mjs', DEFAULTS, () => true)).toEqual({ tier: 'B', rule: 'code' })
  })

  const bump = (value, mutate) => {
    const copy = structuredClone(value)
    mutate(copy)
    return json(copy)
  }
  it.each([
    ['package.json', 'the version only', json(PACKAGE), bump(PACKAGE, (p) => (p.version = '1.1.0')), true],
    ['package.json', 'the version and a script', json(PACKAGE), bump(PACKAGE, (p) => { p.version = '1.1.0'; p.scripts.lint = 'x' }), false],
    ['package.json', 'a version added where there was none', json({ name: 'demo' }), json({ name: 'demo', version: '1.0.0' }), true],
    ['package-lock.json', 'both root versions', json(LOCK), bump(LOCK, (l) => { l.version = '1.1.0'; l.packages[''].version = '1.1.0' }), true],
    ['package-lock.json', 'a dependency version', json(LOCK), bump(LOCK, (l) => (l.packages['node_modules/x'].version = '2.0.1')), false],
    ['package-lock.json', 'the root version and a dependency', json(LOCK), bump(LOCK, (l) => { l.version = '1.1.0'; l.packages['node_modules/x'].version = '2.0.1' }), false],
    ['package.json', 'a file that is not JSON on one side', json(PACKAGE), '{ "version": ', false],
    ['package.json', 'JSON that is no object', '[1]\n', '[2]\n', false],
    ['src/package.json.mjs', 'another file name', json(PACKAGE), bump(PACKAGE, (p) => (p.version = '1.1.0')), false],
  ])('versionOnly(%s): %s -> %s', async (path, _, before, after, expected) => {
    const { versionOnly } = await load()
    expect(versionOnly(path, before, after)).toBe(expected)
  })

  it('in a repo: a release commit (versions and CHANGELOG.md) is C, each path with its rule', () => {
    const r = new Lab()
      .change({
        'package.json': bump(PACKAGE, (p) => (p.version = '1.1.0')),
        'package-lock.json': bump(LOCK, (l) => { l.version = '1.1.0'; l.packages[''].version = '1.1.0' }),
        'CHANGELOG.md': '# 1.1.0\n',
        'docs/guide.md': 'guide\n',
      })
      .run()
    expect(r.lines).toEqual(['tier: C', 'because: CHANGELOG.md (version)', 'because: docs/guide.md (docs only)', 'because: package-lock.json (version)', 'because: package.json (version)'])
  })

  it('in a repo: a story file gives A, above code', () => {
    const r = new Lab().change({ 'docs/epics/3-x/stories/STORY-3.1-a.md': 'story\n', 'src/b.mjs': 'b\n' }).run()
    expect(r.lines).toEqual(['tier: A', 'because: docs/epics/3-x/stories/STORY-3.1-a.md (epic story)'])
  })

  it('in a repo: a tierA pattern of the settings gives A', () => {
    const settings = { schemaVersion: 1, reviewTiers: { tierA: ['src/auth/**'] } }
    const r = new Lab({ settings, base: { 'src/auth/a.mjs': 'a\n' } }).change({ 'src/auth/a.mjs': 'changed\n', 'README.md': 'x\n' }).run()
    expect(r.lines).toEqual(['tier: A', 'because: src/auth/a.mjs (reviewTiers.tierA: src/auth/**)'])
  })

  it('break-it: a tier-A file renamed to a Markdown name: both paths count, A', () => {
    const settings = { schemaVersion: 1, reviewTiers: { tierA: ['src/auth/**'] } }
    const r = new Lab({ settings, base: { 'src/auth/a.mjs': 'a\n' } }).change({ 'docs/a.md': { from: 'src/auth/a.mjs' } }).run()
    expect(r.lines).toEqual(['tier: A', 'because: src/auth/a.mjs (reviewTiers.tierA: src/auth/**)'])
  })

  it('break-it: package.json with its version and one scripts entry changed is B, not C', () => {
    const r = new Lab().change({ 'package.json': bump(PACKAGE, (p) => { p.version = '1.1.0'; p.scripts.test = 'other' }) }).run()
    expect(r.lines).toEqual(['tier: B', 'because: package.json (code)'])
  })

  it('a package.json added or deleted is no version change: B', () => {
    expect(new Lab().change({ 'packages/y/package.json': json(PACKAGE) }).run().lines).toEqual(['tier: B', 'because: packages/y/package.json (code)'])
    expect(new Lab().change({ 'package.json': null }).run().lines).toEqual(['tier: B', 'because: package.json (code)'])
  })
})

// ── DW-3: the default settings ───────────────────────────────────────────────

describe('story 106.13, DW-3: with the default settings', () => {
  it('a README-only diff is C', () => {
    expect(new Lab().change({ 'README.md': 'new\n' }).run().lines).toEqual(['tier: C', 'because: README.md (docs only)'])
  })

  it('a docs/WORKFLOW.md-only diff is B (rule files are at least B)', () => {
    const r = new Lab({ base: { 'docs/WORKFLOW.md': 'w\n' } }).change({ 'docs/WORKFLOW.md': 'changed\n' }).run()
    expect(r.lines).toEqual(['tier: B', 'because: docs/WORKFLOW.md (reviewTiers.rules: docs/WORKFLOW.md)'])
  })

  it('review C M5: a change to only docs/workflow/*.md, CLAUDE.md or an agent file is B (the kit\'s own rule files)', () => {
    for (const [path, rule] of [['docs/workflow/build.md', 'docs/workflow/**'], ['CLAUDE.md', 'CLAUDE.md'], ['.claude/agents/sl-reviewer.md', '.claude/agents/**']]) {
      const r = new Lab({ base: { [path]: 'w\n' } }).change({ [path]: 'changed\n' }).run()
      expect(r.lines, path).toEqual(['tier: B', `because: ${path} (reviewTiers.rules: ${rule})`])
    }
  })

  it('a .saen/process.json change is B', () => {
    const r = new Lab().change({ '.saen/process.json': json({ schemaVersion: 1, integrationBranch: 'x' }) }).run()
    expect(r.lines).toEqual(['tier: B', 'because: .saen/process.json (reviewTiers.rules: .saen/**)'])
  })

  it('any .mjs change is B', () => {
    expect(new Lab().change({ 'scripts/tool.mjs': 'x\n' }).run().lines).toEqual(['tier: B', 'because: scripts/tool.mjs (code)'])
  })

  it('an empty diff is C with `because: no changed path (docs only)`', () => {
    const r = new Lab().change({}).run()
    expect(r.status).toBe(0)
    expect(r.lines).toEqual(['tier: C', 'because: no changed path (docs only)'])
  })
})

// ── DW-4: the settings come from the merge base ──────────────────────────────

describe("story 106.13, DW-4: reviewTiers is read from the merge base's committed settings", () => {
  it('break-it: a branch that empties tierA in its own settings still gets the base tier A', () => {
    const settings = { schemaVersion: 1, reviewTiers: { tierA: ['src/**'] } }
    const r = new Lab({ settings })
      .change({ '.saen/process.json': json({ schemaVersion: 1, reviewTiers: { tierA: [] } }), 'src/a.mjs': 'changed\n' })
      .run()
    expect(r.lines).toEqual(['tier: A', 'because: src/a.mjs (reviewTiers.tierA: src/**)'])
  })

  it('a branch that empties rules in its own settings still gets B for a rule file', () => {
    const r = new Lab({ base: { 'docs/process/RULES.md': 'r\n' } })
      .change({ '.saen/process.json': json({ schemaVersion: 1, reviewTiers: { rules: [] } }), 'docs/process/RULES.md': 'changed\n' })
      .run()
    expect(r.lines).toEqual(['tier: B', 'because: .saen/process.json (reviewTiers.rules: .saen/**)', 'because: docs/process/RULES.md (reviewTiers.rules: docs/process/**)'])
  })

  it("a branch's settings in error do not count; the merge base's good settings do", () => {
    const r = new Lab().change({ '.saen/process.json': '{ broken', 'README.md': 'x\n' }).run()
    expect(r.status).toBe(0)
    expect(r.lines).toEqual(['tier: B', 'because: .saen/process.json (reviewTiers.rules: .saen/**)'])
  })

  it('the merge base, not the base tip: a commit the base gained later does not count', () => {
    const lab = new Lab().change({ 'README.md': 'x\n' })
    git(lab.repo, 'checkout', '-q', 'main')
    lab.write('src/later.mjs', 'later\n')
    git(lab.repo, 'add', '-A')
    git(lab.repo, 'commit', '-q', '-m', 'later on main')
    git(lab.repo, 'checkout', '-q', 'story')
    expect(lab.run().lines).toEqual(['tier: C', 'because: README.md (docs only)'])
  })
})

// ── DW-6: the PR templates ───────────────────────────────────────────────────

describe("story 106.13, DW-6: the kit's PR template and sl-kit's own carry the Review tier line", () => {
  const LINE = 'Review tier: <A|B|C> — <reason>'
  it('the kit template has the line once, and the three sentences', () => {
    const text = readFileSync(TEMPLATE, 'utf8')
    expect(text.split('\n').filter((l) => l === LINE)).toHaveLength(1)
    expect(text).toContain('The lead may raise the tier, never lower it.')
    expect(text).toContain('Rule files are at least tier B.')
    expect(text).toContain(
      'A Must finding of a tier-B review raises this PR to tier A once: write "Review tier: A — raised from B: <finding>"; the tier-A review is not raised again.',
    )
  })

  it("sl-kit's .github/pull_request_template.md has the line", () => {
    expect(readFileSync(GITHUB_TEMPLATE, 'utf8').split('\n').filter((l) => l === LINE)).toHaveLength(1)
  })
})

// ── DW-7: the size ───────────────────────────────────────────────────────────

describe('story 106.13, DW-7: review-tier.mjs is a small file', () => {
  it('at most 500 lines and 40,960 bytes', () => {
    const text = readFileSync(SCRIPT, 'utf8')
    expect(text.split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(statSync(SCRIPT).size).toBeLessThanOrEqual(40_960)
  })
})
