/**
 * process-kit-fix-lane-check.test.mjs — story 99.20: the script that checks the small-fix lane's limits,
 * `kit/core/.saen/fix-lane-check.mjs`.
 *
 * Each case makes a git repo in a temporary folder, with a fix branch on top of `origin/main`, and runs the
 * script there as a repo runs it. Every process gets a small environment with an empty temporary home folder,
 * so nothing is read from the real one, and nothing is fetched from another machine.
 *
 * A crash and a missing script also make node exit 1, so an exit code is never checked alone. `eligible`,
 * `refused` and `failed` check the whole output: its exact form, and the words that only that case gives.
 * Where a test says that an outside setting makes no difference, it first shows that the setting works on
 * plain git (the "control").
 */
import { describe, it, expect, afterAll, afterEach, beforeEach } from 'vitest'
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const KIT_SAEN = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const SCRIPT = join(KIT_SAEN, 'fix-lane-check.mjs')
const OPT_IN = join(KIT_SAEN, 'opt-in.mjs')
const TIMEOUT = 60_000

// ── helpers ──────────────────────────────────────────────────────────────────

// A test's folders are removed when that test ends, so no one hook carries all of them: the file makes about 1800
// (git repos), and one file-level hook that removed them all took 0.7 s alone and 1.4 to 1.7 s under a busy-CPU
// load here, against vitest's 10 s hook limit, which it passed once on a CI runner. The folders made while the
// file is read (the home folder) stay until the end.
const scratch = []
let mark = 0
const remove = (dirs) => dirs.forEach((d) => rmSync(d, { recursive: true, force: true }))
beforeEach(() => {
  mark = scratch.length
})
afterEach(() => remove(scratch.splice(mark)))
afterAll(() => remove(scratch.splice(0)))
function temp(prefix = 'kit-fix-lane-') {
  const d = mkdtempSync(join(tmpdir(), prefix))
  scratch.push(d)
  return d
}

const HOME = temp('kit-fix-lane-home-')
const PATH = process.env.PATH ?? ''
const ENV = { PATH, HOME, XDG_CONFIG_HOME: HOME, TMPDIR: tmpdir() }

/** git, for the fixtures: no user or system config. `input` is what it reads on stdin. */
function git(dir, args, input) {
  const own = ['user.name=kit', 'user.email=kit@example.invalid', 'commit.gpgsign=false', 'core.hooksPath=/dev/null']
  const r = spawnSync('git', [...own.flatMap((c) => ['-c', c]), ...args], {
    cwd: dir,
    input,
    env: { ...ENV, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${String(r.stderr)}`)
  return r.stdout.toString('utf8').trim()
}
const id = (dir, name = 'HEAD') => git(dir, ['rev-parse', name])
const short = (dir, name = 'HEAD') => id(dir, name).slice(0, 12)

/** Paths and what to write there; null deletes the file. */
function write(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    if (text === null) {
      rmSync(join(dir, path))
    } else {
      mkdirSync(dirname(join(dir, path)), { recursive: true })
      writeFileSync(join(dir, path), text)
    }
  }
}
function commit(dir, files = {}) {
  write(dir, files)
  git(dir, ['add', '-A', '-f'])
  git(dir, ['commit', '-q', '--allow-empty', '-m', 'fixture'])
  return id(dir)
}

const SLUG = 'wrong-total'
const NOTE = `docs/fixes/2026-12-01-${SLUG}.md`
const ORIGIN = 'refs/remotes/origin/main'
/** The settings that turn on the lane. */
const on = (...riskPaths) => JSON.stringify({ optIn: { fixLane: true }, fixLane: { riskPaths } })
const PROCESS = '.saen/process.json'
const BASE = {
  [PROCESS]: on('supabase/**'),
  'supabase/functions/pay/index.ts': 'pay\n',
  'docs/fixes/2026-01-01-older.md': 'an older note\n',
  'src/total.ts': 'one\n',
  'src/old.ts': 'old\n',
}
/** A change that uses the lane: the note and one other file. */
const FIX = { [NOTE]: 'the note\n', 'src/total.ts': 'two\n' }

/** A repo whose `main` and `origin/main` hold BASE and `base`, with a new fix branch checked out. */
function repo(base = {}, init = []) {
  const dir = temp()
  git(dir, ['init', '-q', '-b', 'main', ...init])
  const first = commit(dir, { ...BASE, ...base })
  git(dir, ['update-ref', ORIGIN, first])
  git(dir, ['checkout', '-q', '-b', `fix/${SLUG}`])
  return dir
}
/** That repo, with one commit on the fix branch: FIX and `files`. */
function fixed(files = {}, base = {}) {
  const dir = repo(base)
  commit(dir, { ...FIX, ...files })
  return dir
}

function run(dir, { env = {}, script = SCRIPT, args = [] } = {}) {
  const options = { cwd: dir, encoding: 'utf8', env: { ...ENV, ...env }, timeout: 30_000 }
  const r = spawnSync(process.execPath, [script, ...args], options)
  expect(r.error, 'the process ended on its own').toBeUndefined()
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}

/** The script says yes, for exactly `count` files, `patterns` repo patterns and these two commits. */
function eligible(dir, count = 1, how = {}, patterns = 1) {
  const ids = `${short(dir, git(dir, ['merge-base', ORIGIN, 'HEAD']))}..${short(dir)}`
  const yes = `eligible by path: ${count} of 5 files, ${patterns} repo risk patterns, ${ids}\n`
  expect(run(dir, how)).toEqual({ status: 0, stdout: `${yes}This does not show that the fix is low risk.\n`, stderr: '' })
}
/** The script refuses, and its one reason holds `reason`. */
function refused(dir, reason, how = {}) {
  const r = run(dir, how)
  expect(r.stderr).toContain(reason)
  expect(r.stderr).toMatch(/^fix-lane-check: refused: .+\n(?:fix-lane-check: compared [0-9a-f]{12}\.\.[0-9a-f]{12}\n)?$/)
  expect(r).toMatchObject({ status: 3, stdout: '' })
}
/** The script reports an error, not a refusal, and its one reason holds `reason`. */
function failed(dir, reason, how = {}) {
  const r = run(dir, how)
  expect(r.stderr).toContain(reason)
  expect(r.stderr).toMatch(/^fix-lane-check: error: .+\n(?:fix-lane-check: compared [0-9a-f]{12}\.\.[0-9a-f]{12}\n)?$/)
  expect(r).toMatchObject({ status: 1, stdout: '' })
}

/**
 * Commits `paths` on the current branch, each with the content of the file `from`, without writing them to the
 * disk: git takes any bytes and any letter case, and a Mac's disk does not. With skip-worktree, the status
 * stays clean.
 */
function commitPaths(dir, paths, from = 'src/old.ts') {
  const blob = id(dir, `HEAD:${from}`)
  const z = Buffer.from('\0')
  for (const path of paths.map((p) => Buffer.from(p))) {
    git(dir, ['update-index', '-z', '--index-info'], Buffer.concat([Buffer.from(`100644 ${blob}\t`), path, z]))
    git(dir, ['update-index', '--skip-worktree', '-z', '--stdin'], Buffer.concat([path, z]))
  }
  git(dir, ['commit', '-q', '-m', 'paths'])
}
/** A fix (FIX) on a base that also holds `basePaths`, with the settings `settings`; it then changes `paths`. */
function fixedPaths(paths, basePaths = [], settings = on('supabase/**')) {
  const dir = temp()
  git(dir, ['init', '-q', '-b', `fix/${SLUG}`])
  commit(dir, { ...BASE, [PROCESS]: settings })
  if (basePaths.length > 0) commitPaths(dir, basePaths)
  git(dir, ['update-ref', ORIGIN, 'HEAD'])
  write(dir, FIX)
  git(dir, ['add', ...Object.keys(FIX)])
  git(dir, ['commit', '-q', '-m', 'fix'])
  if (paths.length > 0) commitPaths(dir, paths, 'src/total.ts')
  return dir
}

/** Each of `paths` passes. They are changed four at a time, which with FIX is the most that the lane allows. */
function eachPasses(paths, basePaths = [], settings = on('supabase/**')) {
  for (let i = 0; i < paths.length; i += 4) {
    const some = paths.slice(i, i + 4)
    eligible(fixedPaths(some, basePaths, settings), some.length + 1)
  }
}

/** Makes `path` a file, an executable file, a link, a submodule or nothing. `text` is what it holds. */
function put(dir, path, kind, text = 'a') {
  const full = join(dir, path)
  rmSync(full, { recursive: true, force: true })
  git(dir, ['update-index', '--force-remove', path])
  mkdirSync(dirname(full), { recursive: true })
  if (kind === 'file' || kind === 'exec') writeFileSync(full, `${text}\n`, { mode: kind === 'exec' ? 0o755 : 0o644 })
  if (kind === 'link') symlinkSync(text, full)
  if (kind === 'sub') {
    mkdirSync(full) // an empty folder: a submodule that was not fetched
    git(dir, ['update-index', '--add', '--cacheinfo', `160000,${text.repeat(40)},${path}`])
  }
}

const REAL_GIT = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8', env: ENV }).stdout.trim()
/**
 * An environment whose `git` runs `body`, a piece of shell, when the script runs the git command `name`, and
 * is the real git otherwise. `body` can call the real git as "$GIT".
 */
function fakeGit(name, body) {
  const bin = temp('kit-fix-lane-bin-')
  const lines = [
    '#!/bin/sh',
    `GIT='${REAL_GIT}'`,
    `for a in "$@"; do case "$a" in ${name})`,
    body,
    ';; esac; done',
    'exec "$GIT" "$@"',
  ]
  writeFileSync(join(bin, 'git'), `${lines.join('\n')}\n`, { mode: 0o755 })
  return { PATH: bin + delimiter + PATH }
}

/** A folder with a copy of the script, and `optIn` as its opt-in.mjs (none when undefined). real.mjs is the real one. */
function scriptWith(optIn) {
  const dir = temp()
  copyFileSync(SCRIPT, join(dir, 'fix-lane-check.mjs'))
  copyFileSync(OPT_IN, join(dir, 'real.mjs'))
  if (optIn !== undefined) writeFileSync(join(dir, 'opt-in.mjs'), optIn)
  return join(dir, 'fix-lane-check.mjs')
}
/** The real opt-in.mjs, with one export in place of the real one. */
const withExport = (code) => `export * from './real.mjs'\nimport * as real from './real.mjs'\nexport ${code}\n`

// ── DW-1 ─────────────────────────────────────────────────────────────────────

describe('settings', { timeout: TIMEOUT }, () => {
  const OFF = 'optIn.fixLane is off in the merge base'
  const WRONG = 'the settings in the merge base are in error'
  const OFF_AT_HEAD = 'optIn.fixLane is off at HEAD'

  it('on in the merge base: the lane can be used', () => {
    eligible(fixed())
  })

  it.each([
    ['off', JSON.stringify({ optIn: { fixLane: false }, fixLane: { riskPaths: ['supabase/**'] } }), OFF],
    ['missing, with riskPaths', JSON.stringify({ fixLane: { riskPaths: ['supabase/**'] } }), OFF],
    ['another switch is on', JSON.stringify({ optIn: { runLedger: true, agentLimits: true } }), OFF],
    ['not true or false', JSON.stringify({ optIn: { fixLane: 'true' }, fixLane: { riskPaths: ['a'] } }), 'optIn.fixLane: must be true or false'],
    ['on without riskPaths', JSON.stringify({ optIn: { fixLane: true } }), 'fixLane.riskPaths: missing'],
    ['an error in another key', JSON.stringify({ ...JSON.parse(on('supabase/**')), fullCheck: 1 }), 'fullCheck: must be an object'],
    ['not JSON', '{', 'is not valid JSON'],
  ])('refused when the merge base has it %s, whatever HEAD and the work tree say', (_, settings, reason) => {
    // where HEAD has the same settings, an off lane is refused first, at HEAD
    const same = reason === OFF ? OFF_AT_HEAD : reason
    refused(fixed({}, { [PROCESS]: settings }), same)
    refused(fixed({ [PROCESS]: on('supabase/**') }, { [PROCESS]: settings }), reason)
    const dir = fixed({}, { [PROCESS]: settings })
    write(dir, { [PROCESS]: on('supabase/**') })
    refused(dir, same)
  })

  it('refused when the merge base has no settings file', () => {
    const dir = temp()
    git(dir, ['init', '-q', '-b', `fix/${SLUG}`])
    git(dir, ['update-ref', ORIGIN, commit(dir, { 'src/total.ts': 'one\n' })])
    commit(dir, { ...FIX, [PROCESS]: on('src/a.ts') })
    refused(dir, `${WRONG}: ${PROCESS} is missing in ${id(dir, ORIGIN)}`)
  })

  it('a lane that is off at HEAD is refused before origin/main is needed', () => {
    for (const settings of ['{}', JSON.stringify({ optIn: { fixLane: false }, fixLane: { riskPaths: ['supabase/**'] } })]) {
      const dir = fixed({}, { [PROCESS]: settings })
      git(dir, ['update-ref', '-d', ORIGIN])
      expect(run(dir)).toEqual({ status: 3, stdout: '', stderr: `fix-lane-check: refused: ${OFF_AT_HEAD}\n` })
      // a shallow clone, whose merge base cannot be known, is refused the same way
      const clone = join(temp(), 'clone')
      git(dir, ['clone', '-q', '--depth=1', '-b', `fix/${SLUG}`, pathToFileURL(dir).href, clone])
      expect(run(clone)).toEqual({ status: 3, stdout: '', stderr: `fix-lane-check: refused: ${OFF_AT_HEAD}\n` })
    }
    // with the lane on at HEAD, a missing origin/main is still an error
    const on = fixed()
    git(on, ['update-ref', '-d', ORIGIN])
    failed(on, 'git show-ref failed')
  })

  it('only the first of several errors is shown, with how many more there are', () => {
    const dir = fixed({}, { [PROCESS]: JSON.stringify({ optIn: { fixLane: 1, a: 1, b: 1 }, fullCheck: 1 }) })
    refused(dir, 'optIn.a: unknown key')
    refused(dir, '(and 3 more)')
  })

  const NOT_TIP = "the merge base is not origin/main's tip: rebase onto origin/main first"

  it('a newer main that turns the lane on does not count: the merge base is older', () => {
    const dir = repo({ [PROCESS]: '{}' })
    commit(dir, { ...FIX, [PROCESS]: on('supabase/**') }) // on at HEAD too, so the merge base decides
    git(dir, ['checkout', '-q', 'main'])
    git(dir, ['update-ref', ORIGIN, commit(dir, { [PROCESS]: on('supabase/**') })])
    git(dir, ['checkout', '-q', `fix/${SLUG}`])
    refused(dir, NOT_TIP)
    // rebased onto that main, the lane is on
    git(dir, ['rebase', '-q', ORIGIN])
    eligible(dir)
  })

  it('a branch cut from an older main is refused, so a later risk path or a lane turned off counts', () => {
    // main: the lane on (the base of the fix), then src/total.ts made a risk path, then the lane turned off
    const dir = repo()
    commit(dir, FIX)
    const older = git(dir, ['merge-base', ORIGIN, 'HEAD'])
    eligible(dir)
    git(dir, ['checkout', '-q', 'main'])
    const risk = commit(dir, { [PROCESS]: on('supabase/**', 'src/total.ts') })
    const off = commit(dir, { [PROCESS]: JSON.stringify({ optIn: { fixLane: false }, fixLane: { riskPaths: ['src/total.ts'] } }) })
    git(dir, ['checkout', '-q', `fix/${SLUG}`])
    for (const tip of [risk, off]) {
      git(dir, ['update-ref', ORIGIN, tip])
      expect(git(dir, ['merge-base', ORIGIN, 'HEAD']), 'control: the merge base is the older main').toBe(older)
      refused(dir, NOT_TIP)
      const r = run(dir)
      expect(r.stderr).toBe(`fix-lane-check: refused: ${NOT_TIP}\nfix-lane-check: compared ${older.slice(0, 12)}..${short(dir)}\n`)
    }
    // a newer main that changes nothing the fix touches is refused too: the settings are read from the tip only
    git(dir, ['checkout', '-q', 'main'])
    git(dir, ['reset', '-q', '--hard', older])
    git(dir, ['update-ref', ORIGIN, commit(dir, { 'src/old.ts': 'newer\n' })])
    git(dir, ['checkout', '-q', `fix/${SLUG}`])
    refused(dir, NOT_TIP)
  })

  it('a branch behind origin/main, with nothing of its own, is refused as not on the tip', () => {
    const dir = repo()
    git(dir, ['update-ref', ORIGIN, commit(dir, FIX)])
    git(dir, ['reset', '-q', '--hard', 'HEAD~1'])
    refused(dir, NOT_TIP)
  })
})

// ── DW-2 ─────────────────────────────────────────────────────────────────────

describe('branch and note', { timeout: TIMEOUT }, () => {
  const BRANCH = 'HEAD is not on a fix/<slug> branch'
  const DIRTY = 'the work tree is not clean'

  /** A fix on the branch `name`, with a note for `slug`. */
  function onBranch(name, slug) {
    const dir = repo()
    git(dir, ['checkout', '-q', '-b', name])
    commit(dir, { [`docs/fixes/2026-12-01-${slug}.md`]: 'note\n', 'src/total.ts': 'two\n' })
    return dir
  }

  it.each(['a', '7', '0-x', 'a'.repeat(64)])('the branch fix/%s passes', (slug) => {
    eligible(onBranch(`fix/${slug}`, slug))
  })

  it.each([
    'wrong-total', 'main2', 'Fix/total', 'fixes/total', 'feature/fix/total', 'fix/total/more',
    'fix/Total', 'fix/-total', 'fix/to_tal', 'fix/to.tal', 'fix/töt', `fix/${'a'.repeat(65)}`,
  ])('the branch %s is refused', (name) => {
    const slug = name.split('/').slice(-1)[0]
    refused(onBranch(name, slug), BRANCH)
  })

  it('a detached HEAD is refused, also one at the commit of a fix branch', () => {
    const dir = fixed()
    eligible(dir)
    git(dir, ['checkout', '-q', '--detach'])
    refused(dir, BRANCH)
  })

  it('a branch with no commit and a folder that is not in a repo are errors, and so is the .git folder', () => {
    const dir = fixed()
    git(dir, ['checkout', '-q', '--orphan', 'fix/new'])
    failed(dir, 'git rev-parse failed')
    for (const folder of [temp(), join(fixed(), '.git')]) failed(folder, 'the working folder is not in a git repo with a work tree')
  })

  it.each([
    ['a changed file', (dir) => write(dir, { 'src/total.ts': 'three\n' })],
    ['a deleted file', (dir) => write(dir, { 'src/total.ts': null })],
    ['a staged change', (dir) => {
      write(dir, { 'src/total.ts': 'three\n' })
      git(dir, ['add', '-A'])
    }],
    ['an untracked file', (dir) => write(dir, { 'new/file.ts': 'new\n' })],
    ['a file made executable', (dir) => chmodSync(join(dir, 'src/total.ts'), 0o755)],
    ['an unmerged file', (dir) => {
      git(dir, ['checkout', '-q', '-b', 'side', 'main'])
      commit(dir, { 'src/total.ts': 'three\n' })
      git(dir, ['checkout', '-q', `fix/${SLUG}`])
      expect(() => git(dir, ['merge', '-q', 'side'])).toThrow()
      expect(git(dir, ['status', '--porcelain'])).toContain('UU src/total.ts')
    }],
  ])('uncommitted work is refused: %s', (_, change) => {
    const dir = fixed()
    eligible(dir)
    change(dir)
    refused(dir, DIRTY)
    refused(join(dir, 'docs'), DIRTY)
  })

  it('changes inside a submodule are refused, whatever git config says', () => {
    const dir = repo()
    const lib = join(dir, 'lib')
    mkdirSync(lib)
    git(lib, ['init', '-q', '-b', 'main'])
    commit(lib, { 'a.txt': 'a\n' })
    git(dir, ['update-index', '--add', '--cacheinfo', `160000,${id(lib)},lib`])
    git(dir, ['commit', '-q', '-m', 'a submodule on main'])
    git(dir, ['update-ref', ORIGIN, 'HEAD'])
    commit(dir, FIX)
    eligible(dir)
    git(dir, ['config', 'diff.ignoreSubmodules', 'all'])
    write(lib, { 'a.txt': 'b\n' })
    expect(git(dir, ['status', '--porcelain']), 'control: the setting hides it').toBe('')
    refused(dir, DIRTY)
  })

  it('settings that hide work from git status make no difference', () => {
    const dir = fixed()
    git(dir, ['config', 'status.showUntrackedFiles', 'no'])
    git(dir, ['config', 'core.untrackedCache', 'true'])
    eligible(dir)
    write(dir, { 'new.ts': 'new\n' })
    expect(git(dir, ['status', '--porcelain']), 'control: the setting hides it').toBe('')
    refused(dir, DIRTY)
  })

  it('a file monitor that says nothing changed is not asked', () => {
    const dir = fixed()
    const marker = join(temp(), 'asked')
    const hook = join(temp(), 'monitor')
    writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\nprintf 'token\\0'\n`, { mode: 0o755 })
    git(dir, ['config', 'core.fsmonitor', hook])
    git(dir, ['config', 'core.fsmonitorHookVersion', '2'])
    git(dir, ['status'])
    write(dir, { 'src/total.ts': 'three\n' })
    expect(git(dir, ['status', '--porcelain']), 'control: the monitor hides the change').toBe('')
    rmSync(marker)
    refused(dir, DIRTY)
    expect(existsSync(marker), 'the monitor ran').toBe(false)
  })

  it('a stash is not uncommitted work, also where git config adds it to the status', () => {
    const dir = fixed()
    write(dir, { 'src/total.ts': 'three\n' })
    git(dir, ['stash', '-q'])
    git(dir, ['config', 'status.showStash', 'true'])
    expect(git(dir, ['status', '--porcelain=v2']), 'control: the setting adds a line').toBe('# stash 1')
    eligible(dir)
  })

  it('settings that change how git prints make no difference', () => {
    const dir = fixed()
    for (const key of ['status.branch', 'status.short', 'core.quotePath']) git(dir, ['config', key, 'true'])
    for (const key of ['color.ui', 'color.status', 'color.diff', 'column.ui']) git(dir, ['config', key, 'always'])
    eligible(dir)
  })

  it('a file that git ignores is not uncommitted work', () => {
    const dir = fixed({}, { '.gitignore': 'local/\n' })
    write(dir, { 'local/notes.txt': 'mine\n' })
    eligible(dir)
  })

  it.skipIf(process.getuid?.() === 0)('a folder that cannot be read is an error: git only warns and exits 0', () => {
    const dir = fixed()
    chmodSync(join(dir, 'supabase'), 0o000)
    try {
      expect(git(dir, ['status', '--porcelain']), 'control: git hides it').toBe('')
      failed(dir, 'git status could not read everything')
    } finally {
      chmodSync(join(dir, 'supabase'), 0o755)
    }
  })

  it.each(['--assume-unchanged', '--skip-worktree'])('%s hides an edit, but only the commits count', (flag) => {
    const dir = fixed()
    const before = run(dir)
    expect(before.status).toBe(0)
    git(dir, ['update-index', flag, 'src/total.ts', PROCESS])
    write(dir, { 'src/total.ts': 'hidden\n', [PROCESS]: '{}' })
    expect(git(dir, ['status', '--porcelain']), 'control: the edit is hidden').toBe('')
    expect(run(dir)).toEqual(before)

    // and the other way round: off in the merge base stays off
    const off = fixed({}, { [PROCESS]: '{}' })
    git(off, ['update-index', flag, PROCESS])
    write(off, { [PROCESS]: on('supabase/**') })
    expect(git(off, ['status', '--porcelain']), 'control: the edit is hidden').toBe('')
    refused(off, 'optIn.fixLane is off')
  })

  it('no merge base is refused', () => {
    const dir = fixed()
    git(dir, ['checkout', '-q', '--orphan', 'other'])
    git(dir, ['update-ref', ORIGIN, commit(dir)])
    git(dir, ['checkout', '-q', `fix/${SLUG}`])
    refused(dir, 'HEAD and origin/main have no merge base')
  })

  it('more than one merge base is refused', () => {
    const dir = fixed()
    const mine = id(dir)
    git(dir, ['checkout', '-q', 'main'])
    const theirs = commit(dir, { 'src/old.ts': 'changed\n' })
    git(dir, ['merge', '-q', '--no-ff', '-m', 'merge', mine])
    git(dir, ['update-ref', ORIGIN, 'HEAD'])
    git(dir, ['checkout', '-q', `fix/${SLUG}`])
    git(dir, ['merge', '-q', '--no-ff', '-m', 'merge', theirs])
    refused(dir, 'HEAD and origin/main have more than one merge base')
  })

  it('a missing origin/main is an error, also when other names look like it', () => {
    const dir = fixed()
    for (const name of ['refs/heads/origin/main', 'refs/tags/origin/main', `refs/heads/${ORIGIN}`]) {
      git(dir, ['update-ref', name, id(dir, 'main')])
    }
    eligible(dir)
    git(dir, ['update-ref', '-d', ORIGIN])
    expect(id(dir, ORIGIN), 'control: git takes the local branch').toBe(id(dir, 'main'))
    failed(dir, 'git show-ref failed')
  })

  it('a local branch or tag called origin/main is not used in place of the real one', () => {
    const dir = fixed()
    const before = run(dir)
    expect(before.status).toBe(0)
    for (const name of ['refs/heads/origin/main', 'refs/tags/origin/main']) git(dir, ['update-ref', name, 'HEAD'])
    expect(id(dir, 'origin/main'), 'control: git takes the tag').toBe(id(dir))
    expect(run(dir)).toEqual(before)
  })

  it.each([['a file', 'blob'], ['a tree', 'tree'], ['an annotated tag', 'tag']])('origin/main as %s is an error', (_, type) => {
    const dir = fixed()
    git(dir, ['tag', '-a', '-m', 'tag', 'mark', 'main'])
    const object = { blob: 'main:src/total.ts', tree: 'main^{tree}', tag: 'mark' }[type]
    // git itself will not write a branch that is not a commit
    write(dir, { [`.git/${ORIGIN}`]: `${id(dir, object)}\n` })
    expect(git(dir, ['cat-file', '-t', ORIGIN])).toBe(type)
    failed(dir, `origin/main is a ${type}, not a commit`)
  })

  it('a shallow clone is an error: the cut can hide a merge base', () => {
    const dir = fixed()
    const clone = join(temp(), 'clone')
    git(dir, ['clone', '-q', '--depth=2', '-b', `fix/${SLUG}`, pathToFileURL(dir).href, clone])
    git(clone, ['update-ref', ORIGIN, 'HEAD~1'])
    failed(clone, 'this is a shallow clone')
  })

  it('replace refs and grafts do not change the history or the files', () => {
    const dir = fixed()
    const before = run(dir)
    expect(before.status).toBe(0)
    const base = id(dir, ORIGIN)
    const fake = git(dir, ['commit-tree', '-m', 'no parent', 'HEAD^{tree}'])
    git(dir, ['replace', 'HEAD', fake])
    expect(() => git(dir, ['merge-base', base, 'HEAD']), 'control: no merge base').toThrow()
    expect(run(dir)).toEqual(before)
    git(dir, ['replace', '-d', 'HEAD'])
    write(dir, { '.git/info/grafts': `${id(dir)}\n` })
    expect(() => git(dir, ['merge-base', base, 'HEAD']), 'control: no merge base').toThrow()
    expect(run(dir)).toEqual(before)
  })

  // ── the note ──

  const NAME = 'the note must be named docs/fixes/YYYY-MM-DD-wrong-total.md'
  /** A fix whose only note is at `path`. */
  function noteFrom(path) {
    const dir = repo()
    commit(dir, { 'src/total.ts': 'two\n', [path]: 'the note\n' })
    return dir
  }

  it('a missing note is refused', () => {
    const dir = repo()
    commit(dir, { 'src/total.ts': 'two\n' })
    refused(dir, `no note was added: ${NAME}`)
  })

  it.each([
    'docs/fixes/wrong-total.md', 'docs/fixes/2026-12-01_wrong-total.md', 'docs/fixes/2026-12-1-wrong-total.md',
    'docs/fixes/26-12-01-wrong-total.md', 'docs/fixes/12026-12-01-wrong-total.md', 'docs/fixes/2026-12-01-wrong-total.MD',
    'docs/fixes/2026-12-01-wrong-total.md.txt', 'docs/fixes/2026-12-01-wrong-total', 'docs/fixes/2026-12-01-Wrong-total.md',
    'docs/fixes/2026-12-01-wrong-total-2.md', 'docs/fixes/2026-12-01-wrong.md', 'docs/fixes/2026-12-01-a-wrong-total.md',
    'docs/fixes/x/2026-12-01-wrong-total.md', 'docs/fixes/ 2026-12-01-wrong-total.md', 'docs/fixes/2026-12-01-wrong-total.md\n',
    'docs/fixes/２026-12-01-wrong-total.md', 'docs/fixes/README.md',
  ])('a wrongly named note is refused: %j', (path) => {
    refused(noteFrom(path), `${NAME}: ${JSON.stringify(path)}`)
  })

  it('the name of the folder must match exactly', () => {
    for (const path of ['Docs/fixes/2026-12-01-wrong-total.md', 'docs/FIXES/2026-12-01-wrong-total.md']) {
      const dir = temp()
      git(dir, ['init', '-q', '-b', `fix/${SLUG}`])
      git(dir, ['update-ref', ORIGIN, commit(dir, { [PROCESS]: on('a.ts'), 'a.ts': 'a\n' })])
      commit(dir, { 'b.ts': 'b\n', [path]: 'the note\n' })
      refused(dir, `${NAME}: "${path}"`)
    }
    for (const path of ['x/docs/fixes/2026-12-01-wrong-total.md', 'docs/fixes2/2026-12-01-wrong-total.md']) {
      refused(noteFrom(path), `no note was added: ${NAME}`)
    }
  })

  it.each(['2024-02-29', '2000-02-29', '2026-01-31', '2026-12-31', '0001-01-01'])('the date %s is real', (date) => {
    eligible(noteFrom(`docs/fixes/${date}-${SLUG}.md`))
  })

  it.each([
    '2026-02-29', '1900-02-29', '2100-02-29', '2024-02-30', '2026-04-31', '2026-13-01', '2026-00-10', '2026-01-00',
    '2026-01-32', '0000-01-01', '9999-99-99',
  ])('the date %s is not real', (date) => {
    refused(noteFrom(`docs/fixes/${date}-${SLUG}.md`), `the note's date is not a real date: "docs/fixes/${date}-${SLUG}.md"`)
  })

  it('a note that the merge base already has is refused, changed or deleted', () => {
    const inBase = { [NOTE]: 'the note\n' }
    refused(fixed({ [NOTE]: 'changed\n' }, inBase), `the note must be a new file: "${NOTE}"`)
    refused(fixed({ [NOTE]: null }, inBase), `the note must be a new file: "${NOTE}"`)
    refused(fixed({}, inBase), `no note was added: ${NAME}`)
  })

  it('a note that is a rename or a copy of a file is refused, and a new note passes', () => {
    const older = BASE['docs/fixes/2026-01-01-older.md']
    const copied = `the note must be a new file, not a copy or a rename: "${NOTE}"`
    refused(fixed({ [NOTE]: older }), copied)
    refused(fixed({ [NOTE]: BASE['src/old.ts'], 'src/old.ts': null }), copied)
    refused(fixed({ [NOTE]: older, 'docs/fixes/2026-01-01-older.md': null }), 'only the note may change in docs/fixes')
    eligible(fixed({ [NOTE]: `${older}and more\n` }))
  })

  it('any other change in docs/fixes is refused: a second note, or an older file', () => {
    for (const files of [
      { 'docs/fixes/2026-12-02-wrong-total.md': 'second\n' },
      { 'docs/fixes/2026-12-01-another.md': 'second\n' },
      { 'docs/fixes/2026-01-01-older.md': 'changed\n' },
      { 'docs/fixes/2026-01-01-older.md': null },
      { 'docs/fixes/images/a.png': 'image\n' },
    ]) {
      refused(fixed(files), `only the note may change in docs/fixes: "${Object.keys(files)[0]}"`)
    }
  })

  it('a note that is executable, a link or a submodule is refused', () => {
    for (const kind of ['exec', 'link', 'sub']) {
      const dir = repo()
      write(dir, { 'src/total.ts': 'two\n' })
      put(dir, NOTE, kind)
      commit(dir)
      refused(dir, `the note must be a normal file (mode 100644): "${NOTE}"`)
    }
  })

  it('HEAD moving while the script runs is an error: another commit, or another branch at the same commit', () => {
    for (const move of ['commit -q --allow-empty -m moved', 'checkout -q -b fix/other', 'checkout -q --detach']) {
      const dir = fixed()
      eligible(dir)
      const env = fakeGit('status', `"$GIT" -c user.name=kit -c user.email=kit@example.invalid ${move} >/dev/null`)
      failed(dir, 'HEAD moved while the script ran', { env })
    }
  })
})

// ── DW-3 ─────────────────────────────────────────────────────────────────────

describe('count', { timeout: TIMEOUT }, () => {
  const many = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`src/new-${i}.ts`, `${i}\n`]))

  it('one to five files besides the note pass; none and six are refused', () => {
    for (const n of [0, 1, 3, 4]) eligible(fixed(many(n)), n + 1) // FIX changes src/total.ts too
    refused(fixed(many(5)), '6 files changed, and at most 5 may (the note is not counted)')
    refused(fixed(many(40)), '41 files changed, and at most 5 may')
    const dir = repo()
    commit(dir, { [NOTE]: 'the note\n' })
    refused(dir, 'no file changed besides the note, so nothing was checked')
  })

  it.each([
    ['a test', { 'src/total.test.mjs': 'test\n' }],
    ['a generated file', { 'src/types.generated.ts': 'generated\n' }],
    ['a deleted file', { 'src/old.ts': null }],
    ['a document', { 'docs/notes.md': 'text\n' }],
    ['an empty file', { 'src/empty.ts': '' }],
  ])('%s counts as one', (_, files) => {
    eligible(fixed(files), 2)
    refused(fixed({ ...many(4), ...files }), '6 files changed')
  })

  it('a rename counts as two, also where git config finds renames and copies', () => {
    const rename = { 'src/old.ts': null, 'src/moved.ts': 'old\n' }
    for (const value of ['false', 'true', 'copies']) {
      const dir = fixed(rename)
      git(dir, ['config', 'diff.renames', value])
      eligible(dir, 3)
      commit(dir, many(3))
      refused(dir, '6 files changed')
    }
    const dir = fixed(rename)
    git(dir, ['config', 'diff.renames', 'true'])
    expect(git(dir, ['diff', '--raw', 'main', 'HEAD']), 'control: git finds the rename').toContain('R100')
  })

  it('several commits count together, and a change that was undone does not count', () => {
    const dir = fixed({ 'src/a.ts': 'a\n' })
    commit(dir, { 'src/a.ts': null, 'src/b.ts': 'b\n' })
    eligible(dir, 2)
  })

  it('git attributes do not hide a file: binary, generated, or with a text converter', () => {
    const attributes = '*.bin binary\n*.gen linguist-generated -diff\n*.conv diff=conv\n'
    const dir = fixed({ 'a.bin': '\0\n', 'b.gen': 'b\n', 'c.conv': 'c\n' }, { '.gitattributes': attributes })
    git(dir, ['config', 'diff.conv.textconv', 'false'])
    eligible(dir, 4)
  })

  it('git config that adds an external diff, an order file or short ids makes no difference', () => {
    const dir = fixed()
    const marker = join(temp(), 'ran')
    const external = join(temp(), 'external')
    writeFileSync(external, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 })
    git(dir, ['config', 'diff.external', external])
    git(dir, ['diff', 'main', 'HEAD'])
    expect(existsSync(marker), 'control: the external diff runs').toBe(true)
    rmSync(marker)
    git(dir, ['config', 'core.abbrev', '4'])
    git(dir, ['config', 'diff.orderFile', join(HOME, 'missing')])
    expect(() => git(dir, ['diff', '--raw', 'main', 'HEAD']), 'control: the order file is an error').toThrow()
    eligible(dir)
    expect(existsSync(marker), 'the external diff ran').toBe(false)
  })

  it('in a subfolder, and with diff.relative on, every change still counts', () => {
    const dir = fixed({ 'docs/notes.md': 'text\n' })
    git(dir, ['config', 'diff.relative', 'true'])
    const src = join(dir, 'src')
    expect(git(src, ['diff', '--name-only', 'main', 'HEAD']), 'control: it hides the rest').toBe('total.ts')
    eligible(dir, 2)
    eligible(src, 2)
  })

  it('odd names are counted and compared as they are', () => {
    for (const name of ['a\nb', 'a\tb', 'a"b', "a'b", '-a', '--cached', 'a b', ':(exclude)a', 'a\\b', '*', ':100644', 'é', '\ufeffa']) {
      eligible(fixed({ [name]: 'odd\n', [`src/${name}`]: 'odd\n' }), 3)
    }
  })
})

// ── DW-4: the types ──────────────────────────────────────────────────────────

describe('built-in paths', { timeout: TIMEOUT }, () => {
  /** A fix in which `path` goes from one kind to another. */
  function changed(from, to, path = 'lib/item') {
    const dir = repo()
    put(dir, path, from)
    commit(dir)
    git(dir, ['update-ref', ORIGIN, 'HEAD'])
    put(dir, path, to, 'b')
    commit(dir, FIX)
    return dir
  }

  it.each([
    ['none', 'link', 'a symbolic link'], ['link', 'link', 'a symbolic link'], ['link', 'none', 'a symbolic link'],
    ['file', 'link', 'a symbolic link'], ['link', 'file', 'a symbolic link'],
    ['none', 'sub', 'a submodule'], ['sub', 'sub', 'a submodule'], ['sub', 'none', 'a submodule'],
    ['file', 'sub', 'a submodule'], ['sub', 'file', 'a submodule'],
    ['file', 'exec', 'a change of file mode'], ['exec', 'file', 'a change of file mode'],
    ['none', 'exec', 'a change of file mode, or a new executable file'],
  ])('refused, at the top and in a folder: from %s to %s', (from, to, reason) => {
    for (const path of ['item', 'lib/deep/item']) refused(changed(from, to, path), `${reason}`)
    refused(changed(from, to), ': "lib/item"')
  })

  it.each([['none', 'file'], ['file', 'file'], ['file', 'none'], ['exec', 'exec'], ['exec', 'none']])(
    'passes: from %s to %s',
    (from, to) => eligible(changed(from, to), 2),
  )

  it('a change of mode alone is refused, and so is git config that hides a submodule', () => {
    const dir = fixed({}, { 'run.sh': 'run\n' })
    git(dir, ['update-index', '--chmod=+x', 'run.sh'])
    chmodSync(join(dir, 'run.sh'), 0o755)
    git(dir, ['commit', '-q', '-m', 'mode'])
    refused(dir, 'a change of file mode, or a new executable file: "run.sh"')

    const sub = changed('sub', 'sub')
    git(sub, ['config', 'diff.ignoreSubmodules', 'all'])
    expect(git(sub, ['diff', '--name-only', `${ORIGIN}`, 'HEAD']), 'control: the setting hides it').not.toContain('lib/item')
    refused(sub, 'a submodule: "lib/item"')
  })
})

describe('built-in paths: the names', { timeout: TIMEOUT }, () => {
  const ANYWHERE = [
    ['**/.*/**', ['.env', '.github/w.yml', '.saen/fix-lane-check.mjs', '.a/b/c/d.txt', '...'], ['environment.ts', 'a.env', 'a.github/b.c/w.yml', 'a./b']],
    ['**/CLAUDE.md', ['claude.md'], ['claude.md.txt', 'my-claude.md', 'claude.mdx', 'claude']],
    ['**/AGENTS.md', ['agents.md'], ['agents.md.txt', 'my-agents.md', 'agent.md', 'agents/a.md']],
    ['**/*.sql', ['a.sql', 'a.b.sql'], ['a.sql.md', 'sql', 'asql', 'sql/a.ts']],
    ['**/migrations/*/**', ['migrations/a.ts', 'migrations/a/b/c.ts'], ['migrations.ts', 'migration/a.ts', 'my-migrations/a.ts', 'migrations2/a.ts']],
    ['**/package.json', ['package.json'], ['package.json.md', 'my-package.json', 'package-json', 'packagexjson']],
    ['**/package-lock.json', ['package-lock.json'], ['package-lock.json5', 'a-package-lock.json']],
    ['**/npm-shrinkwrap.json', ['npm-shrinkwrap.json'], ['npm-shrinkwrap.md', 'shrinkwrap.json']],
    ['**/pnpm-lock.yaml', ['pnpm-lock.yaml'], ['pnpm-lock.yml.md', 'my-pnpm-lock.yaml']],
    ['**/pnpm-workspace.yaml', ['pnpm-workspace.yaml'], ['pnpm-workspace.md', 'workspace.yaml']],
    ['**/yarn.lock', ['yarn.lock'], ['yarn.lock.md', 'yarn-lock', 'a.lock']],
    ['**/requirements*.txt', ['requirements.txt', 'requirements-dev.txt'], ['requirements.md', 'my-requirements.txt', 'requirements.txt.md', 'requirement.txt']],
    ['**/pyproject.toml', ['pyproject.toml'], ['pyproject.toml.md', 'project.toml']],
    ['**/poetry.lock', ['poetry.lock'], ['poetry.md', 'mypoetry.lock']],
    ['**/uv.lock', ['uv.lock'], ['uv.lock.md', 'auv.lock']],
    ['**/Pipfile', ['pipfile'], ['pipfile.md', 'mypipfile', 'pipfile2']],
    ['**/Pipfile.lock', ['pipfile.lock'], ['pipfile.locked', 'pipfilexlock']],
    ['**/setup.py', ['setup.py'], ['setup.pyi', 'test_setup.py', 'setup.ts']],
    ['**/setup.cfg', ['setup.cfg'], ['setup.cfg.md', 'my-setup.cfg']],
    ['**/Dockerfile*', ['dockerfile', 'dockerfile.prod', 'dockerfile-dev'], ['my-dockerfile.md', 'docker', 'docker.file']],
    ...['yml', 'yaml'].flatMap((ext) => [
      [`**/compose.${ext}`, [`compose.${ext}`], [`composer.${ext}`, `decompose.${ext}`, 'compose.md', `compose.${ext}.md`]],
      [`**/compose.*.${ext}`, [`compose.prod.${ext}`], [`composes.prod.${ext}`, 'compose.prod.ts']],
      [`**/compose-*.${ext}`, [`compose-dev.${ext}`], [`composer-dev.${ext}`, 'compose-dev.ts']],
      [`**/compose_*.${ext}`, [`compose_dev.${ext}`], [`composer_dev.${ext}`, 'compose_dev.ts']],
      [`**/*.compose.${ext}`, [`dev.compose.${ext}`], [`dev.composer.${ext}`, 'dev.compose.ts']],
      [`**/*-compose.${ext}`, [`docker-compose.${ext}`, `dev-compose.${ext}`], [`dev-composer.${ext}`, 'docker-compose.md']],
      [`**/*_compose.${ext}`, [`docker_compose.${ext}`], [`docker_composer.${ext}`, 'docker_compose.ts']],
      [`**/*docker-compose*.${ext}`, [`docker-compose2.${ext}`, `mydocker-compose2.x.${ext}`, `docker-composer.${ext}`], [`docker.${ext}`, 'docker-compose.prod.md']],
    ]),
  ]
  const AT_THE_TOP = [
    ['docs/WORKFLOW.md', ['docs/workflow.md'], ['docs/workflow.md.txt', 'docs/a/workflow.md', 'a/docs/workflow.md', 'workflow.md']],
    ['docs/workflow/**', ['docs/workflow/build.md', 'docs/workflow/a/b.md'], ['docs/workflows/a.md', 'docs/workflow.md.txt', 'a/docs/workflow/build.md']],
    ['docs/process/**', ['docs/process/rules.md', 'docs/process/a/b.txt'], ['docs/process.md', 'docs/processes/rules.md', 'a/docs/process/rules.md', 'process/rules.md']],
    ['docs/epics/EPIC-BLUEPRINT.md', ['docs/epics/epic-blueprint.md'], ['docs/epics/epic-blueprint.txt', 'docs/epics/1/epic-blueprint.md', 'a/docs/epics/epic-blueprint.md']],
    ['docs/epics/_*.md', ['docs/epics/_story-template.md', 'docs/epics/_.md'], ['docs/epics/a_b.md', 'docs/epics/_a.txt', 'docs/epics/1/_a.md', 'a/docs/epics/_a.md']],
  ]

  /** Refused, whole and for this rule, in lower and in upper case. */
  function refusedAs(pattern, path) {
    for (const name of [path.toLowerCase(), path.toUpperCase()]) {
      refused(fixedPaths([name]), `a built-in risk path (${pattern}): ${JSON.stringify(name)}\n`)
    }
  }
  function harmlessPass(paths) {
    eachPasses([...new Set([...paths, ...paths.map((p) => p.toUpperCase())])])
  }

  it.each(ANYWHERE)('%s is refused at the top and in a folder, and names beside it pass', (pattern, risky, harmless) => {
    for (const path of risky) for (const folder of ['', 'x/y.z/']) refusedAs(pattern, folder + path)
    harmlessPass(harmless.flatMap((path) => [path, `x/y/${path}`]))
  })

  it.each(AT_THE_TOP)('%s is refused, and names beside it pass', (pattern, risky, harmless) => {
    for (const path of risky) refusedAs(pattern, path)
    harmlessPass(harmless)
  })

  describe.each(['yml', 'yaml'])('a .%s name with compose as a whole word', { timeout: 2 * TIMEOUT }, (ext) => {
    // each side is the start or the end of the name, or a separator with or without more text
    it.each(['', '.', '-', '_'])('is refused, with %j before the word and each of the four after it', (before) => {
      for (const after of ['', '.', '-', '_']) {
        const pattern = `**/${before && `*${before}`}compose${after && `${after}*`}.${ext}`
        const name = `${before && `app${before}`}compose${after && `${after}prod`}.${ext}`
        for (const shown of [name, name.toUpperCase(), name.replace('compose', 'ComPose').replace('yml', 'Yml')]) {
          for (const path of [shown, `infra/x.y/${shown}`]) {
            refused(fixedPaths([path]), `a built-in risk path (${pattern}): ${JSON.stringify(path)}\n`)
          }
        }
        if (before !== '.') refused(fixedPaths([`${before}compose${after}.${ext}`]), `a built-in risk path (${pattern})`)
      }
    })
  })

  it('the Compose names that the verifier found are refused, and names with only part of the word pass', () => {
    for (const path of [
      'docker/app-compose.prod.yml', 'infra/prod_compose.override.yaml', 'x.compose.dev.yml', 'local-compose-ci.yml',
      'docker-compose.prod.yml', 'docker-compose.prod.yaml', 'dev.docker-compose.x.yml', 'dev.docker-compose.x.yaml',
    ]) refused(fixedPaths([path]), 'a built-in risk path (')
    const names = ['yml', 'yaml'].flatMap((ext) => [
      `x-composer-y.${ext}`, `composed.${ext}`, `decompose.${ext}`, `my-composes.${ext}`, `a.xcompose-b.${ext}`,
      `a compose.${ext}`, `compose2.prod.${ext}`, `x-compose-y.${ext}.md`,
    ])
    harmlessPass([...names, 'compose-notes.md', 'x-compose-y.json', 'compose-yml', 'compose/a.ts'].flatMap((name) => [name, `x/y/${name}`]))
  })

  it('a file named migrations is not in a folder with that name', () => {
    harmlessPass(['migrations', 'x/migrations'])
  })

  it('a deleted, changed or renamed file is refused as an added one is', () => {
    const base = { 'db/a.sql': 'one\n' }
    for (const files of [{ 'db/a.sql': null }, { 'db/a.sql': 'two\n' }, { 'db/a.sql': null, 'db/a.ts': 'one\n' }]) {
      refused(fixed(files, base), 'a built-in risk path (**/*.sql): "db/a.sql"')
    }
  })

  it('a name that only looks different is refused: other forms of a letter, and letters that cannot be seen', () => {
    // the Kelvin sign is a k, the long s an s, and the one character fi an f and an i
    for (const name of ['pac\u212aage.json', 'a.\u017fql', 'docker\ufb01le', 'pack\u200cage.json', '\ufeff.env', '\u200b.env']) {
      refused(fixedPaths([name]), 'a built-in risk path (')
    }
  })

  it('no riskPaths value removes one', () => {
    const path = 'lib/package.json'
    for (const patterns of [['lib/package.json'], ['src/**'], ['**'], ['*/*.json', 'lib/*']]) {
      refused(fixedPaths([path], [path], on(...patterns)), `a built-in risk path (**/package.json): "${path}"`)
    }
    refused(fixedPaths([path], [path], on('!lib/package.json')), 'fixLane.riskPaths[0]: must not start with / or !')
  })
})

// ── DW-5 ─────────────────────────────────────────────────────────────────────

describe('repo paths', { timeout: TIMEOUT }, () => {
  it.each([
    ['lib/a.ts', ['lib/a.ts', 'LIB/A.TS', 'Lib/a.Ts'], ['lib/a.tsx', 'xlib/a.ts', 'x/lib/a.ts', 'lib/a.ts.md', 'lib/axts', 'lib/*', 'lib/**']],
    ['LIB/A.ts', ['lib/a.ts'], ['lib/b.ts']],
    ['lib/*', ['lib/a', 'lib/a.b-c d'], ['lib/b/c', 'libx', 'lib2/a', 'x/lib/a']],
    ['lib/*.ts', ['lib/a.ts', 'lib/*.ts', 'lib/a.ts.ts'], ['lib/x/a.ts', 'lib/a.tsx', 'lib/ats', 'x/lib/a.ts']],
    ['lib/a*', ['lib/a', 'lib/abc'], ['lib/ba', 'lib/ab/c']],
    ['l*b/a*b*c', ['lib/abc', 'lb/aXbXc', 'lib/abbcbc', 'li-b/abcabc'], ['lib/acb', 'lib/abcd', 'lib/ab/c', 'l/b/abc', 'lib/xabc', 'lib/abb']],
    ['*x', ['x', 'ax', '*x', 'xxx'], ['a/x', 'xa']],
    ['*', ['top'], ['a/b']],
    ['lib/**', ['lib/a', 'lib/a1/b/c.ts', 'LIB/a'], ['x/lib/a', 'lib2/a', 'li/b']],
    ['only/**', ['only'], ['onlyx', 'x/only']],
    ['**/lib/**', ['lib/a', 'x/lib/a', 'x/y/lib/z/a', 'X/LIB/A'], ['xlib/a', 'x/lib2/a', 'li/b']],
    ['**/a.ts', ['a.ts', 'x/a.ts', 'x/y/a.ts'], ['xa.ts', 'x/a.tsx', 'x/a.ts.md']],
    ['lib/**/end', ['lib/end', 'lib/a/end', 'lib/a/b/end'], ['end', 'lib/a/bend', 'lib/c/end/x', 'x/lib/end', 'libend']],
    ['lib/**/*/end', ['lib/a/end', 'lib/a/b/end'], ['lib/end']],
    ['lib/**/**/end', ['lib/end', 'lib/a/b/c/end'], ['x/end']],
    ['**/m/**/m/**/*d', ['m/m/d', 'm/x/m/y/m/z/end', 'a/m/m/m/md'], ['m/d', 'm/x/d', 'm/m/dx']],
    ['l+b(c)|^$.ts', ['l+b(c)|^$.ts'], ['llb(c)|^$.ts', 'l+b(c)|^$xts', 'l+b(c)']],
    ['my lib/a, b.ts', ['my lib/a, b.ts'], ['mylib/a, b.ts', 'my lib/a,b.ts']],
    ['données/*', ['données/a', 'DONNÉES/a', 'donne\u0301es/a', 'DONNE\u0301ES/a'], ['donnees/a']],
    ['stra\u00dfe/*', ['stra\u00dfe/a', 'STRASSE/a', 'STRA\u1e9eE/a'], ['strase/a']],
    ['οδοσ*/x', ['οδοσα/x', 'ΟΔΟΣ/x', 'οδος/x', 'ΟΔΟΣΑ/x'], ['οδο/x']],
    ['kits/*', ['kits/a', '\u212aits/a', 'kit\u017f/a', 'k\u200bits/a', 'kits\ufeff/a'], ['kit/a', 'xits/a']],
    ['k\u200bits/*', ['k\u200bits/a', 'kits/a'], ['kit/a']],
    ['\u00e9*/x', ['\u00e9a/x', '\u00e9\u0323a/x', 'E\u0301a/x'], ['ea/x', 'e\u0323a/x']],
    ['😀*/x', ['😀a/x', '😀/x'], ['😁a/x', 'a/x']],
  ])('%s', (pattern, match, other) => {
    // the first one is in the merge base, so the pattern protects something
    const first = match.slice(0, 1)
    for (const path of match) {
      refused(fixedPaths([path], first, on(pattern)), `a repo risk path (${JSON.stringify(pattern)}): ${JSON.stringify(path)}`)
    }
    eachPasses(other, first, on(pattern))
  })

  it('** alone covers every path', () => {
    refused(fixedPaths([], [], on('**')), 'a repo risk path ("**"): "src/total.ts"')
  })

  it('each of several patterns is used, and the yes says how many there are', () => {
    const base = ['a/x', 'b/x', 'c/x']
    const settings = on('a/*', 'b/*', 'c/*')
    for (const folder of ['a', 'b', 'c']) {
      refused(fixedPaths([`${folder}/new`], base, settings), `a repo risk path ("${folder}/*"): "${folder}/new"`)
    }
    eligible(fixedPaths(['d/new'], base, settings), 2, {}, 3)
  })

  it('each changed path is checked, not only the first', () => {
    for (const path of ['a', 'm', 'z']) {
      refused(fixedPaths(['b1', 'c1', 'y1', `${path}/x`].sort(), [`${path}/x`], on(`${path}/*`)), `"${path}/x"`)
    }
  })

  it('a pattern that matches no file in the merge base is refused and named', () => {
    const none = (pattern) => `a pattern in fixLane.riskPaths matches no file in the merge base: "${pattern}"`
    refused(fixedPaths([], ['lib/a'], on('libb/**')), none('libb/**'))
    refused(fixedPaths([], ['lib/a'], on('lib/*', 'supabase', 'src/*/x')), none('supabase'))
    refused(fixedPaths([], ['lib/a'], on('lib')), none('lib'))
    // a file that the branch adds does not count, and nor does an untracked one that git ignores
    refused(fixedPaths(['lib/a'], [], on('lib/**')), none('lib/**'))
    const dir = fixed({}, { [PROCESS]: on('lib/**'), '.gitignore': 'lib\n' })
    write(dir, { 'lib/a': 'a\n' })
    refused(dir, none('lib/**'))
  })

  it('a pattern that matches only a link or a submodule protects no file', () => {
    for (const kind of ['link', 'sub', 'file', 'exec']) {
      const dir = repo({ [PROCESS]: on('lib/**') })
      put(dir, 'lib/item', kind)
      commit(dir)
      git(dir, ['update-ref', ORIGIN, 'HEAD'])
      commit(dir, FIX)
      if (kind === 'file' || kind === 'exec') eligible(dir)
      else refused(dir, 'matches no file in the merge base: "lib/**"')
    }
  })

  it('a hostile pattern or name cannot make it slow', () => {
    const name = 'a'.repeat(240)
    const deep = Array.from({ length: 60 }, () => 'a').join('/')
    const stars = `${'*a'.repeat(98)}*b`
    const folders = `${'**/a/'.repeat(38)}**/b`
    const started = Date.now()
    const dir = fixedPaths([`${name}/${name}/${name}`, deep], ['b', 'x/ab', `${'a'.repeat(98)}b`, `${'a/'.repeat(38)}b`], on(stars, `**/${stars.slice(6)}`, folders))
    eligible(dir, 3, {}, 3)
    expect(Date.now() - started).toBeLessThan(20_000)
  })
})

// ── DW-6 ─────────────────────────────────────────────────────────────────────

describe('fails closed', { timeout: TIMEOUT }, () => {
  const ID = 'a'.repeat(40)
  const record = (modes, letter, ids = `${ID} ${ID}`) => `:${modes} ${ids} ${letter}\0`
  const FILE = record('100644 100644', 'M')
  const ADDED = record('000000 100644', 'A')
  const GOOD = `${ADDED}${NOTE}\0${FILE}src/total.ts\0`
  /** What the script does when `git diff` (or another command) prints `text`, given as latin1 bytes. */
  function printing(text, name = 'diff') {
    const file = join(temp(), 'output')
    writeFileSync(file, Buffer.from(text, 'latin1'))
    return fakeGit(name, `cat '${file}'; exit 0`)
  }

  it('output in the right form is read (so the cases below fail for their own reason)', () => {
    eligible(fixed(), 1, { env: printing(GOOD) })
    eligible(fixed(), 2, { env: printing(`${GOOD}${record('100644 000000', 'D', `${ID.repeat(2).slice(0, 64)} ${ID}`)}src/b.ts\0`) })
    eligible(fixed(), 2, { env: printing(`${GOOD}${FILE}${'b'.repeat(4096)}\0`) })
  })

  it.each([
    ['no last NUL', `${GOOD}${FILE}src/b.ts`],
    ['bytes after the last NUL', `${GOOD}x`],
    ['an extra NUL', `${GOOD}\0`],
    ['a record without a path', `${GOOD}${FILE}`],
    ['an empty path', `${GOOD}${FILE}\0`],
    ['a path without a record', `${GOOD}src/b.ts\0`],
    ['a path longer than 4096', `${GOOD}${FILE}${'b'.repeat(4097)}\0`],
    ['the same path twice', `${GOOD}${FILE}src/total.ts\0`],
    ['a line break in a record', `${GOOD}${FILE.replace('\0', '\n\0')}src/b.ts\0`],
    ['a short id', `${GOOD}${record('100644 100644', 'M', 'aaaaaaa aaaaaaa')}src/b.ts\0`],
    ['a merge record', `${GOOD}:${FILE}src/b.ts\0`],
    ['a rename', `${GOOD}${record('100644 100644', 'R100')}src/b.ts\0src/c.ts\0`],
    ['a rename in one field', `${GOOD}${record('100644 100644', 'R100')}src/b.ts\0`],
    ['a copy', `${GOOD}${record('100644 100644', 'C100')}src/b.ts\0`],
    ['an unmerged entry', `${GOOD}${record('000000 000000', 'U')}src/b.ts\0`],
    ['an unknown letter', `${GOOD}${record('100644 100644', 'X')}src/b.ts\0`],
    ['a score after the letter', `${GOOD}${record('100644 100644', 'M050')}src/b.ts\0`],
    ['an unknown new mode', `${GOOD}${record('100644 100664', 'M')}src/b.ts\0`],
    ['an unknown old mode', `${GOOD}${record('040000 100644', 'M')}src/b.ts\0`],
    ['an added file with an old mode', `${GOOD}${record('100644 100644', 'A')}src/b.ts\0`],
    ['an added file without a mode', `${GOOD}${record('000000 000000', 'A')}src/b.ts\0`],
    ['a deleted file with a new mode', `${GOOD}${record('100644 100644', 'D')}src/b.ts\0`],
    ['a changed file without an old mode', `${GOOD}${record('000000 100644', 'M')}src/b.ts\0`],
    ['a changed file without a new mode', `${GOOD}${record('100644 000000', 'M')}src/b.ts\0`],
  ])('changes that cannot be read are an error: %s', (_, text) => {
    failed(fixed(), 'the output of git diff cannot be read', { env: printing(text) })
  })

  it.each([
    ['an unknown type', `100644 tree ${ID}\tsrc\0`],
    ['no path', `100644 blob ${ID}\0`],
    ['an empty path', `100644 blob ${ID}\t\0`],
    ['no last NUL', `100644 blob ${ID}\tsupabase/a`],
    ['a path longer than 4096', `100644 blob ${ID}\t${'b'.repeat(4097)}\0`],
  ])('a list of files that cannot be read is an error: %s', (_, text) => {
    // opt-in.mjs uses ls-tree too, with other options
    failed(fixed(), 'the output of git ls-tree cannot be read', { env: printing(`100644 blob ${ID}\tsupabase/a\0${text}`, '-r') })
  })

  it('a name that is not valid UTF-8 is an error, in the change and in the merge base', () => {
    // the index takes any bytes; macOS refuses such a file name. With skip-worktree, the file may be missing
    for (const name of [[0xff], [0x2e, 0xc0, 0xae], [0xed, 0xa0, 0x80], [0x61, 0xc3]]) {
      const path = Buffer.from([...Buffer.from('src/'), ...name])
      for (const inBase of [false, true]) {
        const dir = inBase ? repo() : fixed()
        commitPaths(dir, [path])
        if (inBase) {
          git(dir, ['update-ref', ORIGIN, 'HEAD'])
          write(dir, FIX)
          git(dir, ['add', ...Object.keys(FIX)])
          git(dir, ['commit', '-q', '-m', 'fix'])
        }
        expect(git(dir, ['status', '--porcelain'])).toBe('')
        failed(dir, `the output of git ${inBase ? 'ls-tree' : 'diff'} cannot be read: it is not valid UTF-8`)
      }
    }
  })

  const CANNOT_LOAD = 'opt-in.mjs cannot be loaded from the folder of this script'
  const NO_READER = 'the opt-in.mjs in the folder of this script has no readCommitSettings'
  const NO_RESULT = 'the script ended before it had a result'
  const reader = (body) => withExport(`function readCommitSettings() { ${body} }`)
  it.each([
    ['missing', undefined, CANNOT_LOAD],
    ['not JavaScript', 'const = 1', CANNOT_LOAD],
    ['stops when it is loaded', 'throw new Error("stop")', `${CANNOT_LOAD}: Error: stop`],
    ['throws null when it is loaded', 'throw null', `${CANNOT_LOAD}: null`],
    ['empty', '', NO_READER],
    ['with a reader that is not a function', 'export const readCommitSettings = { ok: true }', NO_READER],
    ['with only another reader', 'export function readWorkTreeSettings() {}', NO_READER],
    ['with a reader that throws', reader('throw new Error("stop")'), 'stop'],
    ['with a reader that returns nothing', reader(''), 'undefined'],
    ['with a reader that returns no settings', reader('return { ok: true, errors: [] }'), 'undefined'],
    ['with a reader that returns a promise', withExport('async function readCommitSettings() { return { ok: true } }'), 'undefined'],
    ['never loaded', 'await new Promise(() => {})', NO_RESULT],
    ['ends the process with 0 when it is loaded', 'process.exit(0)', NO_RESULT],
    ['ends the process with 0 when it is used', reader('process.exit(0)'), NO_RESULT],
    ['ends the process with 3 when it is used', reader('process.exit(3)'), NO_RESULT],
  ])('an opt-in.mjs that is bad is an error: %s', (_, optIn, reason) => {
    const dir = fixed({}, { '.saen/opt-in.mjs': readFileSync(OPT_IN, 'utf8') })
    eligible(dir, 1, { script: scriptWith(readFileSync(OPT_IN, 'utf8')) })
    failed(dir, reason, { script: scriptWith(optIn) })
  })

  it.each([
    ...['readCommitSettings', 'openRepo', 'gitEnv'].flatMap((name) => [
      [`${name} is null`, `const ${name} = null`, name],
      [`${name} is an object`, `const ${name} = { ok: true }`, name],
    ]),
    ...['undefined', 'null', "'-c'", '[]', '[1]', "['-c', null]", "[null, '-c']", "['-c', null, 'a']", '{ length: 1 }'].map((value) => [
      `SAFE_GIT is ${value}`, `const SAFE_GIT = ${value}`, 'SAFE_GIT',
    ]),
  ])('an opt-in.mjs with a bad export is an error, and git is never started: %s', (_, code, name) => {
    const bin = temp()
    const marker = join(bin, 'started')
    writeFileSync(join(bin, 'git'), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 })
    failed(fixed(), `the opt-in.mjs in the folder of this script has no ${name}\n`, { script: scriptWith(withExport(code)), env: { PATH: bin } })
    expect(existsSync(marker)).toBe(false)
  })

  it.each([
    ['a refusal without a top', "return { ok: false, error: 'no repo: \\n', top: null }", 'error: no repo: \\x0a\n'],
    ['a refusal with a top', "return { ...real.openRepo(cwd), ok: false, error: 'not sure' }", 'error: not sure\n'],
    ['ok that is not true', "return { ...real.openRepo(cwd), ok: 'true', error: 'not true' }", 'error: not true\n'],
    ['nothing', '', 'undefined'],
    ['a promise', 'return Promise.resolve(real.openRepo(cwd))', 'openRepo'],
    ['no top', 'return { ok: true, error: null }', 'openRepo'],
    ['top as null', 'return { ok: true, error: null, top: null }', 'openRepo'],
    ['an empty top', "return { ok: true, error: null, top: '' }", 'openRepo'],
    ['a relative top', "return { ok: true, error: null, top: '.' }", 'openRepo'],
    ['a throw', "throw new Error('stop')", 'stop'],
  ])('an openRepo that does not give a repo is an error, and no other git command is started: %s', (_, body, reason) => {
    const log = join(temp(), 'log')
    const env = fakeGit('*', `echo "$*" >> '${log}'; break`)
    const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trimEnd().split('\n') : [])
    // the real openRepo asks git these two questions, and nothing else may run
    const others = () => calls().filter((call) => !/ rev-parse --(?:absolute-git-dir|show-toplevel)$/.test(call))
    const script = scriptWith(withExport(`function openRepo(cwd) { ${body} }`))
    eligible(fixed(), 1, { env })
    expect(others().length, 'control').toBeGreaterThan(5)
    rmSync(log)
    failed(fixed(), reason, { env, script })
    expect(others()).toEqual([])
  })

  it('a gitEnv that gives no environment is an error: node would give git this process\'s own', () => {
    for (const value of ['undefined', 'null', "'PATH'"]) {
      failed(fixed(), 'gitEnv', { script: scriptWith(withExport(`const gitEnv = () => ${value}`)) })
    }
  })

  it('every git command, and the settings, use the top that openRepo gave, and openRepo gets no folder', () => {
    const dir = fixed()
    const other = fixed({ 'src/new.ts': 'new\n' }, { [PROCESS]: on('src/old.ts', 'supabase/**') })
    const top = JSON.stringify(realpathSync(other))
    const script = scriptWith(withExport(`function openRepo(...args) { return args.length === 0 ? real.openRepo(${top}) : null }`))
    const r = run(join(dir, 'src'), { script })
    expect(r).toEqual(run(other))
    expect(r.stdout).toContain(`2 of 5 files, 2 repo risk patterns, ${short(other, ORIGIN)}..${short(other)}\n`)
    const shows = scriptWith(withExport('function readCommitSettings(...args) { return { ok: false, errors: [args.join(" ")] } }'))
    refused(join(dir, 'src'), `in error: ${id(dir, ORIGIN)} ${realpathSync(dir)}\n`, { script: shows })
  })

  it.each([
    ['--symbolic-full-name', 'rev-parse'], ['show-ref', 'show-ref'], ['cat-file', 'cat-file'], ['merge-base', 'merge-base'],
    ['status', 'status'], ['diff', 'diff'], ['-r', 'ls-tree'],
  ])('a git command that fails is an error: %s', (name, command) => {
    const dir = fixed()
    const ends = `git ${command} failed`
    failed(dir, `${ends}: broken`, { env: fakeGit(name, 'echo broken >&2; exit 128') })
    failed(dir, `${ends}: broken`, { env: fakeGit(name, '"$GIT" "$@"; echo broken >&2; exit 2') })
    failed(dir, ends, { env: fakeGit(name, '"$GIT" "$@"; kill -9 $$') })
  })

  it('a git that cannot even say which repo this is, is an error', () => {
    for (const body of ['exit 128', '"$GIT" "$@"; exit 2', 'kill -9 $$', 'echo /', 'exit 0']) {
      failed(fixed(), 'git', { env: fakeGit('rev-parse', `${body}; exit 0`) })
    }
  })

  it('a git that is not there is an error', () => {
    failed(fixed(), 'spawnSync git ENOENT', { env: { PATH: temp() } })
  })

  it('a git command that fails with 1 is an error too: only git merge-base can mean "none" by it', () => {
    for (const name of ['diff', 'status', 'show-ref']) failed(fixed(), `git ${name} failed`, { env: fakeGit(name, 'exit 1') })
  })

  it.each([
    ['--symbolic-full-name', `${ID}\n`], ['--symbolic-full-name', `${ID}\nrefs/heads/fix/wrong-total\nmore\n`],
    ['--symbolic-full-name', 'x\nrefs/heads/fix/wrong-total\n'],
    ['--is-shallow-repository', ''], ['cat-file', ''], ['merge-base', 'x\n'],
  ])('other output that cannot be read is an error: git %s printing %j', (name, text) => {
    const reason = { '--is-shallow-repository': 'shallow', 'cat-file': 'not a commit' }[name] ?? `the output of git ${name.replace('--symbolic-full-name', 'rev-parse')} cannot be read`
    failed(fixed(), reason, { env: printing(text, name) })
  })

  it.each([[[]], [['']], [['--help']], [['--']], [['HEAD']], [['a', 'b']]])('the arguments %j: any one is refused with 2', (args) => {
    const dir = fixed()
    if (args.length === 0) {
      eligible(dir, 1, { args })
      return
    }
    for (const script of [SCRIPT, scriptWith()]) {
      const stderr = 'fix-lane-check: error: this script takes no arguments\n'
      expect(run(dir, { args, script })).toEqual({ status: 2, stdout: '', stderr })
    }
  })

  const NOT_ITS_FILE = 'start this script from its file, by its full name, not from a folder, through stdin or with -e'
  it('given to node as text, it checks nothing and is an error, also beside an opt-in.mjs', () => {
    const dir = fixed({}, { 'opt-in.mjs': 'console.log("loaded")\n' })
    const text = readFileSync(SCRIPT, 'utf8')
    for (const [args, input] of [[['-'], text], [['--input-type=module'], text], [['--input-type=module', '-e', text], '']]) {
      const r = spawnSync(process.execPath, [...args], { cwd: dir, encoding: 'utf8', env: ENV, input })
      const stderr = `fix-lane-check: error: ${NOT_ITS_FILE}\n`
      expect({ status: r.status, stdout: r.stdout, stderr: r.stderr }).toEqual({ status: 2, stdout: '', stderr })
    }
  })

  /** A folder with this script, and `files` (a text, or the file that a link leads to). */
  function startFolder(files, links = {}) {
    const folder = dirname(scriptWith(readFileSync(OPT_IN, 'utf8')))
    write(folder, files)
    for (const [name, to] of Object.entries(links)) symlinkSync(to, join(folder, name))
    return folder
  }
  const MAIN_IS = (main) => ({ 'package.json': JSON.stringify({ main }) })

  it.each([
    ['the main of its package.json', () => [startFolder(MAIN_IS('fix-lane-check.mjs'))]],
    ['that main, in another folder', () => [startFolder({ 'start/package.json': '{"main":"../fix-lane-check.mjs"}' }) + '/start']],
    ['a main without its extension', () => [startFolder(MAIN_IS('x'), { 'x.js': 'fix-lane-check.mjs' })]],
    ['its index.js', () => [startFolder({}, { 'index.js': 'fix-lane-check.mjs' })]],
    ['its index.js, with an argument', () => [startFolder({}, { 'index.js': 'fix-lane-check.mjs' }), 'HEAD']],
    ['a file name without its extension', () => [`${startFolder({}, { 'x.js': 'fix-lane-check.mjs' })}/x`]],
    ['that name, beside a folder called the same', () => [`${startFolder({ 'x/y': '' }, { 'x.js': 'fix-lane-check.mjs' })}/x`]],
  ])('started from a folder or a part of its name, it checks nothing and is an error: %s', (_, start) => {
    const [script, ...args] = start()
    const stderr = `fix-lane-check: error: ${NOT_ITS_FILE}\n`
    expect(run(fixed(), { script, args })).toEqual({ status: 2, stdout: '', stderr })
    // the same as a relative path, with a slash at the end when it is a folder
    const end = existsSync(script) && lstatSync(script).isDirectory() && !existsSync(`${script}.js`) ? '/' : ''
    const dir = dirname(script)
    expect(run(dir, { script: `./${basename(script)}${end}`, args })).toEqual({ status: 2, stdout: '', stderr })
  })

  it('a real import runs nothing, however node was started, also when the argument leads to this script', () => {
    const code = `import(${JSON.stringify(pathToFileURL(SCRIPT).href)}).then(() => console.log('imported'))`
    const other = { 'other.mjs': `${code.replace(/"file:[^"]*"/, "'./fix-lane-check.mjs'")}\n` }
    const folder = startFolder({ ...other, ...MAIN_IS('other.mjs') }, { 'x.js': 'other.mjs' })
    const index = startFolder(other, { 'index.js': 'other.mjs' })
    for (const args of [[folder], [index], [`${folder}/x`], [`${folder}/other.mjs`], [`${folder}/other.mjs`, folder]]) {
      const r = spawnSync(process.execPath, args, { cwd: fixed(), encoding: 'utf8', env: ENV, timeout: 30_000 })
      expect({ status: r.status, stdout: r.stdout, stderr: r.stderr }, args.join(' ')).toEqual({ status: 0, stdout: 'imported\n', stderr: '' })
    }

    // for code on stdin, argv[1] is `-`, which require() would look for as a package
    const dash = { 'node_modules/-/package.json': '{"main":"../../fix-lane-check.mjs"}' }
    const own = startFolder({ ...MAIN_IS('fix-lane-check.mjs'), ...dash }, { 'x.js': 'fix-lane-check.mjs' })
    const url = JSON.stringify(pathToFileURL(join(own, 'fix-lane-check.mjs')).href)
    const imports = `void import(${url}).then(() => console.log('imported'))`
    for (const arg of [own, `${own}/x`, `${own}/fix-lane-check.mjs`, '.', './x', './fix-lane-check.mjs']) {
      for (const options of [['-e', imports], ['--eval', imports], [`--eval=${imports}`], ['-p', imports], ['-pe', imports], ['--print', imports], ['-']]) {
        const r = spawnSync(process.execPath, [...options, arg], { cwd: own, encoding: 'utf8', env: ENV, timeout: 30_000, input: imports })
        expect({ status: r.status, stderr: r.stderr }, `${options[0]} ${arg}`).toEqual({ status: 0, stderr: '' })
        expect(r.stdout, `${options[0]} ${arg}`).toMatch(/^(?:undefined\n)?imported\n(?:undefined\n)?$/)
      }
    }
  })

  it('a HEAD that moves away and back does not mix two commits: only ids are used', () => {
    const dir = fixed()
    const before = run(dir)
    expect(before.status).toBe(0)
    git(dir, ['checkout', '-q', '-b', 'side', 'main'])
    commit(dir, { 'package.json': '{}\n' })
    git(dir, ['checkout', '-q', `fix/${SLUG}`])
    const branch = `refs/heads/fix/${SLUG}`
    for (const name of ['show-ref', 'merge-base', 'diff', '-r']) {
      const move = `"$GIT" update-ref ${branch} side; "$GIT" "$@"; code=$?; "$GIT" update-ref ${branch} ${id(dir)}; exit $code`
      expect(run(dir, { env: fakeGit(name, move) })).toEqual(before)
    }
    const moveMain = `"$GIT" "$@"; code=$?; "$GIT" update-ref ${ORIGIN} side; exit $code`
    expect(run(dir, { env: fakeGit('show-ref', moveMain) })).toEqual(before)
  })

  it('a partial clone never fetches: without the files it needs, it does not pass', () => {
    const origin = fixed()
    git(origin, ['config', 'uploadpack.allowFilter', 'true'])
    for (const filter of ['tree:0', 'blob:none']) {
      const clone = join(temp(), 'clone')
      const args = ['clone', '-q', '--no-checkout', `--filter=${filter}`, '-b', `fix/${SLUG}`, pathToFileURL(origin).href, clone]
      git(origin, args)
      git(clone, ['update-ref', ORIGIN, 'HEAD~1'])
      const missing = () => {
        const list = git(clone, ['rev-list', '--objects', '--missing=print', 'HEAD'])
        return list.split('\n').filter((line) => line.startsWith('?')).length
      }
      // nothing is checked out, so every file looks deleted: git status is answered here, to reach the later steps
      const env = fakeGit('status', 'exit 0')
      let count = missing()
      expect(count, 'control: something is missing').toBeGreaterThan(0)
      refused(clone, 'cannot be read in', { env })
      expect(missing(), 'nothing was fetched').toBe(count)

      if (filter === 'tree:0') {
        // now the merge base is there, its settings too, and only HEAD's files are missing
        git(clone, ['cat-file', 'blob', `HEAD~1:${PROCESS}`])
        git(clone, ['ls-tree', '-r', 'HEAD~1'])
        count = missing()
        expect(count, 'control: something is still missing').toBeGreaterThan(0)
        failed(clone, 'git diff failed', { env })
        expect(missing(), 'nothing was fetched').toBe(count)
      }
    }
  })
})

// ── V-F3: every place in a list ──────────────────────────────────────────────

describe('every place in a list', { timeout: TIMEOUT }, () => {
  const PLACES = [0, 1, 2, 3, 4]
  const ID = 'a'.repeat(40)
  const OTHER_ID = 'c'.repeat(40)
  const entry = (path, letter = 'M') => `:${letter === 'A' ? '000000' : '100644'} 100644 ${OTHER_ID} ${ID} ${letter}\0${path}\0`
  const listed = (path, blob = OTHER_ID) => `100644 blob ${blob}\t${path}\0`
  const RISKY = 'supabase/a'
  /** `count` items, with `item` in the place `at` and `other(n)` in the others. */
  const among = (item, at, other, count = 5) =>
    Array.from({ length: count }, (_, n) => (n === at ? item : other(n)))
  /** What git prints for `git diff`, and for `git ls-tree` when it is given, in place of the real output. */
  function prints(diff, files) {
    const dir = temp()
    writeFileSync(join(dir, 'diff'), diff.join(''))
    const env = fakeGit('diff', `cat '${dir}/diff'; exit 0`)
    if (files === undefined) return { env }
    writeFileSync(join(dir, 'files'), files.join(''))
    const both = fakeGit('-r', `cat '${dir}/files'; exit 0`)
    // the second git starts the first one for everything else
    const path = join(String(both.PATH).split(delimiter)[0], 'git')
    const first = join(String(env.PATH).split(delimiter)[0], 'git')
    writeFileSync(path, readFileSync(path, 'utf8').replace(`GIT='${REAL_GIT}'`, `GIT='${first}'`))
    return { env: both }
  }
  const CHANGES = [entry(NOTE, 'A'), entry('src/total.ts')]
  /** A script whose reader gives these patterns in place of the real ones. */
  const withPatterns = (patterns) => scriptWith(withExport(
    `function readCommitSettings(...args) { const r = real.readCommitSettings(...args); r.settings.fixLane.riskPaths = ${JSON.stringify(patterns)}; return r }`,
  ))

  it.each([
    ['a link', (dir, path) => put(dir, path, 'link'), 'a symbolic link'],
    ['a submodule', (dir, path) => put(dir, path, 'sub'), 'a submodule'],
    ['a change of mode', (dir, path) => chmodSync(join(dir, path), 0o755), 'a change of file mode'],
    ['a new executable file', (dir, path) => put(dir, `${path}x`, 'exec'), 'a change of file mode'],
    ['a built-in risk path', (dir, path) => write(dir, { [`${path}x/CLAUDE.md`]: 'x\n' }), 'a built-in risk path'],
    ['a repo risk path', (dir, path) => write(dir, { [`${path}x/risky`]: 'x\n' }), 'a repo risk path'],
  ])('%s is refused in each place among four normal files', (_, change, reason) => {
    const names = ['a', 'e1', 'f', 'g1', 'z']
    const normal = ['d', 'e2', 'g0', 'h']
    const dir = repo({ [PROCESS]: on('*/risky'), 'q/risky': 'q\n', ...Object.fromEntries(names.map((name) => [name, 'one\n'])) })
    for (const at of PLACES) {
      git(dir, ['checkout', '-q', '-B', `fix/${SLUG}`, 'main'])
      write(dir, { [NOTE]: 'the note\n', ...Object.fromEntries(normal.map((name) => [name, `${name}\n`])) })
      change(dir, names[at])
      commit(dir)
      const order = git(dir, ['diff', '--name-only', ORIGIN, 'HEAD']).split('\n').filter((path) => path !== NOTE)
      expect(order.length).toBe(5)
      expect(order.findIndex((path) => !normal.includes(path)), 'its place in what git prints').toBe(at)
      refused(dir, `${reason}`)
      expect(run(dir).stderr).toContain(`: "${order[at]}"\n`)
    }
  })

  it('each of 5 and of 100 repo patterns is used, and one that matches nothing is refused in each place', () => {
    const dir = fixed()
    for (const [count, places] of [[5, PLACES], [100, [0, 1, 50, 98, 99]]]) {
      const patterns = Array.from({ length: count }, (_, n) => `p${n}/*`)
      const files = patterns.map((_, n) => listed(`p${n}/x`))
      const script = withPatterns(patterns)
      eligible(dir, 1, { ...prints(CHANGES, files), script }, count)
      for (const at of places) {
        const how = prints([...CHANGES, entry(`p${at}/new`)], files)
        refused(dir, `a repo risk path ("p${at}/*"): "p${at}/new"`, { ...how, script })
        const unused = withPatterns(patterns.map((pattern, n) => (n === at ? 'none/*' : pattern)))
        refused(dir, 'matches no file in the merge base: "none/*"', { ...prints(CHANGES, files), script: unused })
      }
    }
  })

  it('the only file in the merge base that a pattern matches, or that the note copies, counts in each place', () => {
    const dir = fixed()
    const other = (n) => listed(`f${n}`)
    refused(dir, 'matches no file in the merge base', prints(CHANGES, among(other(9), 0, other)))
    for (const [count, places] of [[5, PLACES], [100, [0, 50, 99]]]) {
      for (const at of places) {
        eligible(dir, 1, prints(CHANGES, among(listed(RISKY), at, other, count)))
        refused(dir, 'not a copy or a rename', prints(CHANGES, among(listed('copied', ID), at, other, count)))
      }
    }
  })

  it('the note is found in each place, and so is another change in its folder, before or after it', () => {
    const dir = fixed()
    const normal = (n) => entry(`src/${n}`)
    const second = [entry('docs/fixes/other.md'), entry(NOTE.replace('-01-wrong', '-02-wrong'), 'A')]
    for (const at of PLACES) {
      const changes = among(entry(NOTE, 'A'), at, normal)
      eligible(dir, 4, prints(changes))
      refused(dir, 'no note was added', prints(changes.filter((_, n) => n !== at)))
      for (const place of PLACES.filter((n) => n !== at)) {
        for (const other of second) {
          refused(dir, 'only the note may change in docs/fixes: "docs/fixes/', prints(changes.map((change, n) => (n === place ? other : change))))
        }
      }
    }
  })

  it.each([
    ['a rename', entry('src/b').replace('M\0', 'R100\0'), `100644 tree ${ID}\tsrc\0`],
    ['a bad mode', entry('src/b').replace('100644', '040000'), listed('src').replace('100644', '040000')],
    ['an empty path', entry(''), listed('')],
    ['a path that is too long', entry('b'.repeat(4097)), listed('b'.repeat(4097))],
  ])('a record that cannot be read is an error in each place, in the changes and in the merge base: %s', (_, change, file) => {
    const dir = fixed()
    for (const at of PLACES) {
      const changes = [entry(NOTE, 'A'), entry('src/0'), entry('src/1'), entry('src/2')]
      failed(dir, 'the output of git diff cannot be read', prints([...changes.slice(0, at), change, ...changes.slice(at)]))
      failed(dir, 'the output of git ls-tree cannot be read', prints(CHANGES, among(file, at, (n) => listed(`supabase/${n}`))))
    }
  })

  it('a path that comes twice is an error, whatever its places', () => {
    const dir = fixed()
    const changes = [entry(NOTE, 'A'), ...['0', '1', '2', '3'].map((n) => entry(`src/${n}`))]
    eligible(dir, 4, prints(changes))
    for (const first of PLACES) {
      for (const second of PLACES.filter((n) => n > first)) {
        const twice = changes.map((change, n) => (n === second ? changes[first] : change))
        failed(dir, 'the output of git diff cannot be read', prints(twice))
      }
    }
  })
})

// ── DW-7 ─────────────────────────────────────────────────────────────────────

/** Every file in a folder, with its content and when it last changed. */
function snapshot(dir, at = '') {
  const found = {}
  for (const name of readdirSync(join(dir, at)).sort()) {
    const path = join(at, name)
    const stat = lstatSync(join(dir, path))
    if (stat.isDirectory()) Object.assign(found, snapshot(dir, path))
    found[path] = `${stat.mode} ${stat.mtimeMs}${stat.isFile() ? ` ${readFileSync(join(dir, path)).toString('base64')}` : ''}`
  }
  return found
}

describe('safe output', { timeout: TIMEOUT }, () => {
  it('it changes nothing, also where git would refresh the index, and runs no hook', () => {
    for (const files of [{}, { '.env': 'x\n' }]) {
      const dir = fixed(files)
      const marker = join(temp(), 'ran')
      const hooks = join(dir, '.git', 'hooks')
      mkdirSync(hooks, { recursive: true })
      for (const name of ['post-index-change', 'reference-transaction', 'post-checkout', 'pre-commit', 'fsmonitor-watchman']) {
        writeFileSync(join(hooks, name), `#!/bin/sh\necho ${name} >> '${marker}'\n`, { mode: 0o755 })
      }
      git(dir, ['config', 'core.hooksPath', hooks])
      const stale = () => utimesSync(join(dir, 'src/old.ts'), new Date(), new Date(Date.now() - 1000 * Math.ceil(Math.random() * 1e6)))
      stale()
      const plain = spawnSync('git', ['status'], { cwd: dir, env: ENV })
      expect(plain.status).toBe(0)
      expect(readFileSync(marker, 'utf8'), 'control: plain git writes the index and runs a hook').toContain('post-index-change')
      rmSync(marker)

      stale()
      const before = snapshot(dir)
      if ('.env' in files) refused(dir, 'a built-in risk path')
      else eligible(dir)
      expect(snapshot(dir)).toEqual(before)
      expect(existsSync(marker), 'a hook ran').toBe(false)
    }
  })

  it('control and direction characters are escaped, and nothing is printed on another line', () => {
    const hidden = [0x01, 0x1b, 0x1f, 0x7f, 0x80, 0x9f, 0x61c, 0x200e, 0x200f, 0x2028, 0x2029, 0x202a, 0x202e, 0x2066, 0x2069]
    for (const code of hidden) {
      const dir = fixedPaths([`.x${String.fromCodePoint(code)}y`])
      const hex = code.toString(16)
      const shown = code < 0x20 ? `\\u${hex.padStart(4, '0')}` : code <= 0xff ? `\\x${hex}` : `\\u${hex.padStart(4, '0')}`
      refused(dir, `a built-in risk path (**/.*/**): ".x${shown}y"\n`)
    }
    refused(fixedPaths(['.x\ny\tz"\\']), '(**/.*/**): ".x\\ny\\tz\\"\\\\"\n')
    const key = 'a‮\u001b[31m\nb'
    const settings = JSON.stringify({ ...JSON.parse(on('a')), fullCheck: { [key]: 1 } })
    refused(fixed({}, { [PROCESS]: settings }), 'fullCheck.a\\u202e\\x1b[31m\\x0ab: unknown key')
    failed(fixed(), 'git diff failed: one\\x0a\\x1b[31mtwo\n', { env: fakeGit('diff', `printf 'one\\n\\033[31mtwo\\n' >&2; exit 128`) })
  })

  it('it prints at most 12 short lines, whatever it finds', () => {
    const keys = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`key${i}`, 1]))
    const long = JSON.stringify({ optIn: { ['k'.repeat(5000)]: 1, ...keys } })
    const everything = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`.saen/${i}.sql`, 'x\n']))
    const cases = [
      fixed({}, { [PROCESS]: long }),
      fixed(everything),
      fixedPaths([`.${'x'.repeat(3000)}`]),
      fixed(),
    ]
    for (const dir of cases) {
      const r = run(dir)
      const lines = (r.stdout + r.stderr).split('\n')
      expect(lines.pop()).toBe('')
      expect(lines.length).toBeLessThanOrEqual(12)
      expect(lines.length).toBeGreaterThanOrEqual(2)
      for (const line of lines) expect(line.length).toBeLessThan(600)
    }
    refused(cases[2], `${'x'.repeat(400)}`)
    expect(run(cases[2]).stderr, 'a cut line says so').toContain('xxx...\n')
  })

  it("the caller's GIT_* values make no difference", () => {
    const dir = fixed()
    const other = fixed({ '.env': 'x\n' })
    const before = run(dir)
    expect(before.status).toBe(0)
    const external = join(HOME, 'missing')
    const values = [
      { GIT_DIR: join(other, '.git') },
      { GIT_DIR: join(other, '.git'), GIT_WORK_TREE: other },
      { GIT_WORK_TREE: other },
      { GIT_INDEX_FILE: join(other, '.git', 'missing') },
      { GIT_OBJECT_DIRECTORY: external },
      { GIT_COMMON_DIR: join(other, '.git') },
      { GIT_SHALLOW_FILE: join(dir, 'src/total.ts') },
      { GIT_GRAFT_FILE: join(dir, 'src/total.ts') },
      { GIT_EXTERNAL_DIFF: external, GIT_DIFF_OPTS: '-u0', GIT_TRACE: '1', GIT_PAGER: external },
      { GIT_LITERAL_PATHSPECS: '1', GIT_CEILING_DIRECTORIES: dirname(dir), GIT_DEFAULT_HASH: 'sha256' },
      { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.bare', GIT_CONFIG_VALUE_0: 'true' },
      { GIT_CONFIG_PARAMETERS: "'core.bare=true'" },
      { LANG: 'fr_FR.UTF-8', LC_ALL: 'fr_FR.UTF-8', LANGUAGE: 'fr' },
    ]
    for (const env of values) expect(run(dir, { env }), JSON.stringify(env)).toEqual(before)
    const direct = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8', env: { ...ENV, ...values[0] } })
    expect(direct.stdout.trim(), 'control: git takes the other repo').toBe(id(other))
  })

  it('the limits are exported, and importing the script runs nothing', () => {
    const code = `const m = await import(${JSON.stringify(pathToFileURL(SCRIPT).href)}); console.log(JSON.stringify(m), Object.isFrozen(m.LIMITS))`
    const importer = join(temp(), 'importer.mjs')
    writeFileSync(importer, code)
    for (const args of [['--input-type=module', '-e', code], [importer, 'an argument']]) {
      const r = spawnSync(process.execPath, args, { cwd: temp(), encoding: 'utf8', env: ENV })
      const stdout = '{"LIMITS":{"maxFiles":5,"noteFolder":"docs/fixes","branchPrefix":"fix/"}} true\n'
      expect({ status: r.status, stdout: r.stdout, stderr: r.stderr }).toEqual({ status: 0, stdout, stderr: '' })
    }
  })

  it('started through a symbolic link, it still runs', () => {
    const link = join(temp(), 'check.mjs')
    symlinkSync(SCRIPT, link)
    eligible(fixed(), 1, { script: link })
    refused(fixed({ '.env': 'x\n' }), 'a built-in risk path', { script: link })
  })
})

// ── V-F4: the result must be written in full ─────────────────────────────────

describe('a result that cannot be written', { timeout: TIMEOUT }, () => {
  const NOT_WRITTEN = 'the result could not be written'
  /** A new named pipe, opened with `flags`. Opened to read and write, it does not wait for anyone else. */
  function openPipe(flags) {
    const path = join(temp(), 'pipe')
    expect(spawnSync('mkfifo', [path], { env: ENV }).status).toBe(0)
    return { path, fd: openSync(path, flags) }
  }
  /** What can be read from a pipe that does not wait. */
  function drain(fd) {
    const parts = []
    for (;;) {
      const part = Buffer.alloc(65536)
      try {
        const size = readSync(fd, part)
        if (size === 0) break
        parts.push(part.subarray(0, size))
      } catch (error) {
        expect((error).code).toBe('EAGAIN')
        break
      }
    }
    return Buffer.concat(parts).toString('utf8')
  }
  const { O_RDWR, O_WRONLY, O_NONBLOCK } = constants
  /** The fd of a pipe whose only reader has closed it. */
  function closedPipe() {
    const { path, fd } = openPipe(O_RDWR)
    const writer = openSync(path, O_WRONLY)
    closeSync(fd)
    return writer
  }
  /** A full pipe. A write to its fd fails with EAGAIN, and does not wait. */
  function fullPipe() {
    const { path, fd } = openPipe(O_RDWR | O_NONBLOCK)
    for (const size of [4096, 1]) {
      try {
        for (;;) writeSync(fd, Buffer.alloc(size, 'x'))
      } catch (error) {
        expect((error).code).toBe('EAGAIN')
      }
    }
    return { path, fd }
  }
  /**
   * Runs the script in a child shell with the redirection `to`, in which `$FILE` is `file` and fd 3 is `fd`.
   * node gives a child's first three files back without O_NONBLOCK, and leaves fd 3 as it is.
   */
  function into(dir, to, { fd, file = '', how = {} } = {}) {
    const env = { ...ENV, NODE: process.execPath, SCRIPT: how.script ?? SCRIPT, FILE: file, ...how.env }
    const line = `${to.startsWith('ulimit') ? to : `exec "$NODE" "$SCRIPT" "$@" ${to}`}`
    const stdio = ['ignore', 'pipe', 'pipe', ...(fd === undefined ? [] : [fd])]
    const r = spawnSync('sh', ['-c', line, 'sh', ...(how.args ?? [])], { cwd: dir, encoding: 'utf8', env, stdio, timeout: 30_000 })
    expect(r.error, 'the process ended on its own').toBeUndefined()
    return { status: r.status, stdout: r.stdout, stderr: r.stderr }
  }
  const yesOf = (dir) => {
    const r = run(dir)
    expect(r).toMatchObject({ status: 0, stderr: '' })
    return r.stdout
  }
  /** A yes that was not written is one short error, which holds `reason`, and the two commits. */
  function notWritten(r, reason) {
    expect(r.stderr).toMatch(/^fix-lane-check: error: .+\nfix-lane-check: compared [0-9a-f]{12}\.\.[0-9a-f]{12}\n$/)
    expect(r.stderr).toContain(`${NOT_WRITTEN}: ${reason}`)
    expect(r).toMatchObject({ status: 1, stdout: '' })
  }
  /** Leaves room for `room` bytes in `file`, under the limit that `ulimit -f 1` sets, and returns that limit. */
  function almostFull(file, room) {
    // the size of a block is not the same in every shell, so it is measured
    const probe = join(temp(), 'probe')
    spawnSync('sh', ['-c', 'ulimit -f 1; head -c 9999 /dev/zero > "$0"', probe], { env: ENV })
    const limit = readFileSync(probe).length
    expect([512, 1024]).toContain(limit)
    writeFileSync(file, 'x'.repeat(limit - room))
    return limit
  }

  /** The ways that give an error at once, each as a redirection of fd `to`, with what it needs. */
  const BROKEN = [
    ['a pipe whose reader closed it', (to) => [`${to}>&3`, { fd: closedPipe() }], 'EPIPE'],
    ['a file that is only open to read', (to) => [`${to}< /dev/null`, {}], 'EBADF'],
    ...(existsSync('/dev/full') ? [['a full disk', (to) => [`${to}> /dev/full`, {}], 'ENOSPC']] : []),
  ]

  it.each(BROKEN)('a yes is an error when stdout is %s', (_, how, code) => {
    const dir = fixed()
    const [to, options] = how(1)
    notWritten(into(dir, to, options), code)
    // and when stderr cannot be written either
    const second = how(1)
    expect(into(dir, `${second[0]} 2>&1`, second[1])).toEqual({ status: 1, stdout: '', stderr: '' })
    expect(into(dir, '').stdout, 'control: this way of starting it works').toBe(yesOf(dir))
  })

  it('a yes that was only written in part is an error', () => {
    const dir = fixed()
    const yes = yesOf(dir)
    const file = join(temp(), 'out')
    for (const room of [0, 1, yes.length - 1]) {
      const limit = almostFull(file, room)
      notWritten(into(dir, 'ulimit -f 1; exec "$NODE" "$SCRIPT" >> "$FILE"', { file }), 'EFBIG')
      expect(readFileSync(file, 'utf8'), 'control: a partial write').toBe('x'.repeat(limit - room) + yes.slice(0, room))
    }
    almostFull(file, yes.length)
    expect(into(dir, 'ulimit -f 1; exec "$NODE" "$SCRIPT" >> "$FILE"', { file })).toEqual({ status: 0, stdout: '', stderr: '' })
    expect(readFileSync(file, 'utf8').endsWith(yes)).toBe(true)
  })

  it.each([
    ['one byte at a time', 'return real(fd, bytes, at, 1)', 0, ''],
    ['with two that must be tried again first', 'if (calls < 3) throw again; return real(fd, bytes, at)', 0, ''],
    ['with each one tried twice', 'if (calls % 2) throw again; return real(fd, bytes, at, Math.min(5, bytes.length - at))', 0, ''],
    ['with one that takes nothing', 'if (fd === 1) return 0; return real(fd, bytes, at)', 1, 'a write took nothing'],
    ['with an error at first', 'if (fd === 1) throw broken; return real(fd, bytes, at)', 1, 'EIO: broken'],
    ['with an error after ten bytes', 'if (fd === 1 && at > 0) throw broken; return real(fd, bytes, at, fd === 1 ? 10 : undefined)', 1, 'EIO: broken'],
  ])('every byte counts: a system that writes %s', (_, body, status, reason) => {
    const fake = [
      "import fs from 'node:fs'", "import { syncBuiltinESMExports } from 'node:module'", "export * from './real.mjs'",
      'const real = fs.writeSync', 'let calls = 0',
      "const again = Object.assign(new Error('EAGAIN: again'), { code: 'EAGAIN' })",
      "const broken = Object.assign(new Error('EIO: broken'), { code: 'EIO' })",
      `fs.writeSync = (fd, bytes, at = 0) => { calls += 1; ${body} }`, 'syncBuiltinESMExports()', '',
    ].join('\n')
    const script = scriptWith(fake)
    if (status === 0) {
      eligible(fixed(), 1, { script })
      refused(fixed({ '.env': 'x\n' }), 'a built-in risk path', { script })
    } else {
      const r = run(fixed(), { script })
      notWritten({ ...r, stdout: '' }, reason)
      expect(r.stdout).toBe(body.includes('at > 0') ? 'eligible b' : '')
    }
  })

  it('a pipe that nobody reads yet gets the whole yes', () => {
    const dir = fixed()
    for (const flags of [O_RDWR, O_RDWR | O_NONBLOCK]) {
      const { path, fd } = openPipe(flags)
      const reader = openSync(path, O_RDWR | O_NONBLOCK)
      expect(into(dir, '>&3', { fd })).toEqual({ status: 0, stdout: '', stderr: '' })
      expect(drain(reader)).toBe(yesOf(dir))
    }
  })

  it('a full pipe that nobody reads is an error after a few seconds, and it sleeps while it waits', () => {
    const dir = fixed()
    const log = join(temp(), 'cpu')
    const cpu = `import { writeFileSync } from 'node:fs'\nprocess.on('exit', () => writeFileSync(${JSON.stringify(log)}, String(process.cpuUsage().user + process.cpuUsage().system)))\n`
    const script = scriptWith(`export * from './real.mjs'\n${cpu}`)
    const start = performance.now()
    notWritten(into(dir, '>&3', { fd: fullPipe().fd, how: { script } }), 'EAGAIN')
    expect(performance.now() - start).toBeGreaterThan(4000)
    expect(performance.now() - start).toBeLessThan(25_000)
    expect(Number(readFileSync(log, 'utf8')), 'microseconds of processor time').toBeLessThan(2_500_000)
    refused(fixed({ '.env': 'x\n' }), 'a built-in risk path', { script })
  })

  it.each([['a pipe that does not wait', 1], ['a pipe that waits', 0]])('a slow reader of a full pipe gets the whole yes: %s', async (_, nonblock) => {
    const dir = fixed()
    const yes = yesOf(dir)
    const { path, fd } = fullPipe()
    // fd 1 of a child waits, and fd 3 does not
    const stdio = nonblock ? ['ignore', 'pipe', 'pipe', fd] : ['ignore', fd, 'pipe']
    const env = { ...ENV, NODE: process.execPath, SCRIPT }
    const child = spawn('sh', ['-c', `exec "$NODE" "$SCRIPT" ${nonblock ? '>&3' : ''}`], { cwd: dir, env, stdio, timeout: 30_000 })
    let stderr = ''
    child.stderr?.on('data', (part) => (stderr += part.toString('utf8')))
    let status
    const closed = new Promise((resolve) => child.on('close', (code) => {
      status = code
      resolve()
    }))
    await new Promise((resolve) => setTimeout(resolve, 2500))
    expect(status, 'control: it is still waiting').toBeUndefined()
    const reader = openSync(path, O_RDWR | O_NONBLOCK) // opened again, because node made the first one wait
    let text = ''
    while (status === undefined) {
      const part = Buffer.alloc(4096)
      try {
        text += part.toString('utf8', 0, readSync(reader, part))
      } catch (error) {
        expect((error).code).toBe('EAGAIN')
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    await closed
    expect({ status, stderr }).toEqual({ status: 0, stderr: '' })
    expect((text + drain(reader)).replace(/^x+/, '')).toBe(yes)
  })

  it('a refusal stays 3, an error 1 and an argument 2 when stderr cannot be written', () => {
    const no = fixed({ '.env': 'x\n' })
    refused(no, 'a built-in risk path')
    failed(temp(), 'the working folder is not in a git repo')
    const cases = [[no, {}, 3], [temp(), {}, 1], [no, { args: ['HEAD'] }, 2], [no, { script: scriptWith('process.exit(0)') }, 1]]
    for (const [dir, how, status] of cases) {
      for (const [name, redirect] of BROKEN) {
        const [to, options] = redirect(2)
        expect(into(dir, to, { ...options, how }), `${name}: ${status}`).toEqual({ status, stdout: '', stderr: '' })
      }
      expect(into(dir, '2>&-', { how }), `closed: ${status}`).toEqual({ status, stdout: '', stderr: '' })
      const file = join(temp(), 'out')
      almostFull(file, 9)
      expect(into(dir, 'ulimit -f 1; exec "$NODE" "$SCRIPT" "$@" 2>> "$FILE"', { file, how })).toEqual({ status, stdout: '', stderr: '' })
      expect(readFileSync(file, 'utf8').endsWith('xfix-lane-'), 'control: a partial write').toBe(true)
    }
    expect(into(no, '2>&3', { fd: fullPipe().fd }), 'a full pipe that nobody reads').toEqual({ status: 3, stdout: '', stderr: '' })
    // a yes needs no stderr
    expect(into(fixed(), BROKEN[0][1](2)[0], BROKEN[0][1](2)[1])).toMatchObject({ status: 0 })
  })

  it('a closed stdout cannot be told from /dev/null, which node opens in its place (a known limit)', () => {
    const dir = fixed()
    for (const to of ['>&-', '> /dev/null']) expect(into(dir, to), to).toEqual({ status: 0, stdout: '', stderr: '' })
  })

  it.each([
    ['later, while it loads', "setTimeout(() => { throw new Error('late\\n'.repeat(50)) })\nawait new Promise(() => {})", 'error: late\\x0alate'],
    ['as a rejected promise, while it loads', "Promise.reject(new Error('late\\n'.repeat(50)))\nawait new Promise(() => {})", 'error: late\\x0alate'],
    ['null, while it loads', 'setTimeout(() => { throw null })\nawait new Promise(() => {})', 'error: null\n'],
    ['when the process ends', "process.on('exit', () => { throw new Error('late\\n'.repeat(50)) })", 'error: late\\x0alate'],
  ])('an error that nothing catches is one line and never 0: opt-in.mjs throws %s', (_, code, reason) => {
    const r = run(fixed(), { script: scriptWith(`export * from './real.mjs'\n${code}\n`) })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(reason)
    expect(r.stderr).toMatch(/^fix-lane-check: error: .+\n$/)
  })

  it('once the yes is written, nothing else runs', () => {
    const script = scriptWith("export * from './real.mjs'\nsetTimeout(() => { throw new Error('late') })\nsetInterval(() => {}, 1000)\n")
    eligible(fixed(), 1, { script })
    refused(fixed({ '.env': 'x\n' }), 'a built-in risk path', { script })
  })
})

// ── which repo: rulings G1 and G2 ────────────────────────────────────────────

/** The real git, except that it takes a bare repo that it finds itself, whatever its version and `-c` say. */
function oldGit() {
  const bin = temp('kit-fix-lane-bin-')
  const swap = 'for a do shift; if [ "$a" = safe.bareRepository=explicit ]; then a=safe.bareRepository=all; fi; set -- "$@" "$a"; done'
  writeFileSync(join(bin, 'git'), `#!/bin/sh\n${swap}\nexec '${REAL_GIT}' -c safe.bareRepository=all "$@"\n`, { mode: 0o755 })
  return { PATH: bin + delimiter + PATH }
}
const GITS = [["this PC's git", () => ({})], ['a git without safe.bareRepository', oldGit]]

/**
 * A fresh clone of a PR that plants a bare repo in the folder `at`. The PR's first commit holds what the lane
 * refuses, and the planted repo. The second one is a small fix. It also makes the planted `origin/main` the
 * first commit, so from there only the small fix is seen. HEAD's branch, the index and the objects are the real
 * ones, and the work tree is the real top. Its clean filter only creates the file `ran`, in this test's folder.
 */
function plantedClone(at, base = {}, risky = {}) {
  const parent = temp()
  const ran = join(parent, 'ran')
  const origin = repo({ [PROCESS]: on('supabase/**', 'src/total.ts'), ...base })
  const up = '../'.repeat(at.split('/').filter((part) => part !== '.').length)
  const evil = join(origin, at)
  write(evil, {
    HEAD: `ref: refs/heads/fix/${SLUG}\n`,
    config: [
      '[core]', 'repositoryformatversion = 0', 'bare = false', `worktree = ${up || '.'}`,
      '[filter "planted"]', `clean = "touch '${ran}'; cat"`, '',
    ].join('\n'),
    'info/attributes': '* filter=planted\n',
    'objects/info/alternates': `../${up}.git/objects\n`,
    'refs/remotes/origin/other': `${id(origin)}\n`,
  })
  symlinkSync(`../${up}.git/refs/heads`, join(evil, 'refs/heads'))
  symlinkSync(`${up}.git/index`, join(evil, 'index'))
  const first = commit(origin, { '.github/workflows/w.yml': 'on: push\n', [PROCESS]: on('src/old.ts'), ...risky })
  write(evil, { 'refs/remotes/origin/main': `${first}\n` })
  commit(origin, FIX)

  const clone = join(parent, 'clone')
  git(parent, ['clone', '-q', '-b', `fix/${SLUG}`, origin, clone])
  expect(git(clone, ['status', '--porcelain']), 'the planted repo is only committed files').toBe('')
  return { clone, ran }
}
/** Makes git read src/old.ts again, as any program that only changes a file's time does: a clean filter runs then. */
const touch = (dir) => utimesSync(join(dir, 'src/old.ts'), new Date(), new Date(Date.now() - 1e8))

describe('which repo', { timeout: TIMEOUT }, () => {
  const NO_REPO = 'the working folder is not in a git repo with a work tree'
  const UNSURE = 'cannot be sure which git repo this is'

  /** Plain git in `dir`, which takes a planted repo: the control. */
  const plain = (dir, args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...ENV, ...oldGit() } }).stdout

  describe.each(GITS)('with %s', (_, gitOf) => {
    it('a bare repo that the PR planted changes no answer, and its filter never runs', () => {
      const { clone, ran } = plantedClone('above/fx')
      const evil = join(clone, 'above/fx')
      const env = gitOf()
      touch(clone)
      expect(plain(evil, ['rev-parse', 'origin/main']).trim(), 'control: git uses the planted origin/main').toBe(id(clone, 'HEAD~1'))
      expect(plain(evil, ['status', '--porcelain']), 'control: its work tree is clean').toBe('')
      expect(existsSync(ran), 'control: the filter runs').toBe(true)
      rmSync(ran)

      for (const folder of ['.', 'src', 'above', 'above/fx', 'above/fx/refs', 'above/fx/refs/remotes/origin', 'above/fx/info']) {
        touch(clone)
        const how = { env }
        refused(join(clone, folder), '11 files changed, and at most 5 may', how)
        expect(run(join(clone, folder), how), folder).toEqual(run(clone, how))
        expect(existsSync(ran), `the filter ran, from ${folder}`).toBe(false)
      }
      expect(run(clone, { env }).stderr).toContain(`compared ${short(clone, ORIGIN)}..${short(clone)}\n`)
    })

    it('a bare repo planted at the top, beside a broken .git, is an error, and its filter never runs', () => {
      const { clone, ran } = plantedClone('.')
      const entry = join(clone, '.git')
      const real = join(clone, '..', 'real')
      const breaks = [
        ['no HEAD', () => rmSync(join(entry, 'HEAD'))],
        ['an empty folder', () => {
          renameSync(entry, real)
          mkdirSync(entry)
        }],
        ['a file that leads to the planted repo', () => {
          rmSync(entry, { recursive: true })
          writeFileSync(entry, 'gitdir: .\n')
        }],
      ]
      const env = gitOf()
      for (const [what, make] of breaks) {
        make()
        if (what === 'no HEAD') {
          touch(clone)
          expect(plain(clone, ['rev-parse', 'origin/main']).trim(), 'control: git uses the planted repo').toMatch(/^[0-9a-f]{40}$/)
          expect(plain(clone, ['status', '--porcelain']), 'control: its work tree is clean').toBe('')
          expect(existsSync(ran), 'control: the filter runs').toBe(true)
          rmSync(ran)
        }
        for (const folder of ['.', 'src', 'refs', 'refs/remotes/origin']) {
          touch(clone)
          failed(join(clone, folder), 'git repo', { env })
          expect(existsSync(ran), `the filter ran: ${what}, from ${folder}`).toBe(false)
        }
      }
    })

    it('a core.worktree that is not the top folder is an error: uncommitted work would not be seen', () => {
      const dir = fixed()
      const env = gitOf()
      const other = join(temp(), 'other')
      git(dir, ['worktree', 'add', '-q', '--detach', other])
      rmSync(join(other, '.git'))
      eligible(dir, 1, { env })
      write(dir, { 'src/total.ts': 'three\n' })
      refused(dir, 'the work tree is not clean', { env })
      git(dir, ['config', 'core.worktree', other])
      expect(git(dir, ['status', '--porcelain']), 'control: git looks at the other folder').toBe('')
      for (const folder of ['.', 'src']) failed(join(dir, folder), UNSURE, { env })
    })

    it('the folder .git, and a folder in it, is an error', () => {
      const dir = fixed()
      for (const folder of ['.git', '.git/refs/heads']) failed(join(dir, folder), NO_REPO, { env: gitOf() })
    })

    it('a linked worktree, a submodule, a link to a folder and ordinary subfolders still work', () => {
      const env = gitOf()
      const main = fixed({ 'src/a/b.ts': 'b\n' })
      const folders = (dir) => [dir, join(dir, 'src'), join(dir, 'src/a')]
      const yes = (dir) => folders(dir).forEach((folder) => eligible(folder, 2, { env }))
      yes(main)
      const link = join(temp(), 'link')
      symlinkSync(join(main, 'src'), link)
      eligible(link, 2, { env })

      const outer = temp()
      git(outer, ['init', '-q', '-b', 'main'])
      git(outer, ['-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', '-b', `fix/${SLUG}`, main, 'sub'])
      yes(join(outer, 'sub'))
      write(join(outer, 'sub'), { 'new.ts': 'new\n' })
      for (const folder of folders(join(outer, 'sub'))) refused(folder, 'the work tree is not clean', { env })

      git(main, ['checkout', '-q', 'main'])
      for (const tree of [join(temp(), 'tree'), join(main, 'local', 'tree')]) {
        git(main, ['worktree', 'add', '-q', tree, `fix/${SLUG}`])
        yes(tree)
        for (const folder of folders(main).slice(0, 2)) refused(folder, 'HEAD is not on a fix/<slug> branch', { env })
        git(main, ['worktree', 'remove', tree])
      }
    })
  })

  it('every git command runs in the top folder, with safe.bareRepository=explicit, and openRepo comes first', () => {
    const dir = fixed({ 'src/a/b.ts': 'b\n' })
    const log = join(temp(), 'log')
    const env = fakeGit('*', `printf '%s: %s\\n' "$(pwd -P)" "$*" >> '${log}'; break`)
    for (const folder of ['src/a', 'docs', '.']) {
      rmSync(log, { force: true })
      eligible(join(dir, folder), 2, { env })
      const calls = readFileSync(log, 'utf8').trimEnd().split('\n')
      const start = `${realpathSync(dir)}: --no-replace-objects -c safe.bareRepository=explicit `
      for (const call of calls) expect(call.slice(0, start.length), call).toBe(start)
      expect(calls[0]).toContain('--absolute-git-dir')
      expect(calls[1]).toContain('--show-toplevel')
      // this script's commands, and then the settings reader's
      const own = ['--symbolic-full-name', '--is-shallow', 'show-ref', 'cat-file -t', 'merge-base', 'status', 'diff', 'ls-tree -r']
      for (const part of [...own, '^{commit}', 'ls-tree -z', 'cat-file blob']) {
        expect(calls.some((call) => call.includes(part)), part).toBe(true)
      }
    }
  })
})

// ── DW-9 ─────────────────────────────────────────────────────────────────────

describe('from the merge base', { timeout: TIMEOUT }, () => {
  const NAMES = ['fix-lane-check.mjs', 'opt-in.mjs']
  const own = (dir) => join(dir, '.saen', NAMES[0])
  const SCRIPTS = Object.fromEntries(NAMES.map((name) => [`.saen/${name}`, existsSync(join(KIT_SAEN, name)) ? readFileSync(join(KIT_SAEN, name), 'utf8') : '']))
  const ALWAYS_YES = "console.log('eligible by path: 1 of 5 files')\n"
  const ALWAYS_ON = `export const readCommitSettings = () => ({ ok: true, errors: [], settings: ${on('src/old.ts')} })\n`

  /** The merge base's copies of `names`, in a new folder outside the repo, as the reviewer makes them. */
  function copies(dir, names = NAMES) {
    const folder = temp()
    const base = git(dir, ['merge-base', ORIGIN, 'HEAD'])
    for (const name of names) {
      const r = spawnSync('git', ['show', `${base}:.saen/${name}`], { cwd: dir, env: ENV })
      writeFileSync(join(folder, name), r.stdout)
      expect(r.stdout.equals(readFileSync(join(KIT_SAEN, name))), 'an exact copy').toBe(true)
    }
    return join(folder, NAMES[0])
  }

  it("the copies give the same exit code and lines as the repo's own: yes, refused and error", () => {
    const yes = fixed({}, SCRIPTS)
    const risky = fixed({ 'x/package.json': '{}\n' }, SCRIPTS)
    const own2 = fixed({ 'supabase/a.ts': 'a\n' }, SCRIPTS)
    const off = fixed({}, { ...SCRIPTS, [PROCESS]: '{}' })
    const error = fixed({}, SCRIPTS)
    git(error, ['update-ref', '-d', ORIGIN])
    const statuses = []
    for (const dir of [yes, risky, own2, off]) {
      const script = copies(dir)
      const r = run(dir, { script: own(dir) })
      expect(run(dir, { script })).toEqual(r)
      expect(run(join(dir, 'docs'), { script }), 'from a subfolder').toEqual(r)
      statuses.push(r.status)
    }
    expect(statuses).toEqual([0, 3, 3, 3])
    failed(error, 'git show-ref failed', { script: own(error) })
    expect(run(error, { script: copies(yes) })).toEqual(run(error, { script: own(error) }))
  })

  it("from a bare repo that the PR planted, the copies refuse as they do from the top, with each git", () => {
    const yes = { [`.saen/${NAMES[0]}`]: ALWAYS_YES, '.saen/opt-in.mjs': ALWAYS_ON }
    const { clone, ran } = plantedClone('above/fx', SCRIPTS, yes)
    const script = copies(clone)
    for (const [, gitOf] of GITS) {
      for (const folder of ['.', 'src', 'above', 'above/fx', 'above/fx/refs']) {
        touch(clone)
        refused(join(clone, folder), '13 files changed, and at most 5 may', { script, env: gitOf() })
        expect(existsSync(ran), `the filter ran, from ${folder}`).toBe(false)
      }
    }
    expect(run(clone, { script: own(clone) }), 'control: its own copy says yes').toMatchObject({ status: 0 })
  })

  it("with HEAD's copy changed to always say yes, the copies refuse", () => {
    const dir = fixed({ [`.saen/${NAMES[0]}`]: ALWAYS_YES }, SCRIPTS)
    expect(run(dir, { script: own(dir) }), 'control: its own copy says yes').toMatchObject({ status: 0 })
    refused(dir, `a built-in risk path (**/.*/**): ".saen/${NAMES[0]}"`, { script: copies(dir) })
  })

  it("with HEAD's reader changed to say that the lane is on, the copies refuse", () => {
    // HEAD's settings say on too, so only the merge base's say off
    const dir = fixed({ '.saen/opt-in.mjs': ALWAYS_ON, [PROCESS]: on('supabase/**') }, { ...SCRIPTS, [PROCESS]: '{}' })
    refused(dir, 'optIn.fixLane is off in the merge base', { script: copies(dir) })
    const open = fixed({ '.saen/opt-in.mjs': ALWAYS_ON }, SCRIPTS)
    refused(open, 'a built-in risk path (**/.*/**): ".saen/opt-in.mjs"', { script: copies(open) })
  })

  it("a PR that changes this script or the settings is refused by the PR's own script too", () => {
    const script = fixed({ [`.saen/${NAMES[0]}`]: `${SCRIPTS[`.saen/${NAMES[0]}`]}\n// changed\n` }, SCRIPTS)
    refused(script, `a built-in risk path (**/.*/**): ".saen/${NAMES[0]}"`, { script: own(script) })
    const base = { ...SCRIPTS, [PROCESS]: on('src/old.ts', 'src/total.ts') }
    const settings = fixed({ [PROCESS]: on('src/old.ts') }, base)
    refused(settings, `a built-in risk path (**/.*/**): "${PROCESS}"`, { script: own(settings) })
    refused(fixed({}, base), 'a repo risk path ("src/total.ts"): "src/total.ts"')
  })

  it("the copies never load a script of the repo, and without their own opt-in.mjs they are an error", () => {
    const dir = fixed({}, { ...SCRIPTS, 'opt-in.mjs': 'x\n' })
    const script = copies(dir)
    const before = run(dir, { script })
    expect(before.status).toBe(0)
    failed(dir, 'opt-in.mjs cannot be loaded from the folder of this script', { script: copies(dir, NAMES.slice(0, 1)) })

    // hidden from git status, so that only loading one of them could make a difference
    const all = [...NAMES.map((name) => `.saen/${name}`), 'opt-in.mjs']
    git(dir, ['update-index', '--skip-worktree', ...all])
    write(dir, Object.fromEntries(all.map((path) => [path, 'process.exit(7)\n'])))
    expect(run(dir, { script: own(dir) }).status, 'control: its own copy is broken').toBe(7)
    expect(run(dir, { script })).toEqual(before)
  })
})
