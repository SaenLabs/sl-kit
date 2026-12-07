/**
 * process-kit-judge-check.test.mjs — story 101.4: the judge comes from main, `kit/core/.saen/judge-check.mjs`.
 *
 * Each test makes a "seed" repo with the base commit, a bare "origin" cloned from it and a clone of that, so
 * refs/remotes/origin/HEAD and refs/remotes/origin/<branch> are real, all in a temporary folder with an empty home
 * folder (no real git config is read). The seed carries the kit's real opt-in.mjs, a fake `.saen/process-kit-check.mjs`
 * that prints a word, its arguments and its own folder's mode, and a lock that lists them. The clone then commits the
 * branch's changes. The script runs with node and no shell. A marker file, named by JUDGE_MARKER, shows whether a
 * kit script ran; TMPDIR is a folder of the test's own, so its listing shows every private folder the script makes.
 *
 * KIT_JUDGE_CHECK_SCRIPT can name another copy of the script (to show these tests failing on a broken one).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const REPO = join(__dirname, '..', '..')
const KIT_SAEN = join(REPO, 'kit', 'core', '.saen')
const SCRIPT = process.env.KIT_JUDGE_CHECK_SCRIPT ?? join(KIT_SAEN, 'judge-check.mjs')

// ── helpers ──────────────────────────────────────────────────────────────────

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-judge-check-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}

const HOME = temp('kit-judge-check-home-')
const PATH = process.env.PATH ?? ''
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always']

function git(dir, ...args) {
  const r = spawnSync('git', [...IDENTITY, '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { PATH, HOME, XDG_CONFIG_HOME: HOME, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' },
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

/** A fake kit script: writes the marker, prints WORD, its arguments and its folder's mode, and exits as asked. */
const fakeScript = (word) => `import { writeFileSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readWorkTreeSettings } from './opt-in.mjs'
const here = dirname(fileURLToPath(import.meta.url))
if (process.env.JUDGE_MARKER) writeFileSync(process.env.JUDGE_MARKER, ${JSON.stringify(word)})
const mode = (statSync(here).mode & 0o777).toString(8)
const fileMode = (statSync(fileURLToPath(import.meta.url)).mode & 0o777).toString(8)
console.log(${JSON.stringify(word)}, JSON.stringify(process.argv.slice(2)), 'mode=' + mode, 'file=' + fileMode, 'dir=' + here, 'settings=' + readWorkTreeSettings().ok)
const asked = process.argv[2]
if (asked === 'throw') throw new Error('the copied script threw')
process.exit(Number(asked ?? 0))
`

const SWITCH_ON = { optIn: { judgeFromMain: true }, judgeFiles: ['.github/**', 'eslint.config.js', '.saen/known-failures.json'] }
const KIT_FILES = ['.saen/opt-in.mjs', '.saen/process-kit-check.mjs']

/**
 * The seed (the base commit on `branch`), origin, and a clone checked out on a new branch `pr`. `settings` are the
 * base's; `extra` adds files to the base; `lock` lists the kit files (KIT_FILES by default).
 */
class Lab {
  constructor({ settings = SWITCH_ON, branch = 'main', extra = {}, lock = KIT_FILES, rawSettings, seedSteps } = {}) {
    this.dir = temp()
    this.tmp = join(this.dir, 'tmp')
    mkdirSync(this.tmp)
    this.marker = join(this.dir, 'marker')
    this.seed = join(this.dir, 'seed')
    mkdirSync(join(this.seed, '.saen'), { recursive: true })
    git(this.seed, 'init', '-q', '-b', branch)
    copyFileSync(join(KIT_SAEN, 'opt-in.mjs'), join(this.seed, '.saen', 'opt-in.mjs'))
    writeFileSync(join(this.seed, '.saen', 'process-kit-check.mjs'), fakeScript('BASE'))
    const files = Object.fromEntries(lock.map((path) => [path, `sha256-${'0'.repeat(64)}`]))
    writeFileSync(join(this.seed, '.saen', 'process-kit.lock.json'), `${JSON.stringify({ schemaVersion: 1, kitVersion: '1.5.0', layers: ['core'], files }, null, 2)}\n`)
    writeFileSync(join(this.seed, '.saen', 'process.json'), rawSettings ?? `${JSON.stringify({ schemaVersion: 1, ...settings }, null, 2)}\n`)
    writeFileSync(join(this.seed, 'src.ts'), 'base\n')
    for (const [path, text] of Object.entries(extra)) this.write(path, text, this.seed)
    if (seedSteps) seedSteps(this.seed)
    git(this.seed, 'add', '-A')
    git(this.seed, 'commit', '-q', '-m', 'base')
    this.base = git(this.seed, 'rev-parse', 'HEAD')
    this.origin = join(this.dir, 'origin.git')
    git(this.dir, 'clone', '-q', '--bare', this.seed, this.origin)
    this.repo = join(this.dir, 'repo')
    git(this.dir, 'clone', '-q', this.origin, this.repo)
    git(this.repo, 'checkout', '-q', '-b', 'pr')
  }

  write(path, text, root = this.repo) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }

  commit(message = 'change') {
    git(this.repo, 'add', '-A')
    git(this.repo, 'commit', '-q', '--allow-empty', '-m', message)
    return git(this.repo, 'rev-parse', 'HEAD')
  }

  settings(value) {
    this.write('.saen/process.json', `${JSON.stringify({ schemaVersion: 1, ...value }, null, 2)}\n`)
  }

  /** Runs the script with node, no shell, in the clone. */
  run(args, { cwd = this.repo } = {}) {
    rmSync(this.marker, { force: true })
    const r = spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd,
      encoding: 'utf8',
      env: { PATH, HOME, XDG_CONFIG_HOME: HOME, TMPDIR: this.tmp, LC_ALL: 'C', JUDGE_MARKER: this.marker },
      timeout: 60_000,
    })
    expect(r.error, 'the script ended on its own').toBeUndefined()
    expect(r.stderr, 'the script loads').not.toMatch(/Cannot find module|ERR_MODULE_NOT_FOUND|SyntaxError: /)
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, all: r.stdout + r.stderr, ran: existsSync(this.marker) ? readFileSync(this.marker, 'utf8') : null }
  }

  changed(base = this.base) {
    return this.run(['changed', '--base', base])
  }

  /** The private folders in the test's TMPDIR. */
  temps() {
    return readdirSync(this.tmp).sort()
  }
}

/** The listed lines of `changed`: its stdout without the "no judge file changed" line. */
const listed = (r) => r.stdout.split('\n').filter((line) => line !== '' && !line.startsWith('judge-check:'))

// ── DW-1: changed ────────────────────────────────────────────────────────────

describe('changed lists every judge file the branch changes (DW-1)', () => {
  const extra = { '.github/workflows/ci.yml': 'on: push\n', 'eslint.config.js': 'export default []\n', '.saen/known-failures.json': '{"entries":[]}\n' }

  it('an edit, a delete and a rename of judge files: exit 1, exactly four lines; src.ts is not listed', () => {
    const lab = new Lab({ extra })
    lab.write('.github/workflows/ci.yml', 'on: [push, pull_request]\n')
    rmSync(join(lab.repo, 'eslint.config.js'))
    mkdirSync(join(lab.repo, '.github'), { recursive: true })
    renameSync(join(lab.repo, '.saen', 'known-failures.json'), join(lab.repo, '.github', 'known-failures.json'))
    lab.write('src.ts', 'head\n')
    lab.commit()
    const r = lab.changed()
    expect(r.status, r.all).toBe(1)
    expect(listed(r).sort()).toEqual(['A .github/known-failures.json', 'D .saen/known-failures.json', 'D eslint.config.js', 'M .github/workflows/ci.yml'])
    expect(r.all).not.toContain('src.ts')
    expect(r.stderr).toContain('4 judge files changed')
  })

  it('a rename to a path no pattern fits is listed as its delete', () => {
    const lab = new Lab({ extra })
    renameSync(join(lab.repo, 'eslint.config.js'), join(lab.repo, 'lint-off.js'))
    lab.commit()
    const r = lab.changed()
    expect(r.status, r.all).toBe(1)
    expect(listed(r)).toEqual(['D eslint.config.js'])
  })

  it('only src.ts changed: exit 0 and one line', () => {
    const lab = new Lab({ extra })
    lab.write('src.ts', 'head\n')
    lab.commit()
    const r = lab.changed()
    expect(r.status, r.all).toBe(0)
    expect(r.stdout).toBe('judge-check: no judge file changed\n')
  })

  it('a change that is not committed is not read', () => {
    const lab = new Lab({ extra })
    lab.write('eslint.config.js', 'changed on disk only\n')
    expect(lab.changed().status).toBe(0)
  })
})

// ── DW-2: the base's patterns and the built-in ones ──────────────────────────

describe("changed reads the base's patterns, and built-in ones no setting removes (DW-2)", () => {
  it('HEAD empties judgeFiles (and turns the switch off) and edits .github/x.yml: still listed', () => {
    const lab = new Lab({ extra: { '.github/x.yml': 'a\n' } })
    lab.settings({ optIn: { judgeFromMain: false }, judgeFiles: [] })
    lab.write('.github/x.yml', 'b\n')
    lab.commit()
    const r = lab.changed()
    expect(r.status, r.all).toBe(1)
    expect(listed(r).sort()).toEqual(['M .github/x.yml', 'M .saen/process.json'])
  })

  it("HEAD's judgeFiles can add a pattern", () => {
    const lab = new Lab()
    lab.settings({ ...SWITCH_ON, judgeFiles: [...SWITCH_ON.judgeFiles, 'tsconfig.json'] })
    lab.commit('add a pattern')
    lab.write('tsconfig.json', '{}\n')
    lab.commit()
    const r = lab.changed()
    expect(listed(r).sort()).toEqual(['A tsconfig.json', 'M .saen/process.json'])
  })

  it.each([
    ['.saen/process.json', (lab) => lab.settings({ ...SWITCH_ON, other: 1 }), 'M .saen/process.json'],
    ['a locked kit file', (lab) => lab.write('.saen/opt-in.mjs', '// weakened\n'), 'M .saen/opt-in.mjs'],
    ['the lock', (lab) => lab.write('.saen/process-kit.lock.json', '{}\n'), 'M .saen/process-kit.lock.json'],
    ['.claude/settings.json', (lab) => lab.write('.claude/settings.json', '{}\n'), 'A .claude/settings.json'],
    ['.claude/settings.local.json', (lab) => lab.write('.claude/settings.local.json', '{}\n'), 'A .claude/settings.local.json'],
    ['.SAEN/Process.json (another letter case)', (lab) => lab.write('.SAEN/Process.json', '{}\n'), 'A .SAEN/Process.json'],
  ])('a built-in path is listed when judgeFiles does not name it: %s', (_, change, line) => {
    const lab = new Lab({ settings: { optIn: { judgeFromMain: true }, judgeFiles: ['docs/none/**'] } })
    change(lab)
    lab.commit()
    const r = lab.changed()
    expect(r.status, r.all).toBe(1)
    expect(listed(r)).toEqual([line])
  })

  it('.github turned into a link is listed: the files under it as deletes, the link as an add', () => {
    const lab = new Lab({ extra: { '.github/workflows/ci.yml': 'on: push\n' } })
    rmSync(join(lab.repo, '.github'), { recursive: true })
    mkdirSync(join(lab.repo, 'elsewhere'))
    symlinkSync('elsewhere', join(lab.repo, '.github'))
    lab.commit()
    const r = lab.changed()
    expect(r.status, r.all).toBe(1)
    expect(listed(r).sort()).toEqual(['A .github', 'D .github/workflows/ci.yml'])
  })

  it('a judge file turned into a link or a submodule is a type change (T); a mode change is M', () => {
    const lab = new Lab({ extra: { 'eslint.config.js': 'x\n', '.github/run.sh': 'true\n', '.github/sub': 'a file\n' } })
    rmSync(join(lab.repo, 'eslint.config.js'))
    symlinkSync('src.ts', join(lab.repo, 'eslint.config.js'))
    git(lab.repo, 'update-index', '--chmod=+x', '.github/run.sh')
    git(lab.repo, 'rm', '-q', '--cached', '.github/sub')
    rmSync(join(lab.repo, '.github', 'sub'))
    git(lab.repo, 'update-index', '--add', '--cacheinfo', `160000,${lab.base},.github/sub`)
    git(lab.repo, 'add', 'eslint.config.js')
    git(lab.repo, 'commit', '-q', '-m', 'swap') // not -a: the index holds the mode and the submodule
    const r = lab.changed()
    expect(r.status, r.all).toBe(1)
    expect(listed(r).sort()).toEqual(['M .github/run.sh', 'T .github/sub', 'T eslint.config.js'])
  })

  it('a path that is not UTF-8 is listed, escaped', () => {
    const lab = new Lab()
    const name = Buffer.concat([Buffer.from(join(lab.repo, 'bad-')), Buffer.from([0xff, 0x0a]), Buffer.from('.txt')])
    writeFileSync(name, 'x\n')
    lab.commit()
    const r = lab.changed()
    expect(r.status, r.all).toBe(1)
    expect(listed(r)).toEqual(['A bad-\\xff\\x0a.txt'])
  })
})

// ── DW-3: run takes the base's copies ────────────────────────────────────────

describe("run runs the base's copy of a kit script, with the base's imports (DW-3)", () => {
  /** A branch that changes the script to print HEAD and makes opt-in.mjs print HEAD-OPT-IN on import. */
  function headChanged() {
    const lab = new Lab()
    lab.write('.saen/process-kit-check.mjs', fakeScript('HEAD'))
    lab.write('.saen/opt-in.mjs', `${readFileSync(join(KIT_SAEN, 'opt-in.mjs'), 'utf8')}\nconsole.log('HEAD-OPT-IN')\n`)
    lab.commit('weaken the judge')
    return lab
  }

  it.each([0, 1, 7])("prints BASE and neither HEAD line; args and the exit code (%i) pass through", (code) => {
    const lab = headChanged()
    const r = lab.run(['run', '--base', lab.base, '.saen/process-kit-check.mjs', String(code), '--flag', 'two words'])
    expect(r.status, r.all).toBe(code)
    expect(r.stdout).toContain(`BASE ${JSON.stringify([String(code), '--flag', 'two words'])}`)
    expect(r.stdout).toContain('settings=true') // the copy found the repo from the working folder
    expect(r.all).not.toContain('HEAD-OPT-IN')
    expect(r.all).not.toMatch(/^HEAD /m)
    expect(r.ran).toBe('BASE')
  })

  it('a branch that deletes the check still runs the base copy', () => {
    const lab = new Lab()
    rmSync(join(lab.repo, '.saen', 'process-kit-check.mjs'))
    lab.commit('delete the check')
    const r = lab.run(['run', '--base', lab.base, '.saen/process-kit-check.mjs'])
    expect(r.status, r.all).toBe(0)
    expect(r.ran).toBe('BASE')
  })

  it('a script killed by a signal counts as 1', () => {
    const lab = new Lab({ seedSteps: (seed) => writeFileSync(join(seed, '.saen', 'process-kit-check.mjs'), "process.kill(process.pid, 'SIGTERM')\n") })
    const r = lab.run(['run', '--base', lab.base, '.saen/process-kit-check.mjs'])
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('SIGTERM')
  })
})

// ── walk W12: a bare script name ─────────────────────────────────────────────

describe('run takes a bare <name>.mjs as .saen/<name>.mjs; any other shape names the form (walk W12)', () => {
  it('process-kit-check.mjs runs the base copy, as .saen/process-kit-check.mjs does', () => {
    const lab = new Lab()
    lab.write('.saen/process-kit-check.mjs', fakeScript('HEAD'))
    lab.commit('weaken the judge')
    const r = lab.run(['run', '--base', 'origin/main', 'process-kit-check.mjs', '3'])
    expect(r.status, r.all).toBe(3)
    expect(r.ran).toBe('BASE')
    expect(r.stderr).toContain(`judge-check: running .saen/process-kit-check.mjs from ${lab.base}`)
  })

  it("a bare name the base's lock does not list is refused: exit 1, nothing ran", () => {
    const lab = new Lab()
    lab.write('.saen/ratchet.mjs', fakeScript('EVIL'))
    lab.commit()
    const r = lab.run(['run', '--base', lab.base, 'ratchet.mjs', 'check'])
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain("refused: the base's .saen/process-kit.lock.json does not list .saen/ratchet.mjs")
    expect(r.ran).toBeNull()
  })

  it.each([['scripts/ratchet.mjs'], ['ratchet'], ['./ratchet.mjs'], ['.saen/sub/ratchet.mjs']])('%s: exit 2, "name the kit script as .saen/<file>.mjs"', (script) => {
    const lab = new Lab()
    const r = lab.run(['run', '--base', lab.base, script])
    expect(r.status, r.all).toBe(2)
    expect(r.stderr).toContain("judge-check: name the kit script as .saen/<file>.mjs, a file the base's lock lists\n")
    expect(r.ran).toBeNull()
  })
})

// ── DW-4: run refuses, and nothing runs ──────────────────────────────────────

describe('run refuses, with nothing run (DW-4)', () => {
  it.each([
    ['a script the lock does not list', '.saen/evil.mjs', 1],
    ['a path out of .saen', '../x.mjs', 2],
    ['an absolute path', '/tmp/x.mjs', 2],
    ['a path that climbs out of .saen', '.saen/../../tmp/evil.mjs', 2],
    ['another letter case', '.SAEN/process-kit-check.mjs', 2],
  ])('%s (%s): exit %i', (_, script, code) => {
    const lab = new Lab()
    lab.write('.saen/evil.mjs', fakeScript('EVIL'))
    lab.commit()
    const r = lab.run(['run', '--base', lab.base, script])
    expect(r.status, r.all).toBe(code)
    expect(r.ran).toBeNull()
    expect(lab.temps()).toEqual([])
  })

  it('a base with no copy of a locked script: "the base has no <path>: nothing ran"', () => {
    const lab = new Lab({ lock: [...KIT_FILES, '.saen/newer.mjs'] })
    lab.write('.saen/newer.mjs', fakeScript('HEAD'))
    lab.commit()
    for (const script of ['.saen/newer.mjs', '.saen/process-kit-check.mjs']) {
      const r = lab.run(['run', '--base', lab.base, script])
      expect(r.status, r.all).toBe(1)
      expect(r.stderr).toContain('the base has no .saen/newer.mjs: nothing ran')
      expect(r.ran).toBeNull()
    }
  })

  it("a base whose copy is a link is refused", () => {
    const lab = new Lab({
      seedSteps: (seed) => {
        writeFileSync(join(seed, 'real.mjs'), fakeScript('LINKED'))
        rmSync(join(seed, '.saen', 'process-kit-check.mjs'))
        symlinkSync('../real.mjs', join(seed, '.saen', 'process-kit-check.mjs'))
      },
    })
    const r = lab.run(['run', '--base', lab.base, '.saen/process-kit-check.mjs'])
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('is not a regular file')
    expect(r.ran).toBeNull()
  })

  it('a base whose copy is a submodule is refused', () => {
    const lab = new Lab({ lock: [...KIT_FILES, '.saen/sub.mjs'] })
    // make a second base on main whose .saen/sub.mjs is a submodule entry, and push it to origin
    git(lab.seed, 'update-index', '--add', '--cacheinfo', `160000,${lab.base},.saen/sub.mjs`)
    git(lab.seed, 'commit', '-q', '-m', 'a submodule')
    git(lab.seed, 'push', '-q', lab.origin, 'main')
    git(lab.repo, 'fetch', '-q', 'origin')
    const base = git(lab.seed, 'rev-parse', 'HEAD')
    const r = lab.run(['run', '--base', base, '.saen/process-kit-check.mjs'])
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain("the base's .saen/sub.mjs is not a regular file")
    expect(r.ran).toBeNull()
  })

  it('a --base that only the branch has (HEAD, HEAD~0): exit 1, "fetch the default branch, or pass a commit on it"', () => {
    const lab = new Lab()
    lab.write('.saen/process-kit-check.mjs', fakeScript('HEAD'))
    const head = lab.commit()
    for (const base of [head, 'HEAD', 'pr']) {
      for (const args of [['run', '--base', base, '.saen/process-kit-check.mjs'], ['changed', '--base', base]]) {
        const r = lab.run(args)
        expect(r.status, r.all).toBe(1)
        expect(r.stderr).toContain('fetch the default branch, or pass a commit on it')
        expect(r.ran).toBeNull()
      }
    }
  })

  it.each([['$(id)'], ['-x'], ['`id`'], ['a b'], ['']])('a --base a shell would expand or git would read as an option (%s): exit 2', (base) => {
    const lab = new Lab()
    const r = lab.run(['run', '--base', base, '.saen/process-kit-check.mjs'])
    expect(r.status, r.all).toBe(2)
    expect(r.ran).toBeNull()
    expect(lab.run(['changed', '--base', base]).status).toBe(2)
  })

  it('missing or unknown arguments: exit 2', () => {
    const lab = new Lab()
    for (const args of [[], ['changed'], ['changed', '--base'], ['changed', lab.base], ['changed', '--base', lab.base, 'extra'], ['run', '--base', lab.base], ['check', '--base', lab.base]]) {
      expect(lab.run(args).status, args.join(' ')).toBe(2)
    }
  })

  it("settings in error at the base: exit 3, and nothing runs", () => {
    const lab = new Lab({ settings: { optIn: { judgeFromMain: true } } }) // judgeFiles is required with the switch on
    const r = lab.run(['run', '--base', lab.base, '.saen/process-kit-check.mjs'])
    expect(r.status, r.all).toBe(3)
    expect(r.stderr).toContain('judgeFiles')
    expect(r.ran).toBeNull()
    expect(lab.changed().status).toBe(3)
  })

  it('a shallow clone is refused', () => {
    const lab = new Lab()
    const shallow = join(lab.dir, 'shallow')
    git(lab.dir, 'clone', '-q', '--depth', '1', `file://${lab.origin}`, shallow)
    const r = lab.run(['changed', '--base', lab.base], { cwd: shallow })
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('shallow')
  })
})

// ── DW-5: the private folder ─────────────────────────────────────────────────

describe('the private folder (DW-5)', () => {
  it.each([
    ['exit 0', '0', 0],
    ['exit 1', '1', 1],
    ['a thrown error', 'throw', 1],
  ])('0700 while the script runs, files 0600, and gone after %s', (_, arg, code) => {
    const lab = new Lab()
    expect(lab.temps()).toEqual([])
    const r = lab.run(['run', '--base', lab.base, '.saen/process-kit-check.mjs', arg])
    expect(r.status, r.all).toBe(code)
    expect(r.stdout).toContain('mode=700')
    expect(r.stdout).toContain('file=600')
    expect(r.stdout).toContain(`dir=${lab.tmp}/saen-judge-`)
    expect(lab.temps()).toEqual([])
  })
})

// ── DW-8: the switch off at the base ─────────────────────────────────────────

describe('the switch off at the base, on only at HEAD (DW-8)', () => {
  it('changed and run print one line and exit 0; run runs nothing', () => {
    const lab = new Lab({ settings: {} })
    lab.settings(SWITCH_ON)
    lab.write('eslint.config.js', 'x\n')
    lab.commit('turn it on in the branch')
    const changed = lab.changed()
    expect(changed).toMatchObject({ status: 0, stderr: '' })
    expect(changed.stdout).toBe(`judge-check: optIn.judgeFromMain is off at the base ${lab.base}, so nothing was checked\n`)
    const run = lab.run(['run', '--base', lab.base, '.saen/process-kit-check.mjs'])
    expect(run).toMatchObject({ status: 0, stderr: '', ran: null })
    expect(run.stdout).toBe(`judge-check: optIn.judgeFromMain is off at the base ${lab.base}, so nothing ran\n`)
  })
})

// ── DW-11: the default branch ────────────────────────────────────────────────

describe('the default branch is the one refs/remotes/origin/HEAD names, else main (DW-11)', () => {
  it('origin/HEAD names trunk (no main): changed and run take refs/remotes/origin/trunk', () => {
    const lab = new Lab({ branch: 'trunk' })
    expect(git(lab.repo, 'symbolic-ref', 'refs/remotes/origin/HEAD')).toBe('refs/remotes/origin/trunk')
    lab.write('eslint.config.js', 'x\n')
    const head = lab.commit()
    const changed = lab.changed()
    expect(changed.status, changed.all).toBe(1)
    expect(listed(changed)).toEqual(['A eslint.config.js'])
    expect(lab.run(['run', '--base', lab.base, '.saen/process-kit-check.mjs']).ran).toBe('BASE')
    expect(lab.changed(head).status).toBe(1) // a commit not on trunk
  })

  it('no origin/HEAD: refs/remotes/origin/main; a base on another remote branch only is refused', () => {
    const lab = new Lab()
    git(lab.seed, 'checkout', '-q', '-b', 'trunk')
    writeFileSync(join(lab.seed, 'src.ts'), 'trunk\n')
    git(lab.seed, 'commit', '-q', '-am', 'trunk only')
    const trunkOnly = git(lab.seed, 'rev-parse', 'HEAD')
    git(lab.seed, 'push', '-q', lab.origin, 'trunk')
    git(lab.repo, 'fetch', '-q', 'origin')
    git(lab.repo, 'remote', 'set-head', 'origin', '-d')
    expect(lab.changed().status).toBe(0)
    const r = lab.changed(trunkOnly)
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('refs/remotes/origin/main')
    git(lab.repo, 'update-ref', '-d', 'refs/remotes/origin/main')
    const none = lab.changed()
    expect(none.status, none.all).toBe(1)
    expect(none.stderr).toContain('the default branch (refs/remotes/origin/main) is not in this repo')
  })
})

describe('importing the script runs nothing', () => {
  it('exports main and SYSTEM only', async () => {
    const lab = new Lab()
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import(${JSON.stringify(`file://${SCRIPT}`)}).then((m) => console.log(Object.keys(m).sort().join(',')))`], {
      cwd: lab.repo,
      encoding: 'utf8',
      env: { PATH, HOME, TMPDIR: lab.tmp },
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout.trim()).toBe('SYSTEM,main')
    expect(lab.temps()).toEqual([])
  })
})
