/**
 * process-kit-fail-before.test.mjs: story 110.3, the fail-before run by one command (`kit/core/.saen/fail-before.mjs`).
 *
 * Each lab is a real git repo in a temporary folder: `main` holds a source file, an old test and the epic folder; the
 * epic branch adds tests. The script runs as a person runs it, with node, in the repo, with its own HOME, state folder
 * and temp folder, and SAEN_BROKER=off (one test runs the real broker). The commands it runs are `node {file}` or a
 * small recorder outside the repo. A new test "fails on the base" by importing a source file only the branch has.
 *
 * KIT_FAIL_BEFORE_SCRIPT can name another copy of the script (to show these tests failing on a broken one).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { childEnv } from '../setup/no-real-home.mjs'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_FAIL_BEFORE_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'fail-before.mjs')
const EPIC = '12-demo'
const FAILS = "import '../src/feature.mjs'\n" // the feature is on the branch only
const PASSES = 'process.exit(0)\n'

const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const sha = (text) => createHash('sha256').update(text).digest('hex')

function git(dir, ...args) {
  const set = ['user.name=kit', 'user.email=kit@example.invalid', 'commit.gpgsign=false', 'core.hooksPath=/dev/null']
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  const r = spawnSync('git', [...set.flatMap((one) => ['-c', one]), ...args], {
    cwd: dir, encoding: 'utf8', env: { ...env, GIT_CONFIG_NOSYSTEM: '1' },
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
function put(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
}

/** What the recorder writes for each run: its words, its folder and the base worktree's git status. It prints its
 * words, so its output names the test file (fix pass A, SR-M3: only exit 1 with the file named is a proof). */
const RECORDER = `
import { appendFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
const [out, ...words] = process.argv.slice(2)
console.log(words.join(' '))
const status = spawnSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { encoding: 'utf8' })
appendFileSync(out, JSON.stringify({ words, cwd: process.cwd(), status: status.stdout.split('\\0').filter(Boolean) })
  + '\\n')
process.exit(Number(process.env.REC_EXIT ?? 1))
`

/** A repo with `main` (settings, a source file, an old test, the epic folder) and the epic branch with `added`. */
function lab({ settings, added = {}, branchSettings } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-fail-before-')))
  scratch.push(dir)
  const repo = join(dir, 'repo')
  for (const one of ['home', 'tmp']) mkdirSync(join(dir, one))
  mkdirSync(join(dir, 'state'), { mode: 0o700 })
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  put(repo, {
    ...(settings ? { '.saen/process.json': JSON.stringify(settings) } : {}),
    'src/a.mjs': 'export const a = 1\n',
    'tests/old.test.mjs': PASSES,
    [`docs/epics/${EPIC}/README.md`]: '# Epic 12\n',
  })
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'base')
  const base = git(repo, 'rev-parse', 'HEAD')
  git(repo, 'switch', '-q', '-c', `feature/epic-${EPIC}`)
  put(repo, { 'src/feature.mjs': 'export const f = 1\n', ...added })
  if (branchSettings) put(repo, { '.saen/process.json': JSON.stringify(branchSettings) })
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'epic')
  writeFileSync(join(dir, 'rec.mjs'), RECORDER)
  writeFileSync(join(dir, 'quiet.mjs'), "process.exit(process.argv[2].endsWith('b.test.mjs') ? 2 : 1)\n")
  return { dir, repo, base, tmp: join(dir, 'tmp'), state: join(dir, 'state'), got: join(dir, 'got.jsonl') }
}
const envOf = (l, more = {}) => ({
  PATH: process.env.PATH, HOME: join(l.dir, 'home'), SAEN_STATE_DIR: l.state, TMPDIR: l.tmp, LC_ALL: 'C',
  SAEN_BROKER: 'off', ...more,
})
/** Runs the script in the repo: { status, out, err }. */
function run(l, args, more) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: l.repo, encoding: 'utf8', env: envOf(l, more),
    timeout: 60_000 })
  return { status: r.status, out: r.stdout, err: r.stderr }
}
const cmd = (...words) => ['run', '--epic', EPIC, '--', ...words]
const nodeRun = cmd('node', '{file}')
const ZSH_LINE = "fail-before: no {file} in the test command; in zsh an unquoted {file} before > is read as a redirection: quote it as '{file}'"
/** The fail-before records of the lab's store. */
function records(l) {
  const folder = join(l.state, 'check-records')
  if (!existsSync(folder)) return []
  return readdirSync(folder).filter((n) => /\.jsonl(\.1)?$/.test(n)).flatMap((n) =>
    readFileSync(join(folder, n), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)))
    .filter((r) => r.kind === 'fail-before')
}
const got = (l) => (existsSync(l.got) ? readFileSync(l.got, 'utf8').split('\n').filter(Boolean).map(JSON.parse) : [])
const tmpLeft = (l) => readdirSync(l.tmp)
/** The caller's state that must not change. */
const callerState = (l) => ({
  head: git(l.repo, 'rev-parse', 'HEAD'), branch: git(l.repo, 'symbolic-ref', 'HEAD'),
  status: git(l.repo, 'status', '--porcelain=v1', '--untracked-files=all'),
  index: sha(readFileSync(join(l.repo, '.git', 'index'))),
  trees: git(l.repo, 'worktree', 'list', '--porcelain').split('\n').filter((x) => x.startsWith('worktree ')),
})

describe('DW-1: one record a new test file, on the merge base', () => {
  it('two failing files give two records, each holding only its file with its sha256 at HEAD', () => {
    const l = lab({ added: { 'tests/a.test.mjs': FAILS, 'tests/b.test.mjs': `${FAILS}// b\n` } })
    const r = run(l, nodeRun)
    expect(r.status).toBe(0)
    const lines = r.out.trim().split('\n')
    expect(lines.filter((x) => /: tests\/[ab]\.test\.mjs: failed on the base \(exit 1\)$/.test(x))).toHaveLength(2)
    expect(lines.at(-1)).toBe(`fail-before: 2 test files on the base ${l.base.slice(0, 12)}: ` +
      '2 failed on the base,' +
      ' 0 passed on the base, 0 not proven, 0 did not run, 0 skipped, 0 not brought in')
    const got = records(l).map((x) => ({ commit: x.commit, epic: x.epic, files: x.files, exit: x.exit,
      signal: x.signal }))
    expect(got).toEqual([
      { commit: l.base, epic: EPIC, files: [{ path: 'tests/a.test.mjs', sha256: sha(FAILS) }], exit: 1, signal: null },
      { commit: l.base, epic: EPIC, files: [{ path: 'tests/b.test.mjs', sha256: sha(`${FAILS}// b\n`) }], exit: 1,
        signal: null },
    ])
  }, 60_000)
  it('takes the real broker too: the record holds its lease', () => {
    const l = lab({ settings: {}, added: { 'tests/a.test.mjs': FAILS } })
    const env = envOf(l)
    delete env.SAEN_BROKER
    const r = spawnSync(process.execPath, [SCRIPT, ...nodeRun], { cwd: l.repo, encoding: 'utf8', env,
      timeout: 120_000 })
    expect(r.status).toBe(0)
    const [one] = records(l)
    expect(one.files).toEqual([{ path: 'tests/a.test.mjs', sha256: sha(FAILS) }])
    expect(one.lease).toMatch(/^[0-9a-f-]{36}$/)
  }, 150_000)
})

describe('DW-2: a pass, and a run that did not run', () => {
  it('prints a file that passes on the base, exits 1, and still runs the other files', () => {
    const l = lab({ added: { 'tests/a.test.mjs': PASSES, 'tests/b.test.mjs': FAILS } })
    const r = run(l, nodeRun)
    expect(r.status).toBe(1)
    expect(r.out).toContain('fail-before: tests/a.test.mjs: passed on the base\n')
    expect(r.out).toContain('fail-before: tests/b.test.mjs: failed on the base (exit 1)\n')
    expect(records(l).map((x) => [x.files[0].path, x.exit])).toEqual([['tests/a.test.mjs', 0], ['tests/b.test.mjs', 1]])
  }, 60_000)
  it('a command that cannot start, or a run ended by a signal, did not run, never a failing test', () => {
    const killer = "process.kill(process.pid, 'SIGTERM')\n"
    const l = lab({ added: { 'tests/a.test.mjs': FAILS, 'tests/k.test.mjs': killer } })
    const missing = run(l, cmd(join(l.dir, 'no-such-program'), '{file}'))
    expect(missing.status).toBe(1)
    expect(missing.out).toMatch(/tests\/a\.test\.mjs: did not run \(exit 127\)/)
    expect(missing.out).not.toMatch(/test\.mjs: failed on the base/)
    const killed = run(l, ['run', '--all', '--epic', EPIC, '--', 'node', '{file}'])
    expect(killed.status).toBe(1)
    expect(killed.out).toContain('fail-before: tests/a.test.mjs: failed on the base (exit 1)\n')
    expect(killed.out).toMatch(/tests\/k\.test\.mjs: did not run \(exit 143, SIGTERM\)/)
  }, 60_000)
})

describe('DW-3: only the added and changed test files, from HEAD', () => {
  it('brings in the added and changed test files and nothing else; the default branch\'s checks.testFiles count', () => {
    const l = lab({
      settings: { checks: { testFiles: ['checks/*.check.mjs'] } },
      branchSettings: { checks: { testFiles: ['checks/*.check.mjs', 'more/*.mjs'] } },
      added: {
        'tests/a.test.mjs': FAILS, 'checks/x.check.mjs': FAILS, 'tests/helper.mjs': 'export const h = 1\n',
        'more/y.mjs': FAILS, 'tests/old.test.mjs': `${PASSES}// changed\n`,
      },
    })
    // in the work tree only, and ignored there: 110.12 refuses a caller's tree that is not clean
    writeFileSync(join(l.repo, 'tests', 'u.test.mjs'), FAILS)
    appendFileSync(join(l.repo, '.git', 'info', 'exclude'), 'tests/u.test.mjs\n')
    const r = run(l, cmd('node', join(l.dir, 'rec.mjs'), l.got, '{file}'))
    expect(r.status).toBe(0)
    const runs = got(l)
    // fix pass A (FR-H1): the changed test tests/old.test.mjs is brought in too, written over the base's copy
    expect(runs.map((x) => x.words[0].slice(x.cwd.length + 1))).toEqual(['checks/x.check.mjs', 'tests/a.test.mjs',
      'tests/old.test.mjs'])
    // 110.12 DW-3: each run's base worktree holds its own test file alone, untracked (or changed)
    expect(runs.map((one) => one.status)).toEqual([['?? checks/x.check.mjs'], ['?? tests/a.test.mjs'],
      [' M tests/old.test.mjs']])
    expect(records(l).map((x) => x.files)).toEqual([
      [{ path: 'checks/x.check.mjs', sha256: sha(FAILS) }], [{ path: 'tests/a.test.mjs', sha256: sha(FAILS) }],
      [{ path: 'tests/old.test.mjs', sha256: sha(`${PASSES}// changed\n`) }],
    ])
  }, 60_000)
  it('names a symbolic link and does not bring it in', () => {
    const l = lab({ added: { 'tests/a.test.mjs': FAILS } })
    symlinkSync('old.test.mjs', join(l.repo, 'tests', 'link.test.mjs'))
    git(l.repo, 'add', '-A')
    git(l.repo, 'commit', '-q', '-m', 'link')
    const r = run(l, nodeRun)
    expect(r.out).toContain('fail-before: tests/link.test.mjs: not brought in: it is a symbolic link\n')
    expect(r.status).toBe(1)
    expect(records(l).map((x) => x.files[0].path)).toEqual(['tests/a.test.mjs'])
  }, 60_000)
  it('no test file added or changed: one line, exit 0, no record and nothing made', () => {
    const l = lab({ added: { 'tests/helper.mjs': 'x\n' } })
    const r = run(l, nodeRun)
    expect([r.status, r.out]).toEqual([0, `fail-before: no test file added or changed since the base ` +
      `${l.base.slice(0, 12)}; nothing to run\nfail-before: ran no file: no test file added or changed\n`]) // 119.19 DW-7
    expect(records(l)).toEqual([])
    expect(tmpLeft(l)).toEqual([])
  }, 60_000)
})

describe('DW-4: uncommitted changes to a new test file', () => {
  it('refuses before anything is made, for a change in the work tree or in the index (110.12: a tree not clean)', () => {
    const l = lab({ added: { 'tests/a.test.mjs': FAILS } })
    const before = callerState(l)
    writeFileSync(join(l.repo, 'tests', 'a.test.mjs'), `${FAILS}// more\n`)
    for (const stage of [false, true]) {
      if (stage) git(l.repo, 'add', 'tests/a.test.mjs')
      const r = run(l, nodeRun)
      expect(r.status).toBe(1)
      expect(r.err).toBe('fail-before: refused: the work tree is not clean (1 path); finish it, then run again\n')
      expect(records(l)).toEqual([])
      expect(tmpLeft(l)).toEqual([])
    }
    expect(callerState(l).trees).toEqual(before.trees)
  }, 60_000)
})

describe('DW-5: commands.worktreeSetup', () => {
  const setup = (code) => `node -e "require('fs').appendFileSync(process.env.SETUP_LOG, process.cwd() + '\\n')"` +
    ` && exit ${code}`
  it('runs once in the base worktree before the first file', () => {
    const l = lab({ settings: { commands: { worktreeSetup: setup(0) } },
      added: { 'tests/a.test.mjs': FAILS, 'tests/b.test.mjs': FAILS } })
    const log = join(l.dir, 'setup.log')
    const r = run(l, nodeRun, { SETUP_LOG: log })
    expect(r.status).toBe(0)
    const tree = /^fail-before: base \w+ in (.+)$/m.exec(r.out)[1]
    expect(readFileSync(log, 'utf8')).toBe(`${tree}\n`)
    expect(records(l)).toHaveLength(2)
  }, 60_000)
  it('a setup that fails: nothing recorded, exit 1, the worktree removed', () => {
    const l = lab({ settings: { commands: { worktreeSetup: setup(7) } }, added: { 'tests/a.test.mjs': FAILS } })
    const r = run(l, nodeRun, { SETUP_LOG: join(l.dir, 'setup.log') })
    expect(r.status).toBe(1)
    expect(r.err).toContain('fail-before: commands.worktreeSetup failed (exit 7); nothing was recorded\n')
    expect(records(l)).toEqual([])
    expect(tmpLeft(l)).toEqual([])
  }, 60_000)
})

describe('DW-6: a file that already failed with the same content', () => {
  it('is skipped and said; --all runs it again; a changed file runs again', () => {
    const l = lab({ added: { 'tests/a.test.mjs': FAILS } })
    expect(run(l, nodeRun).status).toBe(0)
    const again = run(l, nodeRun)
    expect(again.status).toBe(0)
    expect(again.out).toMatch(/tests\/a\.test\.mjs: skipped: it failed on the base at \S+ with this content/)
    expect(again.out).toContain(' 0 failed on the base, 0 passed on the base, 0 not proven, 0 did not run, 1 skipped,')
    expect(records(l)).toHaveLength(1)
    expect(tmpLeft(l)).toEqual([])
    expect(run(l, ['run', '--epic', EPIC, '--all', '--', 'node', '{file}']).status).toBe(0)
    expect(records(l)).toHaveLength(2)
    put(l.repo, { 'tests/a.test.mjs': `${FAILS}// changed\n` })
    git(l.repo, 'commit', '-q', '-am', 'change')
    expect(run(l, nodeRun).out).toContain('fail-before: tests/a.test.mjs: failed on the base (exit 1)\n')
    expect(records(l)).toHaveLength(3)
  }, 60_000)
})

describe('DW-7: the base worktree is private and removed', () => {
  it('is made in a new private folder and removed after a pass and after a failure; the caller is unchanged', () => {
    const l = lab({ added: { 'tests/a.test.mjs': FAILS, 'tests/p.test.mjs': PASSES } })
    mkdirSync(join(l.tmp, 'keep-me'))
    writeFileSync(join(l.tmp, 'keep-me', 'f'), 'x')
    const before = callerState(l)
    const r = run(l, cmd('node', join(l.dir, 'rec.mjs'), l.got, '{file}'), { REC_EXIT: '0' })
    expect(r.status).toBe(1)
    const [one] = got(l)
    const folder = dirname(one.cwd)
    expect(dirname(folder)).toBe(l.tmp)
    expect(tmpLeft(l)).toEqual(['keep-me'])
    expect(readFileSync(join(l.tmp, 'keep-me', 'f'), 'utf8')).toBe('x')
    expect(callerState(l)).toEqual(before)
  }, 60_000)
  it('the folder is private while the run goes', () => {
    const l = lab({ added: { 'tests/a.test.mjs': "import { statSync } from 'node:fs'\nimport { dirname } from " +
      "'node:path'\nconsole.log(process.argv[1])\n" +
      'process.exit((statSync(dirname(process.cwd())).mode & 0o777) === 0o700 ? 1 : 0)\n' } })
    expect(run(l, nodeRun).status).toBe(0) // the test fails only when the folder is 0700
  }, 60_000)
  it('is removed after Ctrl-C, and no later file runs', async () => {
    const sleeper = "import { appendFileSync } from 'node:fs'\nappendFileSync(process.env.MARK, 'x')\n" +
      'setTimeout(() => {}, 60_000)\n'
    const l = lab({ added: { 'tests/a.test.mjs': sleeper, 'tests/b.test.mjs': sleeper } })
    const mark = join(l.dir, 'mark')
    const before = callerState(l)
    const child = spawn(process.execPath, [SCRIPT, ...nodeRun], { cwd: l.repo, env: envOf(l, { MARK: mark }) })
    let out = ''
    child.stdout.on('data', (c) => (out += c))
    const closed = new Promise((done) => child.on('close', (code) => done(code)))
    for (let n = 0; n < 300 && !existsSync(mark); n++) await new Promise((wait) => setTimeout(wait, 100))
    child.kill('SIGINT')
    expect(await closed).toBe(1)
    expect(out).toContain('fail-before: stopped by SIGINT; the base worktree is removed\n')
    expect(out).toContain('fail-before: tests/a.test.mjs: not proven (stopped by SIGINT)\n') // 119.11 DW-3
    expect(readFileSync(mark, 'utf8')).toBe('x')
    expect(tmpLeft(l)).toEqual([])
    expect(callerState(l)).toEqual(before)
  }, 60_000)
  it('names the folder in one line when it cannot be removed', () => {
    const locker = "import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'\nmkdirSync('locked/in', " +
      "{ recursive: true })\nwriteFileSync('locked/in/f', 'x')\nchmodSync('locked', 0o500)\nprocess.exit(1)\n"
    const l = lab({ added: { 'tests/a.test.mjs': locker } })
    const r = run(l, nodeRun)
    const [folder] = tmpLeft(l)
    try {
      expect(r.err.split('\n').filter((x) => x.includes('could not be removed'))).toEqual([
        `fail-before: the base worktree's folder ${join(l.tmp, folder)} could not be removed; remove it by hand`])
    } finally {
      chmodSync(join(l.tmp, folder, 'base', 'locked'), 0o700)
    }
  }, 60_000)
})

describe('DW-8: {file} and the words of the command', () => {
  it('{file} must stand once as its own word: else usage, exit 2', () => {
    const l = lab({ added: { 'tests/a.test.mjs': FAILS } })
    for (const words of [['node', '{file}', '{file}'], ['node', '--x={file}'], ['{file}']]) {
      const r = run(l, cmd(...words))
      expect([r.status, r.err.split('\n')[0]]).toEqual([2,
        'fail-before: {file} must stand in the command exactly once, as a word of its own'])
    }
    const none = run(l, cmd('node', 'x')) // 119.19 R34: no word holds {file}
    expect([none.status, none.err.split('\n')[0]]).toEqual([2, ZSH_LINE])
    expect(run(l, ['run', '--epic', EPIC]).status).toBe(2)
    expect(run(l, ['run', '--', 'node', '{file}']).status).toBe(2)
    expect(records(l)).toEqual([])
  }, 60_000)
  it('starts the words with no shell; a name with a space and a leading dash is one path', () => {
    const l = lab({ added: { 'tests/-a b.test.mjs': FAILS } })
    const r = run(l, cmd('node', join(l.dir, 'rec.mjs'), l.got, '{file}', '$(touch pwned)', ';', 'echo'))
    expect(r.status).toBe(0)
    const [one] = got(l)
    expect(one.words).toEqual([join(one.cwd, 'tests', '-a b.test.mjs'), '$(touch pwned)', ';', 'echo'])
    expect(existsSync(join(l.repo, 'pwned')) || existsSync(join(l.dir, 'pwned'))).toBe(false)
    expect(records(l).map((x) => x.files)).toEqual([[{ path: 'tests/-a b.test.mjs', sha256: sha(FAILS) }]])
  }, 60_000)
})

describe('110.12 DW-3: in the base worktree, the brought-in test file alone may be untracked', () => {
  it('a setup that leaves another untracked file there: each file is refused by the broker, did not run', () => {
    const leave = `node -e "require('fs').writeFileSync('setup-left.txt', 'x')"`
    const l = lab({ settings: { commands: { worktreeSetup: leave } }, added: { 'tests/a.test.mjs': FAILS } })
    const r = run(l, cmd('node', join(l.dir, 'rec.mjs'), l.got, '{file}'))
    expect(r.err).toContain('broker: refused: the work tree is not clean (1 path); finish it, then run again\n')
    expect(r.out).toContain('fail-before: tests/a.test.mjs: did not run (no record was written; the broker ended with exit 1)\n')
    expect(r.status).toBe(1)
    expect(got(l)).toEqual([])
    expect(records(l)).toEqual([])
  }, 60_000)
})

describe('break-it: refusals before anything is made', () => {
  it('an epic folder that does not exist, or a branch with no merge base: exit 1 with the reason', () => {
    const l = lab({ added: { 'tests/a.test.mjs': FAILS } })
    const r = run(l, ['run', '--epic', '99-none', '--', 'node', '{file}'])
    expect([r.status, r.err]).toEqual([1, 'fail-before: the epic folder docs/epics/99-none does not exist\n'])
    git(l.repo, 'switch', '-q', '--orphan', 'alone')
    put(l.repo, { [`docs/epics/${EPIC}/README.md`]: 'x\n', 'tests/z.test.mjs': FAILS })
    git(l.repo, 'add', '-A')
    git(l.repo, 'commit', '-q', '-m', 'alone')
    const alone = run(l, nodeRun)
    expect(alone.status).toBe(1)
    expect(alone.err).toMatch(/^fail-before: HEAD has no merge base with [0-9a-f]{12}\n$/)
    expect(records(l)).toEqual([])
    expect(tmpLeft(l)).toEqual([])
  }, 60_000)
  it('--help prints the usage and runs nothing', () => {
    const l = lab()
    const r = run(l, ['--help'])
    expect([r.status, r.out]).toEqual([0,
      'usage: node .saen/fail-before.mjs run --epic <folder> [--base <branch>] [--all] [--backfill <file> ' +
      '--mutation <patch>]... -- <command with {file}> [args]\n']) // 118.4: --backfill
  }, 60_000)
})

describe('fix pass A (FR-H1): a test file the epic changed is run, the epic\'s version on the base code', () => {
  it('the base copy is written over for the run and put back after it; the record holds the HEAD sha256', () => {
    const l = lab({ added: { 'tests/old.test.mjs': FAILS } })
    const before = callerState(l)
    const r = run(l, nodeRun)
    expect(r.out).toContain('fail-before: tests/old.test.mjs: failed on the base (exit 1)\n')
    expect(r.status).toBe(0)
    expect(records(l).map((x) => [x.files, x.exit, x.what])).toEqual([
      [[{ path: 'tests/old.test.mjs', sha256: sha(FAILS) }], 1, 'fail-before probed']])
    expect(callerState(l)).toEqual(before)
    expect(tmpLeft(l)).toEqual([])
  }, 60_000)
})

describe('fix pass A (SR-M3): only exit 1 with the file named in the output is a failure on the base', () => {
  it('a command that exits 1 and says nothing, or exits 2: not proven, exit 1, and the record is no proof', () => {
    const l = lab({ added: { 'tests/a.test.mjs': FAILS, 'tests/b.test.mjs': FAILS } })
    const r = run(l, cmd('node', join(l.dir, 'quiet.mjs'), '{file}'))
    expect(r.status).toBe(1)
    expect(r.out).toContain('fail-before: tests/a.test.mjs: not proven (exit 3): only exit 1 with the file named in ' +
      'the output counts\n')
    expect(r.err).toContain('fail-before: probe: tests/a.test.mjs: not proven: the command ended with exit 1; its ' +
      'output does not name the file\n')
    expect(r.err).toContain('fail-before: probe: tests/b.test.mjs: not proven: the command ended with exit 2; only ' +
      'exit 1 counts\n')
    expect(r.out).toContain(' 0 failed on the base, 0 passed on the base, 2 not proven,')
    expect(records(l).map((x) => [x.exit, x.what])).toEqual([[3, 'fail-before probed'], [3, 'fail-before probed']])
  }, 60_000)
  it('the probe\'s label is fail-before.mjs\'s own: the broker refuses it on any other command', () => {
    const l = lab({ added: { 'tests/a.test.mjs': FAILS } })
    const broker = join(dirname(SCRIPT), 'broker.mjs')
    const r = spawnSync(process.execPath, [broker, 'run', '--record', 'fail-before', '--epic', EPIC, '--what',
      'fail-before probed', '--', 'node', '-e', 'process.exit(1)', 'tests/a.test.mjs'], { cwd: l.repo,
      encoding: 'utf8', env: envOf(l), timeout: 60_000 })
    expect([r.status, r.stderr]).toEqual([2, 'broker: refused: --what fail-before probed is fail-before.mjs\'s own ' +
      'label\n'])
    expect(records(l)).toEqual([])
  }, 60_000)
})

describe('fix pass A (FR-L1): what one file\'s run leaves in the base worktree never stops the next', () => {
  it('a test that leaves an untracked file and changes a tracked one: the next file still runs', () => {
    const messy = "import { writeFileSync } from 'node:fs'\nwriteFileSync('left.txt', 'x')\n" +
      "writeFileSync('src/a.mjs', 'changed\\n')\nawait import('../src/feature.mjs')\n" // fails after the writes
    const l = lab({ added: { 'tests/a.test.mjs': messy, 'tests/b.test.mjs': FAILS } })
    const r = run(l, nodeRun)
    expect(r.out).toContain('fail-before: tests/a.test.mjs: failed on the base (exit 1)\n')
    expect(r.out).toContain('fail-before: tests/b.test.mjs: failed on the base (exit 1)\n')
    expect(r.status).toBe(0)
    expect(records(l)).toHaveLength(2)
  }, 60_000)
})

describe('111.10 DW-1: --base, the PR\'s base', () => {
  const OTHER = 'feature/epic-11-first'
  /** The epic branch stands on another epic's commit, which origin has as its integration branch. */
  const stacked = () => {
    const l = lab({ added: { 'tests/first.test.mjs': FAILS } })
    const other = git(l.repo, 'rev-parse', 'HEAD')
    git(l.repo, 'update-ref', `refs/remotes/origin/${OTHER}`, other)
    put(l.repo, { 'src/second.mjs': 'export const s = 1\n', 'tests/second.test.mjs': "import '../src/second.mjs'\n" })
    git(l.repo, 'add', '-A')
    git(l.repo, 'commit', '-q', '-m', 'second')
    return { ...l, other }
  }
  const based = (base) => ['run', '--epic', EPIC, '--base', base, '--', 'node', '{file}']
  it('a stacked PR proves only its own tests, on the base branch\'s commit', () => {
    const l = stacked()
    const r = run(l, based(OTHER))
    expect(r.status).toBe(0)
    expect(r.err).not.toMatch(/^fail-before:/m) // the rest is the commands' own output
    expect(records(l).map((x) => [x.commit, x.files.map((f) => f.path), x.exit])).toEqual([
      [l.other, ['tests/second.test.mjs'], 1]])
  }, 60_000)
  it('a base that does not count: said first, and the files since the default branch run', () => {
    const l = stacked()
    git(l.repo, 'update-ref', '-d', `refs/remotes/origin/${OTHER}`)
    git(l.repo, 'tag', OTHER, 'HEAD')
    git(l.repo, 'branch', OTHER, 'HEAD')
    const r = run(l, based(OTHER))
    expect(r.status).toBe(0)
    expect(r.out.split('\n')[0]).toBe(`fail-before: the base ${OTHER} is not taken, the default branch is: ` +
      `origin/${OTHER} is not in this repo: fetch it`)
    expect(records(l).map((x) => [x.commit, x.files[0].path])).toEqual([
      [l.base, 'tests/first.test.mjs'], [l.base, 'tests/second.test.mjs']])
  }, 60_000)
  it('--base with no name, with an option for one, or twice: usage, exit 2', () => {
    const l = lab({ added: { 'tests/a.test.mjs': FAILS } })
    for (const words of [['--base'], ['--base', ''], ['--base', '--all'], ['--base', 'a', '--base', 'b']]) {
      const r = run(l, ['run', '--epic', EPIC, ...words, '--', 'node', '{file}'])
      expect([r.status, r.err.split('\n')[0]]).toEqual([2, 'fail-before: the options are --epic <folder name>, ' +
        '--base <branch> and --all, each once, and --backfill <file> --mutation <patch> for each backfilled file, ' +
        'then --']) // 118.4: --backfill
    }
    expect(records(l)).toEqual([])
  }, 60_000)
})

describe('111.10 DW-2, DW-3, DW-4: a test that was only made stricter', () => {
  const LIST = `docs/epics/${EPIC}/stricter-tests.json`
  const STRICTER = `${PASSES}// one more case\n`
  const entry = (more) => ({ path: 'tests/old.test.mjs', story: '12.1', reason: 'one more case', ...more })
  const list = (...tests) => ({ [LIST]: JSON.stringify({ v: 1, tests }) })
  const HOW = `fail-before: one that was only made stricter goes in ${LIST} with its story and a reason; then ` +
    'commit and run again; the owner answers for each in the PR report'
  const after = (r) => {
    const lines = r.out.trim().split('\n')
    return lines.slice(lines.indexOf('fail-before: passed on the base:'))
  }

  it('not listed: refused, and the last lines say which may be listed and which may not', () => {
    const l = lab({ added: { 'tests/old.test.mjs': STRICTER, 'tests/new.test.mjs': PASSES,
      'tests/z.test.mjs': FAILS } })
    const r = run(l, nodeRun)
    expect(r.status).toBe(1)
    expect(after(r)).toEqual([
      'fail-before: passed on the base:',
      'fail-before:   tests/new.test.mjs: may not be listed: a new test file must fail on the base',
      'fail-before:   tests/old.test.mjs: may be listed: a changed test file',
      HOW,
    ])
  }, 60_000)
  it('listed: a changed file that passes on the base counts, exit 0', () => {
    const l = lab({ added: { 'tests/old.test.mjs': STRICTER, 'tests/z.test.mjs': FAILS, ...list(entry()) } })
    const r = run(l, nodeRun)
    expect(r.status).toBe(0)
    expect(r.err).not.toMatch(/^fail-before:/m) // the rest is the commands' own output
    expect(after(r)).toEqual(['fail-before: passed on the base:',
      'fail-before:   tests/old.test.mjs: counts: listed for story 12.1'])
    expect(records(l).map((x) => [x.files[0].path, x.exit])).toEqual([
      ['tests/old.test.mjs', 0], ['tests/z.test.mjs', 1]])
  }, 60_000)
  // 118.4 (DW moved, DW stricter pairs): a file moved to a new name needs no proof; a copy of it is still new
  it('listed, but new: never counts; moved to a new name: no proof needed', () => {
    const l = lab({ added: { 'tests/new.test.mjs': PASSES, ...list(entry({ path: 'tests/new.test.mjs' }),
      entry({ path: 'tests/moved.test.mjs' })) } })
    git(l.repo, 'mv', 'tests/old.test.mjs', 'tests/moved.test.mjs')
    git(l.repo, 'commit', '-q', '-m', 'move')
    const r = run(l, nodeRun)
    expect(r.status).toBe(1)
    expect(r.out).toContain('fail-before: tests/moved.test.mjs: moved: no proof needed\n')
    expect(after(r).slice(1)).toEqual(['new'].map((name) =>
      `fail-before:   tests/${name}.test.mjs: may not be listed: a new test file must fail on the base`))
  }, 60_000)
  it('listed, but not proven on the base: the entry does not help', () => {
    const l = lab({ added: { 'tests/old.test.mjs': 'process.exit(2)\n', ...list(entry()) } })
    const r = run(l, nodeRun)
    expect(r.status).toBe(1)
    expect(r.out).toContain('tests/old.test.mjs: not proven (exit 3)')
  }, 60_000)
  it('no reason, another epic\'s story or a file that is not run: refused before anything is made', () => {
    for (const [bad, reason] of [
      [entry({ reason: ' ' }), 'entry 1: tests/old.test.mjs: needs a reason, one line of at most 500 characters'],
      [entry({ story: '11.1' }), 'entry 1: tests/old.test.mjs: story 11.1 is not of this epic'],
      [entry({ path: 'tests/other.test.mjs' }),
        'tests/other.test.mjs is not among the test files added or changed since the base'],
    ]) {
      const l = lab({ added: { 'tests/old.test.mjs': STRICTER, ...list(bad) } })
      const r = run(l, nodeRun)
      expect([r.status, r.err]).toEqual([1, `fail-before: refused: stricter-tests.json: ${reason}\n`])
      expect(records(l)).toEqual([])
      expect(tmpLeft(l)).toEqual([])
    }
  }, 60_000)
})

describe('119.11: each file has a time limit; a limit hit or a stop is not proven', () => {
  const SLEEPS = "import { appendFileSync } from 'node:fs'\nappendFileSync(process.env.MARK, 'x')\n" +
    'setInterval(() => {}, 1000)\n'
  /** As run, but waits up to `ms` (the limit of a minute needs longer than run's 60 s). */
  const runLong = (l, args, more, ms) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: l.repo, encoding: 'utf8',
      env: childEnv(envOf(l, more)), timeout: ms })
    return { status: r.status, out: r.stdout, err: r.stderr }
  }
  it('DW-2: a file that runs past failBefore.fileMinutes is stopped there and is not proven, never failed', () => {
    const l = lab({ settings: { failBefore: { fileMinutes: 1 } }, added: { 'tests/a.test.mjs': SLEEPS } })
    const since = Date.now()
    const r = runLong(l, nodeRun, { MARK: join(l.dir, 'mark') }, 150_000)
    const ms = Date.now() - since
    expect(r.status).toBe(1)
    expect(r.out).toContain('fail-before: each file stops at 1 min (failBefore.fileMinutes of the default branch)\n')
    expect(r.out).toContain('fail-before: tests/a.test.mjs: not proven (limit)\n')
    expect(r.out).not.toMatch(/tests\/a\.test\.mjs: (?:failed|passed) on the base/)
    expect(r.out).toContain(' 0 failed on the base, 0 passed on the base, 1 not proven,')
    expect(ms).toBeGreaterThanOrEqual(60_000)
    expect(ms).toBeLessThan(120_000)
    expect(records(l).every((x) => x.exit !== 1 || x.signal !== null)).toBe(true) // no record of it is a proof
    expect(tmpLeft(l)).toEqual([])
  }, 160_000)
  it('B-3: the default branch\'s failBefore.fileMinutes is used, never the branch\'s own (120); 10 when missing', () => {
    const l = lab({ settings: { failBefore: { fileMinutes: 2 } }, branchSettings: { failBefore: { fileMinutes: 120 } },
      added: { 'tests/a.test.mjs': FAILS } })
    const r = run(l, nodeRun)
    expect(r.out).toContain('fail-before: each file stops at 2 min (failBefore.fileMinutes of the default branch)\n')
    expect(r.out).toContain('fail-before: tests/a.test.mjs: failed on the base (exit 1)\n')
    const none = lab({ branchSettings: { failBefore: { fileMinutes: 120 } }, added: { 'tests/a.test.mjs': FAILS } })
    expect(run(none, nodeRun).out).toContain('fail-before: each file stops at 10 min (failBefore.fileMinutes of ' +
      'the default branch)\n')
  }, 60_000)
  it('DW-3: a probe stopped by SIGTERM that exits 1 naming its file is not proven (stopped by SIGTERM)', async () => {
    const trap = "import { appendFileSync } from 'node:fs'\nprocess.on('SIGTERM', () => { console.log(process.argv[1]); " +
      "process.exit(1) })\nappendFileSync(process.env.MARK, 'x')\nsetInterval(() => {}, 1000)\n"
    const l = lab({ added: { 'tests/a.test.mjs': trap } })
    const mark = join(l.dir, 'mark')
    const child = spawn(process.execPath, [SCRIPT, ...nodeRun], { cwd: l.repo, env: childEnv(envOf(l, { MARK: mark })) })
    let out = ''
    child.stdout.on('data', (c) => (out += c))
    const closed = new Promise((done) => child.on('close', (code) => done(code)))
    for (let n = 0; n < 300 && !existsSync(mark); n++) await new Promise((wait) => setTimeout(wait, 100))
    child.kill('SIGTERM')
    expect(await closed).toBe(1)
    expect(out).toContain('fail-before: tests/a.test.mjs: not proven (stopped by SIGTERM)\n')
    expect(out).not.toContain('failed on the base (exit 1)')
    expect(out).toContain('fail-before: stopped by SIGTERM; the base worktree is removed\n')
    expect(tmpLeft(l)).toEqual([])
  }, 60_000)
})

describe('119.19 DW-7: a run that runs no file ends with one line that says why', () => {
  it('no test file added or changed: the last line is ran no file, exit 0 as in 1.9.7', () => {
    const l = lab({ added: { 'src/more.mjs': 'export const m = 1\n' } })
    const r = run(l, nodeRun)
    expect(r.status).toBe(0)
    expect(r.out.trim().split('\n').at(-1)).toBe('fail-before: ran no file: no test file added or changed')
  }, 60_000)
  it('every file skipped: the last line names the count; a run that ran a file has no such line', () => {
    const l = lab({ added: { 'tests/a.test.mjs': FAILS, 'tests/b.test.mjs': `${FAILS}// b\n` } })
    const first = run(l, nodeRun)
    expect(first.status).toBe(0)
    expect(first.out).not.toContain('ran no file')
    const again = run(l, nodeRun)
    expect(again.status).toBe(0)
    expect(again.out.trim().split('\n').at(-1)).toBe('fail-before: ran no file: every file skipped (2)')
    expect(again.out.split('ran no file').length - 1).toBe(1)
  }, 120_000)
  it('a file not brought in and the rest skipped: named with both counts, exit 1 as in 1.9.7', () => {
    const l = lab({ added: { 'tests/a.test.mjs': FAILS } })
    expect(run(l, nodeRun).status).toBe(0)
    symlinkSync('old.test.mjs', join(l.repo, 'tests', 'link.test.mjs'))
    git(l.repo, 'add', '-A')
    git(l.repo, 'commit', '-q', '-m', 'link')
    const r = run(l, nodeRun)
    expect(r.status).toBe(1)
    expect(r.out.trim().split('\n').at(-1)).toBe('fail-before: ran no file: 1 skipped, 1 not brought in')
  }, 120_000)
})

describe('119.19 DW-7, R34: an unquoted {file} that zsh read as a redirection', () => {
  const zsh = spawnSync('zsh', ['-fc', 'exit 0']).status === 0
  it('the argv the Mac recorded (run --epic <e> -- node --test, no {file}): exit 2, the line on stderr, nothing made', () => {
    const l = lab({ added: { 'tests/a.test.mjs': FAILS } })
    const r = run(l, cmd('node', '--test'))
    expect([r.status, r.out, r.err.split('\n')[0]]).toEqual([2, '', ZSH_LINE])
    expect(records(l)).toEqual([])
  }, 60_000)
  it('the quoted form runs: {file} is its own word', () => {
    const l = lab({ added: { 'tests/a.test.mjs': FAILS } })
    const r = run(l, cmd('node', '{file}'))
    expect(r.status).toBe(0)
    expect(r.out).toContain('fail-before: tests/a.test.mjs: failed on the base (exit 1)\n')
  }, 60_000)
  it.skipIf(!zsh)('real zsh (skipped when zsh is not on PATH): case 1 shows the line on the terminal and leaves the log empty; quoted, the log has the run', () => {
    const l = lab({ added: { 'tests/a.test.mjs': FAILS } })
    const q = (text) => `'${text.replace(/'/g, "'\\''")}'`
    const log = join(l.dir, 'm.log')
    const line = (file) => `${q(process.execPath)} ${q(SCRIPT)} run --epic ${EPIC} -- ${q(process.execPath)} ${file} > ${q(log)} 2>&1`
    const bare = spawnSync('zsh', ['-fc', line('{file}')], { cwd: l.repo, encoding: 'utf8', env: envOf(l), timeout: 60_000 })
    expect(bare.status).toBe(2)
    expect(`${bare.stdout}${bare.stderr}`).toContain(`${ZSH_LINE}\n`)
    expect(readFileSync(log, 'utf8')).toBe('')
    const quoted = spawnSync('zsh', ['-fc', line("'{file}'")], { cwd: l.repo, encoding: 'utf8', env: envOf(l), timeout: 60_000 })
    expect([quoted.status, quoted.stdout, quoted.stderr]).toEqual([0, '', ''])
    expect(readFileSync(log, 'utf8')).toContain('fail-before: tests/a.test.mjs: failed on the base (exit 1)\n')
  }, 60_000)
})
