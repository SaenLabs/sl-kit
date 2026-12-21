/**
 * process-kit-local-gate.test.mjs — story 100.7: the local gate, `kit/core/.saen/local-gate.mjs`.
 *
 * Each test makes its own git repo in a temporary folder, with an empty temporary home folder, so no real git
 * config, hook or remote is read or changed. The repo's commands only add a line to `ran.log` beside the repo (and
 * exit with the code a test asks for), so a test sees what ran and how often. Most tests run the script with node,
 * as a hook or a person runs it; the timing test imports it and passes its own clock, as the script allows.
 * A push goes only to a bare repo in the same temporary folder. `gh` is a fake script that writes down its arguments.
 *
 * KIT_LOCAL_GATE_SCRIPT can name another copy of the script (to show these tests failing on a broken one).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const KIT_SAEN = join(REPO, 'kit', 'core', '.saen')
const SCRIPT = process.env.KIT_LOCAL_GATE_SCRIPT ?? join(KIT_SAEN, 'local-gate.mjs')
const MARKER = '# saenlabs-kit local gate'
const DESCRIPTION = "description=commands.verifyPr passed on the developer's computer"

// ── helpers ──────────────────────────────────────────────────────────────────

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-local-gate-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}

const HOME = temp('kit-local-gate-home-')
const PATH = process.env.PATH ?? ''
// story 102.4: a run of commands.verifyPr writes a machine-wide hold into run-ledger.mjs's state folder: never the
// real one. The test that imports the script runs it in this process, so this process gets the same folder.
const STATE = temp('kit-local-gate-state-')
process.env.SAEN_STATE_DIR = STATE
const ENV = { PATH, HOME, XDG_CONFIG_HOME: HOME, TMPDIR: tmpdir(), LC_ALL: 'C', SAEN_STATE_DIR: STATE }
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false']

/** git with no hooks, for setting a repo up. */
function git(dir, ...args) {
  const r = spawnSync('git', [...IDENTITY, '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...ENV, GIT_CONFIG_NOSYSTEM: '1' },
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

/** git as a person runs it: the hooks that are installed run. */
function gitWithHooks(dir, args, env = {}) {
  return spawnSync('git', [...IDENTITY, ...args], { cwd: dir, encoding: 'utf8', env: { ...ENV, ...env }, timeout: 60_000 })
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const ZERO = '0'.repeat(40)

/**
 * One repo with its settings committed on `main`. `verifyCommit` and `verifyPr` are shell texts; the defaults add a
 * line to ran.log and exit 0. `copyKit` puts the kit scripts in the repo's `.saen/`, for the hooks to run.
 */
class Lab {
  constructor({ settings = {}, verifyCommit, verifyPr, copyKit = false } = {}) {
    this.dir = temp()
    this.repo = join(this.dir, 'repo')
    this.log = join(this.dir, 'ran.log')
    mkdirSync(join(this.repo, '.saen'), { recursive: true })
    git(this.repo, 'init', '-q', '-b', 'main')
    this.verifyCommit = verifyCommit ?? this.logs('verifyCommit')
    this.verifyPr = verifyPr ?? this.logs('verifyPr')
    if (copyKit) {
      // every kit script, so a new import (broker.mjs -> broker-caps.mjs) cannot leave the hooks' copy short
      for (const name of readdirSync(dirname(SCRIPT)).filter((f) => f.endsWith('.mjs'))) copyFileSync(join(dirname(SCRIPT), name), join(this.repo, '.saen', name))
    }
    this.writeSettings(settings)
    this.commit('settings')
  }

  /** A shell text that adds `word` to ran.log and exits with `code`. */
  logs(word, code = 0) {
    return `{ printf '%s\\n' ${word} >> '${this.log}'; exit ${code}; }`
  }

  writeSettings(settings, raw) {
    const value = {
      schemaVersion: 1,
      commands: { verifyCommit: this.verifyCommit, verifyPr: this.verifyPr },
      optIn: { localGate: true },
      ...settings,
    }
    if (value.commands.verifyCommit === undefined) delete value.commands.verifyCommit
    if (value.commands.verifyPr === undefined) delete value.commands.verifyPr
    writeFileSync(join(this.repo, '.saen', 'process.json'), raw ?? `${JSON.stringify(value, null, 2)}\n`)
  }

  commit(message = 'change', file) {
    if (file) writeFileSync(join(this.repo, file), `${message}\n`)
    git(this.repo, 'add', '-A')
    git(this.repo, 'commit', '-q', '--allow-empty', '-m', message)
    return this.head()
  }

  head() {
    return git(this.repo, 'rev-parse', 'HEAD')
  }

  /** Runs the script with node in the repo. */
  run(args, { input = '', env = {}, cwd = this.repo, script = SCRIPT } = {}) {
    const r = spawnSync(process.execPath, [script, ...args], { cwd, input, encoding: 'utf8', env: { ...ENV, ...env }, timeout: 60_000 })
    expect(r.error, 'the script ended on its own').toBeUndefined()
    expect(r.stderr, 'the script loads').not.toMatch(/Cannot find module|ERR_MODULE_NOT_FOUND|SyntaxError: |at file:\/\//)
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, all: r.stdout + r.stderr }
  }

  /** What the repo's commands ran, in order. */
  ran() {
    return existsSync(this.log) ? readFileSync(this.log, 'utf8').split('\n').filter(Boolean) : []
  }

  clearLog() {
    rmSync(this.log, { force: true })
  }

  commonDir() {
    return realpathSync(join(this.repo, git(this.repo, 'rev-parse', '--git-common-dir')))
  }

  recordPath(commit) {
    return join(this.commonDir(), 'saen-local-gate', 'passed', commit)
  }

  /** git's hooks folder for this repo, asked without the hooks setting that git() adds. */
  hooksDir() {
    const r = spawnSync('git', ['rev-parse', '--git-path', 'hooks'], { cwd: this.repo, encoding: 'utf8', env: { ...ENV, GIT_CONFIG_NOSYSTEM: '1' } })
    return join(this.repo, r.stdout.trim())
  }

  /** One pre-push stdin line for a ref. */
  line(remoteRef, oid = this.head(), localRef = remoteRef, remoteOid = ZERO) {
    return `${localRef} ${oid} ${remoteRef} ${remoteOid}\n`
  }

  prePush(input, env = {}) {
    return this.run(['hook', 'pre-push', 'origin', 'https://github.com/acme/widgets.git'], { input, env })
  }
}

/** The files in a folder (none when it is missing). */
const filesIn = (dir) => (existsSync(dir) ? readdirSync(dir).sort() : [])

/** A folder that holds a fake `gh`, which writes its arguments to gh.log (one per line) and exits with `code`. */
function fakeGh(lab, code = 0, stderr = '') {
  const bin = join(lab.dir, 'bin')
  mkdirSync(bin, { recursive: true })
  const log = join(lab.dir, 'gh.log')
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > '${log}'\nprintf '%s\\n' '${stderr}' >&2\nexit ${code}\n`)
  chmodSync(join(bin, 'gh'), 0o755)
  return { path: `${bin}:${PATH}`, log, args: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').slice(0, -1) : null) }
}

/** A PATH that holds git only: no gh. */
function pathWithoutGh(lab) {
  const bin = join(lab.dir, 'nogh')
  mkdirSync(bin, { recursive: true })
  const found = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8', env: ENV }).stdout.trim()
  symlinkSync(found, join(bin, 'git'))
  return bin
}

// ── DW-1: install ────────────────────────────────────────────────────────────

describe('install writes the two hooks (DW-1)', () => {
  it('writes pre-commit and pre-push with the marker line, changes no git config, and a second run has nothing to do', () => {
    const lab = new Lab()
    const configBefore = git(lab.repo, 'config', '--list', '--show-origin')
    const first = lab.run(['install'])
    expect(first.status, first.all).toBe(0)
    const hooks = lab.hooksDir()
    for (const name of ['pre-commit', 'pre-push']) {
      const path = join(hooks, name)
      const text = readFileSync(path, 'utf8')
      expect(text.startsWith('#!/bin/sh\n')).toBe(true)
      expect(text.split('\n')).toContain(MARKER)
      expect(text).toContain(`exec node .saen/local-gate.mjs hook ${name} "$@"`)
      expect(statSync(path).mode & 0o777).toBe(0o755)
      expect(first.stdout).toContain(`installed: ${path}`)
    }
    expect(git(lab.repo, 'config', '--list', '--show-origin')).toBe(configBefore)
    const bytes = ['pre-commit', 'pre-push'].map((name) => readFileSync(join(hooks, name)))

    const second = lab.run(['install'])
    expect(second.status, second.all).toBe(0)
    expect(second.stdout).toContain('nothing to do')
    expect(second.stdout).not.toContain('installed:')
    expect(['pre-commit', 'pre-push'].map((name) => readFileSync(join(hooks, name)))).toEqual(bytes)
    expect(git(lab.repo, 'config', '--list', '--show-origin')).toBe(configBefore)
  })

  it("an older copy of its own hook (with the marker) is brought up to date; the hooks folder is git's, also from a linked worktree", () => {
    const lab = new Lab()
    const linked = join(lab.dir, 'linked')
    git(lab.repo, 'worktree', 'add', '-q', '-b', 'side', linked)
    const common = join(lab.commonDir(), 'hooks')
    writeFileSync(join(common, 'pre-push'), `#!/bin/sh\n${MARKER}\nexit 0\n`)
    const r = lab.run(['install'], { cwd: linked })
    expect(r.status, r.all).toBe(0)
    expect(readFileSync(join(common, 'pre-push'), 'utf8')).toContain('exec node .saen/local-gate.mjs hook pre-push')
    expect(readFileSync(join(common, 'pre-commit'), 'utf8')).toContain(MARKER)
  })

  it('with CI set it installs nothing and exits 0', () => {
    const lab = new Lab()
    const before = filesIn(lab.hooksDir())
    const r = lab.run(['install'], { env: { CI: 'true' } })
    expect(r.status, r.all).toBe(0)
    expect(r.stdout).toContain('CI')
    expect(filesIn(lab.hooksDir())).toEqual(before)
  })

  it.each(['false', '0', ''])('with CI set to %j it counts as not CI and installs the hooks', (ci) => {
    const lab = new Lab()
    const r = lab.run(['install'], { env: { CI: ci } })
    expect(r.status, r.all).toBe(0)
    expect(r.stdout).not.toContain('CI is set')
    for (const name of ['pre-commit', 'pre-push']) expect(readFileSync(join(lab.hooksDir(), name), 'utf8')).toContain(MARKER)
  })
})

// ── DW-2: install refuses ────────────────────────────────────────────────────

describe('install refuses and writes nothing (DW-2)', () => {
  it('a hook file without the marker: exit 1, the file is byte for byte the same, the other hook is not written', () => {
    const lab = new Lab()
    const path = join(lab.hooksDir(), 'pre-push')
    const own = '#!/bin/sh\n# my own hook\nexit 0\n'
    writeFileSync(path, own, { mode: 0o700 })
    const r = lab.run(['install'])
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('nothing was written')
    expect(r.stderr).toContain('node .saen/local-gate.mjs hook pre-push')
    expect(readFileSync(path, 'utf8')).toBe(own)
    expect(statSync(path).mode & 0o777).toBe(0o700)
    expect(existsSync(join(lab.hooksDir(), 'pre-commit'))).toBe(false)
  })

  it.each([
    ['in the repo', (lab) => git(lab.repo, 'config', 'core.hooksPath', '.husky')],
    ['in the global config', () => writeFileSync(join(HOME, '.gitconfig'), '[core]\n\thooksPath = .husky\n')],
  ])('core.hooksPath set %s: exit 1, nothing written, and the line to add is printed', (_, set) => {
    const lab = new Lab()
    set(lab)
    try {
      const before = filesIn(lab.hooksDir())
      const r = lab.run(['install'])
      expect(r.status, r.all).toBe(1)
      expect(r.stderr).toContain('core.hooksPath')
      expect(r.stderr).toContain('node .saen/local-gate.mjs hook pre-commit')
      expect(r.stderr).toContain('node .saen/local-gate.mjs hook pre-push')
      expect(filesIn(lab.hooksDir())).toEqual(before)
      expect(existsSync(join(lab.repo, '.husky'))).toBe(false)
    } finally {
      rmSync(join(HOME, '.gitconfig'), { force: true })
    }
  })

  it('a hook that is a symbolic link: exit 1, the link and its target are unchanged', () => {
    const lab = new Lab()
    const target = join(lab.dir, 'target')
    writeFileSync(target, `#!/bin/sh\n${MARKER}\n`)
    symlinkSync(target, join(lab.hooksDir(), 'pre-commit'))
    const r = lab.run(['install'])
    expect(r.status, r.all).toBe(1)
    expect(lstatSync(join(lab.hooksDir(), 'pre-commit')).isSymbolicLink()).toBe(true)
    expect(readFileSync(target, 'utf8')).toBe(`#!/bin/sh\n${MARKER}\n`)
    expect(existsSync(join(lab.hooksDir(), 'pre-push'))).toBe(false)
  })
})

// ── DW-3: off, and settings in error ─────────────────────────────────────────

describe('the switch and bad settings (DW-3)', () => {
  it('with optIn.localGate off (or missing), both hooks exit 0 and run nothing', () => {
    for (const settings of [{ optIn: { localGate: false } }, { optIn: {} }]) {
      const lab = new Lab({ settings })
      expect(lab.run(['hook', 'pre-commit'])).toMatchObject({ status: 0 })
      const other = lab.commit('second')
      git(lab.repo, 'checkout', '-q', '-b', 'side', 'HEAD~1')
      expect(lab.prePush(lab.line('refs/heads/main', other))).toMatchObject({ status: 0 })
      expect(lab.ran()).toEqual([])
    }
  })

  it.each([
    ['a missing brace', null, '{ "optIn": { "localGate": true }', 'not valid JSON'],
    ['optIn.localgate misspelled', { optIn: { localgate: true } }, null, 'optIn.localgate'],
    ['a bad warnMinutes', { localGate: { warnMinutes: 0 } }, null, 'localGate.warnMinutes'],
    ['a bad light branch', { localGate: { lightBranches: ['docs/**'] } }, null, 'localGate.lightBranches[0]'],
  ])('settings in error (%s): both hooks exit 1, name the error, and run nothing', (_, settings, raw, needle) => {
    const lab = new Lab()
    lab.writeSettings(settings ?? {}, raw ?? undefined)
    const commit = lab.run(['hook', 'pre-commit'])
    expect(commit.status, commit.all).toBe(1)
    expect(commit.stderr).toContain(needle)
    const push = lab.prePush(lab.line('refs/heads/main'))
    expect(push.status, push.all).toBe(1)
    expect(push.stderr).toContain(needle)
    expect(lab.ran()).toEqual([])
  })
})

// ── DW-4: pre-commit ─────────────────────────────────────────────────────────

describe('pre-commit runs commands.verifyCommit (DW-4)', () => {
  it("its exit code decides: 0 passes, anything else refuses; and through git's own hook it decides the commit", () => {
    const lab = new Lab({ copyKit: true })
    expect(lab.run(['hook', 'pre-commit'])).toMatchObject({ status: 0 })
    expect(lab.ran()).toEqual(['verifyCommit'])

    expect(lab.run(['install']).status).toBe(0)
    writeFileSync(join(lab.repo, 'a.txt'), 'a\n')
    git(lab.repo, 'add', 'a.txt')
    const passed = gitWithHooks(lab.repo, ['commit', '-q', '-m', 'passes'])
    expect(passed.status, passed.stderr).toBe(0)
    expect(lab.ran()).toEqual(['verifyCommit', 'verifyCommit'])

    lab.verifyCommit = lab.logs('verifyCommit-fails', 3)
    lab.writeSettings({})
    git(lab.repo, 'add', '-A')
    const head = lab.head()
    const refused = gitWithHooks(lab.repo, ['commit', '-q', '-m', 'refused'])
    expect(refused.status).not.toBe(0)
    expect(refused.stderr).toContain('commands.verifyCommit failed')
    expect(lab.head()).toBe(head)
    expect(lab.ran()).toEqual(['verifyCommit', 'verifyCommit', 'verifyCommit-fails'])
    const again = lab.run(['hook', 'pre-commit'])
    expect(again.status).toBe(1)
    expect(again.stderr).toContain('commands.verifyCommit failed (exit 3)')
    expect(again.stderr).toContain('the commit is refused')
  })

  it('a missing commands.verifyCommit: exit 1, naming the key', () => {
    const lab = new Lab()
    lab.verifyCommit = undefined
    lab.writeSettings({})
    const r = lab.run(['hook', 'pre-commit'])
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('commands.verifyCommit')
  })
})

// ── DW-5: verify ─────────────────────────────────────────────────────────────

describe('verify saves a pass record only for a clean, unchanged run (DW-5)', () => {
  it('passes: the record is in the common git folder (0700 folders, a 0600 file), and status says passed', () => {
    const lab = new Lab()
    const head = lab.head()
    const r = lab.run(['verify'])
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toEqual(['verifyPr'])
    const path = lab.recordPath(head)
    const record = JSON.parse(readFileSync(path, 'utf8'))
    expect(record).toMatchObject({ commit: head, tree: git(lab.repo, 'rev-parse', 'HEAD^{tree}'), verifyPrSha256: sha256(lab.verifyPr) })
    expect(record.minutes).toEqual(expect.any(Number))
    expect(Number.isNaN(Date.parse(record.date))).toBe(false)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(statSync(dirname(path)).mode & 0o777).toBe(0o700)
    expect(statSync(dirname(dirname(path))).mode & 0o777).toBe(0o700)
    expect(lab.run(['status'])).toMatchObject({ status: 0, stdout: `passed: ${head}\n` })
    expect(lab.run(['status', head]).status).toBe(0)
    expect(git(lab.repo, 'status', '--porcelain')).toBe('')
  })

  it('prints the exact commands.verifyPr text before it runs it', () => {
    const lab = new Lab()
    lab.verifyPr = `echo the-check-started; ${lab.logs('verifyPr')}`
    lab.writeSettings({})
    lab.commit('a check that prints')
    const r = lab.run(['verify'])
    expect(r.status, r.all).toBe(0)
    const shown = r.stdout.indexOf(`running commands.verifyPr for ${lab.head()}: ${lab.verifyPr}\n`)
    expect(shown, r.stdout).toBeGreaterThanOrEqual(0)
    expect(shown).toBeLessThan(r.stdout.indexOf('the-check-started\n'))
  })

  it('a dirty work tree: exit 1, nothing runs, no record', () => {
    const lab = new Lab()
    writeFileSync(join(lab.repo, 'untracked.txt'), 'x\n')
    const r = lab.run(['verify'])
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('not clean')
    expect(lab.ran()).toEqual([])
    expect(existsSync(lab.recordPath(lab.head()))).toBe(false)
    expect(lab.run(['status'])).toMatchObject({ status: 1, stdout: `not passed: ${lab.head()}: no pass record\n` })
  })

  it('verifyPr fails: exit 1, no record', () => {
    const lab = new Lab()
    lab.verifyPr = lab.logs('verifyPr-fails', 1)
    lab.writeSettings({})
    lab.commit('failing check')
    const r = lab.run(['verify'])
    expect(r.status, r.all).toBe(1)
    expect(lab.ran()).toEqual(['verifyPr-fails'])
    expect(existsSync(lab.recordPath(lab.head()))).toBe(false)
  })

  it.each([
    ['a file written during the run', (lab) => `printf x > '${join(lab.repo, 'made-by-check.txt')}'`],
    ['a commit made during the run', () => `git ${IDENTITY.join(' ')} commit -q --allow-empty -m meanwhile`],
    ['a tracked file changed during the run', (lab) => `printf changed >> '${join(lab.repo, '.saen', 'process.json')}'`],
  ])('verifyPr exits 0 but %s: exit 1, no record', (_, change) => {
    const lab = new Lab()
    lab.verifyPr = `${change(lab)}; ${lab.logs('verifyPr')}`
    lab.writeSettings({})
    const head = lab.commit('changing check')
    const r = lab.run(['verify'])
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('changed during the run')
    expect(lab.ran()).toEqual(['verifyPr'])
    expect(existsSync(lab.recordPath(head))).toBe(false)
  })

  it("the check gets the caller's environment without git's GIT_* variables, and the repo is the working folder's", () => {
    const other = new Lab()
    const lab = new Lab()
    lab.verifyPr = `test "$TURBO_FORCE" = true && test -z "$GIT_DIR" && test -z "$GIT_INDEX_FILE" && test -z "$GIT_WORK_TREE" && ${lab.logs('verifyPr')}`
    lab.writeSettings({})
    const head = lab.commit('env check')
    const gitVars = { GIT_DIR: join(other.repo, '.git'), GIT_INDEX_FILE: join(other.repo, '.git', 'index'), GIT_WORK_TREE: other.repo }
    const r = lab.run(['verify'], { env: { TURBO_FORCE: 'true', ...gitVars } })
    expect(r.status, r.all).toBe(0)
    expect(existsSync(lab.recordPath(head))).toBe(true)
    expect(existsSync(join(other.commonDir(), 'saen-local-gate'))).toBe(false)
  })

  it('a record folder that is a link is refused: no record is written through it, and a linked record does not count', () => {
    const lab = new Lab()
    const elsewhere = join(lab.dir, 'elsewhere')
    mkdirSync(elsewhere)
    symlinkSync(elsewhere, join(lab.commonDir(), 'saen-local-gate'))
    const r = lab.run(['verify'])
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('symbolic link')
    expect(filesIn(elsewhere)).toEqual([])

    const second = new Lab()
    expect(second.run(['verify']).status).toBe(0)
    const path = second.recordPath(second.head())
    const copy = join(second.dir, 'record-copy')
    copyFileSync(path, copy)
    rmSync(path)
    symlinkSync(copy, path)
    const status = second.run(['status'])
    expect(status.status, status.all).toBe(1)
    expect(status.stderr).toContain('is a symbolic link')
    const push = second.prePush(second.line('refs/tags/v1')) // refused: nothing is run through a link
    expect(push.status, push.all).toBe(1)
    expect(push.stderr).toContain('is a symbolic link')
    expect(second.ran()).toEqual(['verifyPr'])
  })

  it('a placeholder the gate cannot fill ({story}) is refused before anything runs', () => {
    const lab = new Lab()
    lab.verifyPr = `${lab.logs('verifyPr')} {story}`
    lab.writeSettings({})
    lab.commit('placeholder')
    const r = lab.run(['verify'])
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('{story}')
    expect(lab.ran()).toEqual([])
  })
})

// ── DW-6: pre-push ───────────────────────────────────────────────────────────

describe("pre-push decides each ref from git's stdin lines (DW-6)", () => {
  it('a delete passes and runs nothing', () => {
    const lab = new Lab()
    const r = lab.prePush(`(delete) ${ZERO} refs/heads/old ${lab.head()}\n`)
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toEqual([])
  })

  it('a branch that fits lightBranches runs verifyCommit only, once per push', () => {
    const lab = new Lab({ settings: { localGate: { lightBranches: ['docs/*', 'chore-*'] } } })
    const head = lab.commit('another')
    const old = git(lab.repo, 'rev-parse', 'HEAD~1')
    const r = lab.prePush(lab.line('refs/heads/docs/readme', old) + lab.line('refs/heads/chore-deps', head))
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toEqual(['verifyCommit'])
    // * does not reach past a /
    lab.clearLog()
    const deeper = lab.prePush(lab.line('refs/heads/docs/a/b', old))
    expect(deeper.status).toBe(1)
    expect(deeper.stderr).toContain(`refused: refs/heads/docs/a/b: ${old} has no pass record`)
    expect(lab.ran()).toEqual([])
  })

  it('a commit with a pass record passes without running anything', () => {
    const lab = new Lab()
    const head = lab.head()
    expect(lab.run(['verify']).status).toBe(0)
    lab.commit('later')
    lab.clearLog()
    const r = lab.prePush(lab.line('refs/heads/main', head) + lab.line('refs/tags/v1', head))
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toEqual([])
  })

  it('HEAD with no record on a clean tree runs verifyPr once, for every ref that names it, and saves the record', () => {
    const lab = new Lab()
    const head = lab.head()
    git(lab.repo, 'tag', '-a', '-m', 'a tag', 'v1')
    const tag = git(lab.repo, 'rev-parse', 'v1')
    const r = lab.prePush(lab.line('refs/heads/main', head) + lab.line('refs/heads/release', head) + lab.line('refs/tags/v1', tag))
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toEqual(['verifyPr'])
    expect(existsSync(lab.recordPath(head))).toBe(true)
  })

  it('HEAD with no record on a dirty tree is refused with the command to run; nothing runs', () => {
    const lab = new Lab()
    writeFileSync(join(lab.repo, 'dirty.txt'), 'x\n')
    const r = lab.prePush(lab.line('refs/heads/main'))
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('node .saen/local-gate.mjs verify')
    expect(lab.ran()).toEqual([])
  })

  it('another commit with no record is refused with the command to run; nothing runs', () => {
    const lab = new Lab()
    const old = lab.head()
    lab.commit('newer')
    const r = lab.prePush(lab.line('refs/heads/main', old))
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain(old)
    expect(r.stderr).toContain('node .saen/local-gate.mjs verify')
    expect(lab.ran()).toEqual([])
  })

  it('a record made with a different verifyPr text does not count', () => {
    const lab = new Lab()
    const old = lab.head()
    expect(lab.run(['verify']).status).toBe(0)
    lab.verifyPr = lab.logs('verifyPr-new')
    lab.writeSettings({})
    lab.commit('a new full check')
    lab.clearLog()
    const r = lab.prePush(lab.line('refs/heads/old-line', old))
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('another commands.verifyPr')
    expect(lab.ran()).toEqual([])
    expect(lab.run(['status', old])).toMatchObject({ status: 1, stdout: `not passed: ${old}: a pass record made with another commands.verifyPr than HEAD's\n` })
  })

  it('a record for another tree, or that is not JSON, does not count', () => {
    const lab = new Lab()
    const old = lab.head()
    expect(lab.run(['verify']).status).toBe(0)
    const head = lab.commit('newer', 'newer.txt') // another tree
    const path = lab.recordPath(old)
    const record = JSON.parse(readFileSync(path, 'utf8'))
    writeFileSync(lab.recordPath(head), JSON.stringify({ ...record, commit: head }), { mode: 0o600 }) // the old tree
    writeFileSync(path, '{', { mode: 0o600 })
    expect(lab.run(['status', old])).toMatchObject({ status: 1, stdout: `not passed: ${old}: a pass record that is not valid JSON\n` })
    expect(lab.run(['status', head])).toMatchObject({ status: 1, stdout: `not passed: ${head}: a pass record for another tree\n` })
  })

  it('a record for another commit with the same tree does not count', () => {
    const lab = new Lab()
    const first = lab.head()
    expect(lab.run(['verify']).status).toBe(0)
    const same = lab.commit('same tree') // an empty commit: the same tree as the first
    expect(git(lab.repo, 'rev-parse', `${same}^{tree}`)).toBe(git(lab.repo, 'rev-parse', `${first}^{tree}`))
    lab.commit('later')
    copyFileSync(lab.recordPath(first), lab.recordPath(same)) // still says commit: first
    lab.clearLog()
    expect(lab.run(['status', same])).toMatchObject({ status: 1, stdout: `not passed: ${same}: a pass record for another commit\n` })
    const r = lab.prePush(lab.line('refs/heads/main', same))
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain(`refused: refs/heads/main: ${same} has a pass record for another commit`)
    expect(lab.ran()).toEqual([])
  })

  const MALFORMED = [
    ['a short commit id', (lab) => `refs/heads/main ${lab.head().slice(0, 12)} refs/heads/main ${ZERO}\n`],
    ['an id that is not hex', (lab) => `refs/heads/main ${'g'.repeat(40)} refs/heads/main ${ZERO}\n`],
    ['an id in capitals', (lab) => `refs/heads/main ${lab.head().toUpperCase()} refs/heads/main ${ZERO}\n`],
    ['a 41-character id', (lab) => `refs/heads/main ${lab.head()}0 refs/heads/main ${ZERO}\n`],
    ['an extra field', (lab) => `refs/heads/main ${lab.head()} refs/heads/main ${ZERO} extra\n`],
    ['three fields', (lab) => `refs/heads/main ${lab.head()} refs/heads/main\n`],
    ['two spaces', (lab) => `refs/heads/main  ${lab.head()} refs/heads/main ${ZERO}\n`],
    ['a ref with $(...)', (lab) => `refs/heads/main ${lab.head()} refs/heads/$(touch${'${IFS}'}${join(lab.dir, 'pwned')}) ${ZERO}\n`],
    ['a ref with quotes', (lab) => `refs/heads/main ${lab.head()} refs/heads/a'b"c ${ZERO}\n`],
    ['a ref with a backtick', (lab) => `refs/heads/main ${lab.head()} refs/heads/\`id\` ${ZERO}\n`],
    ['a ref with a control character', (lab) => `refs/heads/main ${lab.head()} refs/heads/a\u0007b ${ZERO}\n`],
    ['a ref with a tab', (lab) => `refs/heads/main ${lab.head()} refs/heads/a\tb ${ZERO}\n`],
    ['a remote ref outside refs/', (lab) => `refs/heads/main ${lab.head()} main ${ZERO}\n`],
    ['a ref with ..', (lab) => `refs/heads/main ${lab.head()} refs/heads/a..b ${ZERO}\n`],
    ['a line without its line break', (lab) => `refs/heads/main ${lab.head()} refs/heads/main ${ZERO}`],
    ['a CR before the line break', (lab) => `refs/heads/main ${lab.head()} refs/heads/main ${ZERO}\r\n`],
    ['a bad line after a good delete', (lab) => `(delete) ${ZERO} refs/heads/old ${lab.head()}\nrefs/heads/main abc refs/heads/main ${ZERO}\n`],
  ]
  it.each(MALFORMED)('a malformed line (%s) refuses the whole push; nothing runs, no text reaches a shell', (_, make) => {
    const lab = new Lab({ settings: { localGate: { lightBranches: ['*'] } } })
    const r = lab.prePush(make(lab))
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('refused')
    expect(lab.ran()).toEqual([])
    expect(existsSync(join(lab.dir, 'pwned'))).toBe(false)
  })

  it('local refs as git writes them are accepted: HEAD~1, a commit id, (delete)', () => {
    const lab = new Lab({ settings: { localGate: { lightBranches: ['*'] } } })
    const head = lab.head()
    const r = lab.prePush(`HEAD~1 ${head} refs/heads/a ${ZERO}\n${head} ${head} refs/heads/b ${ZERO}\n`)
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toEqual(['verifyCommit'])
  })

  it('the local ref is not read: $(...) there reaches no shell', () => {
    const lab = new Lab({ settings: { localGate: { lightBranches: ['*'] } } })
    const r = lab.prePush(`$(touch${'${IFS}'}${join(lab.dir, 'pwned')}) ${lab.head()} refs/heads/main ${ZERO}\n`)
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toEqual(['verifyCommit'])
    expect(existsSync(join(lab.dir, 'pwned'))).toBe(false)
  })

  it('an empty push (no lines) passes and runs nothing', () => {
    const lab = new Lab()
    expect(lab.prePush('')).toMatchObject({ status: 0 })
    expect(lab.ran()).toEqual([])
  })
})

// ── review fixes: HEAD's settings decide the push, and each refusal path ──────

describe("pre-push takes the switch and lightBranches from HEAD's settings (DW-6, review M2)", () => {
  it('an uncommitted switch-off does not turn the push gate off, and one line says so', () => {
    const lab = new Lab()
    const old = lab.head()
    lab.commit('newer')
    lab.writeSettings({ optIn: { localGate: false } })
    const r = lab.prePush(lab.line('refs/heads/main', old))
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain(".saen/process.json on disk differs from HEAD's on optIn.localGate or localGate.lightBranches")
    expect(r.stderr).toContain(`refused: refs/heads/main: ${old} has no pass record`)
    expect(lab.ran()).toEqual([])

    lab.commit('the switch off, committed')
    const off = lab.prePush(lab.line('refs/heads/main', old))
    expect(off.status, off.all).toBe(0)
    expect(off.stderr).not.toContain('differs')
    expect(lab.ran()).toEqual([])
  })

  it('an uncommitted lightBranches does not make a branch light', () => {
    const lab = new Lab()
    const old = lab.head()
    lab.commit('newer')
    lab.writeSettings({ localGate: { lightBranches: ['*'] } })
    const r = lab.prePush(lab.line('refs/heads/feature', old))
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain("differs from HEAD's")
    expect(r.stderr).toContain(`refused: refs/heads/feature: ${old} has no pass record`)
    expect(lab.ran()).toEqual([])
  })

  it("HEAD's settings in error refuse the push, even when the copy on disk is good", () => {
    const lab = new Lab()
    lab.writeSettings({ localGate: { warnMinutes: 0 } })
    lab.commit('bad settings')
    lab.writeSettings({})
    const r = lab.prePush(lab.line('refs/heads/main'))
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('the settings in HEAD are in error')
    expect(r.stderr).toContain('localGate.warnMinutes')
    expect(lab.ran()).toEqual([])
  })
})

describe('pre-push refuses when a check it runs fails (DW-6, review M3)', () => {
  it('a light branch whose commands.verifyCommit fails: exit 1', () => {
    const lab = new Lab()
    lab.verifyCommit = lab.logs('verifyCommit-fails', 3)
    lab.writeSettings({ localGate: { lightBranches: ['docs/*'] } })
    lab.commit('a failing quick check')
    const r = lab.prePush(lab.line('refs/heads/docs/readme'))
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('commands.verifyCommit failed (exit 3)')
    expect(r.stderr).toContain('the push is refused')
    expect(lab.ran()).toEqual(['verifyCommit-fails'])
  })

  it('HEAD on a clean tree whose commands.verifyPr fails inside pre-push: exit 1, no record', () => {
    const lab = new Lab()
    lab.verifyPr = lab.logs('verifyPr-fails', 7)
    lab.writeSettings({})
    const head = lab.commit('a failing full check')
    const r = lab.prePush(lab.line('refs/heads/main', head))
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('commands.verifyPr failed (exit 7)')
    expect(r.stderr).toContain('the push is refused')
    expect(lab.ran()).toEqual(['verifyPr-fails'])
    expect(existsSync(lab.recordPath(head))).toBe(false)
    expect(lab.run(['status'])).toMatchObject({ status: 1, stdout: `not passed: ${head}: no pass record\n` })
  })

  it('one light ref and one refused ref: exit 1 and nothing runs', () => {
    const lab = new Lab({ settings: { localGate: { lightBranches: ['docs/*'] } } })
    const old = lab.head()
    lab.commit('newer')
    const r = lab.prePush(lab.line('refs/heads/docs/readme') + lab.line('refs/heads/main', old))
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain(`refused: refs/heads/main: ${old} has no pass record`)
    expect(lab.ran()).toEqual([])
  })
})

describe('legal ref names and long branch names (DW-6, review L2 and L3)', () => {
  it('a real push of fix/#123 and of HEAD@{0}:refs/heads/x passes the ref check', () => {
    const lab = new Lab({ copyKit: true, settings: { localGate: { lightBranches: ['fix/*', 'x'] } } })
    const remote = join(lab.dir, 'remote.git')
    git(lab.dir, 'init', '-q', '--bare', remote)
    git(lab.repo, 'remote', 'add', 'origin', remote)
    expect(lab.run(['install']).status).toBe(0)
    git(lab.repo, 'branch', 'fix/#123')
    for (const spec of ['fix/#123', 'HEAD@{0}:refs/heads/x']) {
      const pushed = gitWithHooks(lab.repo, ['push', '-q', 'origin', spec])
      expect(pushed.status, pushed.stderr).toBe(0)
      expect(pushed.stderr).not.toContain('refused')
    }
    expect(lab.ran()).toEqual(['verifyCommit', 'verifyCommit'])
    for (const ref of ['refs/heads/fix/#123', 'refs/heads/x']) expect(git(lab.dir, '--git-dir', remote, 'rev-parse', ref)).toBe(lab.head())
  })

  it('a 3-star pattern against a long branch name that it does not fit ends quickly', () => {
    const lab = new Lab({ settings: { localGate: { lightBranches: ['*a*a*b'] } } })
    const old = lab.head()
    lab.commit('newer')
    const started = Date.now()
    const r = lab.prePush(lab.line(`refs/heads/${'a'.repeat(1000)}`, old))
    expect(Date.now() - started).toBeLessThan(10_000)
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('has no pass record')
    expect(lab.ran()).toEqual([])
  })
})

// ── DW-7: a real push ────────────────────────────────────────────────────────

describe('a real git push goes through the installed hook (DW-7)', () => {
  it('refused with no record, allowed after verify', () => {
    const lab = new Lab({ copyKit: true })
    const remote = join(lab.dir, 'remote.git')
    git(lab.dir, 'init', '-q', '--bare', remote)
    git(lab.repo, 'remote', 'add', 'origin', remote)
    expect(lab.run(['install']).status).toBe(0)
    const head = lab.head()

    // HEAD on a dirty tree has no record and cannot be checked now
    writeFileSync(join(lab.repo, 'scratch.txt'), 'x\n')
    const refused = gitWithHooks(lab.repo, ['push', 'origin', 'main'])
    expect(refused.status).not.toBe(0)
    expect(refused.stderr).toContain('node .saen/local-gate.mjs verify')
    expect(spawnSync('git', ['--git-dir', remote, 'rev-parse', '--verify', '--quiet', 'refs/heads/main'], { encoding: 'utf8', env: ENV }).status).not.toBe(0)
    expect(lab.ran()).toEqual([])

    rmSync(join(lab.repo, 'scratch.txt'))
    expect(lab.run(['verify']).status).toBe(0)
    expect(lab.ran()).toEqual(['verifyPr'])
    const allowed = gitWithHooks(lab.repo, ['push', 'origin', 'main'])
    expect(allowed.status, allowed.stderr).toBe(0)
    expect(git(lab.dir, '--git-dir', remote, 'rev-parse', 'refs/heads/main')).toBe(head)
    expect(lab.ran()).toEqual(['verifyPr']) // the record was enough: nothing ran again
  })
})

// ── DW-8: post-status ────────────────────────────────────────────────────────

describe('post-status sends one local-verify status with gh (DW-8)', () => {
  const SECRET = 'not-a-real-secret-value-4f1c'

  it.each([
    ['https://github.com/acme/widgets.git', 'origin', []],
    ['https://github.com/acme/widgets', 'origin', []],
    ['git@github.com:acme/widgets.git', 'origin', []],
    ['ssh://git@github.com/acme/widgets.git', 'upstream', ['upstream']],
  ])('%s: exactly repos/acme/widgets/statuses/<HEAD>, success, local-verify', (url, remote, args) => {
    const lab = new Lab()
    git(lab.repo, 'remote', 'add', remote, url)
    expect(lab.run(['verify']).status).toBe(0)
    const gh = fakeGh(lab)
    const r = lab.run(['post-status', ...args], { env: { PATH: gh.path, GH_TOKEN: SECRET, OTHER_SECRET: SECRET } })
    expect(r.status, r.all).toBe(0)
    expect(gh.args()).toEqual([
      'api', '--hostname', 'github.com', '-X', 'POST', `repos/acme/widgets/statuses/${lab.head()}`, '-f', 'state=success', '-f', 'context=local-verify', '-f', DESCRIPTION,
    ])
    expect(r.all).not.toContain(SECRET)
  })

  it("the status goes to the push URL's repo, on github.com whatever GH_HOST says", () => {
    const lab = new Lab()
    git(lab.repo, 'remote', 'add', 'origin', 'https://github.com/acme/fetch-only.git')
    git(lab.repo, 'remote', 'set-url', '--push', 'origin', 'git@github.com:acme/widgets.git')
    expect(lab.run(['verify']).status).toBe(0)
    const gh = fakeGh(lab)
    const r = lab.run(['post-status'], { env: { PATH: gh.path, GH_HOST: 'example.invalid' } })
    expect(r.status, r.all).toBe(0)
    expect(gh.args().slice(0, 5)).toEqual(['api', '--hostname', 'github.com', '-X', 'POST'])
    expect(gh.args()[5]).toBe(`repos/acme/widgets/statuses/${lab.head()}`)

    rmSync(gh.log)
    git(lab.repo, 'remote', 'set-url', '--push', 'origin', 'https://example.invalid/acme/widgets.git')
    const refused = lab.run(['post-status'], { env: { PATH: gh.path } })
    expect(refused.status, refused.all).toBe(1)
    expect(refused.stderr).toContain('is not a github.com repo')
    expect(gh.args()).toBe(null)
  })

  it('no pass record: exit 1, gh is not run', () => {
    const lab = new Lab()
    git(lab.repo, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git')
    const gh = fakeGh(lab)
    const r = lab.run(['post-status'], { env: { PATH: gh.path } })
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('verify')
    expect(gh.args()).toBe(null)
  })

  it.each([
    'https://github.com.evil.example/acme/widgets.git',
    'https://evil.example/github.com/acme/widgets.git',
    'https://user:token@github.com/acme/widgets.git',
    'http://github.com/acme/widgets.git',
    'git@github.com.evil.example:acme/widgets.git',
    'git@evil.example:github.com/widgets.git',
    'ssh://git@github.com:22/acme/widgets.git',
    '/srv/git/widgets.git',
    'file:///srv/git/widgets.git',
    'ext::sh -c touch% /tmp/x',
    'https://github.com/acme/widgets/extra',
    'https://github.com/acme/..',
    'https://github.com/acme/wid gets',
    'https://github.com/-acme/widgets',
  ])('a remote that is not a github.com repo (%s): exit 1, gh is not run, the URL is not printed', (url) => {
    const lab = new Lab()
    git(lab.repo, 'remote', 'add', 'origin', url)
    expect(lab.run(['verify']).status).toBe(0)
    const gh = fakeGh(lab)
    const r = lab.run(['post-status'], { env: { PATH: gh.path } })
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('github.com')
    expect(r.all).not.toContain(url)
    expect(gh.args()).toBe(null)
  })

  it('gh missing: exit 1 with a clear line', () => {
    const lab = new Lab()
    git(lab.repo, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git')
    expect(lab.run(['verify']).status).toBe(0)
    const r = lab.run(['post-status'], { env: { PATH: pathWithoutGh(lab) } })
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('gh')
    expect(r.stderr.trim().split('\n')).toHaveLength(1)
  })

  it('gh fails: exit 1, one short line, and neither the token nor the environment is printed', () => {
    const lab = new Lab()
    git(lab.repo, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git')
    expect(lab.run(['verify']).status).toBe(0)
    // a token-shaped text, built from parts so that this file holds none
    const token = ['gh', 'p_', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('')
    const gh = fakeGh(lab, 1, `HTTP 401: Bad credentials (${token})`)
    const r = lab.run(['post-status'], { env: { PATH: gh.path, GH_TOKEN: token, OTHER_SECRET: SECRET } })
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('gh api failed')
    expect(r.stderr).toContain('HTTP 401')
    expect(r.all).not.toContain(token)
    expect(r.all).not.toContain(SECRET)
    expect(r.stderr.trim().split('\n')).toHaveLength(1)
  })

  it('a bad remote name or extra arguments: exit 2', () => {
    const lab = new Lab()
    for (const args of [['post-status', '-x'], ['post-status', 'a b'], ['post-status', 'origin', 'more'], ['status', '--all'], ['verify', 'x'], ['hook', 'post-merge'], ['nothing']]) {
      expect(lab.run(args).status, args.join(' ')).toBe(2)
    }
  })
})

// ── DW-12: timing ────────────────────────────────────────────────────────────

describe('verify reports its minutes, and warns past localGate.warnMinutes (DW-12)', () => {
  /** Runs verify in this process with a clock that moves `minutes` during the check. */
  async function verifyWithClock(lab, minutes) {
    const { main, SYSTEM } = await import(pathToFileURL(SCRIPT).href)
    const out = []
    const err = []
    let calls = 0
    const system = {
      ...SYSTEM,
      cwd: () => lab.repo,
      now: () => (calls++ === 0 ? 1_000_000 : 1_000_000 + minutes * 60_000),
      out: (text) => out.push(text),
      err: (text) => err.push(text),
      runShell: (command, cwd) => {
        const ran = spawnSync('/bin/bash', ['-c', command], { cwd, stdio: 'ignore' })
        return { code: ran.status, signal: ran.signal, error: ran.error !== undefined }
      },
    }
    const code = await main(['verify'], system)
    return { code, out: out.join(''), err: err.join('') }
  }

  it('prints the minutes and saves them in the record', () => {
    const lab = new Lab()
    const r = lab.run(['verify'])
    expect(r.status, r.all).toBe(0)
    expect(r.stdout).toMatch(/commands\.verifyPr took \d+\.\d minutes/)
    expect(r.all).not.toContain('sl-fast-checks')
  })

  it('a run longer than warnMinutes prints the warning naming sl-fast-checks and still saves the record', async () => {
    const lab = new Lab({ settings: { localGate: { warnMinutes: 2 } } })
    const head = lab.head()
    const slow = await verifyWithClock(lab, 3)
    expect(slow.code, slow.err).toBe(0)
    expect(slow.out).toContain('commands.verifyPr took 3.0 minutes')
    expect(slow.out + slow.err).toContain('sl-fast-checks')
    expect(slow.out + slow.err).toContain('localGate.warnMinutes')
    expect(JSON.parse(readFileSync(lab.recordPath(head), 'utf8')).minutes).toBe(3)

    const fast = new Lab({ settings: { localGate: { warnMinutes: 2 } } })
    const quick = await verifyWithClock(fast, 1.5)
    expect(quick.code, quick.err).toBe(0)
    expect(quick.out + quick.err).not.toContain('sl-fast-checks')
    expect(JSON.parse(readFileSync(fast.recordPath(fast.head()), 'utf8')).minutes).toBe(1.5)
  })

  it('importing the script runs nothing', async () => {
    const lab = new Lab()
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import(${JSON.stringify(pathToFileURL(SCRIPT).href)}).then((m) => console.log(Object.keys(m).sort().join(',')))`], {
      cwd: lab.repo,
      encoding: 'utf8',
      env: ENV,
    })
    expect(r.status, r.stderr).toBe(0)
    // story 118.2: passFor, verify's own checks and record for full-check.mjs and broker.mjs run
    expect(r.stdout.trim()).toBe('HOOK_MARKER,SYSTEM,githubRepo,hookText,main,parsePushLines,passFor')
    expect(filesIn(lab.hooksDir()).filter((name) => !name.endsWith('.sample'))).toEqual([])
    expect(lab.ran()).toEqual([])
  })
})

// ── story 100.11: known failures ─────────────────────────────────────────────

describe("verify and post-status name HEAD's known failures (story 100.11, DW-6)", () => {
  /** Commits a register with these ids (or this raw text) in .saen/known-failures.json. */
  function commitRegister(lab, ids, raw) {
    const entries = (ids ?? []).map((id) => ({ id, check: 'unit', line: `FAIL ${id}`, firstSeen: { date: '2026-12-01', commit: 'abc1234' }, batch: 1, ruling: 'fix', by: 'the owner', story: 'S-1' }))
    writeFileSync(join(lab.repo, '.saen', 'known-failures.json'), raw ?? `${JSON.stringify({ batch: 1, entries }, null, 2)}\n`)
    return lab.commit('register')
  }
  const record = (lab, commit) => JSON.parse(readFileSync(lab.recordPath(commit), 'utf8'))
  const descriptionOf = (gh) => gh.args().find((arg) => arg.startsWith('description='))

  it('a register with entries: the record keeps their ids; verify, status and post-status say the register holds them (L2)', () => {
    const lab = new Lab()
    git(lab.repo, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git')
    const head = commitRegister(lab, ['login-timeout', 'flaky.date'])
    const r = lab.run(['verify'])
    expect(r.status, r.all).toBe(0)
    expect(r.stdout).toContain('local-gate: register holds 2 known failures (login-timeout, flaky.date)\n')
    expect(r.all).not.toContain('passed with')
    expect(record(lab, head).known).toEqual(['login-timeout', 'flaky.date'])
    expect(lab.run(['status'])).toMatchObject({ status: 0, stdout: `passed: ${head}; register holds 2 known failures (login-timeout, flaky.date)\n` })
    const gh = fakeGh(lab)
    const sent = lab.run(['post-status'], { env: { PATH: gh.path } })
    expect(sent.status, sent.all).toBe(0)
    expect(descriptionOf(gh)).toBe('description=commands.verifyPr passed; register holds 2 known failures (login-timeout, flaky.date)')
  })

  it.each([
    ['no register', null],
    ['an empty register', []],
  ])('%s: no `known` in the record, no line, and the plain description', (_, ids) => {
    const lab = new Lab()
    git(lab.repo, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git')
    const head = ids === null ? lab.head() : commitRegister(lab, ids)
    const r = lab.run(['verify'])
    expect(r.status, r.all).toBe(0)
    expect(r.all).not.toContain('known failures')
    expect(Object.keys(record(lab, head)).sort()).toEqual(['commit', 'date', 'minutes', 'tree', 'verifyPrSha256'])
    expect(lab.run(['status'])).toMatchObject({ status: 0, stdout: `passed: ${head}\n` })
    const gh = fakeGh(lab)
    expect(lab.run(['post-status'], { env: { PATH: gh.path } }).status).toBe(0)
    expect(descriptionOf(gh)).toBe(DESCRIPTION)
  })

  it('ids that do not fit 140 characters are cut, and the list ends in …', () => {
    const lab = new Lab()
    git(lab.repo, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git')
    const ids = ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40), 'd'.repeat(64)]
    commitRegister(lab, ids)
    expect(lab.run(['verify']).status).toBe(0)
    const gh = fakeGh(lab)
    expect(lab.run(['post-status'], { env: { PATH: gh.path } }).status).toBe(0)
    const description = descriptionOf(gh).slice('description='.length)
    expect(description).toBe(`commands.verifyPr passed; register holds 4 known failures (${'a'.repeat(40)}, …)`)
    expect(description.length).toBeLessThanOrEqual(140)

    const one = new Lab()
    git(one.repo, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git')
    const longest = ['e'.repeat(64), 'f'.repeat(64)]
    commitRegister(one, longest)
    expect(one.run(['verify']).status).toBe(0)
    const gh2 = fakeGh(one)
    expect(one.run(['post-status'], { env: { PATH: gh2.path } }).status).toBe(0)
    const cut = descriptionOf(gh2).slice('description='.length)
    expect(cut).toBe(`commands.verifyPr passed; register holds 2 known failures (${'e'.repeat(64)}, …)`)
    expect(cut.length).toBeLessThanOrEqual(140)
  })

  it.each([
    ['not JSON', '{ "entries": [', 'is not valid UTF-8 JSON'],
    ['not a list of entries', '{ "entries": {} }', 'is not an object with a list of entries'],
    ['an entry without a good id', '{ "entries": [ { "id": "$(touch x)" } ] }', 'has an entry without a good id'],
    ['an id twice', '{ "entries": [ { "id": "a" }, { "id": "a" } ] }', 'has an id twice'],
  ])("HEAD's register is %s: exit 1, nothing runs, no record", (_, raw, error) => {
    const lab = new Lab()
    const head = commitRegister(lab, null, raw)
    const r = lab.run(['verify'])
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain(`HEAD's .saen/known-failures.json ${error}`)
    expect(lab.ran()).toEqual([])
    expect(existsSync(lab.recordPath(head))).toBe(false)
  })

  it("HEAD's register is a committed symbolic link: exit 1, nothing runs, no record", () => {
    const lab = new Lab()
    symlinkSync('process.json', join(lab.repo, '.saen', 'known-failures.json'))
    const head = lab.commit('a linked register')
    const r = lab.run(['verify'])
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('is not a regular file')
    expect(lab.ran()).toEqual([])
    expect(existsSync(lab.recordPath(head))).toBe(false)
  })

  it.each([
    ['a .gitignore line', (lab) => writeFileSync(join(lab.repo, '.gitignore'), '.saen/known-failures.json\n')],
    ['.git/info/exclude', (lab) => {
      mkdirSync(join(lab.repo, '.git', 'info'), { recursive: true })
      writeFileSync(join(lab.repo, '.git', 'info', 'exclude'), '.saen/known-failures.json\n')
    }],
  ])('a register on disk but not committed (ignored by %s): exit 1 before the run, no record (M1)', (_, ignore) => {
    const lab = new Lab()
    ignore(lab)
    const head = lab.commit('ignore the register')
    writeFileSync(join(lab.repo, '.saen', 'known-failures.json'), `${JSON.stringify({ batch: 1, entries: [{ id: 'on-disk-only' }] })}\n`)
    const r = lab.run(['verify'])
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('the register is on disk but not committed')
    expect(lab.ran()).toEqual([])
    expect(existsSync(lab.recordPath(head))).toBe(false)
  })

  it('a pass record whose `known` is not a list of ids does not count', () => {
    const lab = new Lab()
    const head = commitRegister(lab, ['a'])
    expect(lab.run(['verify']).status).toBe(0)
    writeFileSync(lab.recordPath(head), `${JSON.stringify({ ...record(lab, head), known: ['$(touch x)'] })}\n`)
    expect(lab.run(['status'])).toMatchObject({ status: 1, stdout: `not passed: ${head}: a pass record whose known failures are not a list of ids\n` })
  })
})

// ── story 101.4: the judge comes from main ───────────────────────────────────

describe('optIn.judgeFromMain: the merge base with the default ref judges (story 101.4, DW-6 to DW-8)', () => {
  /** A shell text that adds `<word> <$SAEN_JUDGE_BASE>` to ran.log. */
  const logsBase = (lab, word) => `{ printf '%s %s\\n' ${word} "\${SAEN_JUDGE_BASE-unset}" >> '${lab.log}'; }`
  const JUDGE = { optIn: { localGate: true, judgeFromMain: true }, judgeFiles: ['.github/**'] }

  /**
   * A lab whose `main` commit (the base) is refs/remotes/origin/main, named by refs/remotes/origin/HEAD, with `base`
   * settings and commands.verifyPr `BASE`; then a branch `feat` whose commit has `head` settings and `HEAD`.
   */
  function judgeLab({ base = JUDGE, head = JUDGE, headVerifyPr = 'HEAD', register } = {}) {
    const lab = new Lab({ settings: base })
    lab.verifyPr = logsBase(lab, 'BASE')
    lab.writeSettings(base)
    const baseId = lab.commit('base settings')
    git(lab.repo, 'update-ref', 'refs/remotes/origin/main', baseId)
    git(lab.repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    git(lab.repo, 'checkout', '-q', '-b', 'feat')
    lab.verifyPr = logsBase(lab, headVerifyPr)
    lab.writeSettings(head)
    if (register) writeFileSync(join(lab.repo, '.saen', 'known-failures.json'), `${JSON.stringify({ batch: 1, entries: register.map((id) => ({ id })) })}\n`)
    const headId = lab.commit('head settings')
    return { lab, baseId, headId }
  }
  const record = (lab, commit) => JSON.parse(readFileSync(lab.recordPath(commit), 'utf8'))
  const lines = (text, part) => text.split('\n').filter((line) => line.includes(part))

  it("DW-6: verify runs the merge base's commands.verifyPr with $SAEN_JUDGE_BASE, says HEAD's differs in one line, and the record keeps judgeBase", () => {
    const { lab, baseId, headId } = judgeLab()
    const r = lab.run(['verify'])
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toEqual([`BASE ${baseId}`])
    expect(lines(r.stderr, "HEAD's commands.verifyPr differs from the merge base's")).toEqual([
      `local-gate: HEAD's commands.verifyPr differs from the merge base's (${baseId}); the merge base's is used (optIn.judgeFromMain)`,
    ])
    expect(r.stdout).toContain(`optIn.judgeFromMain is on at the merge base ${baseId}`)
    expect(record(lab, headId).judgeBase).toBe(baseId)
    expect(record(lab, headId).verifyPrSha256).toBe(sha256(logsBase(lab, 'BASE')))
    expect(lab.run(['status'])).toMatchObject({ status: 0, stdout: `passed: ${headId}\n` })
  })

  it('DW-6: a pass record made against another merge base (or none) does not count', () => {
    const { lab, headId } = judgeLab()
    expect(lab.run(['verify']).status).toBe(0)
    const saved = record(lab, headId)
    writeFileSync(lab.recordPath(headId), `${JSON.stringify({ ...saved, judgeBase: 'f'.repeat(40) })}\n`)
    expect(lab.run(['status'])).toMatchObject({ status: 1, stdout: `not passed: ${headId}: a pass record made against another merge base\n` })
    const { judgeBase, ...without } = saved
    expect(judgeBase).toMatch(/^[0-9a-f]{40}$/)
    writeFileSync(lab.recordPath(headId), `${JSON.stringify(without)}\n`)
    expect(lab.run(['status']).status).toBe(1)
  })

  it("DW-6: HEAD's commands.verifyPr turned to `true` does not run; the base's does", () => {
    const { lab, baseId } = judgeLab()
    lab.verifyPr = 'true'
    lab.writeSettings(JUDGE)
    lab.commit('weaken the check')
    const r = lab.run(['verify'])
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toEqual([`BASE ${baseId}`])
  })

  it('DW-7: HEAD adds its branch to localGate.lightBranches: the base decides, so the push runs the full check, with one line', () => {
    const { lab, baseId } = judgeLab({ head: { ...JUDGE, localGate: { lightBranches: ['feat'] } } })
    const r = lab.prePush(lab.line('refs/heads/feat'))
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toEqual([`BASE ${baseId}`]) // verifyPr from the base, not verifyCommit
    expect(lines(r.stderr, "HEAD's localGate.lightBranches differs")).toHaveLength(1)
  })

  it('DW-7: HEAD turns optIn.localGate off: the base keeps the gate on, so a commit with no record is refused', () => {
    const { lab, baseId } = judgeLab({ head: { ...JUDGE, optIn: { localGate: false, judgeFromMain: true } } })
    const r = lab.prePush(lab.line('refs/heads/other', baseId))
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain(`refused: refs/heads/other: ${baseId} has no pass record`)
    expect(lines(r.stderr, "HEAD's optIn.localGate differs")).toHaveLength(1)
    expect(lab.ran()).toEqual([])
  })

  it("DW-7: HEAD's register adds an entry: one line names it, and the record keeps the base's (none)", () => {
    const { lab, baseId, headId } = judgeLab({ register: ['own-failing-check'] })
    const r = lab.prePush(lab.line('refs/heads/feat'))
    expect(r.status, r.all).toBe(0)
    expect(lines(r.stderr, 'known-failures.json differs')).toEqual([
      `local-gate: HEAD's .saen/known-failures.json differs from the merge base's (${baseId}): HEAD's adds own-failing-check; the merge base's is used (optIn.judgeFromMain)`,
    ])
    expect(record(lab, headId).known).toBeUndefined()
    expect(record(lab, headId).judgeBase).toBe(baseId)
  })

  it('DW-8: the switch on only at HEAD changes nothing: HEAD judges itself, with no SAEN_JUDGE_BASE and no judgeBase', () => {
    const { lab, headId } = judgeLab({ base: { optIn: { localGate: true } } })
    const r = lab.run(['verify'])
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toEqual(['HEAD unset'])
    expect(r.all).not.toContain('judgeFromMain')
    expect(r.all).not.toContain('differs')
    expect(Object.keys(record(lab, headId)).sort()).toEqual(['commit', 'date', 'minutes', 'tree', 'verifyPrSha256'])
  })

  it('the default ref is the one refs/remotes/origin/HEAD names (trunk); the switch on at the tip but no merge base is refused', () => {
    const { lab, baseId } = judgeLab()
    git(lab.repo, 'update-ref', 'refs/remotes/origin/trunk', baseId)
    git(lab.repo, 'update-ref', '-d', 'refs/remotes/origin/main')
    git(lab.repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk')
    expect(lab.run(['verify']).status).toBe(0)
    expect(lab.ran()).toEqual([`BASE ${baseId}`])

    git(lab.repo, 'checkout', '-q', '--orphan', 'lonely')
    lab.commit('no shared history')
    const r = lab.run(['verify'])
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('no merge base with refs/remotes/origin/trunk')
  })
})

// ── story 102.4, DW-15: the machine-wide hold around commands.verifyPr ──────────

describe('story 102.4, DW-15: the local gate holds the machine while commands.verifyPr runs', () => {
  const WORKERS = join(KIT_SAEN, 'workers.mjs')
  /** A program that waits until the file named first exists, then exits with the code named second. */
  const WAIT = 'const [f, c] = process.argv.slice(1); const t = setInterval(() => { if (require("fs").existsSync(f)) { clearInterval(t); process.exit(Number(c)) } }, 50)'
  const waitingCheck = (file, code = 0) => `node -e '${WAIT}' '${file}' ${code}`
  const holdLines = (state) => {
    const file = join(state, 'holds.jsonl')
    return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
  }
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
  async function until(test, what, limit = 60_000) {
    const end = Date.now() + limit
    while (!test()) {
      if (Date.now() > end) throw new Error(`waited ${limit} ms for ${what}`)
      await sleep(50)
    }
  }
  /** workers.mjs may-start, in this process, for a repo with workers.max 8, at no load, with this state folder. */
  async function mayStart(state, own = []) {
    const { main, SYSTEM } = await import(pathToFileURL(WORKERS).href)
    const asker = new Lab({ settings: { workers: { max: 8 } } })
    let out = ''
    const code = await main(['may-start', '--running', '4', ...own.flatMap((id) => ['--own', id])], {
      ...SYSTEM,
      cwd: () => asker.repo,
      stateDir: () => state,
      loadavg: () => [0, 0, 0],
      busyCores: () => null, // the machine as given: not this machine's busy cores
      // story 104.4: may-start asks the broker; 2 CPUs beside its reserve leave one, which a hold fills (from 1.8.0,
      // 106.1 DW-7, the reserve of 4 is cut to a quarter of the CPUs, at least 1 and at most all but 1)
      cpus: () => 2,
      memory: () => ({ total: 64 * 2 ** 30, available: 48 * 2 ** 30 }),
      env: () => ({}),
      out: (text) => (out += text),
      err: (text) => (out += text),
    })
    return { code, lines: out.split('\n').filter(Boolean) }
  }
  /** `local-gate.mjs <args>` started in the lab's repo, not waited for. */
  function startGate(lab, args, env, input = '') {
    const child = spawn(process.execPath, [SCRIPT, ...args], { cwd: lab.repo, env: { ...ENV, ...env }, stdio: ['pipe', 'pipe', 'pipe'] })
    child.stdin.end(input)
    let output = ''
    child.stdout.on('data', (chunk) => (output += chunk))
    child.stderr.on('data', (chunk) => (output += chunk))
    const done = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))
    return { child, done, output: () => output }
  }
  const holdId = (output) => /^local-gate: machine-wide hold ([0-9a-f-]{36})$/m.exec(output)?.[1]

  it('verify: no with a `hold: local gate verify` line while it runs, yes with --own <the printed id>, released after a pass', async () => {
    const state = temp('kit-local-gate-state-')
    const go = join(temp(), 'go')
    const lab = new Lab({ verifyPr: waitingCheck(go) })
    const run = startGate(lab, ['verify'], { SAEN_STATE_DIR: state })
    try {
      await until(() => holdId(run.output()) !== undefined, 'the printed hold id')
      const id = holdId(run.output())
      const no = await mayStart(state)
      expect(no.code).toBe(1)
      expect(no.lines.slice(1)).toEqual([`hold: local gate verify, pid ${run.child.pid}, for 0 min`])
      expect((await mayStart(state, [id])).code).toBe(0)
      writeFileSync(go, '')
      expect((await run.done).code).toBe(0)
      expect(holdLines(state)).toEqual([expect.objectContaining({ hold: id, pid: run.child.pid, what: 'local gate verify' }), { released: id }])
      expect((await mayStart(state)).code).toBe(0)
    } finally {
      writeFileSync(go, '')
    }
  }, 120_000)

  it('verify that fails: the hold is released too', () => {
    const state = temp('kit-local-gate-state-')
    const lab = new Lab({ verifyPr: '{ exit 7; }' })
    const r = lab.run(['verify'], { env: { SAEN_STATE_DIR: state } })
    expect(r.status).toBe(1)
    const id = holdId(r.stderr)
    expect(id).toBeDefined()
    expect(holdLines(state)).toEqual([expect.objectContaining({ hold: id, what: 'local gate verify' }), { released: id }])
  })

  // story 118.2: with the broker on, the pre-push run takes a final lease instead; the hold is the broker-off way
  it('the pre-push run for a branch that is not light writes the same hold (the broker off)', () => {
    const state = temp('kit-local-gate-state-')
    const lab = new Lab()
    const r = lab.prePush(lab.line('refs/heads/main'), { SAEN_STATE_DIR: state, SAEN_BROKER: 'off' })
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toEqual(['verifyPr'])
    const id = holdId(r.stderr)
    expect(holdLines(state)).toEqual([expect.objectContaining({ hold: id, what: 'local gate verify' }), { released: id }])
  })

  it('a real push through the installed hook writes the hold (the broker off)', () => {
    const state = temp('kit-local-gate-state-')
    const lab = new Lab({ copyKit: true })
    const remote = join(lab.dir, 'remote.git')
    git(lab.dir, 'init', '-q', '--bare', remote)
    git(lab.repo, 'remote', 'add', 'origin', remote)
    expect(lab.run(['install']).status).toBe(0)
    const pushed = gitWithHooks(lab.repo, ['push', '-q', 'origin', 'main'], { SAEN_STATE_DIR: state, SAEN_BROKER: 'off' })
    expect(pushed.status, pushed.stderr).toBe(0)
    expect(holdLines(state).map((line) => line.what ?? 'released')).toEqual(['local gate verify', 'released'])
  })

  it('a pre-commit run and a light branch\'s push write no hold', () => {
    const state = temp('kit-local-gate-state-')
    const lab = new Lab({ settings: { localGate: { lightBranches: ['docs/*'] } } })
    expect(lab.run(['hook', 'pre-commit'], { env: { SAEN_STATE_DIR: state } }).status).toBe(0)
    const r = lab.prePush(lab.line('refs/heads/docs/readme'), { SAEN_STATE_DIR: state })
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toEqual(['verifyCommit', 'verifyCommit'])
    expect(existsSync(join(state, 'holds.jsonl'))).toBe(false)
    expect(r.stderr).not.toContain('machine-wide hold')
  })

  it('the gate ended by SIGTERM: its hold no longer counts, and may-start says yes', async () => {
    const state = temp('kit-local-gate-state-')
    const go = join(temp(), 'go')
    const lab = new Lab({ verifyPr: waitingCheck(go) })
    const run = startGate(lab, ['verify'], { SAEN_STATE_DIR: state })
    try {
      await until(() => holdId(run.output()) !== undefined, 'the printed hold id')
      expect((await mayStart(state)).code).toBe(1)
      run.child.kill('SIGTERM')
      await run.done
      expect((await mayStart(state)).code).toBe(0)
    } finally {
      writeFileSync(go, '') // the check the gate started outlives it
    }
  }, 120_000)

  it('a state folder that cannot be written: verify still runs, exits with the check\'s result, and says so', () => {
    for (const [verifyPr, status] of [[undefined, 0], ['{ exit 5; }', 1]]) {
      const state = temp('kit-local-gate-state-')
      chmodSync(state, 0o500)
      try {
        const lab = new Lab(verifyPr ? { verifyPr } : {})
        const r = lab.run(['verify'], { env: { SAEN_STATE_DIR: state } })
        expect(r.status, r.all).toBe(status)
        expect(lab.ran()).toEqual(verifyPr ? [] : ['verifyPr'])
        expect(r.stderr.match(/^local-gate: the machine-wide hold could not be written: .+$/gm)).toHaveLength(1)
      } finally {
        chmodSync(state, 0o700)
      }
    }
  })
})

describe('story 104.11, DW-3: a light push runs commands.lint and commands.typecheck after commands.verifyCommit', () => {
  /** A lab whose light branches are docs/*, with commands.lint and commands.typecheck as given (a shell text, or a word to log). */
  function lintLab({ lint, typecheck, verifyCommit } = {}) {
    const lab = new Lab({ settings: { localGate: { lightBranches: ['docs/*'] } } })
    const text = (value) => (value === undefined || value === null ? undefined : /^[a-z-]+$/.test(value) ? lab.logs(value) : value)
    const commands = {
      verifyCommit: text(verifyCommit) ?? lab.verifyCommit,
      verifyPr: lab.verifyPr,
      ...(lint === undefined ? {} : { lint: text(lint) }),
      ...(typecheck === undefined ? {} : { typecheck: text(typecheck) }),
    }
    lab.writeSettings({ localGate: { lightBranches: ['docs/*'] }, commands })
    lab.commit('the floor commands')
    lab.clearLog()
    return { lab, commands }
  }

  it('both set: verifyCommit, then lint, then typecheck, each named as it starts; exit 0', () => {
    const { lab } = lintLab({ lint: 'lint', typecheck: 'typecheck' })
    const r = lab.prePush(lab.line('refs/heads/docs/readme'))
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toEqual(['verifyCommit', 'lint', 'typecheck'])
    expect(r.stdout).toContain('local-gate: running commands.verifyCommit for a light branch\n')
    expect(r.stdout).toContain('local-gate: running commands.lint for a light branch\n')
    expect(r.stdout).toContain('local-gate: running commands.typecheck for a light branch\n')
  })

  it('only lint set: verifyCommit, then lint; typecheck not set is not named', () => {
    const { lab } = lintLab({ lint: 'lint' })
    const r = lab.prePush(lab.line('refs/heads/docs/readme'))
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toEqual(['verifyCommit', 'lint'])
    expect(r.all).not.toContain('typecheck')
  })

  it('only typecheck set: verifyCommit, then typecheck', () => {
    const { lab } = lintLab({ typecheck: 'typecheck' })
    const r = lab.prePush(lab.line('refs/heads/docs/readme'))
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toEqual(['verifyCommit', 'typecheck'])
  })

  it('a red lint stops the push, names the command, and typecheck does not run', () => {
    const { lab } = lintLab({ typecheck: 'typecheck' })
    const red = lab.logs('lint-fails', 4)
    lab.writeSettings({ localGate: { lightBranches: ['docs/*'] }, commands: { verifyCommit: lab.verifyCommit, verifyPr: lab.verifyPr, lint: red, typecheck: lab.logs('typecheck') } })
    lab.commit('a red lint')
    lab.clearLog()
    const r = lab.prePush(lab.line('refs/heads/docs/readme'))
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('local-gate: commands.lint failed (exit 4)\n')
    expect(r.stderr).toContain('local-gate: the push is refused\n')
    expect(lab.ran()).toEqual(['verifyCommit', 'lint-fails'])
  })

  it('a red typecheck stops the push and names the command', () => {
    const { lab } = lintLab({ lint: 'lint', typecheck: '{ printf "%s\\n" typecheck-fails >> "$LOG"; exit 2; }' })
    const r = lab.prePush(lab.line('refs/heads/docs/readme'), { LOG: lab.log })
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('local-gate: commands.typecheck failed (exit 2)\n')
    expect(r.stderr).toContain('local-gate: the push is refused\n')
    expect(lab.ran()).toEqual(['verifyCommit', 'lint', 'typecheck-fails'])
  })

  it('a red verifyCommit stops the push before lint', () => {
    const { lab } = lintLab({ lint: 'lint', typecheck: 'typecheck', verifyCommit: '{ exit 3; }' })
    const r = lab.prePush(lab.line('refs/heads/docs/readme'))
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('local-gate: commands.verifyCommit failed (exit 3)\n')
    expect(lab.ran()).toEqual([])
  })

  it('a command with the same text as one already run is not run again, with one line naming both', () => {
    const lab = new Lab({ settings: { localGate: { lightBranches: ['docs/*'] } } })
    const same = lab.verifyCommit
    lab.writeSettings({ localGate: { lightBranches: ['docs/*'] }, commands: { verifyCommit: same, verifyPr: lab.verifyPr, lint: same, typecheck: same } })
    lab.commit('one text for all three')
    lab.clearLog()
    const r = lab.prePush(lab.line('refs/heads/docs/readme'))
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toEqual(['verifyCommit'])
    expect(r.stdout).toContain('local-gate: commands.lint is the same text as commands.verifyCommit, which ran: not run again\n')
    expect(r.stdout).toContain('local-gate: commands.typecheck is the same text as commands.verifyCommit, which ran: not run again\n')
  })

  it('typecheck the same text as lint: lint runs once', () => {
    const lab = new Lab({ settings: { localGate: { lightBranches: ['docs/*'] } } })
    const both = lab.logs('lint-and-typecheck')
    lab.writeSettings({ localGate: { lightBranches: ['docs/*'] }, commands: { verifyCommit: lab.verifyCommit, verifyPr: lab.verifyPr, lint: both, typecheck: both } })
    lab.commit('one text for lint and typecheck')
    lab.clearLog()
    const r = lab.prePush(lab.line('refs/heads/docs/readme'))
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toEqual(['verifyCommit', 'lint-and-typecheck'])
    expect(r.stdout).toContain('local-gate: commands.typecheck is the same text as commands.lint, which ran: not run again\n')
  })

  it('a heavy branch is unchanged: its push runs commands.verifyPr only, not lint or typecheck', () => {
    const { lab } = lintLab({ lint: 'lint', typecheck: 'typecheck' })
    const r = lab.prePush(lab.line('refs/heads/main'))
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toEqual(['verifyPr'])
  })

  it('a light and a heavy ref in one push: verifyCommit, lint, typecheck, then verifyPr', () => {
    const { lab } = lintLab({ lint: 'lint', typecheck: 'typecheck' })
    const r = lab.prePush(lab.line('refs/heads/docs/readme') + lab.line('refs/heads/main'))
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toEqual(['verifyCommit', 'lint', 'typecheck', 'verifyPr'])
  })

  it('the pre-commit hook is unchanged: commands.verifyCommit only', () => {
    const { lab } = lintLab({ lint: 'lint', typecheck: 'typecheck' })
    const r = lab.run(['hook', 'pre-commit'])
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toEqual(['verifyCommit'])
  })

  it('a lint with {story} is refused before anything runs', () => {
    const { lab } = lintLab({ typecheck: 'typecheck' })
    // opt-in.mjs refuses {story} in commands.lint, so the settings are in error and the gate refuses
    lab.writeSettings({ localGate: { lightBranches: ['docs/*'] }, commands: { verifyCommit: lab.verifyCommit, verifyPr: lab.verifyPr, lint: 'echo {story}' } })
    lab.commit('a lint with a placeholder')
    lab.clearLog()
    const r = lab.prePush(lab.line('refs/heads/docs/readme'))
    expect(r.status, r.all).toBe(1)
    expect(lab.ran()).toEqual([])
  })

  it('the header says a light push runs lint and typecheck', () => {
    const header = readFileSync(SCRIPT, 'utf8').split('\nimport ')[0]
    expect(header).toContain('then commands.lint, then commands.typecheck')
  })
})

// ── story 106.13, DW-5: pr-check holds the PR text's Review tier line to review-tier.mjs's tier ──

describe("story 106.13, DW-5: pr-check fails when the PR text's Review tier is below the script's", () => {
  /** A lab on a `story` branch that changed `changes` (path -> text) since main, and a PR text file holding `text`. */
  function prLab(changes, text) {
    const lab = new Lab()
    git(lab.repo, 'checkout', '-q', '-b', 'story')
    for (const [path, body] of Object.entries(changes)) {
      mkdirSync(dirname(join(lab.repo, path)), { recursive: true })
      writeFileSync(join(lab.repo, path), body)
    }
    lab.commit('story')
    const file = join(lab.dir, 'pr.md')
    writeFileSync(file, text)
    return { lab, file, check: (args = ['pr-check', file, '--base', 'main']) => lab.run(args) }
  }
  const pr = (line) => `## What changed\n\nA change.\n\n## Review\n\n${line}\n`
  const CODE = { 'src/a.mjs': 'a\n' } // tier B (code)

  it.each([
    ['A on a B diff', 'Review tier: A — the lead raised it', 'A', 'B'],
    ['B on a B diff', 'Review tier: B — code', 'B', 'B'],
  ])('%s: exit 0, `review tier <X> (script <Y>)`', (_, line, mine, script) => {
    const r = prLab(CODE, pr(line)).check()
    expect(r.status, r.all).toBe(0)
    expect(r.stdout).toBe(`local-gate: review tier ${mine} (script ${script})\n`)
  })

  it('a line tier below the script\'s: exit 1, with the first because line', () => {
    const r = prLab(CODE, pr('Review tier: C — docs')).check()
    expect(r.status).toBe(1)
    expect(r.stderr).toBe("local-gate: Review tier C is below the script's B: because: src/a.mjs (code)\n")
  })

  it('B below a story file\'s A: exit 1', () => {
    const r = prLab({ 'docs/epics/1-x/stories/STORY-1.1-a.md': 's\n' }, pr('Review tier: B — narrow')).check()
    expect(r.status).toBe(1)
    expect(r.stderr).toBe("local-gate: Review tier B is below the script's A: because: docs/epics/1-x/stories/STORY-1.1-a.md (epic story)\n")
  })

  it('a C line on a docs-only diff: exit 0', () => {
    const r = prLab({ 'README.md': 'more\n' }, pr('Review tier: C — docs only')).check()
    expect(r.status, r.all).toBe(0)
    expect(r.stdout).toBe('local-gate: review tier C (script C)\n')
  })

  it.each([
    ['no line', pr('No tier here.'), 'the PR text has no Review tier line'],
    ['the line twice', pr('Review tier: A — x\nReview tier: A — y'), 'the PR text has 2 Review tier lines'],
    ['a lower-case tier', pr('Review tier: a — x'), 'the Review tier line is not of the form "Review tier: <A|B|C> — <reason>": Review tier: a — x'],
    ['no reason', pr('Review tier: A'), 'is not of the form'],
    ['an empty reason', pr('Review tier: A —   '), 'is not of the form'],
    ['a hyphen for the dash', pr('Review tier: A - x'), 'is not of the form'],
    ['the template placeholder left in', pr('Review tier: <A|B|C> — <reason>'), 'is not of the form'],
    ['a near miss as a list item', pr('- review tier A — x'), 'is not of the form'],
  ])('%s: exit 1, named', (_, text, why) => {
    const r = prLab(CODE, text).check()
    expect(r.status).toBe(1)
    expect(r.stdout).toBe('')
    expect(r.stderr).toContain(why)
  })

  it('a line with a control character is named escaped', () => {
    const r = prLab(CODE, pr('Review tier: X \u001b[31m— x')).check()
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('Review tier: X \\x1b[31m— x')
  })

  it("the kit's PR template, its line filled in, passes", () => {
    const template = readFileSync(join(REPO, 'kit', 'core', 'docs', 'epics', '_pr-template.md'), 'utf8')
    expect(template).toContain('\nReview tier: <A|B|C> — <reason>\n')
    const r = prLab(CODE, template.replace('\nReview tier: <A|B|C> — <reason>\n', '\nReview tier: B — code\n')).check()
    expect(r.status, r.all).toBe(0)
    expect(r.stdout).toBe('local-gate: review tier B (script B)\n')
  })

  it('a PR text file that is missing or a folder: exit 1, named', () => {
    const { lab, check } = prLab(CODE, pr('Review tier: B — x'))
    expect(check(['pr-check', join(lab.dir, 'none.md'), '--base', 'main']).stderr).toContain('is not a regular UTF-8 file of at most 1 MiB')
    expect(check(['pr-check', lab.dir, '--base', 'main']).status).toBe(1)
  })

  it.each([
    ['no --base', (f) => ['pr-check', f]],
    ['a base that is an option', (f) => ['pr-check', f, '--base', '--output=x']],
    ['an extra argument', (f) => ['pr-check', f, '--base', 'main', 'x']],
    ['no file', () => ['pr-check', '--base', 'main']],
  ])('bad arguments (%s): exit 2', (_, args) => {
    const { file, check } = prLab(CODE, pr('Review tier: B — x'))
    const r = check(args(file))
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('local-gate: the arguments are missing, unknown or badly shaped')
  })

  it("a base that is no commit: exit 2 (review-tier.mjs's code), named", () => {
    const { file, check } = prLab(CODE, pr('Review tier: B — x'))
    const r = check(['pr-check', file, '--base', 'no-such-branch'])
    expect(r.status).toBe(2)
    expect(r.stderr).toBe('local-gate: no-such-branch is not a commit in this repo\n')
  })

  it('the usage names pr-check', () => {
    expect(new Lab().run(['nonsense']).stderr).toContain('node .saen/local-gate.mjs pr-check <PR text file> --base <ref>')
  })
})

// ── story 106.21, DW-4: the push runs size-check; pr-check runs the open-questions check ──

describe('story 106.21, DW-4: the pre-push hook runs size-check.mjs when sizeLimit.lines is set', () => {
  const rows = (n) => 'x\n'.repeat(n)
  const BASELINE = '.saen/size-baseline.json'
  /** A lab whose light branches are docs/*, with sizeLimit as given (undefined: not set), then `files` committed. */
  function sizeLab(sizeLimit, files = {}) {
    const lab = new Lab({ settings: { localGate: { lightBranches: ['docs/*'] }, ...(sizeLimit === undefined ? {} : { sizeLimit }) } })
    put(lab, files)
    lab.clearLog()
    return lab
  }
  function put(lab, files) {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(lab.repo, path)), { recursive: true })
      writeFileSync(join(lab.repo, path), text)
    }
    lab.commit('files')
  }
  const light = (lab) => lab.prePush(lab.line('refs/heads/docs/x'))

  it('a file over the limit refuses the push with its line, before any of the repo\'s commands run', () => {
    const lab = sizeLab({ lines: 5 }, { 'src/big.mjs': rows(6) })
    const r = light(lab)
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('size-check: src/big.mjs has 6 lines (limit 5)\n')
    expect(r.stderr).toContain('local-gate: the push is refused\n')
    expect(lab.ran()).toEqual([])
  })

  it('a heavy branch is refused the same way, and verifyPr does not run', () => {
    const lab = sizeLab({ lines: 5 }, { 'src/big.mjs': rows(6) })
    const r = lab.prePush(lab.line('refs/heads/main'))
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('size-check: src/big.mjs has 6 lines (limit 5)\n')
    expect(lab.ran()).toEqual([])
  })

  it('at the limit it passes, shows the check\'s own lines, and the repo\'s commands run', () => {
    const lab = sizeLab({ lines: 6 }, { 'src/big.mjs': rows(6) })
    const r = light(lab)
    expect(r.status, r.all).toBe(0)
    expect(r.stdout).toContain('size-check: warning: src/big.mjs has 6 lines\n')
    expect(r.stdout).toContain('size-check: ok (1 files checked, limit 6)\n')
    expect(lab.ran()).toEqual(['verifyCommit'])
  })

  it('a file the baseline lists passes; one that grew past its entry is refused', () => {
    const lab = sizeLab({ lines: 5 }, { 'src/old.mjs': rows(8), [BASELINE]: '{"src/old.mjs": 8}\n' })
    expect(light(lab).status).toBe(0)
    put(lab, { 'src/old.mjs': rows(9) })
    const r = light(lab)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('size-check: baseline grew: src/old.mjs\n')
  })

  it('sizeLimit.lines not set: nothing is said, whatever the files hold', () => {
    const lab = sizeLab(undefined, { 'src/big.mjs': rows(900) })
    const r = light(lab)
    expect(r.status, r.all).toBe(0)
    expect(r.all).not.toContain('size-check')
    const off = sizeLab({ lines: null }, { 'src/big.mjs': rows(900) })
    expect(light(off).all).not.toContain('size-check')
  })

  it('a push that only deletes refs is not checked', () => {
    const lab = sizeLab({ lines: 5 }, { 'src/big.mjs': rows(6) })
    const r = lab.prePush(`(delete) ${ZERO} refs/heads/old ${lab.head()}\n`)
    expect(r.status, r.all).toBe(0)
    expect(r.all).not.toContain('size-check')
  })

  it("HEAD's committed settings decide: an edit on disk that turns the limit off does not", () => {
    const lab = sizeLab({ lines: 5 }, { 'src/big.mjs': rows(6) })
    lab.writeSettings({ localGate: { lightBranches: ['docs/*'] }, sizeLimit: { lines: null } })
    const r = light(lab)
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('size-check: src/big.mjs has 6 lines (limit 5)\n')
  })

  it('the baseline is held to the merge base with the default ref: a number raised on the branch refuses the push', () => {
    const lab = sizeLab({ lines: 5 }, { 'src/old.mjs': rows(8), [BASELINE]: '{"src/old.mjs": 8}\n' })
    git(lab.repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    git(lab.repo, 'checkout', '-q', '-b', 'docs/x')
    put(lab, { 'src/other.mjs': rows(2) })
    expect(light(lab).status, 'nothing raised').toBe(0)
    put(lab, { 'src/old.mjs': rows(9), [BASELINE]: '{"src/old.mjs": 9}\n' })
    const r = light(lab)
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('size-check: baseline grew: src/old.mjs\n')
    expect(r.stderr).toContain('local-gate: the push is refused\n')
  })

  it('R57 M1: the pushed commit is measured, not the work tree: a file cut on disk but not committed is refused', () => {
    const lab = sizeLab({ lines: 5 }, { 'src/big.mjs': rows(6) })
    writeFileSync(join(lab.repo, 'src/big.mjs'), rows(4)) // not committed
    const r = light(lab)
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('size-check: src/big.mjs has 6 lines (limit 5)\n')
    expect(lab.ran()).toEqual([])
  })

  it('R57 M1: a pushed ref that is not HEAD is the one measured', () => {
    const lab = sizeLab({ lines: 5 }, { 'src/a.mjs': rows(2) })
    git(lab.repo, 'checkout', '-q', '-b', 'docs/big')
    put(lab, { 'src/big.mjs': rows(6) })
    const big = lab.head()
    git(lab.repo, 'checkout', '-q', '-')
    const r = lab.prePush(lab.line('refs/heads/docs/big', big, 'refs/heads/docs/big'))
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('size-check: src/big.mjs has 6 lines (limit 5)\n')
    const small = lab.head() // the commit before the big file
    git(lab.repo, 'checkout', '-q', 'docs/big')
    expect(light(lab).status, 'HEAD holds the big file').toBe(1)
    expect(lab.prePush(lab.line('refs/heads/docs/x', small)).status, 'the pushed commit has no big file').toBe(0)
  })

  it('R57 M1: the baseline is read from the pushed commit, not the work tree', () => {
    const lab = sizeLab({ lines: 5 }, { 'src/old.mjs': rows(8) })
    writeFileSync(join(lab.repo, BASELINE), '{"src/old.mjs": 8}\n') // not committed
    const r = light(lab)
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('size-check: src/old.mjs has 8 lines (limit 5)\n')
  })

  it('a baseline that cannot be read refuses the push, naming it', () => {
    const lab = sizeLab({ lines: 5 }, { 'src/a.mjs': rows(2), [BASELINE]: 'not json' })
    const r = light(lab)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(`size-check: ${BASELINE} is not a JSON object`)
    expect(lab.ran()).toEqual([])
  })
})

describe('story 106.21, DW-4: pr-check runs the open-questions check for the epics the PR changed', () => {
  const story = (issues) => `# Story\n\n## Goal\n\nSomething.\n\n## Issues\n\n| Issue | Status | Fix |\n|---|---|---|\n${issues}\n`
  const OPEN = '| 9.2 draws it | Open | Builder |'
  const RULED = '| 9.2 draws it | Open. Ruled: R3 | Lead |'
  const BATCHES = '| # | Ruling |\n|---|---|\n| R3 | ruled |\n'

  /** A lab with `main` holding `onMain`, then a `story` branch that adds `changes`; the PR text holds `tier`. */
  function epicLab(changes, { onMain = {}, tier = 'Review tier: A — story files' } = {}) {
    const lab = new Lab()
    const write = (files) => {
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(lab.repo, path)), { recursive: true })
        writeFileSync(join(lab.repo, path), text)
      }
    }
    write(onMain)
    lab.commit('main files')
    git(lab.repo, 'checkout', '-q', '-b', 'story')
    write(changes)
    lab.commit('story')
    const file = join(lab.dir, 'pr.md')
    writeFileSync(file, `## Review\n\n${tier}\n`)
    return { lab, check: () => lab.run(['pr-check', file, '--base', 'main']) }
  }
  const epicFiles = (rowA, batches = BATCHES, name = '9-e') => ({
    [`docs/epics/${name}/stories/STORY-9.1-a.md`]: story(rowA),
    [`docs/epics/${name}/stories/STORY-9.2-b.md`]: story(''),
    [`docs/epics/${name}/BATCHES.md`]: batches,
  })

  it('an Open question that names another story, unruled: exit 1 with the story-ready line', () => {
    const r = epicLab(epicFiles(OPEN)).check()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toBe('story-ready: open question between STORY-9.1 and STORY-9.2: 9.2 draws it\n')
    expect(r.stdout).toBe('local-gate: review tier A (script A)\n')
  })

  it('ruled in BATCHES.md: exit 0, and the check says there are none', () => {
    const r = epicLab(epicFiles(RULED)).check()
    expect(r.status, r.all).toBe(0)
    expect(r.stdout).toBe('local-gate: review tier A (script A)\nstory-ready: no open questions between stories\n')
    expect(epicLab(epicFiles(RULED, '| R4 | not it |\n')).check().status).toBe(1)
  })

  it('a failing tier line and an open question are both reported, whichever comes first', () => {
    const r = epicLab(epicFiles(OPEN), { tier: 'Review tier: B — narrow' }).check()
    expect(r.status).toBe(1)
    expect(r.stderr).toContain("local-gate: Review tier B is below the script's A: because: docs/epics/9-e/stories/STORY-9.1-a.md (epic story)\n")
    expect(r.stderr).toContain('story-ready: open question between STORY-9.1 and STORY-9.2: 9.2 draws it\n')
    const none = epicLab(epicFiles(OPEN), { tier: 'No tier line here' }).check()
    expect(none.status).toBe(1)
    expect(none.stderr).toContain('the PR text has no Review tier line')
    expect(none.stderr).toContain('story-ready: open question between STORY-9.1 and STORY-9.2')
  })

  it('an epic whose stories the PR did not change is not checked, however its rows read', () => {
    const files = epicFiles(OPEN)
    const r = epicLab({ 'src/a.mjs': 'a\n', 'docs/epics/9-e/BATCHES.md': `${BATCHES}\nmore\n` }, { onMain: files, tier: 'Review tier: B — code' }).check()
    expect(r.status, r.all).toBe(0)
    expect(r.stdout).toBe('local-gate: review tier B (script B)\n')
  })

  it('two epics changed: each is read, and only the one with the question fails', () => {
    const r = epicLab({ ...epicFiles(RULED, BATCHES, '9-e'), ...epicFiles(OPEN, '', '10-f') }).check()
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('story-ready: no open questions between stories\n')
    expect(r.stderr).toBe('story-ready: open question between STORY-9.1 and STORY-9.2: 9.2 draws it\n')
  })

  it('a template folder and a deleted story folder are skipped; nothing is said about the epic', () => {
    const { lab, check } = epicLab({ 'docs/epics/_x/stories/STORY-9.1-a.md': story(OPEN) }, { onMain: epicFiles(OPEN), tier: 'Review tier: A — x' })
    git(lab.repo, 'rm', '-q', '-r', 'docs/epics/9-e')
    lab.commit('the epic is deleted')
    const r = check()
    expect(r.status, r.all).toBe(0)
    expect(r.stderr).toBe('')
    expect(r.stdout).not.toContain('story-ready')
  })
})
