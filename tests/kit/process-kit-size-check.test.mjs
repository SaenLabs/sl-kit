/**
 * process-kit-size-check.test.mjs — story 106.21: the file-size limit as a check, `kit/core/.saen/size-check.mjs`.
 * (`local-gate.mjs` running it on a push is tested in process-kit-local-gate.)
 *
 * Each case makes a real git repo in a temporary folder, with an empty temporary home folder: a `main` with the
 * repo's settings and files, then, where a case needs a base, a `story` branch with the changes. The script runs with
 * node in the repo, as a person runs it: `node .saen/size-check.mjs check [--base main]`. The limit is 10 lines, so
 * the cases around the limit are 9, 10 and 11 lines.
 *
 * KIT_SIZE_CHECK_SCRIPT can name another copy of the script (to show these tests failing on a missing or broken one).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_SIZE_CHECK_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'size-check.mjs')

// ── helpers ──────────────────────────────────────────────────────────────────

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-size-check-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}

const HOME = temp('kit-size-check-home-')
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
/** A text of `n` lines. */
const rows = (n) => 'x\n'.repeat(n)
const BASELINE = '.saen/size-baseline.json'

/**
 * A repo with `files` (path -> text) and its settings committed on `main`. `sizeLimit` is the settings' sizeLimit
 * (undefined leaves the key out); `settings` replaces the whole settings text or value.
 */
class Lab {
  constructor(options = {}) {
    const { files = {}, settings } = options
    const sizeLimit = 'sizeLimit' in options ? options.sizeLimit : { lines: 10 }
    this.repo = join(temp(), 'repo')
    mkdirSync(this.repo)
    git(this.repo, 'init', '-q', '-b', 'main')
    const value = settings ?? { schemaVersion: 1, ...(sizeLimit === undefined ? {} : { sizeLimit }) }
    this.write('.saen/process.json', typeof value === 'string' ? value : json(value))
    this.write('README.md', 'readme\n')
    for (const [path, text] of Object.entries(files)) this.write(path, text)
    git(this.repo, 'add', '-A')
    git(this.repo, 'commit', '-q', '-m', 'base')
  }

  write(path, text) {
    mkdirSync(dirname(join(this.repo, path)), { recursive: true })
    writeFileSync(join(this.repo, path), text)
    return this
  }

  /** Starts the `story` branch from main. */
  branch() {
    git(this.repo, 'checkout', '-q', '-b', 'story')
    return this
  }

  commit(message = 'change') {
    git(this.repo, 'add', '-A')
    git(this.repo, 'commit', '-q', '--allow-empty', '-m', message)
    return this
  }

  run(args = ['check'], { cwd = this.repo, env = ENV } = {}) {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8', env, timeout: 30_000 })
    expect(r.error, 'the script ended on its own').toBeUndefined()
    expect(r.stderr, 'the script loads').not.toMatch(/Cannot find module|ERR_MODULE_NOT_FOUND|SyntaxError: |at file:\/\//)
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, lines: r.stdout.split('\n').filter(Boolean) }
  }
}

const load = () => import(pathToFileURL(SCRIPT).href)
const OK = (k, limit = 10) => `size-check: ok (${k} files checked, limit ${limit})`

// ── DW-1: the limit ──────────────────────────────────────────────────────────

describe('story 106.21, DW-1: a tracked file over sizeLimit.lines is a finding', () => {
  it.each([
    ['limit-2 lines: no word at all', 8, 0, []],
    ['limit-1 lines: passes, with a warning', 9, 0, ['size-check: warning: src/a.mjs has 9 lines']],
    ['limit lines: passes, with a warning', 10, 0, ['size-check: warning: src/a.mjs has 10 lines']],
    ['limit+1 lines: a finding, exit 1', 11, 1, ['size-check: src/a.mjs has 11 lines (limit 10)']],
  ])('%s', (_, n, status, expected) => {
    const r = new Lab({ files: { 'src/a.mjs': rows(n) } }).run()
    expect(r.status, r.stdout + r.stderr).toBe(status)
    expect(r.stderr).toBe('')
    expect(r.lines).toEqual(status === 0 ? [...expected, OK(1)] : expected)
  })

  it('a test file counts as much as any other file', () => {
    const r = new Lab({ files: { 'tests/a.test.mjs': rows(11), 'tests/b.test.ts': rows(10), 'src/c.py': rows(11) } }).run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['size-check: src/c.py has 11 lines (limit 10)', 'size-check: tests/a.test.mjs has 11 lines (limit 10)', 'size-check: warning: tests/b.test.ts has 10 lines'])
  })

  it('a last line with no line break counts as a line', () => {
    const lab = new Lab({ sizeLimit: { lines: 3 }, files: { 'src/a.mjs': 'a\nb\nc', 'src/b.mjs': 'a\nb\nc\nd', 'src/c.mjs': '', 'src/d.mjs': 'a\nb\nc\n' } })
    const r = lab.run()
    expect(r.lines.filter((l) => !l.includes('warning'))).toEqual(['size-check: src/b.mjs has 4 lines (limit 3)'])
  })

  it('warnAt: the warning starts at warnAt x limit', () => {
    const lab = new Lab({ sizeLimit: { lines: 10, warnAt: 0.5 }, files: { 'src/a.mjs': rows(4), 'src/b.mjs': rows(5), 'src/c.mjs': rows(11) } })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['size-check: src/c.mjs has 11 lines (limit 10)', 'size-check: warning: src/b.mjs has 5 lines'])
  })

  it.each([
    ['sizeLimit not set', undefined],
    ['sizeLimit.lines null', { lines: null }],
    ['sizeLimit with no lines', { warnAt: 0.5 }],
  ])('%s: one line `size-check: off`, exit 0, whatever the files hold', (_, sizeLimit) => {
    const r = new Lab({ sizeLimit, files: { 'src/a.mjs': rows(5000) } }).run()
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('size-check: off\n')
    expect(r.stderr).toBe('')
  })

  it('off with --base prints the same one line, and with `baseline --write` writes nothing', () => {
    const lab = new Lab({ sizeLimit: undefined, files: { 'src/a.mjs': rows(50) } }).branch().commit()
    expect(lab.run(['check', '--base', 'main']).stdout).toBe('size-check: off\n')
    const w = lab.run(['baseline', '--write'])
    expect(w.status).toBe(0)
    expect(w.stdout).toBe('size-check: off\n')
    expect(existsSync(join(lab.repo, BASELINE))).toBe(false)
  })

  it('files are found by sizeLimit.include; a {a,b} group stands for each name (R44)', () => {
    const lab = new Lab({
      sizeLimit: { lines: 10, include: ['src/**/*.{ts,py}', 'docs/*.{md,txt}', 'x.{js,mjs,cjs}'] },
      files: {
        'src/deep/er/a.ts': rows(11),
        'src/b.py': rows(11),
        'src/c.js': rows(11), // not in a group
        'lib/d.ts': rows(11), // not under src
        'docs/e.md': rows(11),
        'docs/f.txt': rows(11),
        'docs/sub/g.md': rows(11), // * does not cross a /
        'x.mjs': rows(11),
        'x.ts': rows(11),
      },
    })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(
      ['docs/e.md', 'docs/f.txt', 'src/b.py', 'src/deep/er/a.ts', 'x.mjs'].map((p) => `size-check: ${p} has 11 lines (limit 10)`),
    )
  })

  it('the default include is source files, so a lock file, Markdown and JSON are never matched', () => {
    const files = {
      'package-lock.json': rows(20000),
      'pnpm-lock.yaml': rows(2000),
      'docs/BIG.md': rows(900),
      'data.json': rows(900),
      'src/a.mjs': rows(11),
      'src/b.cjs': rows(11),
      'src/c.ts': rows(11),
      'src/d.tsx': rows(11),
      'src/e.jsx': rows(11),
      'src/f.js': rows(11),
      'src/g.py': rows(11),
      'a.mjs': rows(11), // at the top: ** takes no folder
    }
    const r = new Lab({ files }).run()
    expect(r.status).toBe(1)
    expect(r.lines.sort()).toEqual(['a.mjs', 'src/a.mjs', 'src/b.cjs', 'src/c.ts', 'src/d.tsx', 'src/e.jsx', 'src/f.js', 'src/g.py'].map((p) => `size-check: ${p} has 11 lines (limit 10)`).sort())
  })

  it('break-it: a vendored or generated file over the limit is a finding until include leaves it out or the baseline lists it', () => {
    const files = { 'vendor/lib.js': rows(300), 'src/a.mjs': rows(3) }
    const lab = new Lab({ files })
    expect(lab.run().lines).toEqual(['size-check: vendor/lib.js has 300 lines (limit 10)'])
    const narrow = new Lab({ files, sizeLimit: { lines: 10, include: ['src/**/*.mjs'] } })
    expect(narrow.run().lines).toEqual([OK(1)])
    const listed = new Lab({ files }).write(BASELINE, json({ 'vendor/lib.js': 300 })).commit()
    const r = listed.run()
    expect(r.status, r.stdout).toBe(0)
    expect(r.lines).toEqual([OK(2)])
  })

  it('a file that is not tracked, one deleted from the work tree, and a link are not counted', () => {
    const lab = new Lab({ files: { 'src/gone.mjs': rows(30), 'src/ok.mjs': rows(2) } }).write('src/untracked.mjs', rows(50))
    rmSync(join(lab.repo, 'src', 'gone.mjs'))
    const outside = join(temp(), 'huge.mjs')
    writeFileSync(outside, rows(500))
    symlinkSync(outside, join(lab.repo, 'src', 'link.mjs'))
    git(lab.repo, 'add', 'src/link.mjs')
    const r = lab.run()
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.lines).toEqual([OK(1)])
  })

  it('a path with a control or a direction character is printed escaped', () => {
    const lab = new Lab({ files: { 'src/bad\u001b[31m.mjs': rows(11), 'src/rtl‮.mjs': rows(11) } })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.stdout).not.toContain('\u001b')
    expect(r.stdout).not.toContain('‮')
    expect(r.lines).toEqual(['size-check: src/bad\\x1b[31m.mjs has 11 lines (limit 10)', 'size-check: src/rtl\\u202e.mjs has 11 lines (limit 10)'])
  })

  it('settings in error: exit 3, each error named, nothing checked', () => {
    const lab = new Lab({ sizeLimit: { lines: 0, warnAt: 2 }, files: { 'src/a.mjs': rows(500) } })
    const r = lab.run()
    expect(r.status).toBe(3)
    expect(r.stdout).toBe('')
    expect(r.stderr).toContain('size-check: ')
    expect(r.stderr).toContain('sizeLimit.lines')
    expect(r.stderr).toContain('sizeLimit.warnAt')
    expect(new Lab({ settings: 'not json' }).run().status).toBe(3)
  })
})

// ── DW-2: the baseline ───────────────────────────────────────────────────────

describe('story 106.21, DW-2: the baseline lists files already over the limit, and only shrinks', () => {
  const listed = (entries, files) => new Lab({ files: { ...files, [BASELINE]: json(entries) } })

  it('a listed file over the limit passes, at its entry; the others still fail', () => {
    const lab = listed({ 'src/old.mjs': 40 }, { 'src/old.mjs': rows(40), 'src/new.mjs': rows(11) })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['size-check: src/new.mjs has 11 lines (limit 10)'])
    expect(listed({ 'src/old.mjs': 40 }, { 'src/old.mjs': rows(40) }).run().lines).toEqual([OK(1)])
  })

  it('a listed file that grew past its entry: `size-check: baseline grew: <path>`, exit 1', () => {
    const r = listed({ 'src/old.mjs': 40 }, { 'src/old.mjs': rows(41) }).run()
    expect(r.status).toBe(1)
    expect(r.lines).toEqual(['size-check: baseline grew: src/old.mjs'])
  })

  it('a listed file that shrank passes and prints the lower number to write', () => {
    const r = listed({ 'src/old.mjs': 40, 'src/same.mjs': 30 }, { 'src/old.mjs': rows(35), 'src/same.mjs': rows(30) }).run()
    expect(r.status, r.stdout).toBe(0)
    expect(r.lines).toEqual(['size-check: baseline can shrink: src/old.mjs has 35 lines, write 35', OK(2)])
  })

  it('a listed file that fell under the limit passes and says to remove it', () => {
    const r = listed({ 'src/old.mjs': 40 }, { 'src/old.mjs': rows(7) }).run()
    expect(r.status).toBe(0)
    expect(r.lines).toEqual(['size-check: baseline can shrink: src/old.mjs has 7 lines, under the limit; remove it', OK(1)])
  })

  it('break-it: an entry whose file is gone, no longer matched or untracked is dropped with a note, not a failure', () => {
    const r = listed({ 'src/gone.mjs': 40, 'README.md': 60, 'src/untracked.mjs': 20 }, { 'src/a.mjs': rows(2) }).write('src/untracked.mjs', rows(20)).run()
    expect(r.status, r.stdout).toBe(0)
    expect(r.lines).toEqual([
      'size-check: note: README.md is in the baseline but is not a checked file; it is dropped',
      'size-check: note: src/gone.mjs is in the baseline but is not a checked file; it is dropped',
      'size-check: note: src/untracked.mjs is in the baseline but is not a checked file; it is dropped',
      OK(1),
    ])
  })

  it('a baseline file that is not a JSON object of path -> whole number, or is not JSON: exit 2, named', () => {
    for (const text of ['not json', '[]', '{"a":"1"}', '{"a":0}', '{"a":-3}', '{"a":1.5}', '{"a":null}', '"x"', '']) {
      const lab = new Lab({ files: { [BASELINE]: text, 'src/a.mjs': rows(2) } })
      const r = lab.run()
      expect(r.status, JSON.stringify(text)).toBe(2)
      expect(r.stdout).toBe('')
      expect(r.stderr).toContain(`size-check: ${BASELINE}`)
    }
  })

  it('sizeLimit.baseline names another file', () => {
    const files = { 'config/size.json': json({ 'src/old.mjs': 40 }), 'src/old.mjs': rows(40) }
    expect(new Lab({ sizeLimit: { lines: 10, baseline: 'config/size.json' }, files }).run().lines).toEqual([OK(1)])
  })

  describe('against --base (the merge base of the ref and HEAD)', () => {
    const base = { 'src/a.mjs': rows(30), 'src/c.mjs': rows(50), [BASELINE]: json({ 'src/a.mjs': 30, 'src/c.mjs': 50 }) }

    it('the same baseline: exit 0', () => {
      const lab = new Lab({ files: base }).branch().commit()
      const r = lab.run(['check', '--base', 'main'])
      expect(r.status, r.stdout).toBe(0)
      expect(r.lines).toEqual([OK(2)])
      expect(lab.run(['check', '--base', 'HEAD']).status).toBe(0)
    })

    it('a smaller baseline (a lower number, an entry removed for a file that fell under the limit): exit 0', () => {
      const lab = new Lab({ files: { ...base, 'src/d.mjs': rows(60), [BASELINE]: json({ 'src/a.mjs': 30, 'src/c.mjs': 50, 'src/d.mjs': 60 }) } })
      lab.branch().write('src/c.mjs', rows(5)).write('src/d.mjs', rows(44)).write(BASELINE, json({ 'src/a.mjs': 30, 'src/d.mjs': 44 })).commit()
      const r = lab.run(['check', '--base', 'main'])
      expect(r.status, r.stdout).toBe(0)
      expect(r.lines).toEqual([OK(3)])
    })

    it('an entry added: `baseline grew: <path>`, exit 1', () => {
      const lab = new Lab({ files: base }).branch().write('src/b.mjs', rows(25)).write(BASELINE, json({ 'src/a.mjs': 30, 'src/b.mjs': 25, 'src/c.mjs': 50 })).commit()
      const r = lab.run(['check', '--base', 'main'])
      expect(r.status).toBe(1)
      expect(r.lines).toEqual(['size-check: baseline grew: src/b.mjs'])
      expect(lab.run(['check']).status, 'without --base the baseline is read as it is').toBe(0)
    })

    it('a number raised: `baseline grew: <path>` once, though the file grew too', () => {
      const lab = new Lab({ files: base }).branch().write('src/a.mjs', rows(35)).write(BASELINE, json({ 'src/a.mjs': 35, 'src/c.mjs': 50 })).commit()
      const r = lab.run(['check', '--base', 'main'])
      expect(r.status).toBe(1)
      expect(r.lines).toEqual(['size-check: baseline grew: src/a.mjs'])
    })

    it('a listed file that grew past its entry fails with or without --base', () => {
      const lab = new Lab({ files: base }).branch().write('src/a.mjs', rows(31)).commit()
      expect(lab.run(['check', '--base', 'main']).lines).toEqual(['size-check: baseline grew: src/a.mjs'])
      expect(lab.run(['check']).lines).toEqual(['size-check: baseline grew: src/a.mjs'])
    })

    it('a file that shrank below its entry passes, and prints the number to write', () => {
      const lab = new Lab({ files: base }).branch().write('src/c.mjs', rows(44)).commit()
      const r = lab.run(['check', '--base', 'main'])
      expect(r.status).toBe(0)
      expect(r.lines).toEqual(['size-check: baseline can shrink: src/c.mjs has 44 lines, write 44', OK(2)])
    })

    it('a base with no baseline file: the baseline is new (a repo turning the check on), nothing is compared', () => {
      const lab = new Lab({ files: { 'src/a.mjs': rows(30) } }).branch().write(BASELINE, json({ 'src/a.mjs': 30 })).commit()
      const r = lab.run(['check', '--base', 'main'])
      expect(r.status, r.stdout).toBe(0)
      expect(r.lines).toEqual([OK(1)])
    })

    it('the merge base counts, not the base tip: an entry the base gained later is still an entry this branch added', () => {
      const lab = new Lab({ files: base })
      lab.branch().write('src/b.mjs', rows(25)).write(BASELINE, json({ 'src/a.mjs': 30, 'src/b.mjs': 25, 'src/c.mjs': 50 })).commit()
      git(lab.repo, 'checkout', '-q', 'main')
      lab.write('src/b.mjs', rows(25)).write(BASELINE, json({ 'src/a.mjs': 30, 'src/b.mjs': 25, 'src/c.mjs': 50 })).commit('main gains it')
      git(lab.repo, 'checkout', '-q', 'story')
      expect(lab.run(['check', '--base', 'main']).lines).toEqual(['size-check: baseline grew: src/b.mjs'])
    })

    it('a base that is no commit: exit 2, named; one that is an option or badly shaped: exit 2 with the usage', () => {
      const lab = new Lab({ files: base }).branch().commit()
      const no = lab.run(['check', '--base', 'no-such-branch'])
      expect(no.status).toBe(2)
      expect(no.stdout).toBe('')
      expect(no.stderr).toBe('size-check: no-such-branch is not a commit in this repo\n')
      for (const bad of ['--output=x', '-x', 'a b', '$(id)', '']) {
        const r = lab.run(['check', '--base', bad])
        expect(r.status, bad).toBe(2)
        expect(r.stderr).toContain('size-check: the arguments are missing, unknown or badly shaped')
      }
    })

    it('a baseline at the base that is not good JSON: exit 2, named', () => {
      const lab = new Lab({ files: { [BASELINE]: '{"a":', 'src/a.mjs': rows(2) } }).branch().write(BASELINE, json({})).commit()
      const r = lab.run(['check', '--base', 'main'])
      expect(r.status).toBe(2)
      expect(r.stderr).toContain(`size-check: ${BASELINE} at the base`)
    })
  })

  describe('baseline --write', () => {
    it("writes today's oversized files, sorted, with their lines; the check then passes", () => {
      const lab = new Lab({ files: { 'src/b.mjs': rows(25), 'src/a.mjs': rows(11), 'src/ok.mjs': rows(10), 'tests/t.test.mjs': rows(300) } })
      const r = lab.run(['baseline', '--write'])
      expect(r.status, r.stdout + r.stderr).toBe(0)
      expect(r.lines).toEqual([`size-check: wrote 3 files to ${BASELINE}`])
      const text = readFileSync(join(lab.repo, BASELINE), 'utf8')
      expect(text).toBe(json({ 'src/a.mjs': 11, 'src/b.mjs': 25, 'tests/t.test.mjs': 300 }))
      expect(statSync(join(lab.repo, BASELINE)).mode & 0o777).toBe(0o644)
      git(lab.repo, 'add', '-A')
      expect(lab.run().lines).toEqual(['size-check: warning: src/ok.mjs has 10 lines', OK(4)])
    })

    it('writes an empty object when nothing is over; runs again over an old baseline and writes the lower numbers', () => {
      const lab = new Lab({ files: { 'src/a.mjs': rows(3) } })
      expect(lab.run(['baseline', '--write']).lines).toEqual([`size-check: wrote 0 files to ${BASELINE}`])
      expect(readFileSync(join(lab.repo, BASELINE), 'utf8')).toBe('{}\n')
      const old = new Lab({ files: { 'src/a.mjs': rows(15), [BASELINE]: json({ 'src/a.mjs': 40, 'src/gone.mjs': 99 }) } })
      expect(old.run(['baseline', '--write']).status).toBe(0)
      expect(readFileSync(join(old.repo, BASELINE), 'utf8')).toBe(json({ 'src/a.mjs': 15 }))
    })

    it('writes to sizeLimit.baseline, in a folder that is made', () => {
      const lab = new Lab({ sizeLimit: { lines: 10, baseline: 'config/limits/size.json' }, files: { 'src/a.mjs': rows(12) } })
      expect(lab.run(['baseline', '--write']).lines).toEqual(['size-check: wrote 1 files to config/limits/size.json'])
      expect(JSON.parse(readFileSync(join(lab.repo, 'config/limits/size.json'), 'utf8'))).toEqual({ 'src/a.mjs': 12 })
    })

    it('does not write through a link, and leaves no half file', () => {
      const lab = new Lab({ files: { 'src/a.mjs': rows(12) } })
      const target = join(temp(), 'elsewhere.json')
      writeFileSync(target, 'keep\n')
      symlinkSync(target, join(lab.repo, BASELINE))
      const r = lab.run(['baseline', '--write'])
      expect([r.status, r.stderr.startsWith('size-check: '), readFileSync(target, 'utf8')]).toEqual([2, true, 'keep\n'])
      expect(lstatSync(join(lab.repo, BASELINE)).isSymbolicLink()).toBe(true)
    })
  })
})

// ── arguments and conventions (DW-5) ─────────────────────────────────────────

describe('story 106.21, DW-5: size-check.mjs follows the script conventions', () => {
  it.each([
    ['no arguments', []],
    ['an unknown command', ['fix']],
    ['check with an unknown option', ['check', '--what', 'x']],
    ['check with --base and no value', ['check', '--base']],
    ['check with --base twice', ['check', '--base', 'main', '--base', 'main']],
    ['check with an extra word', ['check', 'src']],
    ['baseline with no --write', ['baseline']],
    ['baseline with --base', ['baseline', '--write', '--base', 'main']],
    ['baseline with an extra word', ['baseline', '--write', 'x']],
  ])('bad arguments (%s): exit 2 with the usage, nothing on stdout', (_, args) => {
    const r = new Lab({ files: { 'src/a.mjs': rows(50) } }).run(args)
    expect(r.status).toBe(2)
    expect(r.stdout).toBe('')
    expect(r.stderr).toContain('size-check: the arguments are missing, unknown or badly shaped')
    expect(r.stderr).toContain('usage: node .saen/size-check.mjs check [--base <ref>]')
    expect(r.stderr).toContain('       node .saen/size-check.mjs baseline --write')
  })

  it('a folder that is no repo: exit 2', () => {
    const nowhere = temp('kit-size-check-norepo-')
    expect(new Lab().run(['check'], { cwd: nowhere, env: { ...ENV, GIT_CEILING_DIRECTORIES: dirname(nowhere) } }).status).toBe(2)
  })

  it('on a system that is not Linux or macOS: exit 3', async () => {
    const { main } = await load()
    const said = []
    const system = { platform: 'win32', cwd: () => REPO, out: (t) => said.push(t), err: (t) => said.push(t) }
    expect(await main(['check'], system)).toBe(3)
    expect(said.join('')).toBe('size-check: this runs on Linux and macOS only\n')
  })

  it('importing it runs nothing; it exports main and a frozen SYSTEM, and main takes a system and returns the exit code', async () => {
    const quiet = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(SCRIPT).href)})`], { encoding: 'utf8', env: ENV })
    expect(quiet.status, quiet.stderr).toBe(0)
    expect(quiet.stdout + quiet.stderr).toBe('')
    const mod = await load()
    expect(Object.isFrozen(mod.SYSTEM)).toBe(true)
    const lab = new Lab({ files: { 'src/a.mjs': rows(11) } })
    const out = []
    const err = []
    const code = await mod.main(['check'], { platform: process.platform, cwd: () => lab.repo, out: (t) => out.push(t), err: (t) => err.push(t) })
    expect(code).toBe(1)
    expect(out.join('')).toBe('size-check: src/a.mjs has 11 lines (limit 10)\n')
    expect(err).toEqual([])
  })

  it('started through stdin, not from its file: exit 2 with the usage', () => {
    // run in the kit's folder, so the script's own imports resolve against it
    const r = spawnSync(process.execPath, ['-', 'check'], {
      cwd: join(REPO, 'kit', 'core', '.saen'),
      encoding: 'utf8',
      env: ENV,
      input: readFileSync(SCRIPT, 'utf8'),
    })
    expect(r.status, r.stderr).toBe(2)
    expect(r.stdout).toBe('')
    expect(r.stderr).toContain('usage: node .saen/size-check.mjs check [--base <ref>]')
  })

  it('is a small file: at most 500 lines and 40,960 bytes', () => {
    const text = readFileSync(SCRIPT, 'utf8')
    expect(text.split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(statSync(SCRIPT).size).toBeLessThanOrEqual(40_960)
  })

  it('uses Node built-ins and the kit scripts only, and runs no shell', () => {
    const text = readFileSync(SCRIPT, 'utf8')
    const imports = [...text.matchAll(/\bfrom '([^']+)'/g)].map((m) => m[1])
    for (const name of imports) expect(name.startsWith('node:') || name.startsWith('./'), name).toBe(true)
    expect(text).not.toMatch(/shell:\s*true|execSync|exec\(/)
  })
})
