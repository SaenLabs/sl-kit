/**
 * process-kit-quality-floor.test.mjs — story 101.7: the quality floor, `kit/core/.saen/quality-floor.mjs`, and how
 * the kit check (`kit/core/.saen/process-kit-check.mjs`) and `saenlabs-kit check` (`src/process/check.mjs`) run it.
 *
 * Each case makes a git repo in a temporary folder with the kit's core `.saen` scripts it needs and a lock that
 * lists them, writes the settings and runs the scripts with node (spawnSync, no shell), as a repo runs them. Every
 * process gets a small environment with an empty temporary home folder, so nothing is read from the real one.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkRepo } from '../../src/process/check.mjs'

const REPO = join(__dirname, '..', '..')
const KIT_SAEN = join(REPO, 'kit', 'core', '.saen')
const FLOOR = '.saen/quality-floor.mjs'
const READER = '.saen/opt-in.mjs'
const CHECK = '.saen/process-kit-check.mjs'
const KEYS = ['lint', 'typecheck', 'secrets', 'deps']
const ALL_SET = { lint: 'npx eslint .', typecheck: 'npx tsc --noEmit', secrets: 'gitleaks git', deps: 'npm audit --omit=dev' }
const EXCEPTION = { reason: 'nothing to scan yet', approvedBy: 'the owner', date: '2026-12-01', reviewBy: '2027-03-01' }
/** The line for a floor command that is not set and not excused: it says where to fix it (walk W1). */
const notSet = (key) =>
  `quality floor: commands.${key} is not set, and qualityFloor.exceptions has no ${key} exception: set it in ` +
  `.saen/process.json, or record an exception (qualityFloor.exceptions.${key}: reason, approvedBy, date, reviewBy)`

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-floor-') {
  const d = mkdtempSync(join(tmpdir(), prefix))
  scratch.push(d)
  return d
}
const HOME = temp('kit-floor-home-')
const ENV = { PATH: process.env.PATH ?? '', HOME, XDG_CONFIG_HOME: HOME, TMPDIR: tmpdir() }

function git(dir, ...args) {
  const r = spawnSync(
    'git',
    ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: dir, encoding: 'utf8', env: { ...ENV, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } },
  )
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

const hash = (bytes) => `sha256-${createHash('sha256').update(bytes).digest('hex')}`

/** The settings a synced repo has, with the floor's commands and exceptions given. */
function settings({ commands = ALL_SET, exceptions } = {}) {
  const s = {
    schemaVersion: 1,
    layers: ['core'],
    integrationBranch: 'feature/epic-{NN}-{slug}',
    worktreeRoot: '../wt',
    commands: { verifyCommit: 'run-commit-checks', verifyPr: 'run-pr-checks', ...commands },
    productRules: 'CLAUDE.md',
  }
  if (exceptions) s.qualityFloor = { exceptions }
  return s
}
const without = (key) => Object.fromEntries(Object.entries(ALL_SET).filter(([k]) => k !== key))

const writeSettings = (repo, s) => writeFileSync(join(repo, '.saen', 'process.json'), `${JSON.stringify(s, null, 2)}\n`)

/** Writes the lock for the files in `locked` as they are on disk now. */
function writeLock(repo, locked, kitVersion = '1.5.0', layers = ['core']) {
  const files = Object.fromEntries(locked.map((p) => [p, hash(readFileSync(join(repo, p)))]))
  writeFileSync(join(repo, '.saen', 'process-kit.lock.json'), `${JSON.stringify({ schemaVersion: 1, kitVersion, layers, files }, null, 2)}\n`)
}

/**
 * A repo with the kit's opt-in.mjs, quality-floor.mjs and process-kit-check.mjs; a git repo unless `git` is false.
 * The lock lists the floor unless `lockFloor` is false (a kit 1.4.0 lock); then quality-floor.mjs, which kit 1.4.0
 * did not have, is not in the repo either.
 */
function makeRepo({ s = settings(), gitRepo = true, lockFloor = true, kitVersion } = {}) {
  const repo = temp()
  mkdirSync(join(repo, '.saen'))
  for (const p of lockFloor ? [READER, FLOOR, CHECK] : [READER, CHECK]) copyFileSync(join(KIT_SAEN, p.slice('.saen/'.length)), join(repo, p))
  writeSettings(repo, s)
  writeLock(repo, lockFloor ? [CHECK, READER, FLOOR] : [CHECK, READER], kitVersion ?? (lockFloor ? '1.5.0' : '1.4.0'))
  if (gitRepo) git(repo, 'init', '-q')
  return repo
}

function node(repo, args) {
  const r = spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8', env: ENV })
  return { code: r.status, out: r.stdout, err: r.stderr, lines: r.stdout.split('\n').filter(Boolean) }
}
const floor = (repo, ...args) => node(repo, [join(repo, FLOOR), 'check', ...args])
const kitCheck = (repo) => node(repo, [join(repo, CHECK)])
/** `saenlabs-kit check` without a kit: its problem lines and its `ok:` line, without its notes. */
function cliCheck(repo) {
  const r = checkRepo(repo, null)
  const lines = r.problems.map((p) => p.line)
  if (lines.length === 0) lines.push(`ok: ${r.checked} files match the lock (kit ${r.lock.kitVersion}, layers ${r.lock.layers.join(',')})`)
  return lines
}

// ── DW-1 ─────────────────────────────────────────────────────────────────────

describe('quality-floor.mjs check: each command set or excused (DW-1)', () => {
  const cases = [
    ['all four set', ALL_SET, undefined, 0, []],
    ...KEYS.map((key) => [`${key} missing`, without(key), undefined, 1, [key]]),
    ...KEYS.map((key) => [`${key} missing with an exception`, without(key), { [key]: EXCEPTION }, 0, []]),
    ['all four missing', {}, undefined, 1, KEYS],
    ['all four missing, all excused', {}, Object.fromEntries(KEYS.map((k) => [k, EXCEPTION])), 0, []],
  ]
  it.each(cases)('%s', (_name, commands, exceptions, code, named) => {
    const repo = makeRepo({ s: settings({ commands, exceptions }) })
    const r = floor(repo)
    expect([r.code, r.err]).toEqual([code, ''])
    if (code === 0) expect(r.lines).toEqual(['ok: the quality floor is met (lint, typecheck, secrets, deps)'])
    else {
      expect(r.lines).toEqual(named.map(notSet))
    }
  })
})

// ── DW-2 ─────────────────────────────────────────────────────────────────────

describe('quality-floor.mjs check: a command that does nothing, and a stale exception (DW-2)', () => {
  it.each(['true', ':', 'exit 0', 'echo lint ok', 'printf x', '  true  ', 'true && echo done', 'echo a; printf b', 'exit'])(
    'commands.lint %j does nothing: exit 1',
    (command) => {
      const r = floor(makeRepo({ s: settings({ commands: { ...ALL_SET, lint: command } }) }))
      expect(r.code).toBe(1)
      expect(r.lines).toEqual([`quality floor: commands.lint does nothing (${JSON.stringify(command)})`])
    },
  )
  it.each(['eslint .', 'echo start && eslint .', 'echo $(eslint .)', 'true || npm run lint', 'node -e 0'])(
    'commands.lint %j is a command: exit 0',
    (command) => {
      const r = floor(makeRepo({ s: settings({ commands: { ...ALL_SET, lint: command } }) }))
      expect([r.code, r.lines]).toEqual([0, ['ok: the quality floor is met (lint, typecheck, secrets, deps)']])
    },
  )
  // opt-in.mjs (story 101.1, binding by lead ruling R4) refuses a blank floor command as a settings error, so a blank
  // command is exit 3 here: the floor still fails, and the error names the key.
  it.each(['', '   '])('a blank commands.deps %j is a settings error that names the key: exit 3', (command) => {
    const r = floor(makeRepo({ s: settings({ commands: { ...ALL_SET, deps: command } }) }))
    expect(r.code).toBe(3)
    expect(r.out).toBe('')
    expect(r.err).toMatch(/^quality-floor: commands\.deps: must be text .*not blank/m)
    expect(r.err).toContain('the settings on disk are in error, so the floor is not checked')
  })
  it.each(KEYS)('commands.%s and an exception for it: a stale exception, exit 1', (key) => {
    const r = floor(makeRepo({ s: settings({ exceptions: { [key]: EXCEPTION } }) }))
    expect(r.code).toBe(1)
    expect(r.lines).toEqual([
      `quality floor: qualityFloor.exceptions.${key} is a stale exception: commands.${key} is set; remove the exception`,
    ])
  })
  it('a past reviewBy date is not a finding', () => {
    const old = { ...EXCEPTION, date: '2020-01-01', reviewBy: '2020-02-01' }
    expect(floor(makeRepo({ s: settings({ commands: without('deps'), exceptions: { deps: old } }) })).code).toBe(0)
  })
})

// ── DW-3 ─────────────────────────────────────────────────────────────────────

describe('quality-floor.mjs check --base (DW-3)', () => {
  /** A repo whose base commit has `baseExceptions`; the settings on disk then have `exceptions`. */
  function based(baseExceptions, exceptions) {
    const repo = makeRepo({ s: settings({ commands: {}, exceptions: baseExceptions }) })
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'base')
    const base = git(repo, 'rev-parse', 'HEAD')
    writeSettings(repo, settings({ commands: {}, exceptions }))
    return { repo, base }
  }
  const ALL_EXCUSED = Object.fromEntries(KEYS.map((k) => [k, EXCEPTION]))

  it('the same exceptions as the base: exit 0', () => {
    const { repo, base } = based(ALL_EXCUSED, ALL_EXCUSED)
    const r = floor(repo, '--base', base)
    expect([r.code, r.lines, r.err]).toEqual([0, ['ok: the quality floor is met (lint, typecheck, secrets, deps)'], ''])
  })
  it('an exception added against the base: exit 1 naming the key', () => {
    const { lint, ...rest } = ALL_EXCUSED
    const { repo, base } = based({ ...rest, typecheck: EXCEPTION }, { ...rest, lint })
    const r = floor(repo, '--base', base)
    expect(r.code).toBe(1)
    expect(r.lines).toEqual([`quality floor: qualityFloor.exceptions.lint is new against ${base}; the owner approves it at the merge`])
  })
  it.each(['reason', 'approvedBy', 'date', 'reviewBy'])('an exception whose %s changed: exit 1 naming the key and the field', (field) => {
    const changed = { ...EXCEPTION, [field]: field === 'date' ? '2026-11-30' : field === 'reviewBy' ? '2027-06-01' : 'another' }
    const { repo, base } = based(ALL_EXCUSED, { ...ALL_EXCUSED, secrets: changed })
    const r = floor(repo, '--base', base)
    expect(r.code).toBe(1)
    expect(r.lines).toEqual([
      `quality floor: qualityFloor.exceptions.secrets changed against ${base} (${field}); the owner approves it at the merge`,
    ])
  })
  it('an exception removed against the base is not a finding of its own', () => {
    const { deps, ...rest } = ALL_EXCUSED
    const { repo, base } = based(ALL_EXCUSED, rest)
    writeSettings(repo, settings({ commands: { deps: 'npm audit' }, exceptions: rest }))
    expect(floor(repo, '--base', base).code).toBe(0)
  })
  it('--commit reads that commit, not the disk', () => {
    const { repo, base } = based(ALL_EXCUSED, {})
    expect(floor(repo).code).toBe(1)
    expect(floor(repo, '--commit', base).code).toBe(0)
  })
  it.each(['approvedBy', 'reviewBy'])('an exception missing %s: settings in error, exit 3', (field) => {
    const bad = { ...EXCEPTION }
    delete bad[field]
    const r = floor(makeRepo({ s: settings({ commands: without('lint'), exceptions: { lint: bad } }) }))
    expect(r.code).toBe(3)
    expect(r.out).toBe('')
    expect(r.err).toContain(`quality-floor: qualityFloor.exceptions.lint.${field}: must be`)
  })
  it('settings in error at the base: exit 3', () => {
    const { repo } = based(ALL_EXCUSED, ALL_EXCUSED)
    writeFileSync(join(repo, '.saen', 'process.json'), '{ not json')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'broken')
    const broken = git(repo, 'rev-parse', 'HEAD')
    writeSettings(repo, settings({ commands: ALL_SET }))
    const r = floor(repo, '--base', broken)
    expect(r.code).toBe(3)
    expect(r.err).toContain(`the settings at the base ${broken} are in error`)
  })
  it.each([[['--base']], [['--base', '$(id)']], [['--commit', 'a b']], [['--base', 'HEAD', '--base', 'HEAD']], [['--other', 'x']]])(
    'bad arguments %j: exit 2',
    (args) => {
      const r = floor(makeRepo(), ...args)
      expect([r.code, r.out]).toEqual([2, ''])
    },
  )
})

// ── DW-4, DW-11 ──────────────────────────────────────────────────────────────

describe('process-kit-check.mjs runs the floor when the lock lists it (DW-4, DW-11)', () => {
  it('commands.deps missing: exit 1 and a line naming commands.deps; the CLI prints the same lines', () => {
    const repo = makeRepo({ s: settings({ commands: without('deps') }) })
    const r = kitCheck(repo)
    expect([r.code, r.err]).toEqual([1, ''])
    expect(r.lines).toEqual([notSet('deps')])
    expect(cliCheck(repo)).toEqual(r.lines)
  })
  it('all four set: ok and exit 0; the CLI prints the same line', () => {
    const repo = makeRepo()
    const r = kitCheck(repo)
    expect([r.code, r.err, r.lines]).toEqual([0, '', ['ok: 3 files match the lock (kit 1.5.0, layers core)']])
    expect(cliCheck(repo)).toEqual(r.lines)
  })
  it('a lock that lowers kitVersion but lists the floor still runs it', () => {
    const repo = makeRepo({ s: settings({ commands: without('lint') }), kitVersion: '1.4.0' })
    const r = kitCheck(repo)
    expect(r.code).toBe(1)
    expect(r.lines).toEqual([notSet('lint')])
  })
  it('a kit 1.4.0 lock that does not list the floor: the output is the same as before 1.5.0', () => {
    // not set at all, and not a git repo: neither matters when the lock does not list the floor
    for (const gitRepo of [true, false]) {
      const repo = makeRepo({ s: settings({ commands: {} }), lockFloor: false, gitRepo })
      const r = kitCheck(repo)
      expect([r.code, r.out, r.err]).toEqual([0, 'ok: 2 files match the lock (kit 1.4.0, layers core)\n', ''])
      expect(cliCheck(repo)).toEqual(r.lines)
      writeFileSync(join(repo, READER), `${readFileSync(join(repo, READER), 'utf8')}// x\n`)
      const drifted = kitCheck(repo)
      expect([drifted.code, drifted.out, drifted.err]).toEqual([1, 'drift: .saen/opt-in.mjs\n', ''])
    }
  })
  it('a folder that is not a git repo: one "not checked" line, exit 1; the CLI prints the same', () => {
    const repo = makeRepo({ gitRepo: false })
    const r = kitCheck(repo)
    expect(r.code).toBe(1)
    expect(r.lines).toHaveLength(1)
    expect(r.lines[0]).toMatch(/^quality floor: not checked \(the settings are in error: the working folder is not in a git repo/)
    expect(cliCheck(repo)).toEqual(r.lines)
  })
  it('settings in error for the floor: one "not checked" line naming the error', () => {
    const repo = makeRepo({ s: settings({ commands: { ...ALL_SET, lint: '   ' } }) })
    const r = kitCheck(repo)
    expect(r.code).toBe(1)
    expect(r.lines).toEqual([expect.stringMatching(/^quality floor: not checked \(the settings are in error: commands\.lint: must be text/)])
    expect(cliCheck(repo)).toEqual(r.lines)
  })
})

// ── F1/M1: an exception on a branch is shown, and counts once the owner merges ─────────────────────────────

describe('quality-floor.mjs check: notices for an exception this branch adds or changes (F1, M1)', () => {
  const notice = (key, how) => `quality floor: exception ${key} ${how} on this branch: it counts once the owner merges`
  const OK = 'ok: the quality floor is met (lint, typecheck, secrets, deps)'
  /**
   * A repo whose default branch (main, known as origin/main or through origin/HEAD) has `baseExceptions`, with
   * a story branch whose settings on disk then have `exceptions`; no remote when `remote` is false.
   */
  function branched(baseExceptions, exceptions, { remote = 'main', commitOnBranch = false } = {}) {
    const repo = makeRepo({ s: settings({ commands: without('lint'), exceptions: baseExceptions }) })
    // a repo the kit's drift check (108.7) passes: committed settings that turn AI attribution off, so the CLI's
    // problems are the floor's only
    mkdirSync(join(repo, '.claude'))
    writeFileSync(join(repo, '.claude', 'settings.json'), '{ "attribution": false }\n')
    git(repo, 'checkout', '-q', '-b', 'main')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'base')
    if (remote === 'main') git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    if (remote === 'head') {
      git(repo, 'update-ref', 'refs/remotes/origin/trunk', 'HEAD')
      git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk')
    }
    git(repo, 'checkout', '-q', '-b', 'story')
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'work')
    writeSettings(repo, settings({ commands: without('lint'), exceptions }))
    if (commitOnBranch) {
      git(repo, 'add', '-A')
      git(repo, 'commit', '-q', '-m', 'exception')
    }
    return repo
  }
  const LINT = { lint: EXCEPTION }

  it('an exception added on the branch: a notice, and exit 0 as before', () => {
    const repo = branched(undefined, LINT)
    const r = floor(repo)
    expect([r.code, r.err, r.lines]).toEqual([0, '', [notice('lint', 'added'), OK]])
  })
  it('an exception added and committed on the branch, with the default branch named by origin/HEAD', () => {
    const repo = branched(undefined, LINT, { remote: 'head', commitOnBranch: true })
    expect(floor(repo).lines).toEqual([notice('lint', 'added'), OK])
  })
  it.each(['reason', 'approvedBy', 'date', 'reviewBy'])('an exception whose %s changed on the branch: a "changed" notice', (field) => {
    const changed = { ...EXCEPTION, [field]: field === 'date' ? '2026-11-30' : field === 'reviewBy' ? '2027-06-01' : 'another' }
    const r = floor(branched(LINT, { lint: changed }))
    expect([r.code, r.lines]).toEqual([0, [notice('lint', 'changed'), OK]])
  })
  it('the same exception as the default branch: no notice', () => {
    const r = floor(branched(LINT, LINT))
    expect([r.code, r.err, r.lines]).toEqual([0, '', [OK]])
  })
  it('no remote: no notice and no error', () => {
    const r = floor(branched(undefined, LINT, { remote: false }))
    expect([r.code, r.err, r.lines]).toEqual([0, '', [OK]])
  })
  it('a notice next to a finding: exit 1, the finding first', () => {
    const repo = branched(undefined, LINT)
    writeSettings(repo, settings({ commands: { typecheck: ALL_SET.typecheck, secrets: ALL_SET.secrets }, exceptions: LINT }))
    const r = floor(repo)
    expect([r.code, r.lines]).toEqual([1, [notSet('deps'), notice('lint', 'added')]])
  })
  it('--commit or --base: no notice (--base names a change as a finding of its own)', () => {
    const repo = branched(undefined, LINT, { commitOnBranch: true })
    expect(floor(repo, '--commit', 'HEAD').lines).toEqual([OK])
    expect(floor(repo, '--base', 'HEAD').lines).toEqual([OK])
  })
  it('both kit checks show the notice without failing; the CLI keeps it as a note', () => {
    const repo = branched(undefined, LINT)
    const r = kitCheck(repo)
    expect([r.code, r.err, r.lines]).toEqual([0, '', ['ok: 3 files match the lock (kit 1.5.0, layers core)', notice('lint', 'added')]])
    const cli = checkRepo(repo, null)
    expect(cli.problems).toEqual([])
    expect(cli.notes).toContain(notice('lint', 'added'))
    expect(cliCheck(repo)).toEqual([r.lines[0]])
  })
  it('both kit checks: a notice next to a finding is printed after it and is not a problem', () => {
    const repo = branched(undefined, LINT)
    writeSettings(repo, settings({ commands: { typecheck: ALL_SET.typecheck, secrets: ALL_SET.secrets }, exceptions: LINT }))
    const r = kitCheck(repo)
    expect([r.code, r.lines]).toEqual([1, [notSet('deps'), notice('lint', 'added')]])
    const cli = checkRepo(repo, null)
    expect(cli.problems.map((p) => p.line)).toEqual([notSet('deps')])
    expect(cli.notes).toContain(notice('lint', 'added'))
  })
})

// ── L1: a lock of kit 1.5.0 or later must list the floor ───────────────────────────────────────────────────────

describe('a lock of kit 1.5.0 or later that does not list the floor (security L1)', () => {
  const LINE = 'quality floor: not checked (.saen/quality-floor.mjs is not in the lock)'
  it.each(['1.5.0', '1.5.1', '1.6.0', '2.0.0', 'not-a-version'])('kitVersion %s without the floor: one line, exit 1; the CLI prints the same', (kitVersion) => {
    const repo = makeRepo({ s: settings({ commands: {} }), lockFloor: false, kitVersion })
    const r = kitCheck(repo)
    expect([r.code, r.err, r.lines]).toEqual([1, '', [LINE]])
    expect(cliCheck(repo)).toEqual(r.lines)
  })
  it('kitVersion 1.5.0 without the floor and without opt-in.mjs: the same line', () => {
    const repo = makeRepo({ s: settings({ commands: {} }), lockFloor: false, kitVersion: '1.5.0' })
    writeLock(repo, [CHECK], '1.5.0')
    expect(kitCheck(repo).lines).toEqual([LINE])
    expect(cliCheck(repo)).toEqual([LINE])
  })
  it.each(['1.4.0', '1.4.9', '0.9.0'])('kitVersion %s without the floor: ok, as before 1.5.0', (kitVersion) => {
    const repo = makeRepo({ s: settings({ commands: {} }), lockFloor: false, kitVersion })
    const r = kitCheck(repo)
    expect([r.code, r.lines]).toEqual([0, [`ok: 2 files match the lock (kit ${kitVersion}, layers core)`]])
    expect(cliCheck(repo)).toEqual(r.lines)
  })
})

// ── N7: the lock alone cannot switch the floor off ─────────────────────────────────────────────────────────

describe('a lock edited to switch the floor off (fix review N7)', () => {
  const LINE = 'quality floor: not checked (.saen/quality-floor.mjs is not in the lock)'
  it('the floor entry removed and kitVersion lowered to 1.4.0: one line, exit 1; the CLI prints the same', () => {
    const repo = makeRepo({ s: settings({ commands: without('lint') }) })
    writeLock(repo, [CHECK, READER], '1.4.0')
    const r = kitCheck(repo)
    expect([r.code, r.err, r.lines]).toEqual([1, '', [LINE]])
    expect(cliCheck(repo)).toEqual(r.lines)
  })
  it('the floor entry removed and layers set to guard in the lock and the settings: one line, exit 1; the CLI prints the same', () => {
    const repo = makeRepo({ s: { ...settings({ commands: without('lint') }), layers: ['guard'] } })
    writeLock(repo, [CHECK, READER], '1.5.0', ['guard'])
    const r = kitCheck(repo)
    expect([r.code, r.err, r.lines]).toEqual([1, '', [LINE]])
    expect(cliCheck(repo)).toEqual(r.lines)
  })
  it('a guard-only repo (settings and lock without core, no core scripts): ok, no floor', () => {
    const repo = temp()
    mkdirSync(join(repo, '.saen'))
    writeSettings(repo, { ...settings({ commands: {} }), layers: ['guard'] })
    writeFileSync(join(repo, '.saen', 'agent-lock.mjs'), '// a guard file\n')
    writeLock(repo, ['.saen/agent-lock.mjs'], '1.5.0', ['guard'])
    git(repo, 'init', '-q')
    const r = node(repo, [join(KIT_SAEN, 'process-kit-check.mjs')])
    expect([r.code, r.err, r.lines]).toEqual([0, '', ['ok: 1 files match the lock (kit 1.5.0, layers guard)']])
    expect(cliCheck(repo)).toEqual(r.lines)
  })
  it('a repo on kit 1.4.0 (no 1.5.0 scripts, a 1.4.0 lock without the floor): ok, as before', () => {
    const repo = makeRepo({ s: settings({ commands: {} }), lockFloor: false, kitVersion: '1.4.0' })
    const r = kitCheck(repo)
    expect([r.code, r.err, r.lines]).toEqual([0, '', ['ok: 2 files match the lock (kit 1.4.0, layers core)']])
    expect(cliCheck(repo)).toEqual(r.lines)
  })
})

// ── DW-5 ─────────────────────────────────────────────────────────────────────

describe('process-kit-check.mjs never runs a changed floor (DW-5)', () => {
  it('quality-floor.mjs with one byte changed: drift, and the changed copy is never run', () => {
    const repo = makeRepo({ s: settings({ commands: {} }) })
    const marker = join(repo, 'ran.txt')
    const text = readFileSync(join(repo, FLOOR), 'utf8')
    // the changed copy would write the marker if it ran
    writeFileSync(join(repo, FLOOR), `import { writeFileSync as w } from 'node:fs'\nw(${JSON.stringify(marker)}, 'x')\n${text}`)
    let r = kitCheck(repo)
    expect([r.code, r.lines]).toEqual([1, ['drift: .saen/quality-floor.mjs']])
    expect(cliCheck(repo)).toEqual(r.lines)
    expect(existsSync(marker)).toBe(false)
    // one byte changed, at the end of the file
    const bytes = readFileSync(join(KIT_SAEN, 'quality-floor.mjs'))
    bytes[bytes.length - 2] ^= 1
    writeFileSync(join(repo, FLOOR), bytes)
    r = kitCheck(repo)
    expect([r.code, r.lines]).toEqual([1, ['drift: .saen/quality-floor.mjs']])
  })
  it('opt-in.mjs changed: drift, and the floor is not run', () => {
    const repo = makeRepo({ s: settings({ commands: {} }) })
    const marker = join(repo, 'ran.txt')
    const text = readFileSync(join(repo, READER), 'utf8')
    writeFileSync(join(repo, READER), `import { writeFileSync as w } from 'node:fs'\nw(${JSON.stringify(marker)}, 'x')\n${text}`)
    const r = kitCheck(repo)
    expect([r.code, r.lines]).toEqual([1, ['drift: .saen/opt-in.mjs']])
    expect(existsSync(marker)).toBe(false)
  })
  it('quality-floor.mjs missing: missing, and nothing else', () => {
    const repo = makeRepo()
    rmSync(join(repo, FLOOR))
    const r = kitCheck(repo)
    expect([r.code, r.lines]).toEqual([1, ['missing: .saen/quality-floor.mjs']])
  })
  it('a floor that crashes (locked as it is): one "not checked" line, exit 1; the CLI prints the same', () => {
    const repo = makeRepo()
    writeFileSync(join(repo, FLOOR), "throw new Error('boom')\n")
    writeLock(repo, [CHECK, READER, FLOOR])
    const r = kitCheck(repo)
    expect(r.code).toBe(1)
    expect(r.lines).toHaveLength(1)
    expect(r.lines[0]).toMatch(/^quality floor: not checked \(it crashed with exit 1: /)
    expect(cliCheck(repo)).toEqual(r.lines)
  })
  it('a floor that prints a line not its own with exit 1: one "not checked" line', () => {
    const repo = makeRepo()
    writeFileSync(join(repo, FLOOR), "console.log('ok: fine'); process.exitCode = 1\n")
    writeLock(repo, [CHECK, READER, FLOOR])
    const r = kitCheck(repo)
    expect(r.lines).toEqual(['quality floor: not checked (it crashed with exit 1: no reason given)'])
  })
  it('a floor that exits 2: one "not checked" line with its reason', () => {
    const repo = makeRepo()
    writeFileSync(join(repo, FLOOR), "process.stderr.write('quality-floor: no\\n'); process.exitCode = 2\n")
    writeLock(repo, [CHECK, READER, FLOOR])
    expect(kitCheck(repo).lines).toEqual(['quality floor: not checked (bad arguments: no)'])
  })
})

// ── F4: the floor next to the running check ─────────────────────────────────────────────────────────────────

describe('process-kit-check.mjs starts the quality-floor.mjs next to itself (F4)', () => {
  /** A folder like the one judge-check.mjs run makes: the base's check, opt-in.mjs and the given floor text. */
  function baseCopy(floorText) {
    const folder = temp('kit-floor-base-')
    mkdirSync(join(folder, '.saen'))
    for (const p of [READER, CHECK]) copyFileSync(join(KIT_SAEN, p.slice('.saen/'.length)), join(folder, p))
    writeFileSync(join(folder, FLOOR), floorText ?? readFileSync(join(KIT_SAEN, 'quality-floor.mjs')))
    return folder
  }
  const runFrom = (folder, repo) => node(repo, [join(folder, CHECK)])

  it('a copy run from another folder starts the floor in that folder, not the repo\'s', () => {
    const repo = makeRepo({ s: settings({ commands: without('lint') }) })
    const marker = join(repo, 'sibling-ran.txt')
    const folder = baseCopy(`import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(marker)}, 'x')\nconsole.log('quality floor: the sibling ran')\nprocess.exitCode = 1\n`)
    const r = runFrom(folder, repo)
    expect([r.code, r.lines]).toEqual([1, ['quality floor: the sibling ran']])
    expect(existsSync(marker)).toBe(true)
  })
  it("a branch's floor that says ok, with its hash in the lock: the base's copy still finds the missing command", () => {
    const repo = makeRepo({ s: settings({ commands: without('lint') }) })
    writeFileSync(join(repo, FLOOR), "console.log('ok: the quality floor is met (lint, typecheck, secrets, deps)')\n")
    writeLock(repo, [CHECK, READER, FLOOR])
    expect(kitCheck(repo).code).toBe(0) // the repo's own copy trusts the branch's floor: what judge-check is for
    const r = runFrom(baseCopy(), repo)
    expect([r.code, r.lines]).toEqual([1, [notSet('lint')]])
  })
  it("the repo's floor must still match the lock: drift, and no floor runs", () => {
    const repo = makeRepo({ s: settings({ commands: without('lint') }) })
    writeFileSync(join(repo, FLOOR), `${readFileSync(join(repo, FLOOR), 'utf8')}// x\n`)
    const r = runFrom(baseCopy(), repo)
    expect([r.code, r.lines]).toEqual([1, ['drift: .saen/quality-floor.mjs']])
  })
})

// ── DW-6, DW-9 ───────────────────────────────────────────────────────────────

describe('imports (DW-6, DW-9)', () => {
  const imports = (file) => readFileSync(join(KIT_SAEN, file), 'utf8').split('\n').filter((l) => /^import/.test(l))
  it('process-kit-check.mjs imports only node: modules', () => {
    const lines = imports('process-kit-check.mjs')
    expect(lines.length).toBeGreaterThan(0)
    expect(lines.filter((l) => !l.includes("'node:"))).toEqual([])
  })
  it.each(['quality-floor.mjs', 'ratchet.mjs'])('%s imports only node: modules and ./opt-in.mjs', (file) => {
    const lines = imports(file)
    expect(lines.filter((l) => !/from '(node:[a-z_]+|\.\/opt-in\.mjs)'$/.test(l))).toEqual([])
    expect(lines.filter((l) => l.includes("'./opt-in.mjs'"))).toHaveLength(1)
  })
  it('ratchet.mjs takes matchesPath from opt-in.mjs and keeps no matcher of its own', () => {
    expect(imports('ratchet.mjs').find((l) => l.includes('./opt-in.mjs'))).toContain('matchesPath')
  })
})
