/**
 * process-kit-opt-in.test.mjs — story 99.1: the kit's settings reader, `kit/core/.saen/opt-in.mjs`.
 *
 * Each case makes a git repo in a temporary folder and runs the script with node, as a repo runs it, or
 * imports its reader in a separate node process, as the other kit scripts do. Every process gets a small
 * environment with an empty temporary home folder, so nothing is read from the real one.
 *
 * `tests/fixtures/kit/opt-in/` holds four sample repos' settings files of the shapes real repos use (four, three
 * or one layer; with and without `exclude`, `verifyChanged`, `worktreeSetup` and the optional files), none with one
 * of the new keys, and the settings contract (C4) as an epic's plan states it.
 *
 * A missing script and a crash also make node exit 1. `finish` fails a case whose process could not load
 * the script, and `optIn` fails an exit 1 unless every line of stderr is one of the script's own and the
 * last one says that the settings are in error, with nothing from `check` on stdout. So "exit 1" from
 * opt-in.mjs here always means that the script itself said so.
 */
import { describe, it, expect, afterAll } from 'vitest'
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { basename, delimiter, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const KIT_SAEN = join(REPO, 'kit', 'core', '.saen')
const SCRIPT = join(KIT_SAEN, 'opt-in.mjs')
const READ_PROCESS = join(KIT_SAEN, 'read-process.mjs')
const KIT_CHECK = join(KIT_SAEN, 'process-kit-check.mjs')
const FIXTURES = join(__dirname, '..', 'fixtures', 'kit', 'opt-in')
const CONTRACT = join(FIXTURES, 'settings-contract.md')
const REPOS = ['repo-a', 'repo-b', 'repo-c', 'repo-d']
const SETTINGS = join('.saen', 'process.json')


// ── helpers ──────────────────────────────────────────────────────────────────

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-opt-in-') {
  const d = mkdtempSync(join(tmpdir(), prefix))
  scratch.push(d)
  return d
}

const HOME = temp('kit-opt-in-home-')
const PATH = process.env.PATH ?? ''
const ENV = { PATH, HOME, XDG_CONFIG_HOME: HOME, TMPDIR: tmpdir() }

function git(dir, ...args) {
  const r = spawnSync(
    'git',
    ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: dir, encoding: 'utf8', env: { ...ENV, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } },
  )
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

/** This repo's settings (the fixture copy) with `extra` added at the top level. */
function withKeys(extra = {}) {
  const file = { ...(JSON.parse(readFileSync(join(FIXTURES, 'repo-d.json'), 'utf8'))), ...extra }
  // the settings hold checks.batchWorkers; the file holds it top-level, as batchWorkers (M9: a 1.8.x reader refuses it in checks)
  if (file.checks?.batchWorkers === undefined) return file
  const { batchWorkers, ...checks } = file.checks
  return { ...file, checks, batchWorkers }
}

function put(dir, content) {
  mkdirSync(join(dir, '.saen'), { recursive: true })
  const bytes = typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content, null, 2)
  writeFileSync(join(dir, SETTINGS), bytes)
}

/** A git repo in a temporary folder, on `main`, with the given settings file (none when undefined). */
function repo(content) {
  const dir = temp()
  git(dir, 'init', '-q', '-b', 'main')
  if (content !== undefined) put(dir, content)
  return dir
}

function commitAll(dir) {
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'fixture')
  return git(dir, 'rev-parse', 'HEAD')
}


function finish(r) {
  expect(r.error, 'the process ended on its own').toBeUndefined()
  expect(r.stderr, 'the script loads').not.toMatch(/Cannot find module|ERR_MODULE_NOT_FOUND|SyntaxError: /)
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}

/** Runs one script of the kit with node. */
function runScript(script, dir, args, env = {}) {
  return finish(
    spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8', env: { ...ENV, ...env }, timeout: 20_000 }),
  )
}

/** What the script prints when it exits 1: its errors, then this last line. A crash adds lines of its own. */
const IN_ERROR = /^(?:opt-in: .+\n)+opt-in: the settings are in error, so every switch is off\n$/

/** Runs opt-in.mjs (or `script`, a copy of it or a link to it). An exit 1 must be its own answer, not a crash. */
function optIn(dir, args, env = {}, script = SCRIPT) {
  const r = runScript(script, dir, args, env)
  if (r.status === 1) {
    expect(r.stderr, 'exit 1 is an answer, not a crash').toMatch(IN_ERROR)
    if (args[0] === 'check') expect(r.stdout, 'check prints nothing on stdout when it exits 1').toBe('')
  }
  return r
}


/** The value of `expression`, with the script's exports as `m`, in a node process whose folder is `dir`. */
function api(dir, expression, env = {}) {
  const code = `import * as m from ${JSON.stringify(pathToFileURL(SCRIPT).href)}\nconsole.log(JSON.stringify(${expression}))`
  const r = finish(
    spawnSync(process.execPath, ['--input-type=module', '-e', code], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...ENV, ...env },
      timeout: 20_000,
    }),
  )
  expect(r.status, r.stderr).toBe(0)
  return JSON.parse(r.stdout)
}

/** The switches of 1.4, then those of 1.5 (story 101.1). */
const SWITCHES_14 = ['runLedger', 'fixLane', 'agentLimits', 'localGate']
const NEW_SWITCHES = ['checksRan', 'judgeFromMain', 'frozenTests', 'depsGate', 'nightly']
const OFF_LINES = [...SWITCHES_14, ...NEW_SWITCHES].map((name) => `optIn.${name}: off`)
/** The lines of the values that 1.5 adds, when none is set (story 101.1). */
const NEW_DEFAULT_LINES = [
  'ci.expectedChecks: none',
  'judgeFiles: none',
  'commands.lint: not set',
  'commands.typecheck: not set',
  'commands.secrets: not set',
  'commands.deps: not set',
  'qualityFloor.exceptions: none',
  'qualityFloor.baselines: none',
  'deps.approvedFile: not set',
  'nightly.window: not set',
  'nightly.maxLoad: 0.5',
  'nightly.turn: full-run',
  'nightly.branch: not set',
]
/** The lines of the values that 1.6 adds, when none is set (story 102.4). */
const WORKERS_DEFAULT_LINES = ['workers.max: 4', 'workers.maxLoad: 0.5']
/** The lines of the values that 1.7 adds, when none is set (story 104.5). */
const BROKER_DEFAULT_LINES = ['broker.reserveCpu: 4', 'broker.reserveMemGb: 8', 'broker.caps: auto']
/** The line of story.companions when it is not set (story 104.11): printed before the workers lines. */
const STORY_DEFAULT_LINES = ['story.companions: none']
/** The lines of the values that 1.8.0 adds, when none is set: printed after broker.caps (story 106.5, DW-5). */
const KIT18_DEFAULT_LINES = [
  'broker.stacks.min: 0',
  'broker.stacks.max: auto',
  'broker.stacks.idleStopMin: 20',
  'broker.stacks.lean: on',
  'broker.idle.reportMin: 15',
  'broker.idle.stopMin: 30',
  'broker.maxWall: none',
  'broker.psi.holdAvg10: 10',
  'broker.psi.disturbAvg10: 25',
  'broker.commands: none',
  'commands.stackUp: not set',
  'commands.stackDown: not set',
  'commands.stackReset: not set',
  'commands.stackDoctor: not set',
  'reviewTiers.tierA: none',
  'reviewTiers.rules: ["docs/WORKFLOW.md","docs/workflow/**","docs/process/**",".saen/**","CLAUDE.md",".claude/agents/**"]',
  'sizeLimit.lines: not set',
  'kitFeedback: off',
  'watchman.enabled: off',
  'watchman.everyMin: 10',
  'watchman.fix: kit-owned',
  'tokenWeights: none',
]
/** The lines of the values that 1.8.2 adds, when none is set and the repo has no guard layer (story 108.1, DW-10). */
const KIT182_DEFAULT_LINES = [
  'checks: ready off, batch off, pr off (default: guard layer)',
  'checks.testFiles: 0 patterns',
  'fullCheck.timeScale: load (max 3)',
  'watchman.sessionIdleMinutes: 20',
  'drift.allow: 0 entries',
]
/** The checks line of a repo whose layers hold guard, with no checks key (story 108.1, DW-10). */
const GUARD_CHECKS_LINE = 'checks: ready on, batch on, pr on (default: guard layer)'
/** The line of the value that 1.8.3 adds, when it is not set (story 109.1, DW-1). */
const KIT183_DEFAULT_LINES = ['sessions.mode: single']
/** What show prints after broker.caps and before the approvals line, with nothing set. */
const AFTER_17_LINES = [...KIT18_DEFAULT_LINES, ...KIT182_DEFAULT_LINES, ...KIT183_DEFAULT_LINES]
/** The values that 1.8.2 adds, when none is set and the repo has no guard layer. */
const KIT182_DEFAULTS = { checks: { ready: false, batch: false, pr: false, testFiles: [], batchWorkers: 6 }, drift: { allow: [] } } // 112.3: batchWorkers
/** The values that 1.8.0 adds, when none is set (the settings contract of epic 106, written out). */
const KIT18_DEFAULTS = {
  broker: {
    stacks: { min: 0, max: 'auto', idleStopMin: 20, lean: true },
    idle: { reportMin: 15, stopMin: 30 },
    maxWall: {},
    psi: { holdAvg10: 10, disturbAvg10: 25 },
    commands: [],
    classCpu: { final: 'half-3/4', release: 'half-3/4' },
  },
  commands: { stackUp: null, stackDown: null, stackReset: null, stackDoctor: null },
  reviewTiers: { tierA: [], rules: ['docs/WORKFLOW.md', 'docs/workflow/**', 'docs/process/**', '.saen/**', 'CLAUDE.md', '.claude/agents/**'] }, // review C M5 (R57)
  sizeLimit: { lines: null, warnAt: 0.9, include: ['**/*.{js,mjs,cjs,ts,tsx,jsx,py}'], baseline: '.saen/size-baseline.json' },
  kitFeedback: 'off',
  watchman: { enabled: false, everyMin: 10, fix: 'kit-owned' },
  tokenWeights: {},
}
/** The 34 lines of 1.7.0, which stay as they were and come first. */
const LINES_17 = [
  ...OFF_LINES,
  'fullCheck.timeoutMinutes: 240',
  'fullCheck.memoryMaxGb: not set',
  'fixLane.riskPaths: none',
  'localGate.lightBranches: none',
  'localGate.warnMinutes: not set',
  'standingServices: none',
  ...NEW_DEFAULT_LINES,
  ...STORY_DEFAULT_LINES,
  ...WORKERS_DEFAULT_LINES,
  ...BROKER_DEFAULT_LINES,
]
/** The line of the approvals keys of 1.8.1 when none is set: printed last (story 107.1, DW-6). */
const APPROVALS_DEFAULT_LINE = 'approvals: on when the kit lock holds approvalsExempt, off when it has none (approvals.since not set); story branches story/{story}-*'
const DEFAULT_LINES = [...LINES_17, ...AFTER_17_LINES, APPROVALS_DEFAULT_LINE]
/** The settings of 1.7.0 when none is set: no 1.8.0 value in it, and every value of it still as it was. */
const DEFAULTS_17 = {
  optIn: Object.fromEntries([...SWITCHES_14, ...NEW_SWITCHES].map((name) => [name, false])),
  fullCheck: { timeoutMinutes: 240, memoryMaxGb: null },
  fixLane: { riskPaths: [] },
  localGate: { lightBranches: [], warnMinutes: null },
  standingServices: [],
  ci: { expectedChecks: [] },
  judgeFiles: [],
  commands: { lint: null, typecheck: null, secrets: null, deps: null, storyDbUp: null, storyDbDown: null },
  qualityFloor: { exceptions: {}, baselines: [] },
  deps: { approvedFile: null },
  nightly: { window: null, maxLoad: 0.5, turn: 'full-run', branch: null },
  workers: { max: 4, maxLoad: 0.5 },
  broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'auto' },
  story: { companions: [] },
}
const DEFAULTS = {
  ...DEFAULTS_17,
  commands: { ...DEFAULTS_17.commands, ...KIT18_DEFAULTS.commands, unitAll: null, unitShared: null, keyChecks: null, ruleUnits: null }, // ruleUnits: story 112.20
  broker: { ...DEFAULTS_17.broker, ...KIT18_DEFAULTS.broker, stackHoldMinutes: 30 }, // story 111.1, and the three above
  reviewTiers: KIT18_DEFAULTS.reviewTiers,
  sizeLimit: KIT18_DEFAULTS.sizeLimit,
  kitFeedback: KIT18_DEFAULTS.kitFeedback,
  watchman: { ...KIT18_DEFAULTS.watchman, sessionIdleMinutes: 20 },
  tokenWeights: KIT18_DEFAULTS.tokenWeights,
  approvals: { since: null, storyBranch: 'story/{story}-*' },
  fullCheck: { ...DEFAULTS_17.fullCheck, timeScale: 'load', maxScale: 3, minShards: 6, cpuPerShard: 2, only: [] },
  ...KIT182_DEFAULTS,
  sessions: { mode: 'single' }, // story 109.1
  batchCheck: { targetMinutes: 10, mapMaxCommits: 60 }, // story 111.1
  guard: { warnAt: 0.5 }, context: { remindAt: 500000 }, alerts: { ownerPush: true }, // story 112.3 (R9)
  settingsSilenced: {},
  riskyPaths: {}, // story 112.20 (R27)
}
/** True when a fixture repo's layers hold guard: its checks.* are on by default (story 108.1). */
const hasGuard = (name) => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8')).layers.includes('guard')
/** The default lines of a fixture repo. */
const linesFor = (name) => DEFAULT_LINES.map((line) => (hasGuard(name) && line === KIT182_DEFAULT_LINES[0] ? GUARD_CHECKS_LINE : line))
/** The default settings of a fixture repo. */
const defaultsFor = (name) =>
  hasGuard(name) ? { ...DEFAULTS, checks: { ...DEFAULTS.checks, ready: true, batch: true, pr: true } } : DEFAULTS
/** The text of contract C4 in the settings contract. */
function c4() {
  const readme = readFileSync(CONTRACT, 'utf8')
  return readme.slice(readme.indexOf('### C4.'), readme.indexOf('### C5.'))
}

/**
 * Both ends of each range of characters the script hides (its HIDDEN set), and the characters beside each
 * range, which it must print as they are and allow in a pattern.
 */
const HIDDEN_RANGES = [
  [0x00, 0x1f], [0x7f, 0x9f], [0x61c, 0x61c], [0x200e, 0x200f], [0x2028, 0x2029], [0x202a, 0x202e], [0x2066, 0x2069],
]
const isHidden = (code) => HIDDEN_RANGES.some(([first, last]) => code >= first && code <= last)
const hiddenIn = (first, last) => Array.from({ length: last - first + 1 }, (_, i) => first + i)
const BESIDE_HIDDEN = HIDDEN_RANGES.flatMap(([first, last]) => [first - 1, last + 1]).filter((code) => code > 0 && !isHidden(code))
const rangeName = (first, last) => `U+${first.toString(16)} to U+${last.toString(16)}`

const ALL_ON = Object.fromEntries([...SWITCHES_14, ...NEW_SWITCHES].map((name) => [name, true]))
/** The commands of 1.8.5 (story 111.1). */
const COMMANDS_185 = ['unitAll', 'unitShared', 'keyChecks', 'ruleUnits'] // ruleUnits: story 112.20
/** An exception to the quality floor with every field, good (story 101.1). */
const EXCEPTION = { reason: 'the linter is added in epic 102', approvedBy: 'the owner', date: '2026-12-04', reviewBy: '2027-01-04' }
const EVERYTHING = {
  optIn: ALL_ON,
  fullCheck: { timeoutMinutes: 30, memoryMaxGb: 16, timeScale: 'fixed', maxScale: 2.5, // the last two: story 108.1
    minShards: 8, cpuPerShard: 3, only: ['npm run e2e*'] }, // story 111.1
  fixLane: { riskPaths: ['src/auth/**', '**/*.sql'] },
  localGate: { lightBranches: ['docs/*', 'chore-*'], warnMinutes: 20 },
  standingServices: [{ port: 5432, name: 'database', stack: 'main-db' }, { port: 8080, name: 'proxy' }],
  ci: { expectedChecks: ['build', { name: 'test', appId: 15368 }, { context: 'local-verify' }] },
  judgeFiles: ['tests/**', '.saen/*.mjs'],
  commands: {
    lint: 'npm run lint', typecheck: 'npx tsc --noEmit', secrets: 'gitleaks detect', deps: 'npm audit',
    storyDbUp: 'scripts/db.sh up {story} {port}', storyDbDown: 'scripts/db.sh down {story} {port}',
    stackUp: 'scripts/stack.sh up {stack}', stackDown: 'scripts/stack.sh down {stack} {stack}',
    stackReset: 'scripts/stack.sh reset {stack}', stackDoctor: 'scripts/stack.sh doctor',
    unitAll: 'npm test', unitShared: 'npm run test:shared', keyChecks: 'npm run e2e:key', // story 111.1
    ruleUnits: 'npm run test:rules', // story 112.20
  },
  qualityFloor: { exceptions: { secrets: EXCEPTION }, baselines: [{ file: 'eslint-baseline.json', kind: 'eslint' }] },
  deps: { approvedFile: 'docs/approved-deps.json' },
  nightly: { window: '23:30-05:00', maxLoad: 0.75, turn: 'nightly.run', branch: 'release/next' },
  workers: { max: 8, maxLoad: 0.25 },
  broker: {
    reserveCpu: 0,
    reserveMemGb: 0.5,
    caps: 'off',
    stacks: { min: 1, max: 3, idleStopMin: 45, lean: false },
    idle: { reportMin: 5, stopMin: 10 },
    maxWall: { final: 120, nightly: 600 },
    psi: { holdAvg10: 5.5, disturbAvg10: 40 },
    commands: [{ pattern: 'npx playwright test', needs: 'stack,browser', quiet: ['db'] }, { pattern: 'docker compose up*', changes: 'ports' }],
    classCpu: { final: '2-8', release: 'half-3/4' },
    stackHoldMinutes: 45, // story 111.1
  },
  story: { companions: ['docs/generated/**', '**/*.snap.txt'] },
  reviewTiers: { tierA: ['kit/**', 'src/auth/**'], rules: ['docs/**'] },
  sizeLimit: { lines: 500, warnAt: 0.8, include: ['src/**/*.{ts,tsx}', 'lib/*.py'], baseline: 'config/size.json' },
  kitFeedback: 'form',
  watchman: { enabled: true, everyMin: 30, fix: 'all', sessionIdleMinutes: 45 },
  tokenWeights: {
    sonnet: { in: 1, out: 5, cacheRead: 0.1, cacheWrite: 1.25 },
    'opus-4.5': { in: 5, out: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  },
  approvals: { since: '2026-12-01', storyBranch: 'build/{story}-*' }, // story 107.1
  checks: { ready: true, batch: false, pr: true, testFiles: ['e2e/**/*.ts'], batchWorkers: 8 }, // story 108.1, 112.3
  drift: { allow: ['CLAUDE.md:ai-trailer'] },
  sessions: { mode: 'pair' }, // story 109.1
  batchCheck: { targetMinutes: 15, mapMaxCommits: 30 }, // story 111.1
  guard: { warnAt: 0.4 }, context: { remindAt: 400000 }, alerts: { ownerPush: false }, // story 112.3 (R9)
  settingsSilenced: { 'commands.sqlCheck': 'this repo has no database' },
  riskyPaths: { auth: ['src/auth/**'] }, // story 112.20
}
/** Every switch asked for, and valid: whatever breaks next to it must turn all of them off. */
const ON = {
  optIn: ALL_ON,
  fixLane: { riskPaths: ['**'] },
  ci: { expectedChecks: ['build'] },
  judgeFiles: ['**'],
  deps: { approvedFile: 'deps.json' },
  nightly: { window: '01:00-05:00' },
}

/** `check` says that the settings are in error, names what is wrong, and prints nothing on stdout. */
function expectCheckFails(dir, args, needle, env = {}) {
  const checked = optIn(dir, ['check', ...args], env)
  expect(checked, 'the settings are bad').toMatchObject({ status: 1, stdout: '' })
  expect(checked.stderr).toContain('opt-in: the settings are in error')
  expect(checked.stderr).toContain(needle)
}

function expectError(dir, args, needle, env = {}) {
  const shown = optIn(dir, ['show', ...args], env)
  expect(shown.status, shown.stderr).toBe(1)
  expect(shown.stdout.split('\n').slice(0, OFF_LINES.length)).toEqual(OFF_LINES)
  // every switch is off; broker.stacks.lean is a value, and its default is on (story 106.5)
  expect(shown.stdout).not.toMatch(/^(?:optIn|watchman\.enabled)[^:\n]*: on$/m)
  expect(shown.stdout.trimEnd().split('\n').slice(-AFTER_17_LINES.length - 1, -1)).toEqual(AFTER_17_LINES)
  expect(shown.stderr).toContain(needle)
  expectCheckFails(dir, args, needle, env)
}

// ── DW-1 ─────────────────────────────────────────────────────────────────────

describe('off by default (DW-1)', () => {
  it.each(REPOS)("%s's settings: every switch off, exit 0", (name) => {
    const text = readFileSync(join(FIXTURES, `${name}.json`), 'utf8')
    for (const key of ['optIn', 'fullCheck', 'fixLane', 'localGate', 'standingServices', 'ci', 'judgeFiles', 'qualityFloor', 'deps', 'nightly']) {
      expect(JSON.parse(text)).not.toHaveProperty(key)
    }
    for (const key of ['lint', 'typecheck', 'secrets', 'deps']) expect(JSON.parse(text).commands).not.toHaveProperty(key)
    const dir = repo(text)
    const commit = commitAll(dir)
    for (const args of [[], ['--commit', commit]]) {
      const shown = optIn(dir, ['show', ...args])
      expect(shown).toEqual({ status: 0, stdout: `${linesFor(name).join('\n')}\n`, stderr: '' })
      expect(optIn(dir, ['check', ...args])).toMatchObject({ status: 0, stderr: '' })
    }
  })

  it('empty groups are the same as missing ones', () => {
    const dir = repo(withKeys({ optIn: {}, fullCheck: {}, fixLane: {}, localGate: {}, standingServices: [] }))
    expect(optIn(dir, ['show'])).toEqual({ status: 0, stdout: `${DEFAULT_LINES.join('\n')}\n`, stderr: '' })
  })

  it('every key set: show prints each value and the reader returns each one', () => {
    const dir = repo(withKeys(EVERYTHING))
    expect(optIn(dir, ['show'])).toEqual({
      status: 0,
      stdout: [
        ...[...SWITCHES_14, ...NEW_SWITCHES].map((name) => `optIn.${name}: on`),
        'fullCheck.timeoutMinutes: 30',
        'fullCheck.memoryMaxGb: 16',
        'fixLane.riskPaths: ["src/auth/**","**/*.sql"]',
        'localGate.lightBranches: ["docs/*","chore-*"]',
        'localGate.warnMinutes: 20',
        'standingServices: [{"port":5432,"name":"database","stack":"main-db"},{"port":8080,"name":"proxy"}]',
        'ci.expectedChecks: ["build",{"name":"test","appId":15368},{"context":"local-verify"}]',
        'judgeFiles: ["tests/**",".saen/*.mjs"]',
        'commands.lint: npm run lint',
        'commands.typecheck: npx tsc --noEmit',
        'commands.secrets: gitleaks detect',
        'commands.deps: npm audit',
        `qualityFloor.exceptions: {"secrets":${JSON.stringify(EXCEPTION)}}`,
        'qualityFloor.baselines: [{"file":"eslint-baseline.json","kind":"eslint"}]',
        'deps.approvedFile: docs/approved-deps.json',
        'nightly.window: 23:30-05:00',
        'nightly.maxLoad: 0.75',
        'nightly.turn: nightly.run',
        'nightly.branch: release/next',
        'story.companions: ["docs/generated/**","**/*.snap.txt"]',
        'workers.max: 8',
        'workers.maxLoad: 0.25',
        'broker.reserveCpu: 0',
        'broker.reserveMemGb: 0.5',
        'broker.caps: off',
        'broker.stacks.min: 1',
        'broker.stacks.max: 3',
        'broker.stacks.idleStopMin: 45',
        'broker.stacks.lean: off',
        'broker.idle.reportMin: 5',
        'broker.idle.stopMin: 10',
        'broker.maxWall: {"final":120,"nightly":600}',
        'broker.psi.holdAvg10: 5.5',
        'broker.psi.disturbAvg10: 40',
        `broker.commands: ${JSON.stringify(EVERYTHING.broker.commands)}`,
        'commands.stackUp: scripts/stack.sh up {stack}',
        'commands.stackDown: scripts/stack.sh down {stack} {stack}',
        'commands.stackReset: scripts/stack.sh reset {stack}',
        'commands.stackDoctor: scripts/stack.sh doctor',
        'reviewTiers.tierA: ["kit/**","src/auth/**"]',
        'reviewTiers.rules: ["docs/**"]',
        'sizeLimit.lines: 500',
        'kitFeedback: form',
        'watchman.enabled: on',
        'watchman.everyMin: 30',
        'watchman.fix: all',
        `tokenWeights: ${JSON.stringify(EVERYTHING.tokenWeights)}`,
        'checks: ready on, batch off, pr on',
        'checks.testFiles: 1 patterns',
        'fullCheck.timeScale: fixed (max 2.5)',
        'watchman.sessionIdleMinutes: 45',
        'drift.allow: 1 entries',
        'sessions.mode: pair (not enforced: no guard layer)',
        // story 111.1
        'commands.unitAll: npm test',
        'commands.unitShared: npm run test:shared',
        'commands.keyChecks: npm run e2e:key',
        'commands.ruleUnits: npm run test:rules', // story 112.20
        'batchCheck.targetMinutes: 15',
        'batchCheck.mapMaxCommits: 30',
        'fullCheck.minShards: 8',
        'fullCheck.cpuPerShard: 3',
        'fullCheck.only: ["npm run e2e*"]',
        'broker.stackHoldMinutes: 45',
        'batchWorkers: 8', 'guard.warnAt: 0.4', 'context.remindAt: 400000', 'alerts.ownerPush: false', // story 112.3
        'riskyPaths: {"auth":["src/auth/**"]}', // story 112.20
        'settingsSilenced.commands.sqlCheck: this repo has no database',
        'approvals: on from 2026-12-01; story branches build/{story}-*',
        '',
      ].join('\n'),
      stderr: '',
    })
    expect(api(dir, 'm.readWorkTreeSettings()')).toEqual({ ok: true, errors: [], settings: EVERYTHING })
  })

  it('each switch turns on alone', () => {
    for (const name of ['runLedger', 'agentLimits', 'localGate']) {
      const dir = repo(withKeys({ optIn: { [name]: true } }))
      expect(api(dir, 'm.readWorkTreeSettings()').settings.optIn).toEqual({ ...DEFAULTS.optIn, [name]: true })
    }
    const dir = repo(withKeys({ optIn: { fixLane: true }, fixLane: { riskPaths: ['**'] } }))
    expect(api(dir, 'm.readWorkTreeSettings()').settings.optIn).toEqual({ ...DEFAULTS.optIn, fixLane: true })
  })

  it('a missing memoryMaxGb is null ("not set") beside a timeout that is set', () => {
    const dir = repo(withKeys({ fullCheck: { timeoutMinutes: 5 } }))
    expect(api(dir, 'm.readWorkTreeSettings()').settings.fullCheck).toEqual({ timeoutMinutes: 5, memoryMaxGb: null, timeScale: 'load', maxScale: 3,
      minShards: 6, cpuPerShard: 2, only: [] }) // the last three: story 111.1
  })
})

// ── DW-2 ─────────────────────────────────────────────────────────────────────

const limit = (key, value) => ({ fullCheck: { [key]: value } })
const paths = (riskPaths) => ({ fixLane: { riskPaths } })
const service = (entry) => ({ standingServices: [{ port: 1, name: 'good' }, entry] })
const gate = (keys) => ({ localGate: keys })

/** Bad new values: what is bad, the keys to add, and the key the error must name. */
const BAD = [
  ['optIn is null', { optIn: null }, 'optIn'],
  ['optIn is a list', { optIn: [] }, 'optIn'],
  ['optIn is true', { optIn: true }, 'optIn'],
  ['runLedger is the text "true"', { optIn: { runLedger: 'true' } }, 'optIn.runLedger'],
  ['runLedger is 1', { optIn: { runLedger: 1 } }, 'optIn.runLedger'],
  ['fixLane is null', { optIn: { fixLane: null } }, 'optIn.fixLane'],
  ['agentLimits is the text "false"', { optIn: { agentLimits: 'false' } }, 'optIn.agentLimits'],
  ['a typo: optIn.runledger', { optIn: { runledger: true } }, 'optIn.runledger'],
  ['a name every object has: optIn.constructor', { optIn: { constructor: true } }, 'optIn.constructor'],
  ['a name every object has: optIn.toString', { optIn: { toString: true } }, 'optIn.toString'],
  ['a typo at the top level: optin', { optin: { runLedger: true } }, 'optin'],
  ['a typo at the top level: standingservices', { standingservices: [] }, 'standingservices'],
  ['a dotted key at the top level', { 'optIn.runLedger': true }, 'optIn.runLedger'],
  ['a switch at the top level', { runLedger: true }, 'runLedger'],
  ...['opt-in', 'opt_in', 'optIns', 'standingService', 'standing-services', 'fixlanes', 'fullChecks'].map(
    (name) => [`a near miss at the top level: ${name}`, { [name]: {} }, name],
  ),
  ['a space after a name at the top level', { 'optIn ': { runLedger: true } }, 'optIn '],
  ['fullCheck is a number', { fullCheck: 240 }, 'fullCheck'],
  ['an unknown key: fullCheck.timeout', limit('timeout', 5), 'fullCheck.timeout'],
  ...[0, 721, 1.5, '240', -1, null, true].map((v) => [
    `timeoutMinutes ${JSON.stringify(v)}`,
    limit('timeoutMinutes', v),
    'fullCheck.timeoutMinutes',
  ]),
  ...[0, 1025, 1.5, '16', -1, null, true].map((v) => [
    `memoryMaxGb ${JSON.stringify(v)}`,
    limit('memoryMaxGb', v),
    'fullCheck.memoryMaxGb',
  ]),
  ['fixLane is a list', { fixLane: ['src/**'] }, 'fixLane'],
  ['an unknown key: fixLane.riskpaths', { fixLane: { riskpaths: ['src/**'] } }, 'fixLane.riskpaths'],
  ['optIn.fixLane on, no fixLane', { optIn: { fixLane: true } }, 'fixLane.riskPaths'],
  ['optIn.fixLane on, no riskPaths', { optIn: { fixLane: true }, fixLane: {} }, 'fixLane.riskPaths'],
  ['riskPaths is empty', paths([]), 'fixLane.riskPaths'],
  ['riskPaths is null', paths(null), 'fixLane.riskPaths'],
  ['riskPaths is text', paths('src/**'), 'fixLane.riskPaths'],
  ['riskPaths is an object', paths({ 0: 'src/**', length: 1 }), 'fixLane.riskPaths'],
  ['riskPaths has 101 patterns', paths(Array.from({ length: 101 }, (_, i) => `src/${i}`)), 'fixLane.riskPaths'],
  ['riskPaths holds a number', paths(['src/**', 7]), 'fixLane.riskPaths[1]'],
  ...['../x', '/x', '!x', 'a/**b', 'a//b'].map((p) => [
    `riskPaths holds ${p}`,
    paths(['src/**', p]),
    'fixLane.riskPaths[1]',
  ]),
  ['standingServices is an object', { standingServices: {} }, 'standingServices'],
  ['standingServices is null', { standingServices: null }, 'standingServices'],
  ['a service is a number', service(5432), 'standingServices[1]'],
  ['a service is null', service(null), 'standingServices[1]'],
  ['a service has no port', service({ name: 'x' }), 'standingServices[1].port'],
  ...[0, 65536, 1.5, '5432', -1].map((v) => [
    `a service's port is ${JSON.stringify(v)}`,
    service({ port: v, name: 'x' }),
    'standingServices[1].port',
  ]),
  ['a service has no name', service({ port: 2 }), 'standingServices[1].name'],
  ['a service has a blank name', service({ port: 2, name: ' ' }), 'standingServices[1].name'],
  ["a service's stack is a number", service({ port: 2, name: 'x', stack: 3 }), 'standingServices[1].stack'],
  ["a service's stack is null", service({ port: 2, name: 'x', stack: null }), 'standingServices[1].stack'],
  ["a service's stack is empty", service({ port: 2, name: 'x', stack: '' }), 'standingServices[1].stack'],
  ...[
    ' ', ' a', 'a ', 'a b', '-a', '.a', '_a', 'a'.repeat(65), 'é', 'dbé', 'db\u212a', 'a\n', '\na', 'a\nb', 'a/b', 'a:b', true, ['a'], {},
  ].map((v) => [
    `a service's stack is ${JSON.stringify(v)}`,
    service({ port: 2, name: 'x', stack: v }),
    'standingServices[1].stack',
  ]),
  ['a service has an unknown key', service({ port: 2, name: 'x', Stack: 'y' }), 'standingServices[1].Stack'],
  // story 100.7 (DW-9): the local gate's switch and group
  ['localGate is the text "true"', { optIn: { localGate: 'true' } }, 'optIn.localGate'],
  ['localGate is 1', { optIn: { localGate: 1 } }, 'optIn.localGate'],
  ['a typo: optIn.localgate', { optIn: { localgate: true } }, 'optIn.localgate'],
  ['the localGate group is a list', { localGate: ['main'] }, 'localGate'],
  ['the localGate group is true', { localGate: true }, 'localGate'],
  ['an unknown key: localGate.lightbranches', gate({ lightbranches: ['docs/*'] }), 'localGate.lightbranches'],
  ['an unknown key: localGate.warnMinute', gate({ warnMinute: 5 }), 'localGate.warnMinute'],
  ['lightBranches is empty', gate({ lightBranches: [] }), 'localGate.lightBranches'],
  ['lightBranches is null', gate({ lightBranches: null }), 'localGate.lightBranches'],
  ['lightBranches is text', gate({ lightBranches: 'docs/*' }), 'localGate.lightBranches'],
  ['lightBranches has 101 patterns', gate({ lightBranches: Array.from({ length: 101 }, (_, i) => `b${i}`) }), 'localGate.lightBranches'],
  ['lightBranches holds a number', gate({ lightBranches: ['docs/*', 7] }), 'localGate.lightBranches[1]'],
  ...['', 'a b', 'docs/**', '**', '-x', 'a/-x', 'x~1', 'x^', 'a:b', '/x', '!x', '../x', 'a//b', 'a?', 'a[b]', 'a{b}', 'a\nb', 'a\tb', '*a*a*a*b'].map((p) => [
    `lightBranches holds ${JSON.stringify(p)}`,
    gate({ lightBranches: ['docs/*', p] }),
    'localGate.lightBranches[1]',
  ]),
  ...[0, 721, 1.5, '20', -1, null, true, []].map((v) => [
    `warnMinutes ${JSON.stringify(v)}`,
    gate({ warnMinutes: v }),
    'localGate.warnMinutes',
  ]),
  ...['localgate', 'local-gate', 'localGates', 'LOCAL_GATE', 'lightBranches', 'warnMinutes', 'localGate.warnMinutes'].map(
    (name) => [`a near miss or a key in the wrong place at the top level: ${name}`, { [name]: {} }, name],
  ),
]

// ── story 101.1: the bad values of the 1.5 keys (its Break-it list) ─────────

/** The repo's own commands, with `extra` added: today's scripts still find commands.verifyPr. */
const cmds = (extra) => ({ commands: { ...withKeys().commands, ...extra } })
const exceptions = (value) => ({ qualityFloor: { exceptions: value } })
const exception = (fields) => exceptions({ lint: { ...EXCEPTION, ...fields } })
const without = (field) => {
  const rest = { ...EXCEPTION }
  delete rest[field]
  return exceptions({ lint: rest })
}
const baselines = (value) => ({ qualityFloor: { baselines: value } })
const baseline = (entry) => baselines([{ file: 'good.json', kind: 'lines' }, entry])
const expected = (value) => ({ ci: { expectedChecks: value } })
const nightly = (keys) => ({ nightly: { window: '01:00-05:00', ...keys } })

/** Bad 1.5 values: what is bad, the keys to add, and the key the error must name (story 101.1, DW-3). */
const NEW_BAD = [
  ...NEW_SWITCHES.flatMap((name) => [
    [`optIn.${name} is the text "true"`, { optIn: { [name]: 'true' } }, `optIn.${name}`],
    [`optIn.${name} is 1`, { optIn: { [name]: 1 } }, `optIn.${name}`],
    [`optIn.${name} is null`, { optIn: { [name]: null } }, `optIn.${name}`],
  ]),
  ['a typo: optIn.checksran', { optIn: { checksran: true } }, 'optIn.checksran'],
  // commands
  ...['eslint . {story}', 'eslint . {port}', '\u0007', 'a\nb', ' ', 'x'.repeat(4001), 42, ['eslint'], null, {}, true].map((v) => [
    `commands.lint is ${JSON.stringify(v).slice(0, 40)}`,
    cmds({ lint: v }),
    'commands.lint',
  ]),
  ['commands.typecheck is 0', cmds({ typecheck: 0 }), 'commands.typecheck'],
  ['commands.secrets is blank', cmds({ secrets: '\t' }), 'commands.secrets'],
  ['commands.deps holds a direction mark', cmds({ deps: 'npm audit‮' }), 'commands.deps'],
  ...['Lint', 'typeCheck', 'type-check', 'type_check', 'secret', 'dep', 'LINTS', 'lint.x'].map((key) => [
    `a near miss under commands: ${key}`,
    cmds({ [key]: 'x' }),
    `commands.${key}`,
  ]),
  // qualityFloor.exceptions
  ['qualityFloor is a list', { qualityFloor: [] }, 'qualityFloor'],
  ['an unknown key: qualityFloor.exception', { qualityFloor: { exception: {} } }, 'qualityFloor.exception'],
  ['exceptions is a list', exceptions([]), 'qualityFloor.exceptions'],
  ['exceptions is null', exceptions(null), 'qualityFloor.exceptions'],
  ['exceptions is text', exceptions('lint'), 'qualityFloor.exceptions'],
  ...['tests', '__proto__', 'constructor', 'Lint', 'lints', 'toString'].map((key) => [
    `an exception for ${key}`,
    exceptions({ [key]: EXCEPTION }),
    `qualityFloor.exceptions.${key}`,
  ]),
  ['an exception is a list', exceptions({ lint: [] }), 'qualityFloor.exceptions.lint'],
  ['an exception is null', exceptions({ lint: null }), 'qualityFloor.exceptions.lint'],
  ['an exception has an extra field', exception({ ownerSigned: true }), 'qualityFloor.exceptions.lint.ownerSigned'],
  ...['reason', 'approvedBy', 'date', 'reviewBy'].map((field) => [`an exception has no ${field}`, without(field), `qualityFloor.exceptions.lint.${field}`]),
  ['approvedBy is blank', exception({ approvedBy: '  ' }), 'qualityFloor.exceptions.lint.approvedBy'],
  ['approvedBy has 101 characters', exception({ approvedBy: 'x'.repeat(101) }), 'qualityFloor.exceptions.lint.approvedBy'],
  ['approvedBy is a number', exception({ approvedBy: 7 }), 'qualityFloor.exceptions.lint.approvedBy'],
  ['approvedBy holds a line break', exception({ approvedBy: 'a\nb' }), 'qualityFloor.exceptions.lint.approvedBy'],
  ['reason is empty', exception({ reason: '' }), 'qualityFloor.exceptions.lint.reason'],
  ['reason has 501 characters', exception({ reason: 'x'.repeat(501) }), 'qualityFloor.exceptions.lint.reason'],
  ...['date', 'reviewBy'].flatMap((field) =>
    ['2026-02-30', '2026-2-3', '20261204', '2026-12-04T00:00', '2026-13-01', '2026-00-10', 20261204, null].map((v) => [
      `an exception's ${field} is ${JSON.stringify(v)}`,
      exception(field === 'date' ? { date: v, reviewBy: '2099-01-01' } : { [field]: v }),
      `qualityFloor.exceptions.lint.${field}`,
    ]),
  ),
  ['reviewBy is the day before date', exception({ date: '2026-12-04', reviewBy: '2026-12-03' }), 'qualityFloor.exceptions.lint.reviewBy'],
  // qualityFloor.baselines
  ['baselines is an object', baselines({}), 'qualityFloor.baselines'],
  ['baselines is empty', baselines([]), 'qualityFloor.baselines'],
  ['baselines has 101 entries', baselines(Array.from({ length: 101 }, (_, i) => ({ file: `b${i}.json`, kind: 'count' }))), 'qualityFloor.baselines'],
  ['a baseline is text', baseline('x.json'), 'qualityFloor.baselines[1]'],
  ['a baseline has no kind', baseline({ file: 'x.json' }), 'qualityFloor.baselines[1].kind'],
  ['a baseline has no file', baseline({ kind: 'eslint' }), 'qualityFloor.baselines[1].file'],
  ['a baseline of kind sarif', baseline({ file: 'x.json', kind: 'sarif' }), 'qualityFloor.baselines[1].kind'],
  ...['../x.json', '/etc/x', '*.json', 'a//b', 'a/**', '', 7].map((file) => [
    `a baseline's file is ${JSON.stringify(file)}`,
    baseline({ file, kind: 'eslint' }),
    'qualityFloor.baselines[1].file',
  ]),
  ['a baseline has an extra field', baseline({ file: 'x.json', kind: 'eslint', note: 'x' }), 'qualityFloor.baselines[1].note'],
  ['the same baseline file twice', baseline({ file: 'good.json', kind: 'count' }), 'qualityFloor.baselines[1].file'],
  // nightly
  ['nightly is a list', { nightly: [] }, 'nightly'],
  ['an unknown key: nightly.windows', nightly({ windows: '01:00-02:00' }), 'nightly.windows'],
  ...['24:00-05:00', '1:00-5:00', '01:00-01:00', '01:00 - 05:00', '01:00-05:00\n', '01:60-05:00', '01:00-05:00-06:00', '', 100].map((v) => [
    `nightly.window is ${JSON.stringify(v)}`,
    nightly({ window: v }),
    'nightly.window',
  ]),
  ...[0, -1, 1025, '2', true, null, []].map((v) => [`nightly.maxLoad is ${JSON.stringify(v)}`, nightly({ maxLoad: v }), 'nightly.maxLoad']),
  ...['', '.', '..', 'a b', '../x', 'x'.repeat(65), 'a/b', 'é', 7, null].map((v) => [
    `nightly.turn is ${JSON.stringify(v)}`,
    nightly({ turn: v }),
    'nightly.turn',
  ]),
  ...['main*', '-x', 'a b', 'a~1', 'a:b', '', 'a/**', null, 7].map((v) => [
    `nightly.branch is ${JSON.stringify(v)}`,
    nightly({ branch: v }),
    'nightly.branch',
  ]),
  // workers (story 102.4, DW-2)
  ...[0, 9, 4.5, '4', null, true].map((v) => [`workers.max is ${JSON.stringify(v)}`, { workers: { max: v } }, 'workers.max']),
  ...[0, -0.1, 1.01, '0.5'].map((v) => [`workers.maxLoad is ${JSON.stringify(v)}`, { workers: { maxLoad: v } }, 'workers.maxLoad']),
  ['an unknown key: workers.maxx', { workers: { maxx: 5 } }, 'workers.maxx'],
  ['workers is a list', { workers: [8] }, 'workers'],
  // judgeFiles and deps
  ...[['../x'], ['/etc/passwd'], ['!a'], [], Array.from({ length: 101 }, (_, i) => `f${i}`), 'tests/**', null, {}].map((v) => [
    `judgeFiles is ${JSON.stringify(v).slice(0, 40)}`,
    { judgeFiles: v },
    Array.isArray(v) && v.length === 1 ? 'judgeFiles[0]' : 'judgeFiles',
  ]),
  ['deps is text', { deps: 'deps.json' }, 'deps'],
  ['an unknown key: deps.approvedFiles', { deps: { approvedFiles: 'x.json' } }, 'deps.approvedFiles'],
  ...['deps/*.json', '../approved.json', '/approved.json', '', 7, ['a.json']].map((v) => [
    `deps.approvedFile is ${JSON.stringify(v)}`,
    { deps: { approvedFile: v } },
    'deps.approvedFile',
  ]),
  // ci.expectedChecks
  ['ci is a list', { ci: ['build'] }, 'ci'],
  ['an unknown key: ci.expectedCheck', { ci: { expectedCheck: ['build'] } }, 'ci.expectedCheck'],
  ['expectedChecks is empty', expected([]), 'ci.expectedChecks'],
  ['expectedChecks is text', expected('build'), 'ci.expectedChecks'],
  ['expectedChecks has 101 entries', expected(Array.from({ length: 101 }, (_, i) => `c${i}`)), 'ci.expectedChecks'],
  ['a check name twice', expected(['build', 'build']), 'ci.expectedChecks[1]'],
  ['a check name twice, once with an app id', expected(['build', { name: 'build', appId: 1 }]), 'ci.expectedChecks[1].name'],
  ['a check name twice, both with app ids', expected([{ name: 'b', appId: 1 }, { name: 'b', appId: 2 }]), 'ci.expectedChecks[1].name'],
  ['an empty check name', expected(['']), 'ci.expectedChecks[0]'],
  ['a blank check name', expected([' ']), 'ci.expectedChecks[0]'],
  ['a check name with a direction mark', expected(['a‮b']), 'ci.expectedChecks[0]'],
  ['a check name of 201 characters', expected(['x'.repeat(201)]), 'ci.expectedChecks[0]'],
  ['a check is a number', expected([7]), 'ci.expectedChecks[0]'],
  ['a check is null', expected([null]), 'ci.expectedChecks[0]'],
  ['a check with name and context', expected([{ name: 'x', context: 'y' }]), 'ci.expectedChecks[0]'],
  ['a check with only an app id', expected([{ appId: 1 }]), 'ci.expectedChecks[0]'],
  ['a check with only a name', expected([{ name: 'x' }]), 'ci.expectedChecks[0]'],
  ['a check with app id 0', expected([{ name: 'x', appId: 0 }]), 'ci.expectedChecks[0].appId'],
  ['a check with app id 2147483648', expected([{ name: 'x', appId: 2147483648 }]), 'ci.expectedChecks[0].appId'],
  ['a check with app id 1.5', expected([{ name: 'x', appId: 1.5 }]), 'ci.expectedChecks[0].appId'],
  ['a check with app id "15368"', expected([{ name: 'x', appId: '15368' }]), 'ci.expectedChecks[0].appId'],
  ['a context with an extra key', expected([{ context: 'x', extra: 1 }]), 'ci.expectedChecks[0]'],
  ['a context twice', expected([{ context: 's' }, { context: 's' }]), 'ci.expectedChecks[1].context'],
  ['a blank context', expected([{ context: ' ' }]), 'ci.expectedChecks[0].context'],
  ['a name with app id that is blank', expected([{ name: '', appId: 1 }]), 'ci.expectedChecks[0].name'],
  // near misses of the new names at the top level
  ...['command', 'qualityfloor', 'judge-files', 'Nightly', 'CI', 'expectedChecks', 'approvedFile', 'maxLoad', 'checksRan', 'commands.verifyPr'].map(
    (name) => [`a near miss or a key in the wrong place at the top level: ${name}`, { [name]: {} }, name],
  ),
]

/** `bad` on top of every switch turned on, so a switch that stays on is seen. */
function besideOn(bad) {
  const out = { ...ON, ...bad }
  const asked = bad.optIn
  // a bad switch keeps its good neighbours on; a switch that needs riskPaths keeps the bad riskPaths
  if (asked && typeof asked === 'object' && !Array.isArray(asked)) out.optIn = { ...ALL_ON, ...asked }
  if (asked && typeof asked === 'object' && 'fixLane' in asked && asked.fixLane === true && !('fixLane' in bad)) delete out.fixLane
  return out
}

describe('bad settings (DW-2)', () => {
  it('the settings these cases break are good: every switch is on', () => {
    expect(api(repo(withKeys(ON)), 'm.readWorkTreeSettings()')).toMatchObject({ ok: true, settings: { optIn: ALL_ON } })
  })

  it.each(BAD)('%s: every switch off, exit 1, the key is named', (_, bad, key) => {
    const dir = repo(withKeys(besideOn(bad)))
    expectError(dir, [], `${key}:`)
    const reading = api(dir, 'm.readWorkTreeSettings()')
    expect(reading).toMatchObject({ ok: false, settings: DEFAULTS })
    expect(reading.errors.join('\n')).toContain(`${key}:`)
  })

  const NAMES = [
    'optIn', 'fullCheck', 'fixLane', 'standingServices', 'localGate', 'runLedger', 'agentLimits', 'timeoutMinutes', 'memoryMaxGb',
    'riskPaths', 'lightBranches', 'warnMinutes',
  ]
  it.each(NAMES)('every near miss of %s at the top level is an error that names it', (name) => {
    const other = name.endsWith('s') ? name.slice(0, -1) : `${name}s` // the singular or the plural
    const keys = [name, other].flatMap((form) => {
      const words = form.split(/(?=[A-Z])/)
      const joined = ['-', '_', ' ', '.', '/', ''].flatMap((by) => [words.join(by), words.join(by).toLowerCase()])
      return [...joined, words.join('_').toUpperCase(), form.toUpperCase(), ` ${form}`, `${form}\u00a0`, `_${form}`, `${form}:`, `x.${form}.y`]
    })
    const near = [...new Set(keys)].filter((key) => !NAMES.slice(0, 5).includes(key))
    expect(near.length).toBeGreaterThan(20)
    const { ok, errors } = api(repo(withKeys(Object.fromEntries(near.map((key) => [key, {}])))), 'm.readWorkTreeSettings()')
    expect(ok).toBe(false)
    expect(errors.map((error) => error.split(': unknown key')[0]).sort()).toEqual([...near].sort())
  })

  it('no other top-level key is an error: those of the four repos, of contract C4, and names that share a word', () => {
    const texts = REPOS.map((n) => readFileSync(join(FIXTURES, `${n}.json`), 'utf8'))
    const inC4 = /```json\n([^]*?)```/.exec(c4())?.[1] ?? ''
    const real = [...texts, inC4].flatMap((text) => Object.keys(JSON.parse(text)))
    expect(new Set(real)).toEqual(
      new Set([
        'schemaVersion', 'layers', 'exclude', 'integrationBranch', 'worktreeRoot', 'commands', 'productRules',
        'productConstitution', 'storyProductSections',
      ]),
    )
    const harmless = [
      '', ' ', '.', '..', '-', '_', '//', 's', 'S', '$schema', '$comment', 'notes', 'version', 'x.y',
      'opt', 'in', 'ins', 'option', 'options', 'optional', 'optInNotes', 'noOptIn', 'optInss', 'full', 'check', 'checks',
      'fullCheckCommand', 'fix', 'fixes', 'lane', 'lanes', 'fixLaneOwner', 'service', 'services', 'standing', 'run', 'runs',
      'ledger', 'ledgers', 'runLedgerPath', 'agent', 'agents', 'limit', 'limits', 'timeout', 'timeouts', 'minutes', 'memory',
      'memoryGb', 'risk', 'risks', 'path', 'paths', 'riskPathsFile', 'path.risk', 'é', 'constructor', 'toString',
      'local', 'gate', 'gates', 'light', 'branches', 'warn', 'localGateNotes', 'warnMinutesMax',
    ]
    const misspelled = ['fullChek', 'optln', 'fixLain'] // no letter is guessed: these are not caught
    const keys = Object.fromEntries([...real, ...harmless, ...misspelled].map((key) => [key, {}]))
    expect(optIn(repo({ ...keys, ...ON }), ['check'])).toMatchObject({ status: 0, stderr: '' })
  })

  it('every error is reported, not only the first', () => {
    const dir = repo(withKeys({ optIn: { runledger: true }, fullCheck: { timeoutMinutes: 0 }, standingServices: {} }))
    const { errors } = api(dir, 'm.readWorkTreeSettings()')
    expect(errors).toHaveLength(3)
  })

  it('the edges of each range are good values', () => {
    for (const keys of [
      { fullCheck: { timeoutMinutes: 1, memoryMaxGb: 1 }, standingServices: [{ port: 1, name: 'x' }] },
      { fullCheck: { timeoutMinutes: 720, memoryMaxGb: 1024 }, standingServices: [{ port: 65535, name: 'x' }] },
      { optIn: { fixLane: true }, ...paths(Array.from({ length: 100 }, (_, i) => `src/${i}`)) },
      // a stack id has 1 to 64 characters, and starts with a letter or a digit
      { standingServices: ['a', 'Z', '0', 'main-db', 'a_.-9', 'a-', 'a'.repeat(64), `9${'._-'.repeat(21)}`].map((stack) => ({ port: 1, name: 'x y', stack })) },
      paths(['**']), // riskPaths without the switch is checked and allowed
      gate({ lightBranches: Array.from({ length: 100 }, (_, i) => `b${i}`), warnMinutes: 1 }),
      gate({ lightBranches: ['main'], warnMinutes: 720 }),
      gate({ lightBranches: ['*a*a*b', 'x/*/*/*'] }), // at most 3 * in a pattern
    ]) {
      expect(optIn(repo(withKeys(keys)), ['check'])).toMatchObject({ status: 0, stderr: '' })
    }
  })

  it.each([
    ['no settings file', undefined, 'missing'],
    ['an empty file', '', 'not valid JSON'],
    ['broken JSON', '{ "optIn": { "runLedger": true }', 'not valid JSON'],
    ['a byte order mark', `﻿${JSON.stringify(withKeys(ON))}`, 'not valid JSON'],
    ['null', 'null', 'must be a JSON object'],
    ['a list', '[{ "optIn": { "runLedger": true } }]', 'must be a JSON object'],
    ['text', '"optIn"', 'must be a JSON object'],
    [
      'bytes that are not UTF-8',
      Buffer.concat([Buffer.from('{"optIn":{"runLedger":true},"x":"'), Buffer.from([0xff]), Buffer.from('"}')]),
      'not valid UTF-8',
    ],
    ['a file over 1 MiB', JSON.stringify({ ...ON, filler: 'x'.repeat(1024 * 1024) }), 'larger than'],
  ])('%s: every switch off, exit 1, on disk and in a commit', (_, content, needle) => {
    const dir = repo(content)
    expectError(dir, [], needle)
    const commit = commitAll(dir)
    put(dir, withKeys(ON)) // a good file on disk must not stand in for the commit's bad one
    expectError(dir, ['--commit', commit], needle)
  })

  const MIB = 1024 * 1024
  it.each([9 * 1024, MIB - 1, MIB])('a good settings file of %i bytes can be read, on disk and from a commit', (size) => {
    const empty = JSON.stringify({ ...withKeys(ON), filler: '' })
    const dir = repo(JSON.stringify({ ...withKeys(ON), filler: 'x'.repeat(size - empty.length) }))
    expect(statSync(join(dir, SETTINGS)).size).toBe(size)
    expect(api(dir, 'm.readWorkTreeSettings()')).toMatchObject({ ok: true, settings: { optIn: ALL_ON } })
    const commit = commitAll(dir)
    put(dir, '{')
    expect(api(dir, `m.readCommitSettings("${commit}")`)).toMatchObject({ ok: true, settings: { optIn: ALL_ON } })
  })

  // root can read every file whatever its mode, so as root there is nothing to test
  it.skipIf(process.getuid?.() === 0)('a settings file that cannot be read (mode 000) is an error (skipped only as root)', () => {
    const dir = repo(withKeys(ON))
    chmodSync(join(dir, SETTINGS), 0o000)
    expectError(dir, [], `${SETTINGS} cannot be read`)
  })

  it.each([
    ['a switch twice', '{"optIn":{"runLedger":false,"runLedger":true}}', 'runLedger'],
    ['a group twice', '{"optIn":{"runLedger":false},"optIn":{"runLedger":true}}', 'optIn'],
    ['a group twice, once escaped', '{"optIn":{"runLedger":false},"opt\\u0049n":{"runLedger":true}}', 'optIn'],
    ['riskPaths twice', '{"fixLane":{"riskPaths":["**"],"riskPaths":["docs/**"]}}', 'riskPaths'],
    ["a service's port twice", '{"standingServices":[{"port":1,"name":"}","port":2}]}', 'port'],
  ])('a new key given twice is an error, not "the last one wins": %s', (_, text, key) => {
    expectError(repo(text), [], `${key}: the key is there twice`)
  })

  // the same repeats, written in ways that a simpler reading of the text gets wrong. Each is good JSON
  // whose last value is a good one, so a repeat that is not seen would be used
  const REPEATS = [
    ['runLedger', (colon) => `"optIn":{"runLedger"${colon}false,"runLedger"${colon}true}`],
    ['optIn', (colon) => `"optIn"${colon}{"runLedger":false},"optIn"${colon}{"runLedger":true}`],
    ['timeoutMinutes', (colon) => `"fullCheck":{"timeoutMinutes"${colon}5,"timeoutMinutes"${colon}6}`],
    ['riskPaths', (colon) => `"fixLane":{"riskPaths"${colon}["a"],"riskPaths"${colon}["b"]}`],
    ['port', (colon) => `"standingServices":[{"port"${colon}1,"name":"x","port"${colon}2}]`],
  ]
  it.each(REPEATS)('a space, tab or line break before the colon does not hide a repeated %s', (key, keys) => {
    for (const colon of [' :', '\t:', '\n  :', '\r\n : ']) {
      const text = `{${keys(colon)}}`
      expect(JSON.parse(text)).toBeTypeOf('object')
      expectError(repo(text), [], `opt-in: ${key}: the key is there twice`)
    }
  })

  it.each(REPEATS)('an escaped quote or backslash earlier in the file does not hide a repeated %s', (key, keys) => {
    for (const before of ['"x":"\\""', '"x":"\\\\"', '"x":"\\\\\\""', '"x\\"":1', '"x":["{\\"","\\\\"]']) {
      const text = `{${before},${keys(':')}}`
      expect(JSON.parse(text)).toBeTypeOf('object')
      expectError(repo(text), [], `opt-in: ${key}: the key is there twice`)
    }
  })

  it.each([
    ['a key of another script, before optIn', '{"commands":{"a":1,"a":2},"layers":[],"layers":["core"],"optIn":{"runLedger":true}}'],
    ['a key of another script, after optIn', '{"optIn":{"runLedger":true},"commands":{"a":1,"a":2},"layers":[],"layers":["core"]}'],
    ['the same name in two services', '{"standingServices":[{"port":1,"name":"a"},{"port":2,"name":"{\\"a\\":"}]}'],
  ])('a repeat that is not of a new key is not an error: %s', (_, text) => {
    expect(optIn(repo(text), ['check'])).toMatchObject({ status: 0, stderr: '' })
  })

  it('__proto__ has no effect: not at the top level, and under a group it is an unknown key', () => {
    const top = repo('{"__proto__":{"optIn":{"runLedger":true},"runLedger":true},"constructor":{"prototype":{"runLedger":true}}}')
    expect(optIn(top, ['show'])).toEqual({ status: 0, stdout: `${DEFAULT_LINES.join('\n')}\n`, stderr: '' })
    for (const group of ['optIn', 'fullCheck', 'fixLane']) {
      const dir = repo(`{"${group}":{"__proto__":{"runLedger":true,"riskPaths":["a"]}}}`)
      expectError(dir, [], `${group}.__proto__:`)
    }
    const inService = repo('{"standingServices":[{"__proto__":{"port":1,"name":"x"}}]}')
    expectError(inService, [], 'standingServices[0].__proto__:')
    expectError(inService, [], 'standingServices[0].port:')
  })

  it('a control character or a direction mark is printed escaped: in a value, a bad value, and a key', () => {
    const raw = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f‮]/ // any but the newline that ends a line
    const named = optIn(repo(withKeys({ standingServices: [{ port: 1, name: 'a\u001b[2J\nb\u009b‮' }] })), ['show'])
    expect(named.status, named.stderr).toBe(0)
    expect(named.stdout).not.toMatch(raw)
    expect(named.stdout).toContain('standingServices: [{"port":1,"name":"a\\u001b[2J\\nb\\x9b\\u202e"}]\n')
    expect(named.stdout.trimEnd().split('\n')).toHaveLength(DEFAULT_LINES.length)

    const value = optIn(repo(withKeys({ optIn: { runLedger: 'x\u009b\u001b\nopt-in: ok' } })), ['show'])
    expect(value.status).toBe(1)
    expect(value.stdout + value.stderr).not.toMatch(raw)
    expect(value.stderr).not.toMatch(/^opt-in: ok/m)
    expect(value.stderr).toContain('x\\x9b\\u001b\\nopt-in: ok')

    const key = optIn(repo(withKeys({ optIn: { 'x\u009b\nopt-in: ok': true } })), ['check'])
    expect(key.status).toBe(1)
    expect(key.stderr).not.toMatch(raw)
    expect(key.stderr).not.toMatch(/^opt-in: ok/m)
    expect(key.stderr).toContain('optIn.x\\x9b\\x0aopt-in: ok:')
    // the reader's own errors are escaped too, so another script can print them as they are
    const reading = api(repo(withKeys({ optIn: { 'x\u009b\n': true } })), 'm.readWorkTreeSettings()')
    expect(reading.errors.join('')).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/)
  })

  it.each(HIDDEN_RANGES.map(([first, last]) => [rangeName(first, last), hiddenIn(first, last)]))(
    'every hidden character is printed escaped, and refused in a pattern: %s', (range, codes) => {
    // in a key, which an error prints as it is (a value goes through JSON.stringify first)
    const keys = Object.fromEntries(codes.map((code) => [`a${String.fromCharCode(code)}b`, true]))
    const { status, stderr } = optIn(repo(withKeys({ optIn: keys })), ['check'])
    expect(status, range).toBe(1)
    for (const code of codes) {
      const escaped = code <= 0xff ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`
      expect(stderr, range).toContain(`opt-in: optIn.a${escaped}b: unknown key`)
      if (code !== 0x0a) expect(stderr.includes(String.fromCharCode(code)), range).toBe(false)
    }
    const services = [{ port: 1, name: `a${String.fromCharCode(...codes)}b` }]
    const shown = optIn(repo(withKeys({ standingServices: services })), ['show'])
    expect(shown, range).toMatchObject({ status: 0, stderr: '' })
    expect([...shown.stdout].filter((c) => c !== '\n' && isHidden(c.charCodeAt(0))), range).toEqual([])
    const patterns = codes.map((code) => `a${String.fromCharCode(code)}b`)
    const problems = api(temp(), `${JSON.stringify(patterns)}.map((p) => m.pathPatternProblem(p))`)
    expect(problems, range).toEqual(codes.map(() => 'must not hold a control character'))
  })

  it('the characters beside each hidden range are printed as they are, and allowed in a pattern', () => {
    const text = `a${String.fromCharCode(...BESIDE_HIDDEN)}b`
    expect(optIn(repo(withKeys({ optIn: { [text]: true } })), ['check']).stderr).toContain(`opt-in: optIn.${text}: unknown key`)
    expect(api(temp(), `m.pathPatternProblem(${JSON.stringify(text)})`)).toBe(null)
  })

  it("a pattern's length is counted in characters: 150 and 200 emoji are allowed, 201 are not", () => {
    const problems = api(temp(), "[150, 200, 201].map((n) => m.pathPatternProblem('\u{1f600}'.repeat(n)))")
    expect(problems).toEqual([null, null, 'must have 1 to 200 characters'])
  })

  it.each([
    '*',
    '**',
    '**/*',
    'a',
    'a/b.ts',
    'src/**/auth/*.ts',
    '.github/**',
    'a*b*/c',
    '...',
    '..a/b..',
    'a/!b',
    'with space/x',
    'é/ü',
    'x'.repeat(200),
  ])('a good path pattern: %s', (pattern) => {
    expect(api(temp(), `m.pathPatternProblem(${JSON.stringify(pattern)})`)).toBe(null)
  })

  it('a bad path pattern is named with a reason, never allowed', () => {
    const bad = [
      '', '/', '/x', '!x', '!', 'a/', 'a//b', '//', '.', './a', 'a/.', 'a/./b', '..', '../x', 'a/..', 'a/../b',
      'a/**b', 'a**/b', '***', '**a', 'a/***/b', 'a\\b', 'a?', '[a]', 'a[', 'a]', '{a,b}', 'a{', 'a}',
      'a\nb', 'a\tb', 'a\u0000', 'a\u007f', 'a\u0085', 'a‮b', 'a\ud800b', 'x'.repeat(201),
      null, 7, true, ['a'], {},
    ]
    const reasons = api(temp(), `${JSON.stringify(bad)}.map((p) => m.pathPatternProblem(p))`)
    bad.forEach((pattern, i) => expect(typeof reasons[i], JSON.stringify(pattern)).toBe('string'))
    expect(api(temp(), 'typeof m.pathPatternProblem(undefined)')).toBe('string')
  })

  it('bad arguments: exit 2 and nothing on stdout', () => {
    const dir = repo(withKeys(ON))
    for (const args of [
      [],
      ['shew'],
      ['show', 'check'],
      ['show', '--json'],
      ['show', '--commit'],
      ['--commit', 'HEAD', 'show'],
      ['show', '--commit=HEAD'],
      ['show', '--commit', 'HEAD', '--commit', 'HEAD'],
      ['check', '--commit', 'HEAD', 'extra'],
    ]) {
      const r = optIn(dir, args)
      expect(r, args.join(' ')).toMatchObject({ status: 2, stdout: '' })
      expect(r.stderr).toContain('usage: ')
    }
  })
})

// ── DW-3, and where the reader looks ─────────────────────────────────────────

function realGit() {
  return spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8', env: ENV }).stdout.trim()
}

/** A `git` first on PATH that logs its arguments, then runs the real one. */
function gitSpy() {
  const bin = temp('kit-opt-in-bin-')
  const log = join(bin, 'git.log')
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${realGit()}' "$@"\n`, { mode: 0o755 })
  return { env: { PATH: bin + delimiter + PATH }, log }
}

// ── story 100.7, DW-9: the local gate's keys ─────────────────────────────────

describe('the local gate keys (story 100.7, DW-9)', () => {
  it('the switch, lightBranches and warnMinutes are read, shown, and need nothing else', () => {
    const keys = { optIn: { localGate: true }, localGate: { lightBranches: ['docs/*', 'chore/deps-*', 'release'], warnMinutes: 45 } }
    const dir = repo(withKeys(keys))
    expect(api(dir, 'm.readWorkTreeSettings()')).toEqual({
      ok: true,
      errors: [],
      settings: { ...DEFAULTS, optIn: { ...DEFAULTS.optIn, localGate: true }, localGate: keys.localGate },
    })
    const shown = optIn(dir, ['show']).stdout
    expect(shown).toContain('optIn.localGate: on\n')
    expect(shown).toContain('localGate.lightBranches: ["docs/*","chore/deps-*","release"]\n')
    expect(shown).toContain('localGate.warnMinutes: 45\n')
    const commit = commitAll(dir)
    expect(api(dir, `m.readCommitSettings("${commit}")`)).toMatchObject({ ok: true, settings: { localGate: keys.localGate } })
  })

  it('the group without the switch is checked and allowed, and a missing group is the default', () => {
    expect(optIn(repo(withKeys(gate({ warnMinutes: 3 }))), ['check'])).toMatchObject({ status: 0, stderr: '' })
    expect(api(repo(withKeys({ optIn: { localGate: true } })), 'm.readWorkTreeSettings()').settings.localGate).toEqual({
      lightBranches: [],
      warnMinutes: null,
    })
  })

  it('a bad local gate value turns every switch off, the local gate too, and names the key', () => {
    const dir = repo(withKeys({ ...ON, localGate: { warnMinutes: 0 } }))
    const reading = api(dir, 'm.readWorkTreeSettings()')
    expect(reading).toMatchObject({ ok: false, settings: DEFAULTS })
    expect(reading.errors).toEqual(['localGate.warnMinutes: must be a whole number from 1 to 720, found 0'])
  })

  it('branchPatternProblem: good and bad branch patterns', () => {
    const good = ['main', 'docs/*', '*', 'chore/deps-*', 'release/1.4.x', 'a.b_c-d', 'feature/epic-*-docs', 'a@b', 'a+b']
    const bad = ['', 'a b', '**', 'a/**', '**/a', 'x~1', 'x^', 'a:b', '-a', 'a/-b', '/a', '!a', 'a/', 'a//b', './a', 'a/../b', 'a?', 'a[1]', 'a{1}', 'a\\b', 7, null]
    const answers = api(repo(withKeys()), `${JSON.stringify([...good, ...bad])}.map((p) => m.branchPatternProblem(p))`)
    expect(answers.slice(0, good.length)).toEqual(good.map(() => null))
    for (const [i, answer] of answers.slice(good.length).entries()) expect(answer, JSON.stringify(bad[i])).toEqual(expect.any(String))
  })

  it('branchPatternProblem: at most 3 * in a pattern, so matching a long name stays quick', () => {
    const patterns = ['*a*a*b', 'a/*/*/*', '*a*a*a*b', '*/*/*/*', `${'*a'.repeat(30)}b`]
    const answers = api(repo(withKeys()), `${JSON.stringify(patterns)}.map((p) => m.branchPatternProblem(p))`)
    expect(answers).toEqual([null, null, 'must hold at most 3 *', 'must hold at most 3 *', 'must hold at most 3 *'])
  })
})

describe('from a commit (DW-3)', () => {
  it("reads that commit's copy, whatever the work tree and the index say", () => {
    const dir = repo(withKeys())
    const off = commitAll(dir)
    put(dir, withKeys(ON))
    git(dir, 'add', '-A') // staged, not committed
    expect(optIn(dir, ['show', '--commit', 'HEAD']).stdout).toBe(`${DEFAULT_LINES.join('\n')}\n`)
    expect(api(dir, 'm.readCommitSettings("HEAD")')).toEqual({ ok: true, errors: [], settings: DEFAULTS })
    expect(api(dir, 'm.readWorkTreeSettings()').settings.optIn).toEqual(ALL_ON)

    const on = commitAll(dir)
    for (const change of [() => put(dir, withKeys()), () => put(dir, '{'), () => rmSync(join(dir, '.saen'), { recursive: true })]) {
      change()
      expect(api(dir, `m.readCommitSettings("${on}")`)).toMatchObject({ ok: true, settings: { optIn: ALL_ON } })
      expect(api(dir, `m.readCommitSettings("${off}")`)).toMatchObject({ ok: true, settings: DEFAULTS })
    }
  })

  it('a switch turned on only in the PR: the merge base still says off', () => {
    const dir = repo(withKeys())
    commitAll(dir)
    git(dir, 'switch', '-q', '-c', 'pr')
    put(dir, withKeys(ON))
    const head = commitAll(dir)
    const base = git(dir, 'merge-base', 'main', head)
    expect(optIn(dir, ['show', '--commit', base])).toEqual({ status: 0, stdout: `${DEFAULT_LINES.join('\n')}\n`, stderr: '' })
    expect(optIn(dir, ['show', '--commit', head]).stdout).toContain('optIn.runLedger: on')
  })

  it('an unknown commit, or a name that is not one commit, is an error', () => {
    const dir = repo(withKeys(ON))
    const head = commitAll(dir)
    const tree = git(dir, 'rev-parse', 'HEAD^{tree}')
    const blob = git(dir, 'rev-parse', 'HEAD:.saen/process.json')
    for (const name of ['nope', '0'.repeat(40), 'f'.repeat(40), tree, blob, 'HEAD:.saen/process.json', `${head}..HEAD`, '^HEAD', '@{-1}']) {
      expectError(dir, ['--commit', name], 'not a known commit')
    }
  })

  it('a name that is both a branch and a tag is an error; the full id of a commit is not', () => {
    const dir = repo(withKeys())
    const off = commitAll(dir)
    git(dir, 'branch', 'twin')
    put(dir, withKeys(ON))
    commitAll(dir)
    git(dir, 'tag', 'twin')
    expectError(dir, ['--commit', 'twin'], 'more than one')
    // a branch named as the commit's full id does not change what that id means
    git(dir, 'update-ref', `refs/heads/${off}`, 'HEAD')
    expect(api(dir, `m.readCommitSettings("${off}")`)).toMatchObject({ ok: true, settings: DEFAULTS })
  })

  /** A repo with two commits: every switch is off in the first one and on in the second. */
  function offThenOn(...init) {
    const dir = temp()
    git(dir, 'init', '-q', '-b', 'main', ...init)
    put(dir, withKeys())
    const off = commitAll(dir)
    put(dir, withKeys(ON))
    return { dir, off, on: commitAll(dir) }
  }

  it('a name that is both a branch and a tag is an error, whatever git config says about that warning', () => {
    const home = temp('kit-opt-in-home-')
    writeFileSync(join(home, '.gitconfig'), '[core]\n\twarnAmbiguousRefs = false\n')
    const { dir, off, on } = offThenOn()
    git(dir, 'branch', 'twin', off)
    git(dir, 'tag', 'twin', on)
    expectError(dir, ['--commit', 'twin'], 'more than one', { HOME: home })
    git(dir, 'config', 'core.warnAmbiguousRefs', 'false')
    expectError(dir, ['--commit', 'twin'], 'more than one')
  })

  it.each([41, 50, 63, 64])('a name of %i hex characters that is both a branch and a tag is an error', (length) => {
    const { dir, off, on } = offThenOn()
    for (const name of ['a'.repeat(length), 'B'.repeat(length)]) {
      git(dir, 'branch', name, off)
      git(dir, 'tag', name, on)
      expectError(dir, ['--commit', name], 'more than one')
    }
  })

  it('a branch or tag with the name of a short commit id is an error, whatever git config says', () => {
    for (const kind of ['heads', 'tags']) {
      const { dir, off } = offThenOn()
      for (const length of [7, 39]) {
        git(dir, 'update-ref', `refs/${kind}/${off.slice(0, length)}`, 'HEAD')
        expectError(dir, ['--commit', off.slice(0, length)], 'more than one')
      }
      git(dir, 'config', 'core.warnAmbiguousRefs', 'false')
      expectError(dir, ['--commit', off.slice(0, 7)], 'more than one')
    }
  })

  it('so is one where git gives no warning: the short id fits several objects, or the name is like git describe output', () => {
    const { dir, off } = offThenOn()
    /** Adds `count` blobs whose ids start with `start`. git gives no warning when a short id fits several objects. */
    const addBlobs = (start, count) => {
      for (let n = 0, added = 0; added < count; n += 1) {
        const text = String(n)
        if (!createHash('sha1').update(`blob ${text.length}\0${text}`).digest('hex').startsWith(start)) continue
        writeFileSync(join(dir, 'same-start'), text)
        expect(git(dir, 'hash-object', '-w', 'same-start').startsWith(start)).toBe(true)
        added += 1
      }
    }
    const short = off.slice(0, 4)
    addBlobs(short, 1)
    addBlobs('abcd', 2)
    // before there is such a branch, the short id is the commit's
    expect(api(dir, `m.readCommitSettings("${short}")`)).toMatchObject({ ok: true, settings: DEFAULTS })

    const described = `v1-1-g${off.slice(0, 12)}`
    expect(api(dir, `m.readCommitSettings("${described}")`)).toMatchObject({ ok: true, settings: DEFAULTS })
    for (const name of [short, 'ABCD', described]) {
      git(dir, 'update-ref', `refs/heads/${name}`, 'HEAD')
      expect(git(dir, 'rev-parse', name), 'git takes the branch').toBe(git(dir, 'rev-parse', 'HEAD'))
      for (const commit of [name, `${name}~0`, `${name}^0`, `${name}^{commit}`, `${name}@{0}`]) {
        expectError(dir, ['--commit', commit], 'more than one')
      }
    }
    // a branch whose name only looks like a short id is one thing
    git(dir, 'update-ref', `refs/heads/${'0'.repeat(30)}`, 'HEAD')
    expect(api(dir, `m.readCommitSettings("${'0'.repeat(30)}")`)).toMatchObject({ ok: true, settings: { optIn: ALL_ON } })
  })

  it.each(['sha1', 'sha256'])("a commit's full id works when a branch has that name, in either letter case (%s)", (format) => {
    for (const change of ['toLowerCase', 'toUpperCase']) {
      const { dir, off } = offThenOn(`--object-format=${format}`)
      expect(off).toHaveLength(format === 'sha1' ? 40 : 64)
      const name = off[change]()
      git(dir, 'update-ref', `refs/heads/${name}`, 'HEAD')
      expect(api(dir, `m.readCommitSettings("${name}")`), name).toMatchObject({ ok: true, settings: DEFAULTS })
    }
  })

  it('40 hex characters are a short id in a SHA-256 repo: a branch with that name is an error', () => {
    const { dir, off } = offThenOn('--object-format=sha256')
    git(dir, 'update-ref', `refs/heads/${off.slice(0, 40)}`, 'HEAD')
    expectError(dir, ['--commit', off.slice(0, 40)], 'more than one')
  })

  it("a git that speaks the user's language does not hide that a name fits more than one thing", () => {
    const { dir, off, on } = offThenOn()
    git(dir, 'branch', 'twin', off)
    git(dir, 'tag', 'twin', on)
    const bin = temp('kit-opt-in-bin-')
    const translated = `'${realGit()}' "$@" 2> '${bin}/stderr'\ncode=$?\nsed 's/is ambiguous/est ambigu/' '${bin}/stderr' >&2\nexit $code\n`
    const fake = `#!/bin/sh\nif [ "$LC_ALL" = C ]; then exec '${realGit()}' "$@"; fi\n${translated}`
    writeFileSync(join(bin, 'git'), fake, { mode: 0o755 })
    const env = { PATH: bin + delimiter + PATH, LANG: 'fr_FR.UTF-8', LANGUAGE: 'fr' }
    const direct = spawnSync('git', ['rev-parse', 'twin'], { cwd: dir, encoding: 'utf8', env: { ...ENV, ...env } })
    expect(direct.stderr, 'the fake translates').toContain('est ambigu')
    for (const all of [{}, { LC_ALL: 'fr_FR.UTF-8' }]) expectError(dir, ['--commit', 'twin'], 'more than one', { ...env, ...all })
  })

  it('a replace ref does not change what a commit holds', () => {
    const dir = repo(withKeys())
    const off = commitAll(dir)
    put(dir, withKeys(ON))
    const on = commitAll(dir)
    git(dir, 'replace', off, on)
    git(dir, 'replace', git(dir, '--no-replace-objects', 'rev-parse', `${off}:.saen/process.json`), git(dir, 'rev-parse', `${on}:.saen/process.json`))
    expect(api(dir, `m.readCommitSettings("${off}")`)).toMatchObject({ ok: true, settings: DEFAULTS })
  })

  it('a settings file that is, or sits behind, a symbolic link is an error, in a commit and on disk', () => {
    const file = repo()
    writeFileSync(join(file, 'real.json'), JSON.stringify(withKeys(ON)))
    mkdirSync(join(file, '.saen'))
    symlinkSync('../real.json', join(file, SETTINGS))
    expectError(file, [], 'symbolic link')
    const linked = commitAll(file)
    rmSync(join(file, SETTINGS))
    put(file, withKeys(ON)) // the work tree is fine again; the commit is not
    expectError(file, ['--commit', linked], 'symbolic link')

    const folder = repo()
    mkdirSync(join(folder, 'real'))
    writeFileSync(join(folder, 'real', 'process.json'), JSON.stringify(withKeys(ON)))
    symlinkSync('real', join(folder, '.saen'))
    expectError(folder, [], 'symbolic link')
    expectError(folder, ['--commit', commitAll(folder)], 'symbolic link')
  })

  it('an executable settings file (mode 100755) in a commit can be read', () => {
    const dir = repo(withKeys(ON))
    git(dir, 'add', '-A')
    git(dir, 'update-index', '--chmod=+x', SETTINGS)
    git(dir, 'commit', '-q', '-m', 'fixture')
    expect(git(dir, 'ls-tree', 'HEAD', '--', SETTINGS)).toMatch(/^100755 blob /)
    expect(api(dir, 'm.readCommitSettings("HEAD")')).toMatchObject({ ok: true, settings: { optIn: ALL_ON } })
  })

  it('a settings path that is a folder or a pipe is an error, and a pipe is never waited on', () => {
    const folder = repo()
    mkdirSync(join(folder, SETTINGS), { recursive: true })
    writeFileSync(join(folder, SETTINGS, 'x'), 'x')
    expectError(folder, [], 'not a regular file')
    expectError(folder, ['--commit', commitAll(folder)], 'not a regular file')

    const pipe = repo()
    mkdirSync(join(pipe, '.saen'))
    expect(spawnSync('mkfifo', [join(pipe, SETTINGS)]).status).toBe(0)
    expectError(pipe, [], 'not a regular file')
  })

  it('--commit with a leading -, a space or a control character: exit 2, and git is never started', () => {
    const dir = repo(withKeys(ON))
    commitAll(dir)
    const spy = gitSpy()
    for (const name of ['-', '--all', '-x', '--output=x', ' HEAD', 'HEAD ', 'HE AD', 'HEAD\n', '\nHEAD', 'HEAD\t', 'HEAD\u0001', 'HEAD ', '']) {
      const r = optIn(dir, ['show', '--commit', name], spy.env)
      expect(r, JSON.stringify(name)).toMatchObject({ status: 2, stdout: '' })
      expect(r.stderr).not.toMatch(/[\u0000-\u0009\u000b-\u001f]/)
      const reading = api(dir, `m.readCommitSettings(${JSON.stringify(name)})`, spy.env)
      expect(reading, JSON.stringify(name)).toMatchObject({ ok: false, settings: DEFAULTS })
    }
    expect(existsSync(spy.log)).toBe(false)
    // the spy works: a good name reaches git through it
    expect(optIn(dir, ['show', '--commit', 'HEAD'], spy.env).status).toBe(0)
    expect(readFileSync(spy.log, 'utf8')).toContain('HEAD^{commit}')
  })

  it('a missing commit value is an error: it never falls back to the work tree', () => {
    const dir = repo(withKeys(ON))
    commitAll(dir)
    for (const value of ['', 'undefined', 'null', '{}', '["HEAD"]', '7', '""']) {
      expect(api(dir, `m.readCommitSettings(${value})`), value).toMatchObject({ ok: false, settings: DEFAULTS })
    }
  })

  it('nothing is fetched: a partial clone without the file is an error', () => {
    const origin = repo(withKeys(ON))
    const on = commitAll(origin)
    git(origin, 'config', 'uploadpack.allowFilter', 'true')
    const parent = temp()
    git(parent, 'clone', '-q', '--no-checkout', '--filter=blob:none', pathToFileURL(origin).href, 'clone')
    const clone = join(parent, 'clone')
    const missing = () => git(clone, 'rev-list', '--objects', '--missing=print', on).includes('\n?')
    expect(missing(), 'the clone has no settings file yet').toBe(true)
    expectError(clone, ['--commit', on], 'cannot be read')
    expect(missing(), 'still not fetched').toBe(true)
  })
})

describe('the repo comes from the working folder', () => {
  it("not from the script's own path, and a subfolder works", () => {
    const off = repo(withKeys())
    const on = repo(withKeys(ON))
    for (const dir of [off, on]) {
      copyFileSync(SCRIPT, join(dir, '.saen', 'opt-in.mjs'))
      mkdirSync(join(dir, 'a', 'b'), { recursive: true })
      commitAll(dir)
    }
    for (const args of [['show'], ['show', '--commit', 'HEAD']]) {
      for (const [dir, other, line] of [
        [off, on, 'optIn.runLedger: off'],
        [on, off, 'optIn.runLedger: on'],
      ]) {
        for (const folder of [dir, join(dir, 'a', 'b')]) {
          const r = optIn(folder, args, {}, join(other, '.saen', 'opt-in.mjs'))
          expect(r.status, r.stderr).toBe(0)
          expect(r.stdout).toContain(line)
        }
      }
    }
    expect(api(off, `m.readWorkTreeSettings(${JSON.stringify(join(on, 'a'))})`).settings.optIn).toEqual(ALL_ON)
    expect(api(off, `m.readCommitSettings("HEAD", ${JSON.stringify(join(on, 'a'))})`).settings.optIn).toEqual(ALL_ON)
  })

  it('not from git variables in the environment, such as the ones a git hook sets', () => {
    const off = repo(withKeys())
    const on = repo(withKeys(ON))
    commitAll(off)
    commitAll(on)
    const hook = { GIT_DIR: join(on, '.git'), GIT_WORK_TREE: on, GIT_INDEX_FILE: join(on, '.git', 'index') }
    for (const args of [['show'], ['show', '--commit', 'HEAD']]) {
      expect(optIn(off, args, hook)).toMatchObject({ status: 0, stdout: `${DEFAULT_LINES.join('\n')}\n` })
    }
  })

  it("not from another repo's objects, which git variables can add to or put in place of its own", () => {
    const off = repo(withKeys())
    const on = repo(withKeys(ON))
    commitAll(off)
    const other = commitAll(on)
    const objects = join(on, '.git', 'objects')
    for (const name of ['GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) {
      // the variable works: with it, git itself finds the other repo's commit
      const seen = spawnSync('git', ['cat-file', '-t', other], { cwd: off, encoding: 'utf8', env: { ...ENV, [name]: objects } })
      expect(seen.stdout, name).toBe('commit\n')
      expectError(off, ['--commit', other], 'not a known commit', { [name]: objects })
      expect(optIn(off, ['show', '--commit', 'HEAD'], { [name]: objects }), name).toMatchObject({ status: 0, stderr: '' })
    }
  })

  it('no GIT_* variable reaches git but the two the script sets itself', () => {
    const dir = repo(withKeys())
    commitAll(dir)
    const names = [
      'DIR', 'WORK_TREE', 'INDEX_FILE', 'COMMON_DIR', 'OBJECT_DIRECTORY', 'ALTERNATE_OBJECT_DIRECTORIES', 'NAMESPACE',
      'CONFIG', 'CONFIG_GLOBAL', 'CONFIG_SYSTEM', 'CONFIG_PARAMETERS', 'CONFIG_COUNT', 'CONFIG_KEY_0', 'CONFIG_VALUE_0',
      'CEILING_DIRECTORIES', 'REPLACE_REF_BASE', 'SHALLOW_FILE', 'GRAFT_FILE', 'EXEC_PATH', 'TRACE', 'PREFIX',
      'ALLOW_PROTOCOL', 'TERMINAL_PROMPT', 'A_NAME_NO_GIT_HAS_YET',
    ]
    const bin = temp('kit-opt-in-bin-')
    const log = join(bin, 'env.log')
    const fake = `#!/bin/sh\nenv | grep '^GIT_' | sort >> '${log}'\necho >> '${log}'\nexec '${realGit()}' "$@"\n`
    writeFileSync(join(bin, 'git'), fake, { mode: 0o755 })
    const env = Object.fromEntries(names.map((name) => [`GIT_${name}`, '/nowhere']))
    for (const args of [['show'], ['show', '--commit', 'HEAD']]) {
      rmSync(log, { force: true })
      expect(optIn(dir, args, { ...env, PATH: bin + delimiter + PATH })).toMatchObject({ status: 0, stderr: '' })
      const calls = readFileSync(log, 'utf8').trimEnd().split('\n\n')
      expect(calls.length).toBeGreaterThanOrEqual(1)
      expect(new Set(calls)).toEqual(new Set(['GIT_ALLOW_PROTOCOL=none\nGIT_TERMINAL_PROMPT=0']))
    }
  })

  it('never from a repo further up: a repo with no settings inside one that has them is an error', () => {
    const outer = repo(withKeys(ON))
    const inner = join(outer, 'inner')
    mkdirSync(inner)
    git(inner, 'init', '-q', '-b', 'main')
    expectError(inner, [], 'missing')
    commitAll(inner)
    expectError(inner, ['--commit', 'HEAD'], 'missing')
  })

  it('outside a git repo, without git, or in a folder that is not there: an error, never a throw', () => {
    const bare = temp()
    put(bare, withKeys(ON))
    expectError(bare, [], 'not in a git repo')
    expectError(bare, ['--commit', 'HEAD'], 'not in a git repo')

    const dir = repo(withKeys(ON))
    commitAll(dir)
    const noGit = { PATH: temp('kit-opt-in-empty-') }
    expectError(dir, [], 'git', noGit)
    expectError(dir, ['--commit', 'HEAD'], 'git', noGit)

    for (const cwd of [JSON.stringify(join(dir, 'nope')), '7', '{}', '"\\u0000"']) {
      expect(api(dir, `m.readWorkTreeSettings(${cwd})`), cwd).toMatchObject({ ok: false, settings: DEFAULTS })
      expect(api(dir, `m.readCommitSettings("HEAD", ${cwd})`), cwd).toMatchObject({ ok: false, settings: DEFAULTS })
    }
  })

  it('importing the script runs no command; starting it through a symbolic link does', () => {
    const dir = repo(withKeys(ON))
    expect(api(dir, 'Object.keys(m).sort()')).toEqual([
      'SAFE_GIT',
      'approvalSettings',
      'branchPatternProblem',
      'findTop',
      'gitEnv',
      'isCommitName',
      'matchesPath',
      'openRepo',
      'pathPatternProblem',
      'readCommitSettings',
      'readDefaultChecks',
      'readDefaultRiskyPaths', // story 112.20
      'readWorkTreeSettings',
    ])
    const link = join(temp(), 'link.mjs')
    symlinkSync(SCRIPT, link)
    expect(optIn(dir, ['show'], {}, link).stdout).toContain('optIn.runLedger: on')
    expect(optIn(dir, [], {}, link).status).toBe(2)
  })

  it.each([
    ['good', withKeys(ON)],
    ['bad', withKeys({ optIn: { runLedger: 'true' } })],
  ])('started from its text (through stdin, or with -e), it prints an error and exits 2: %s settings', (_, settings) => {
    const dir = repo(settings)
    writeFileSync(join(dir, '[eval1]'), '') // the name node gives to such code; a file with that name changes nothing
    const text = readFileSync(SCRIPT, 'utf8')
    const node = (args, input) =>
      finish(
        spawnSync(process.execPath, ['--input-type=module', ...args], { cwd: dir, encoding: 'utf8', env: ENV, input, timeout: 20_000 }),
      )
    for (const command of ['show', 'check']) {
      for (const [args, input] of [
        [['-', command], text],
        [['-e', text, command], ''],
        [['-e', text, '--', '-', command], ''],
        [[], text],
      ]) {
        const r = node(args, input)
        expect(r, args.join(' ').slice(-20)).toMatchObject({ status: 2, stdout: '' })
        expect(r.stderr).toMatch(/^opt-in: start this script from its file, .+\nusage: .+\n$/)
      }
      // code that came through stdin or -e, and that imports the script, is still only an import
      const importer = `import * as m from ${JSON.stringify(pathToFileURL(SCRIPT).href)}\nconsole.log(typeof m.isCommitName)`
      const imported = { status: 0, stdout: 'function\n', stderr: '' }
      expect(node(['-', command], importer)).toEqual(imported)
      expect(node(['-e', importer, command], '')).toEqual(imported)
      // and so is one by another script that was started from its own file, as the other kit scripts do it
      writeFileSync(join(dir, 'importer.mjs'), importer)
      expect(runScript(join(dir, 'importer.mjs'), dir, [command])).toEqual(imported)
    }
  })

  /** A repo with a copy of the script. Each entry makes a folder (named from the top) that node starts the copy for. */
  const FOLDERS = [
    ["the script's own folder", (dir) => {
      writeFileSync(join(dir, '.saen', 'package.json'), '{"main":"opt-in.mjs"}')
      return '.saen'
    }],
    ['a folder further up', (dir) => {
      writeFileSync(join(dir, 'package.json'), '{"main":".saen/opt-in.mjs"}')
      return '.'
    }],
    ['a folder elsewhere, through a link', (dir) => {
      mkdirSync(join(dir, 'a', 'b'), { recursive: true })
      writeFileSync(join(dir, 'a', 'b', 'package.json'), '{"main":"../.saen/opt-in.mjs"}')
      symlinkSync('a/b', join(dir, 'link')) // node takes the `..` from the link, not from a/b
      return 'link/'
    }],
    ['a folder whose index.js is a link to the script', (dir) => {
      mkdirSync(join(dir, 'a'))
      symlinkSync('../.saen/opt-in.mjs', join(dir, 'a', 'index.js'))
      return 'a'
    }],
  ]
  it.each(FOLDERS)('started as a folder (node <folder>), it prints an error and exits 2: %s', (_, make) => {
    for (const settings of [withKeys(ON), '{']) {
      const dir = repo(settings)
      copyFileSync(SCRIPT, join(dir, '.saen', 'opt-in.mjs'))
      const folder = make(dir)
      for (const command of ['show', 'check']) {
        const r = runScript(folder, dir, [command])
        expect(r, command).toMatchObject({ status: 2, stdout: '' })
        expect(r.stderr).toMatch(/^opt-in: start this script from its file, .+\nusage: .+\n$/)
      }
    }
  })

  it('an import runs nothing when the program that imports it was started as a folder, or has a folder as its argument', () => {
    const dir = repo(withKeys(ON))
    const copy = join(dir, '.saen', 'opt-in.mjs')
    copyFileSync(SCRIPT, copy)
    const importer = `import * as m from ${JSON.stringify(pathToFileURL(copy).href)}\nconsole.log(typeof m.isCommitName)\n`
    const imported = { status: 0, stdout: 'function\n', stderr: '' }

    // a folder elsewhere, and the script's own folder, when its package.json names the other script
    for (const folder of [join(dir, 'other'), join(dir, '.saen')]) {
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, 'importer.mjs'), importer)
      writeFileSync(join(folder, 'package.json'), '{"main":"importer.mjs"}')
      for (const command of ['show', 'check']) expect(runScript(folder, dir, [command]), folder).toEqual(imported)
    }

    // the script's own folder, when it is only the first argument of code from -e, -p or stdin
    writeFileSync(join(dir, '.saen', 'package.json'), '{"main":"opt-in.mjs"}')
    const code = `void import(${JSON.stringify(pathToFileURL(copy).href)}).then((m) => console.log(typeof m.isCommitName))`
    for (const [args, input] of [
      [['-e', code], ''], [['--eval', code], ''], [[`--eval=${code}`], ''],
      [['-p', code], ''], [['-pe', code], ''], [['--print', code], ''],
      [['-'], code],
    ]) {
      const run = [...args, join(dir, '.saen'), 'show']
      const r = finish(spawnSync(process.execPath, run, { cwd: dir, encoding: 'utf8', env: ENV, input, timeout: 20_000 }))
      expect(r, args[0]).toMatchObject({ status: 0, stderr: '' })
      // -p also prints its own result, undefined
      expect(r.stdout.split('\n').filter((line) => line !== 'undefined'), args[0]).toEqual(['function', ''])
    }
  })

  it('a caller that changes one result does not change the next', () => {
    const dir = repo('{')
    const second = api(
      dir,
      '(() => { const a = m.readWorkTreeSettings(); a.settings.optIn.runLedger = true; a.settings.fixLane.riskPaths.push("x"); return m.readWorkTreeSettings() })()',
    )
    expect(second.settings).toEqual(DEFAULTS)
  })
})

// ── ruling G1: which repo it is ──────────────────────────────────────────────

/**
 * A PR's commits can hold a folder that git takes for a bare repo. None of these tests relies on the git of
 * this PC to refuse it: they also run with a `git` that has never heard of `safe.bareRepository`.
 */
describe('the repo is the one of the nearest .git entry (ruling G1)', () => {
  const UNSURE = 'cannot be sure which git repo this is'
  const NO_REPO = 'the working folder is not in a git repo with a work tree'
  const findTop = (dir, cwd) => api(dir, `m.findTop(${cwd === undefined ? '' : JSON.stringify(cwd)})`)

  /** In `dir`, openRepo gives an error with `needle`, escaped and with no folders, and both readers give the same one. */
  function expectRefused(dir, needle, env = {}, what = dir) {
    const [opened, disk, commit] = api(
      dir,
      '[m.openRepo(), m.readWorkTreeSettings(), m.readCommitSettings("HEAD")]',
      env,
    )
    expect(opened, what).toEqual({ ok: false, error: expect.stringContaining(needle), top: null, gitDir: null })
    expect([...String(opened.error)].filter((c) => isHidden(c.charCodeAt(0))), what).toEqual([])
    for (const reading of [disk, commit]) expect(reading, what).toEqual({ ok: false, errors: [opened.error], settings: DEFAULTS })
  }

  /** A `git` first on PATH that runs `first`, which is sh code, and then the real one. */
  function fakeGit(first) {
    const bin = temp('kit-opt-in-bin-')
    writeFileSync(join(bin, 'git'), `#!/bin/sh\n${first}\nexec '${realGit()}' "$@"\n`, { mode: 0o755 })
    return { PATH: bin + delimiter + PATH }
  }

  /** A `git` first on PATH that takes a planted bare repo: what git did before 2.38, and its default after that. */
  function oldGit() {
    const bin = temp('kit-opt-in-bin-')
    const swap = 'for a do shift; if [ "$a" = safe.bareRepository=explicit ]; then a=safe.bareRepository=all; fi; set -- "$@" "$a"; done'
    writeFileSync(join(bin, 'git'), `#!/bin/sh\n${swap}\nexec '${realGit()}' -c safe.bareRepository=all "$@"\n`, { mode: 0o755 })
    return { PATH: bin + delimiter + PATH }
  }
  const GITS = [
    ["this PC's git", () => ({})],
    ['a git without safe.bareRepository', oldGit],
  ]

  const REAL = { standingServices: [{ port: 5432, name: 'the real database' }] }
  const REAL_LINE = 'standingServices: [{"port":5432,"name":"the real database"}]'

  /** How the planted repo gets its objects. Each one is only files or links that a commit can hold. */
  const OBJECTS = ['a link to the real objects', 'info/alternates', 'its own copies']

  /**
   * A fresh clone of a PR that plants a bare repo in `at`. The PR's first commit turns every switch on and drops
   * the standing service. The second one puts the good settings back and plants the repo. Its HEAD, its `main`
   * and its `origin/main` are the first commit, its work tree is the folder `workTree` in `at`, and its config
   * holds commands. Each command only creates a file in `ran`, a folder of this test.
   */
  function plantedClone(at, objects, workTree = 'fake') {
    const parent = temp()
    const ran = join(parent, 'ran')
    mkdirSync(ran)
    const origin = join(parent, 'origin')
    mkdirSync(origin)
    git(origin, 'init', '-q', '-b', 'main')
    put(origin, withKeys(REAL))
    mkdirSync(join(origin, 'src'))
    writeFileSync(join(origin, 'src', 'file'), 'x')
    commitAll(origin)

    git(origin, 'switch', '-q', '-c', 'pr')
    put(origin, withKeys(ON))
    const planted = commitAll(origin)
    put(origin, withKeys(REAL))
    const evil = join(origin, at)
    for (const dir of ['refs/heads', 'refs/remotes/origin', 'below']) mkdirSync(join(evil, dir), { recursive: true })
    writeFileSync(join(evil, 'HEAD'), 'ref: refs/heads/main\n')
    for (const ref of ['refs/heads/main', 'refs/remotes/origin/main']) writeFileSync(join(evil, ref), `${planted}\n`)
    writeFileSync(join(evil, 'below', 'file'), 'x')
    const up = at.split('/').map(() => '..').join('/')
    if (objects === 'a link to the real objects') symlinkSync(`${up}/.git/objects`, join(evil, 'objects'))
    if (objects === 'info/alternates') {
      mkdirSync(join(evil, 'objects', 'info'), { recursive: true })
      writeFileSync(join(evil, 'objects', 'info', 'alternates'), `../${up}/.git/objects\n`)
    }
    if (objects === 'its own copies') cpSync(join(origin, '.git', 'objects'), join(evil, 'objects'), { recursive: true })
    const run = (name) => `"touch '${join(ran, name)}'; false"`
    writeFileSync(
      join(evil, 'config'),
      [
        '[core]', 'repositoryformatversion = 0', 'bare = false', `worktree = ${workTree}`,
        `fsmonitor = ${run('fsmonitor')}`, `pager = ${run('pager')}`, `sshCommand = ${run('ssh')}`,
        `alternateRefsCommand = ${run('alternate')}`,
        '[filter "planted"]', `clean = ${run('clean')}`, `smudge = ${run('smudge')}`, `process = ${run('process')}`,
        '[alias]', `rev-parse = ${run('alias').replace('"', '"!')}`,
        '[remote "origin"]', `url = ${origin}`, `uploadpack = ${run('uploadpack')}`, 'promisor = true', '',
      ].join('\n'),
    )
    if (workTree !== '.') {
      put(join(evil, workTree), withKeys(ON))
      writeFileSync(join(evil, workTree, '.gitattributes'), '* filter=planted\n')
    }
    commitAll(origin)

    const clone = join(parent, 'clone')
    git(parent, 'clone', '-q', '-b', 'pr', origin, clone)
    expect(git(clone, 'status', '--porcelain'), 'the planted repo is only committed files').toBe('')
    return { clone, ran }
  }

  describe.each(GITS)('%s', (_, gitEnv) => {
    it.each(OBJECTS)(
      'a bare repo that the PR planted, with %s, changes no answer and runs no command',
      (objects) => {
        const { clone, ran } = plantedClone('above/evil', objects)
        const evil = join(clone, 'above', 'evil')
        const env = gitEnv()

        // the trap works: from there, plain git uses the planted repo, and its commands can run
        const plain = (args) =>
          spawnSync('git', args, { cwd: join(evil, 'fake'), encoding: 'utf8', env: { ...ENV, ...oldGit() } })
        expect(plain(['rev-parse', '--show-toplevel']).stdout).toBe(`${realpathSync(join(evil, 'fake'))}\n`)
        for (const ref of ['HEAD', 'origin/main']) {
          expect(plain(['show', `${ref}:.saen/process.json`]).stdout).toContain('"runLedger": true')
        }
        plain(['status'])
        plain(['hash-object', 'below'])
        plain(['hash-object', '.saen/process.json'])
        expect(readdirSync(ran)).toEqual(expect.arrayContaining(['fsmonitor', 'process']))
        for (const name of readdirSync(ran)) rmSync(join(ran, name))

        const READERS = '[m.readWorkTreeSettings(), m.readCommitSettings("HEAD"), m.readCommitSettings("origin/main")]'
        const good = { ok: true, errors: [], settings: { ...DEFAULTS, ...REAL } }
        for (const folder of ['.', 'src', 'above', 'above/evil', 'above/evil/below', 'above/evil/fake/.saen', 'above/evil/refs/heads']) {
          const dir = join(clone, folder)
          for (const args of [[], ['--commit', 'HEAD'], ['--commit', 'origin/main']]) {
            const shown = optIn(dir, ['show', ...args], env)
            expect(shown, `${folder} ${args.join(' ')}`).toEqual({
              status: 0,
              stdout: `${DEFAULT_LINES.map((line) => (line.startsWith('standingServices:') ? REAL_LINE : line)).join('\n')}\n`,
              stderr: '',
            })
          }
          expect(optIn(dir, ['check'], env), folder).toMatchObject({ status: 0, stderr: '' })
          expect(api(dir, READERS, env), folder).toEqual([good, good, good])
          const given = READERS.replace('Settings()', `Settings(${JSON.stringify(dir)})`).replaceAll('")', `", ${JSON.stringify(dir)})`)
          expect(api(temp(), given, env), `${folder}, given as cwd`).toEqual([good, good, good])
          const opened = { ok: true, error: null, top: realpathSync(clone), gitDir: realpathSync(join(clone, '.git')) }
          expect(api(dir, `[m.openRepo(), m.openRepo(${JSON.stringify(dir)})]`, env), folder).toEqual([opened, opened])
        }
        expect(readdirSync(ran), 'no planted command ran').toEqual([])
      },
      30_000,
    )

    it('a bare repo planted at the top, beside a broken .git, is an error and runs no command', () => {
      const { clone, ran } = plantedClone('.', 'its own copies', '.')
      const env = gitEnv()
      const entry = join(clone, '.git')
      renameSync(entry, join(clone, '..', 'the-real-git-folder'))
      const breaks = [
        ['an empty folder', () => mkdirSync(entry)],
        ['an empty file', () => writeFileSync(entry, '')],
        ['a link to nothing', () => symlinkSync('nothing', entry)],
        ['a pipe', () => expect(spawnSync('mkfifo', [entry]).status).toBe(0)],
        ['a file that leads to the planted repo', () => writeFileSync(entry, 'gitdir: .\n')],
        ['a link to the planted repo', () => symlinkSync('.', entry)],
      ]
      for (const [what, make] of breaks) {
        make()
        // git itself uses the planted repo in all of these but one, and says that its top is the right folder. A newer git
        // (2.56.1 on GitHub's runner) refuses a pipe as `.git` outright; either answer is git's, and the checks below are the kit's.
        const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: clone, encoding: 'utf8', env: { ...ENV, ...oldGit() } })
        const gitAnswers = what === 'an empty file' ? [''] : what === 'a pipe' ? ['', `${realpathSync(clone)}\n`] : [`${realpathSync(clone)}\n`]
        expect(gitAnswers, what).toContain(top.stdout)
        for (const folder of ['.', 'src', 'below', 'refs/heads']) {
          const readings = api(join(clone, folder), '[m.readWorkTreeSettings(), m.readCommitSettings("HEAD")]', env)
          for (const reading of readings) expect(reading, `${what}, from ${folder}`).toMatchObject({ ok: false, settings: DEFAULTS })
          expectRefused(join(clone, folder), 'git repo', env, `${what}, from ${folder}`)
        }
        for (const args of [[], ['--commit', 'HEAD'], ['--commit', 'origin/main']]) expectError(clone, args, 'git repo', env)
        rmSync(entry, { recursive: true })
      }
      expect(readdirSync(ran), 'no planted command ran').toEqual([])
    }, 30_000)

    it.each([
      ['an empty folder', (entry) => mkdirSync(entry)],
      ['a folder that is not a repo', (entry) => mkdirSync(join(entry, 'refs'), { recursive: true })],
      ['an empty file', (entry) => writeFileSync(entry, '')],
      ['a file with other text', (entry) => writeFileSync(entry, 'hello\n')],
      ['a file with a good path after another word', (entry) => writeFileSync(entry, 'GITDIR: ../.git\n')],
      ['a file with no path', (entry) => writeFileSync(entry, 'gitdir: \n')],
      ['a file that leads nowhere', (entry) => writeFileSync(entry, 'gitdir: ../nowhere\n')],
      ['a file that leads to a file', (entry) => writeFileSync(entry, 'gitdir: ../.saen/process.json\n'), `${NO_REPO}: git cannot use`],
      ['a file that leads to a folder that is not a repo', (entry) => writeFileSync(entry, 'gitdir: ../other\n'), `${NO_REPO}: git cannot use`],
      ['a file that is not UTF-8', (entry) => writeFileSync(entry, Buffer.from('gitdir: ../\xff\n', 'latin1'))],
      ['a file with a NUL', (entry) => writeFileSync(entry, 'gitdir: ../.git\0x\n')],
      ['a file of 2 MiB', (entry) => writeFileSync(entry, `gitdir: ../.git${'\n'.repeat(2 * 1024 * 1024)}`)],
      ['a link to nothing', (entry) => symlinkSync('nothing', entry)],
      ['a link to itself', (entry) => symlinkSync('.git', entry)],
      ['a link to a file with other text', (entry) => symlinkSync('../.saen/process.json', entry)],
      ['a pipe', (entry) => expect(spawnSync('mkfifo', [entry]).status).toBe(0)],
    ])('a .git that is %s is an error; the repo further up is never used', (_name, make, needle = UNSURE) => {
      const outer = repo(withKeys(ON))
      const inner = join(outer, 'inner')
      mkdirSync(join(inner, 'a'), { recursive: true })
      mkdirSync(join(outer, 'other'))
      put(inner, withKeys(ON))
      commitAll(outer)
      make(join(inner, '.git'))
      const env = gitEnv()
      for (const dir of [inner, join(inner, 'a')]) {
        for (const args of [[], ['--commit', 'HEAD']]) expectError(dir, args, needle, env)
        expectRefused(dir, needle, env)
      }
    })
  })

  // ── ordinary setups ──

  /** One way to set up a repo: its top, and the git folder that its `.git` leads to. */
  function ordinary() {
    const parent = temp()
    const main = join(parent, 'main')
    mkdirSync(main)
    git(main, 'init', '-q', '-b', 'main')
    put(main, withKeys(ON))
    commitAll(main)
    return { parent, main }
  }
  function worktree(at) {
    const { main } = ordinary()
    const top = join(main, at)
    git(main, 'worktree', 'add', '-q', '-b', 'other', top)
    return { main, top, gitDir: join(main, '.git', 'worktrees', basename(top)) }
  }
  function submodule() {
    const { parent, main } = ordinary()
    const outer = join(parent, 'outer')
    mkdirSync(outer)
    git(outer, 'init', '-q', '-b', 'main')
    git(outer, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', main, 'sub')
    return { top: join(outer, 'sub'), gitDir: join(outer, '.git', 'modules', 'sub') }
  }
  /** The main repo, with its git folder moved away and `make` putting something in its place. */
  function moved(make, name = 'moved.git') {
    const { parent, main } = ordinary()
    const gitDir = join(parent, name)
    renameSync(join(main, '.git'), gitDir)
    make(join(main, '.git'))
    return { top: main, gitDir }
  }

  const SETUPS = [
    ['a normal clone', () => {
      const { parent, main } = ordinary()
      git(parent, 'clone', '-q', main, 'clone')
      return { top: join(parent, 'clone'), gitDir: join(parent, 'clone', '.git') }
    }],
    ['a linked worktree', () => worktree('../other')],
    ['a linked worktree with relative paths', () => {
      const { top, gitDir } = worktree('../other')
      writeFileSync(join(top, '.git'), 'gitdir: ../main/.git/worktrees/other\n')
      writeFileSync(join(gitDir, 'gitdir'), '../../../../other/.git\n')
      return { top, gitDir }
    }],
    ['a linked worktree inside the main work tree', () => worktree('trees/other')],
    ['a linked worktree inside the main .git folder', () => worktree('.git/trees/other')],
    ['a linked worktree that was moved by hand, so the main repo still has its old path', () => {
      const { top, gitDir } = worktree('../other')
      renameSync(top, `${top}-moved`)
      return { top: `${top}-moved`, gitDir }
    }],
    ['a linked worktree of a bare repo', () => {
      const { parent, main } = ordinary()
      git(parent, 'clone', '-q', '--bare', main, '.bare')
      writeFileSync(join(parent, '.git'), 'gitdir: ./.bare\n')
      git(parent, 'worktree', 'add', '-q', 'tree', 'main')
      return { top: join(parent, 'tree'), gitDir: join(parent, '.bare', 'worktrees', 'tree') }
    }],
    ['a submodule', submodule],
    ['a submodule that still has its own .git folder', () => {
      const { top, gitDir } = submodule()
      git(top, 'config', '--unset', 'core.worktree')
      rmSync(join(top, '.git'))
      renameSync(gitDir, join(top, '.git'))
      return { top, gitDir: join(top, '.git') }
    }],
    ['git init --separate-git-dir', () => {
      const { parent, main } = ordinary()
      git(main, 'init', '-q', `--separate-git-dir=${join(parent, 'separate')}`)
      return { top: main, gitDir: join(parent, 'separate') }
    }],
    ['a .git file with a relative path and a Windows line end', () => moved((entry) => writeFileSync(entry, 'gitdir: ../moved.git\r\n'))],
    ['a .git file whose path goes up from behind a link', () => moved((entry) => {
      mkdirSync(join(entry, '..', '..', 'a', 'b'), { recursive: true })
      symlinkSync('a/b', join(entry, '..', '..', 'link'))
      writeFileSync(entry, 'gitdir: ../link/../../moved.git')
    })],
    ['a .git that is a link to a folder', () => moved((entry) => symlinkSync('../moved.git', entry))],
    ['a .git that is a link to a .git file', () => moved((entry) => {
      mkdirSync(join(entry, '..', '..', 'elsewhere', 'deep'), { recursive: true })
      writeFileSync(join(entry, '..', '..', 'elsewhere', 'deep', 'file'), 'gitdir: ../moved.git\n')
      symlinkSync('../elsewhere/deep/file', entry)
    })],
    ['a git folder beside the work tree, with a longer form of its name', () => moved((entry) => writeFileSync(entry, 'gitdir: ../main.git'), 'main.git')],
    ['core.worktree with the full path of the folder itself', () => {
      const { main } = ordinary()
      git(main, 'config', 'core.worktree', main)
      return { top: main, gitDir: join(main, '.git') }
    }],
    ['core.worktree with a relative path to the folder itself', () => {
      const { main } = ordinary()
      git(main, 'config', 'core.worktree', '..')
      return { top: main, gitDir: join(main, '.git') }
    }],
    ['folder names with a space, quotes, letters outside ASCII and a final line break', () => {
      const { parent, main } = ordinary()
      const top = join(parent, ' "é😀\' \n')
      renameSync(main, top)
      return { top, gitDir: join(top, '.git') }
    }],
  ]

  it.each(SETUPS)('%s still works, from the top, from a folder in it and through a link', (_, make) => {
    const { top } = make()
    mkdirSync(join(top, 'a', 'b'), { recursive: true })
    const link = join(temp(), 'link')
    symlinkSync(join(top, 'a', 'b'), link)
    for (const dir of [top, join(top, 'a', 'b'), link]) {
      for (const args of [[], ['--commit', 'HEAD']]) {
        const shown = optIn(dir, ['show', ...args])
        expect(shown.status, shown.stderr).toBe(0)
        expect(shown.stdout).toContain('optIn.runLedger: on')
      }
    }
  })

  it.each(SETUPS)('findTop: %s', (_, make) => {
    const { top, gitDir } = make()
    mkdirSync(join(top, 'a', 'b'), { recursive: true })
    const link = join(temp(), 'link')
    symlinkSync(join(top, 'a', 'b'), link)
    const found = { ok: true, error: null, top: realpathSync(top), gitDir: realpathSync(gitDir) }
    for (const dir of [top, join(top, 'a', 'b'), link]) {
      expect(findTop(dir)).toEqual(found)
      expect(findTop(temp(), dir)).toEqual(found)
    }
    expect(git(top, 'rev-parse', '--absolute-git-dir'), 'git says the same').toBe(found.gitDir)
  })

  // ── setups that are errors ──

  it.each([
    ['core.worktree names another folder', 'its work tree is', () => {
      const { parent, main } = ordinary()
      mkdirSync(join(parent, 'elsewhere'))
      put(join(parent, 'elsewhere'), withKeys(ON))
      git(main, 'config', 'core.worktree', join(parent, 'elsewhere'))
      return main
    }],
    ['core.worktree names a folder further up', 'its work tree is', () => {
      const { parent, main } = ordinary()
      put(parent, withKeys(ON))
      git(main, 'config', 'core.worktree', '../..')
      return main
    }],
    ['core.worktree names a folder that is not there', 'its work tree is', () => {
      const { main } = ordinary()
      git(main, 'config', 'core.worktree', '/nowhere')
      return main
    }],
    ['the repo is bare', NO_REPO, () => {
      const { main } = ordinary()
      git(main, 'config', 'core.bare', 'true')
      return main
    }],
    ['an empty .git, and the repo further up names this folder as its work tree', 'its git folder is', () => {
      const { main } = ordinary()
      const inner = join(main, 'inner')
      mkdirSync(join(inner, '.git'), { recursive: true })
      put(inner, withKeys(ON))
      git(main, 'config', 'core.worktree', inner)
      return inner
    }],
    ...['repo', '..repo', '.git-data'].flatMap((name) => [
      [`.git is a link to ${name}, inside the work tree`, 'inside the work tree', () => {
        const { main } = ordinary()
        renameSync(join(main, '.git'), join(main, name))
        symlinkSync(name, join(main, '.git'))
        return main
      }],
      [`.git is a file that leads to ${name}, inside the work tree`, 'inside the work tree', () => {
        const { main } = ordinary()
        renameSync(join(main, '.git'), join(main, name))
        writeFileSync(join(main, '.git'), `gitdir: ${name}\n`)
        return main
      }],
    ]),
  ])('%s: an error (%s)', (_, needle, make) => {
    const dir = make()
    expect(git(dir, 'rev-parse', '--absolute-git-dir'), 'git can use it').not.toBe('')
    for (const args of [[], ['--commit', 'HEAD']]) expectError(dir, args, needle)
    expectRefused(dir, needle)
  })

  it('a working folder that is the .git folder, or is in it, is an error', () => {
    const { main, gitDir } = worktree('../other')
    for (const dir of [join(main, '.git'), join(main, '.git', 'refs', 'heads'), gitDir, submodule().gitDir]) {
      for (const args of [[], ['--commit', 'HEAD']]) expectError(dir, args, NO_REPO)
      expect(findTop(dir)).toMatchObject({ ok: false, top: null, gitDir: null })
      expectRefused(dir, NO_REPO)
    }
  })

  // ── findTop on its own ──

  it('findTop starts no git, and works without one', () => {
    const { main } = ordinary()
    const noGit = { PATH: temp('kit-opt-in-empty-') }
    const found = { ok: true, error: null, top: realpathSync(main), gitDir: realpathSync(join(main, '.git')) }
    expect(api(join(main, '.saen'), 'm.findTop()', noGit)).toEqual(found)
    const spy = gitSpy()
    expect(api(join(main, '.saen'), 'm.findTop()', spy.env)).toEqual(found)
    expect(existsSync(spy.log)).toBe(false)
  })

  it('findTop: only a name that is exactly .git counts, and the nearest one wins', () => {
    const { main } = ordinary()
    const near = join(main, 'near')
    for (const name of ['git', '.git ', '.gitignore', 'x.git', '.git.git']) mkdirSync(join(main, 'a', 'b', name), { recursive: true })
    mkdirSync(join(near, '.git'), { recursive: true })
    mkdirSync(join(near, 'a'))
    expect(findTop(join(main, 'a', 'b', '.git.git')).top).toBe(realpathSync(main))
    expect(findTop(join(near, 'a')).top).toBe(realpathSync(near))
  })

  it('findTop: with no .git up to the root it is an error, and a path in an error is escaped', () => {
    const dir = join(temp(), 'a\u001b[2Jb')
    mkdirSync(dir)
    for (const found of [findTop(dir), findTop('/', dir), findTop('/')]) {
      expect(found).toMatchObject({ ok: false, top: null, gitDir: null })
      expect(found.error).toContain(NO_REPO)
    }
    const missing = findTop('/', join(dir, 'nope'))
    expect(missing).toMatchObject({ ok: false, top: null, gitDir: null })
    expect(missing.error).toContain('a\\x1b[2Jb/nope')
    expect(missing.error).not.toContain('\u001b')
  })

  it('findTop: null and undefined mean the working folder; a bad cwd of any type is an error, never a throw', () => {
    const { main } = ordinary()
    const top = realpathSync(main)
    const url = pathToFileURL(main).href
    for (const cwd of ['', 'undefined', 'null', '"."', '".saen/.."', `new URL(${JSON.stringify(url)})`, `Buffer.from(${JSON.stringify(main)})`]) {
      expect(api(main, `m.findTop(${cwd})`), cwd).toMatchObject({ ok: true, top })
      expect(api(main, `m.readWorkTreeSettings(${cwd})`), cwd).toMatchObject({ ok: true, settings: { optIn: ALL_ON } })
      expect(api(main, `m.readCommitSettings("HEAD"${cwd && `, ${cwd}`})`), cwd).toMatchObject({ ok: true, settings: { optIn: ALL_ON } })
    }
    const bad = [
      '""', '7', '0', 'false', 'true', '{}', '[]', '["."]', '() => 1', 'Symbol("x")', '1n', '"\\u0000"', 'new URL("http://x/")',
      'new Proxy({}, { get() { throw null } })', '"nope"', '".saen/process.json"', '".saen/process.json/x"', '"/" + "a/".repeat(3000)',
      '"a".repeat(5000)',
    ]
    for (const cwd of bad) {
      const [found, disk, commit] = api(
        main,
        `[m.findTop(${cwd}), m.readWorkTreeSettings(${cwd}), m.readCommitSettings("HEAD", ${cwd})]`,
      )
      expect(found, cwd).toMatchObject({ ok: false, top: null, gitDir: null })
      expect(typeof found.error, cwd).toBe('string')
      for (const reading of [disk, commit]) expect(reading, cwd).toMatchObject({ ok: false, settings: DEFAULTS })
    }
  }, 30_000)

  it('findTop: a working folder that was deleted is an error', () => {
    const { main } = ordinary()
    mkdirSync(join(main, 'gone'))
    const code = '(process.chdir("gone"), process.getBuiltinModule("fs").rmdirSync("../gone"), [m.findTop(), m.readWorkTreeSettings()])'
    const [found, reading] = api(main, code)
    expect(found).toMatchObject({ ok: false, top: null })
    expect(reading).toMatchObject({ ok: false, settings: DEFAULTS })
  })

  it.skipIf(process.getuid?.() === 0)('a folder that cannot be searched is an error; the repo further up is never used (skipped only as root)', () => {
    const { main } = ordinary()
    const locked = join(main, 'locked')
    mkdirSync(join(locked, 'inner'), { recursive: true })
    try {
      chmodSync(locked, 0o600)
      expect(findTop(main, locked), 'given as cwd').toMatchObject({ ok: false, top: null })
      expect(api(main, `m.readWorkTreeSettings(${JSON.stringify(locked)})`)).toMatchObject({ ok: false, settings: DEFAULTS })
      chmodSync(locked, 0o700)
      const lock = `process.getBuiltinModule("fs").chmodSync(${JSON.stringify(locked)}, 0o600)`
      const [found, reading] = api(join(locked, 'inner'), `(${lock}, [m.findTop(), m.readWorkTreeSettings()])`)
      expect(found, 'further up').toMatchObject({ ok: false, top: null })
      expect(found.error).toContain('EACCES')
      expect(reading).toMatchObject({ ok: false, settings: DEFAULTS })
      chmodSync(locked, 0o300) // it can be searched but not listed, as some home folders are
      expect(findTop(main, join(locked, 'inner'))).toMatchObject({ ok: true, top: realpathSync(main) })
    } finally {
      chmodSync(locked, 0o700)
    }
  })

  it('very deep folders: a path that fits works; one that is too long to check is an error, and nothing throws', () => {
    const { main } = ordinary()
    /** Makes a chain of folders below the repo, goes to a folder whose path has `length` characters, and reads there. */
    const at = (length) =>
      api(
        main,
        `(() => {
          const fs = process.getBuiltinModule('fs')
          for (let left = ${length} - ${realpathSync(main).length}; left > 0; ) {
            const size = left > 202 ? 200 : left - 1
            fs.mkdirSync('d'.repeat(size), { recursive: true })
            process.chdir('d'.repeat(size))
            left -= size + 1
          }
          return [m.findTop(), m.readWorkTreeSettings()]
        })()`,
      )
    try {
      for (const length of [1000, 4000]) {
        const [found, reading] = at(length)
        expect(found, String(length)).toMatchObject({ ok: true, top: realpathSync(main) })
        expect(reading, String(length)).toMatchObject({ ok: true, settings: { optIn: ALL_ON } })
      }
      // the path still fits, but the path of a .git in that folder does not
      const [found, reading] = at(4093)
      expect(found).toMatchObject({ ok: false, top: null })
      expect(found.error).toContain('ENAMETOOLONG')
      expect(reading).toMatchObject({ ok: false, settings: DEFAULTS })
      for (const longer of at(6000)) expect(longer).toMatchObject({ ok: false })
    } finally {
      spawnSync('rm', ['-rf', '--', join(main, 'd'.repeat(200))]) // rmSync cannot delete a path this long
    }
  })

  it('a folder whose name is not UTF-8 is an error: its repo is never mistaken for another one', () => {
    const { main } = ordinary()
    const inner = Buffer.concat([Buffer.from(`${main}/`), Buffer.from([0xff])])
    mkdirSync(inner)
    const bytes = `Buffer.from(${JSON.stringify(inner.toString('latin1'))}, 'latin1')`
    expect(api(main, `m.findTop(${bytes})`)).toMatchObject({ ok: false, top: null })
    // where the name that its bytes are shown as is a real folder too
    mkdirSync(join(main, '�'))
    expect(api(main, `m.findTop(${bytes})`)).toMatchObject({ ok: false, top: null })
    expect(api(main, `m.readWorkTreeSettings(${bytes})`)).toMatchObject({ ok: false, settings: DEFAULTS })
    expect(findTop(join(main, '�'))).toMatchObject({ ok: true, top: realpathSync(main) })
  })

  // ── openRepo: findTop, and git's own two answers ──

  it.each(SETUPS)('openRepo: %s', (_, make) => {
    const { top, gitDir } = make()
    mkdirSync(join(top, 'a', 'b'), { recursive: true })
    const link = join(temp(), 'link')
    symlinkSync(join(top, 'a', 'b'), link)
    const opened = { ok: true, error: null, top: realpathSync(top), gitDir: realpathSync(gitDir) }
    const given = [top, join(top, 'a', 'b'), link].map((dir) => `m.openRepo(${JSON.stringify(dir)})`)
    expect(api(temp(), `[${given.join(', ')}]`)).toEqual([opened, opened, opened])
    expect(api(link, 'm.openRepo()')).toEqual(opened)
  })

  it('openRepo and both readers: without a git that can be started, it is an error, and the path in it is escaped', () => {
    const { parent, main } = ordinary()
    const top = join(parent, 'a\u001b[2J\u202eb')
    renameSync(main, top)
    expect(api(top, 'm.openRepo()')).toMatchObject({ ok: true, top: realpathSync(top) })
    const bin = temp('kit-opt-in-empty-')
    const needle = `cannot run git in ${realpathSync(parent)}/a\\x1b[2J\\u202eb: `
    expectRefused(top, needle, { PATH: bin }, 'it is missing')
    writeFileSync(join(bin, 'git'), '#!/bin/sh\n', { mode: 0o600 })
    expectRefused(top, needle, { PATH: bin }, 'it is not a program')
  })

  it.each([
    ['always fails', `${NO_REPO}: git cannot use`, () => 'exit 128'],
    ['is killed', `${NO_REPO}: git cannot use`, () => 'kill -9 $$'],
    ['gives the right answers, but fails', `${NO_REPO}: git cannot use`, (real) => `'${real}' "$@"; exit 1`],
    ['fails only for the git folder', `${NO_REPO}: git cannot use`, () => 'case "$*" in *--absolute-git-dir) exit 1;; esac'],
    ['fails only for the work tree', `${NO_REPO}: git cannot use`, () => 'case "$*" in *--show-toplevel) exit 1;; esac'],
    ['prints nothing', UNSURE, () => 'exit 0'],
    ['prints more than 1 MiB', 'larger than', () => 'head -c 2000000 /dev/zero; exit 0'],
  ])('openRepo and both readers: when git %s, it is an error (%s)', (_, needle, first) => {
    expectRefused(ordinary().main, needle, fakeGit(first(realGit())))
  })

  it.each([
    ['git folder', '--absolute-git-dir', '.git'],
    ['work tree', '--show-toplevel', '.'],
  ])("openRepo and both readers: when only git's %s is another repo's, it is an error", (what, option, path) => {
    const { main } = ordinary()
    const other = ordinary().main
    const answer = (dir) => fakeGit(`case "$*" in *${option}) echo '${join(realpathSync(dir), path)}'; exit;; esac`)
    expect(api(main, 'm.openRepo()', answer(main)), 'the right answer').toMatchObject({ ok: true })
    expectRefused(main, `${UNSURE}: git does not say that its ${what} is ${join(realpathSync(main), path)}`, answer(other))
    expectRefused(main, `its ${what} is`, answer(join(main, '.saen')), 'a folder of this repo')
  })

  it('openRepo never throws: null and undefined mean the working folder, and any other bad cwd is an error', () => {
    const { main } = ordinary()
    const boom = '() => { throw new Error("bo\\u001bom") }'
    // what these throw cannot be read as an error: reading its text, or its type, throws too
    const odd = [
      '({ constructor: { get name() { throw Object.assign(new Error(), { message: Symbol("x") }) } } })',
      '({ constructor: { get name() { throw new Proxy({}, { getPrototypeOf() { throw null } }) } } })',
    ]
    const good = ['', 'null', 'undefined', '"."']
    const bad = [
      '7', 'NaN', 'false', '""', 'Symbol("x")', `({ toString: ${boom} })`, `({ [Symbol.toPrimitive]: ${boom} })`,
      `({ constructor: { get name() { return (${boom})() } } })`, ...odd, '"nope"', '"nope/\\u001b"', '".saen/process.json"', '"\\u0000"',
    ]
    const call = (name, cwd) => `(() => { try { return m.${name}(${cwd}) } catch { return 'it threw' } })()`
    const all = (name, list) => api(main, `[${list.map((cwd) => call(name, cwd)).join(', ')}]`)
    const opened = { ok: true, error: null, top: realpathSync(main), gitDir: realpathSync(join(main, '.git')) }
    for (const name of ['openRepo', 'findTop']) {
      expect(all(name, good), name).toEqual(good.map(() => opened))
      const results = all(name, bad)
      for (const [i, cwd] of bad.entries()) {
        expect(results[i], `${name}(${cwd})`).toEqual({ ok: false, error: expect.stringContaining(UNSURE), top: null, gitDir: null })
        expect([...results[i].error].filter((c) => isHidden(c.charCodeAt(0))), cwd).toEqual([])
      }
    }
    // the readers' text for these two is new: the error is now openRepo's, which does not throw
    for (const cwd of odd) {
      const readings = api(main, `[m.readWorkTreeSettings(${cwd}), m.readCommitSettings("HEAD", ${cwd})]`)
      for (const reading of readings) {
        expect(reading).toEqual({ ok: false, errors: [`${UNSURE}: an unknown error`], settings: DEFAULTS })
      }
    }
  })

  it('openRepo: a caller that changes one result does not change the next', () => {
    const { main } = ordinary()
    const [first, second] = api(
      main,
      '(() => { const a = m.openRepo(); const b = { ...a }; a.ok = false; a.top = null; return [b, m.openRepo()] })()',
    )
    expect(first).toMatchObject({ ok: true, top: realpathSync(main) })
    expect(second).toEqual(first)
  })

  // ── how git is run ──

  it('SAFE_GIT cannot be changed, and openRepo starts git only twice: in the top folder, with those options', () => {
    const { main } = ordinary()
    mkdirSync(join(main, 'a', 'b'), { recursive: true })
    expect(
      api(
        main,
        `(() => {
          const tries = [() => m.SAFE_GIT.push('x'), () => m.SAFE_GIT.pop(), () => { m.SAFE_GIT[1] = 'x' }, () => { m.SAFE_GIT.length = 0 }]
          const threw = tries.map((change) => { try { change(); return false } catch { return true } })
          return [m.SAFE_GIT, Object.isFrozen(m.SAFE_GIT), threw]
        })()`,
      ),
    ).toEqual([['-c', 'safe.bareRepository=explicit'], true, [true, true, true, true]])

    const log = join(temp('kit-opt-in-log-'), 'git.log')
    const env = fakeGit(`printf '%s: %s\\n' "$(pwd -P)" "$*" >> '${log}'`)
    const safe = api(join(main, 'a', 'b'), '(m.openRepo(), m.SAFE_GIT)', env).join(' ')
    expect(readFileSync(log, 'utf8').trimEnd().split('\n')).toEqual(
      ['--absolute-git-dir', '--show-toplevel'].map((option) => `${realpathSync(main)}: --no-replace-objects ${safe} rev-parse ${option}`),
    )
  })

  it('gitEnv leaves out every GIT_* name and nothing else, then adds extra; process.env does not change', () => {
    const removed = ['GIT_', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_CONFIG_COUNT', 'GIT_ALLOW_PROTOCOL', 'GIT_A_NAME_NO_GIT_HAS_YET']
    const kept = ['GIT', 'GITHUB_X', 'MY_GIT_DIR', 'git_dir', ' GIT_DIR', 'OTHER']
    const env = Object.fromEntries([...removed, ...kept].map((name) => [name, `the caller's ${name}`]))
    const extra = { GIT_DIR: 'mine', GIT_NEW: 'mine', OTHER: 'mine', NEW: 'mine' }
    const result = api(
      temp(),
      `(() => {
        const before = { ...process.env }
        const extra = Object.freeze(${JSON.stringify(extra)})
        const [plain, again, empty, given] = [m.gitEnv(), m.gitEnv(), m.gitEnv({}), m.gitEnv(extra)]
        const copy = { ...plain }
        for (const name of Object.keys(plain)) delete plain[name]
        Object.assign(plain, { GIT_DIR: 'x', OTHER: 'x' })
        return {
          before, after: { ...process.env }, copy, again, empty, given,
          separate: new Set([process.env, extra, plain, again, empty, given]).size,
        }
      })()`,
      env,
    )
    const before = result.before
    expect(before).toMatchObject(env)
    const clean = Object.fromEntries(Object.entries(before).filter(([name]) => !removed.includes(name)))
    for (const name of kept) expect(clean).toHaveProperty(name, `the caller's ${name}`)
    expect(result).toEqual({ before, after: before, copy: clean, again: clean, empty: clean, given: { ...clean, ...extra }, separate: 6 })
  })

  it("the header's example for other scripts runs git only in the repo that openRepo gave, and stops when it fails", () => {
    const lines = readFileSync(SCRIPT, 'utf8').split('\n')
    const start = lines.findIndex((line) => line.startsWith('//     import '))
    expect(start, 'the header has an example').toBeGreaterThan(0)
    const example = lines.slice(start, lines.findIndex((line, i) => i > start && !line.startsWith('//     ')))
    const dir = temp()
    copyFileSync(SCRIPT, join(dir, 'opt-in.mjs'))
    const script = join(dir, 'example.mjs')
    writeFileSync(script, [...example.map((line) => line.slice('//     '.length)), 'process.stdout.write(head.stdout)', ''].join('\n'))

    const { clone, ran } = plantedClone('above/evil', 'its own copies')
    const other = ordinary().main
    for (const env of [{}, oldGit(), { GIT_DIR: join(other, '.git'), GIT_WORK_TREE: other }]) {
      for (const folder of ['.', 'above/evil/below', 'above/evil/fake']) {
        const r = runScript(script, join(clone, folder), [], env)
        expect(r, folder).toEqual({ status: 0, stdout: `${git(clone, 'rev-parse', 'HEAD')}\n`, stderr: '' })
      }
    }
    expect(readdirSync(ran), 'no planted command ran').toEqual([])

    const { env, log } = gitSpy()
    const r = runScript(script, temp(), [], env)
    expect(r).toMatchObject({ status: 1, stdout: '' })
    expect(r.stderr).toContain(`Error: ${NO_REPO}`)
    expect(existsSync(log), 'git was not started').toBe(false)
  })

  it('every git command runs in the top folder, with safe.bareRepository=explicit', () => {
    const { main } = ordinary()
    mkdirSync(join(main, 'a', 'b'), { recursive: true })
    const short = git(main, 'rev-parse', 'HEAD').slice(0, 12)
    const bin = temp('kit-opt-in-bin-')
    const log = join(bin, 'git.log')
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf '%s: %s\\n' "$(pwd -P)" "$*" >> '${log}'\nexec '${realGit()}' "$@"\n`, { mode: 0o755 })
    for (const args of [[], ['--commit', short]]) {
      expect(optIn(join(main, 'a', 'b'), ['show', ...args], { PATH: bin + delimiter + PATH })).toMatchObject({ status: 0, stderr: '' })
    }
    const calls = readFileSync(log, 'utf8').trimEnd().split('\n')
    for (const part of ['--absolute-git-dir', '--show-toplevel', '--verify', '--disambiguate', 'ls-tree', 'cat-file']) {
      expect(calls.some((call) => call.includes(part)), part).toBe(true)
    }
    for (const call of calls) expect(call.startsWith(`${realpathSync(main)}: --no-replace-objects -c safe.bareRepository=explicit `), call).toBe(true)
  })

  it('the paths that git prints are compared as real paths', () => {
    const { parent, main } = ordinary()
    symlinkSync('main', join(parent, 'link'))
    const bin = temp('kit-opt-in-bin-')
    const answer = (option, path) => `case "$*" in *${option}) echo '${path}'; exit;; esac\n`
    const fake = (dir, top) =>
      writeFileSync(
        join(bin, 'git'),
        `#!/bin/sh\n${answer('--absolute-git-dir', dir)}${answer('--show-toplevel', top)}exec '${realGit()}' "$@"\n`,
        { mode: 0o755 },
      )
    const env = { PATH: bin + delimiter + PATH }
    fake(join(parent, 'link', '.git'), join(parent, 'link'))
    for (const args of [[], ['--commit', 'HEAD']]) expect(optIn(main, ['check', ...args], env)).toMatchObject({ status: 0 })
    for (const [dir, top] of [[join(parent, 'link'), join(parent, 'link')], [join(parent, 'link', '.git'), parent], ['', ''], ['/nowhere', '/nowhere']]) {
      fake(dir, top)
      for (const args of [[], ['--commit', 'HEAD']]) expectError(main, args, UNSURE, env)
    }
  })
})

// ── DW-4 ─────────────────────────────────────────────────────────────────────

describe('never blocks (DW-4)', () => {
  /** A repo the kit check passes: the settings and a lock that lists one real kit file. */
  function lockedRepo() {
    const dir = repo(withKeys())
    copyFileSync(READ_PROCESS, join(dir, '.saen', 'read-process.mjs'))
    const hash = `sha256-${createHash('sha256').update(readFileSync(READ_PROCESS)).digest('hex')}`
    writeFileSync(
      join(dir, '.saen', 'process-kit.lock.json'),
      JSON.stringify({
        schemaVersion: 1,
        kitVersion: '1.2.0',
        layers: withKeys().layers,
        files: { '.saen/read-process.mjs': hash },
      }),
    )
    return dir
  }
  const todaysScripts = (dir) => [
    runScript(READ_PROCESS, dir, ['commands.verifyPr']),
    runScript(KIT_CHECK, dir, []),
  ]
  const dir = lockedRepo()
  const before = todaysScripts(dir)

  it('without a bad value both scripts pass', () => {
    const { verifyPr } = withKeys().commands
    expect(before[0]).toEqual({ status: 0, stdout: `${verifyPr}\n`, stderr: '' })
    expect(before[1]).toMatchObject({ status: 0, stderr: '' })
    expect(before[1].stdout).toContain('ok: 1 files match the lock')
    expect(optIn(dir, ['check']).status).toBe(0)
  })

  it.each(BAD)('%s: read-process.mjs and process-kit-check.mjs answer as before', (_, bad, key) => {
    put(dir, withKeys(bad))
    expectCheckFails(dir, [], `opt-in: ${key}:`)
    expect(todaysScripts(dir)).toEqual(before)
  })

  it.each([
    ['a key given twice', '"optIn":{"runLedger":true,"runLedger":false}', 'runLedger'],
    ['__proto__ under a group', '"optIn":{"__proto__":{"runLedger":true}}', 'optIn.__proto__'],
  ])('%s: the same', (_, extra, key) => {
    put(dir, `${JSON.stringify(withKeys()).slice(0, -1)},${extra}}`)
    expectCheckFails(dir, [], `opt-in: ${key}:`)
    expect(todaysScripts(dir)).toEqual(before)
  })

  // story 101.1, DW-8: the 1.4 suite over the new rows
  it.each(NEW_BAD)('story 101.1, DW-8: %s: read-process.mjs and process-kit-check.mjs answer as before', (_, bad, key) => {
    put(dir, withKeys(bad))
    expectCheckFails(dir, [], `opt-in: ${key}:`)
    expect(todaysScripts(dir)).toEqual(before)
  })

  it('story 101.1, DW-8: a switch without its value, a repeated floor key and a maxLoad of 1e400: the same', () => {
    for (const [bad, key] of [
      [{ optIn: { checksRan: true } }, 'ci.expectedChecks'],
      [{ optIn: { judgeFromMain: true } }, 'judgeFiles'],
      [{ optIn: { depsGate: true } }, 'deps.approvedFile'],
      [{ optIn: { nightly: true } }, 'nightly.window'],
    ]) {
      put(dir, withKeys(bad))
      expectCheckFails(dir, [], `opt-in: ${key}:`)
      expect(todaysScripts(dir)).toEqual(before)
    }
    const text = JSON.stringify(withKeys())
    for (const [extra, key] of [
      ['"nightly":{"maxLoad":1e400}', 'nightly.maxLoad'],
      [`"qualityFloor":{"exceptions":{"lint":${JSON.stringify(EXCEPTION)},"lint":${JSON.stringify(EXCEPTION)}}}`, 'lint'],
    ]) {
      put(dir, `${text.slice(0, -1)},${extra}}`)
      expectCheckFails(dir, [], `opt-in: ${key}:`)
      expect(todaysScripts(dir)).toEqual(before)
    }
    put(dir, text.replace('"verifyCommit"', '"lint":"a","lint":"b","verifyCommit"'))
    expectCheckFails(dir, [], 'opt-in: commands.lint: the key is there twice')
    expect(todaysScripts(dir)).toEqual(before)
  })

  it('story 101.1, DW-8: "commands" that is not an object is an error here, and process-kit-check.mjs still names its missing keys', () => {
    const other = lockedRepo()
    put(other, withKeys({ commands: 'npm test' }))
    expectCheckFails(other, [], 'opt-in: commands: must be an object')
    const checked = runScript(KIT_CHECK, other, [])
    expect(checked.status).toBe(1)
    expect(checked.stdout + checked.stderr).toContain('missing key: commands.verifyCommit')
    expect(checked.stdout + checked.stderr).toContain('missing key: commands.verifyPr')
  })
})

// ── DW-5 ─────────────────────────────────────────────────────────────────────

describe('contract C4 (DW-5)', () => {
  it('lists exactly the keys show prints', () => {
    const listed = [...c4().matchAll(/^\| (`.+?`) \|/gm)].flatMap(([, cell]) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]))
    const printed = optIn(repo(withKeys()), ['show']).stdout.trimEnd().split('\n').map((line) => line.split(':')[0])
    // 10 of 1.4, 5 new switches and 13 new values (story 101.1), 2 of 1.6 (story 102.4), 3 of 1.7 (story 104.5),
    // story.companions (story 104.11), 22 of 1.8 (story 106.5), the approvals line of 1.8.1 (stories 107.1 and 107.5)
    expect(printed).toHaveLength(63) // and 5 of 1.8.2 (story 108.1), 1 of 1.8.3 (109.1)
    // the contract also has a row for each 1.8 key that show does not print (story 106.5, DW-6)
    const NOT_PRINTED = ['broker.classCpu', 'sizeLimit.warnAt', 'sizeLimit.include', 'sizeLimit.baseline', 'fullCheck.maxScale']
    expect(listed.filter((key) => !NOT_PRINTED.includes(key))).toEqual(printed) // sessions.mode (1.8.3) has its row since story 109.7
    for (const key of NOT_PRINTED) expect(listed, key).toContain(key)
  })
})

// ── story 101.1: the settings of kit 1.5.0 ───────────────────────────────────

describe('story 101.1, DW-1: off by default', () => {
  it.each(REPOS)("%s's settings: show prints the 56 default lines, each new switch off, on disk and from a commit", (name) => {
    const dir = repo(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'))
    const commit = commitAll(dir)
    for (const args of [[], ['--commit', commit]]) {
      const shown = optIn(dir, ['show', ...args])
      expect(shown).toMatchObject({ status: 0, stderr: '' })
      const lines = shown.stdout.trimEnd().split('\n')
      expect(lines).toHaveLength(63) // story.companions added by story 104.11, 22 lines by story 106.5, 1 by 107.1, 5 by 108.1
      expect(lines.slice(4, 9)).toEqual(NEW_SWITCHES.map((switchName) => `optIn.${switchName}: off`))
      expect(lines.slice(0, 34).slice(-19)).toEqual([...NEW_DEFAULT_LINES, ...STORY_DEFAULT_LINES, ...WORKERS_DEFAULT_LINES, ...BROKER_DEFAULT_LINES])
      expect(lines.slice(34, -1)).toEqual(linesFor(name).slice(34, -1))
      expect(optIn(dir, ['check', ...args])).toMatchObject({ status: 0, stderr: '' })
    }
    expect(api(dir, `[m.readWorkTreeSettings(), m.readCommitSettings("${commit}")]`)).toEqual([
      { ok: true, errors: [], settings: defaultsFor(name) },
      { ok: true, errors: [], settings: defaultsFor(name) },
    ])
  })
})

describe('story 101.1, DW-2: every new key set to a good value', () => {
  it('show prints each one, and the reader returns each one, on disk and from a commit', () => {
    const dir = repo(withKeys(EVERYTHING))
    const shown = optIn(dir, ['show'])
    expect(shown).toMatchObject({ status: 0, stderr: '' })
    const lines = shown.stdout.trimEnd().split('\n')
    expect(lines.slice(4, 9)).toEqual(NEW_SWITCHES.map((name) => `optIn.${name}: on`))
    expect(lines.slice(0, 34).slice(-19, -6)).toEqual([
      'ci.expectedChecks: ["build",{"name":"test","appId":15368},{"context":"local-verify"}]',
      'judgeFiles: ["tests/**",".saen/*.mjs"]',
      'commands.lint: npm run lint',
      'commands.typecheck: npx tsc --noEmit',
      'commands.secrets: gitleaks detect',
      'commands.deps: npm audit',
      `qualityFloor.exceptions: {"secrets":${JSON.stringify(EXCEPTION)}}`,
      'qualityFloor.baselines: [{"file":"eslint-baseline.json","kind":"eslint"}]',
      'deps.approvedFile: docs/approved-deps.json',
      'nightly.window: 23:30-05:00',
      'nightly.maxLoad: 0.75',
      'nightly.turn: nightly.run',
      'nightly.branch: release/next',
    ])
    const commit = commitAll(dir)
    put(dir, '{')
    expect(api(dir, `m.readCommitSettings("${commit}")`)).toEqual({ ok: true, errors: [], settings: EVERYTHING })
  })

  it('the edges of each new range are good values', () => {
    for (const keys of [
      cmds({ lint: 'x', typecheck: 'x'.repeat(4000), secrets: '{storyx} {porty}', deps: 'é 😀' }),
      exceptions({ lint: EXCEPTION, typecheck: EXCEPTION, secrets: EXCEPTION, deps: EXCEPTION }),
      exception({ reason: 'x'.repeat(500), approvedBy: 'x'.repeat(100), date: '2024-02-29', reviewBy: '2024-02-29' }),
      exceptions({}), // an empty object is no exception
      baselines(Array.from({ length: 100 }, (_, i) => ({ file: `b/${i}.json`, kind: ['eslint', 'gitleaks', 'lines', 'count'][i % 4] }))),
      nightly({ window: '00:00-23:59', maxLoad: 1024, turn: 'x'.repeat(64), branch: 'a' }),
      nightly({ window: '23:59-00:00', maxLoad: 1e-9, turn: '...', branch: 'feature/epic-101' }),
      nightly({ maxLoad: 1 }),
      expected(Array.from({ length: 100 }, (_, i) => `c${i}`)),
      expected(['x'.repeat(200), { name: 'y', appId: 2147483647 }, { context: 'x'.repeat(200) }, { context: 'y' }]),
      expected(['same', { context: 'same' }]), // a check run and a commit status may share a name
      { judgeFiles: Array.from({ length: 100 }, (_, i) => `f${i}/**`) },
      { deps: { approvedFile: 'a b/é.json' } },
    ]) {
      const dir = repo(withKeys(keys))
      const checked = optIn(dir, ['check'])
      expect(checked, JSON.stringify(keys).slice(0, 120)).toMatchObject({ status: 0, stderr: '' })
      // and the reader returns what was written
      const { settings } = api(dir, 'm.readWorkTreeSettings()')
      const [[group, value]] = Object.entries(keys)
      // and the two hooks of story 104.5, the four of story 106.5 and the three commands of story 111.1
      const read = ['lint', 'typecheck', 'secrets', 'deps', 'storyDbUp', 'storyDbDown', 'stackUp', 'stackDown', 'stackReset', 'stackDoctor',
        ...COMMANDS_185]
      const floor = (commands) => Object.fromEntries(read.map((key) => [key, commands[key] ?? null]))
      if (group === 'commands') expect(settings.commands).toEqual(floor(value))
      else if (Array.isArray(value)) expect(settings[group]).toEqual(value)
      else expect(settings[group], group).toEqual({ ...DEFAULTS[group], ...value })
    }
  })
})

describe('story 101.1, DW-3: each bad value is an error that names its key', () => {
  it.each(NEW_BAD)('%s: every switch off, exit 1, the reader returns the defaults', (_, bad, key) => {
    const dir = repo(withKeys(besideOn(bad)))
    expectError(dir, [], `${key}:`)
    const reading = api(dir, 'm.readWorkTreeSettings()')
    expect(reading).toEqual({ ok: false, errors: expect.any(Array), settings: DEFAULTS })
    expect(reading.errors.join('\n')).toContain(`${key}:`)
  })

  it.each([
    ['a maxLoad of 1e400 (JSON reads it as Infinity)', '"nightly":{"maxLoad":1e400}', 'nightly.maxLoad:'],
    ['the same check twice under exceptions', `"qualityFloor":{"exceptions":{"lint":${JSON.stringify(EXCEPTION)},"lint":${JSON.stringify(EXCEPTION)}}}`, 'lint: the key is there twice'],
    ['a nightly key twice', '"nightly":{"window":"01:00-02:00","window":"03:00-04:00"}', 'window: the key is there twice'],
    ['ci twice', '"ci":{"expectedChecks":["a"]},"ci":{"expectedChecks":["b"]}', 'ci: the key is there twice'],
    ['judgeFiles twice', '"judgeFiles":["a"],"judgeFiles":["b"]', 'judgeFiles: the key is there twice'],
  ])('%s is an error', (_, extra, needle) => {
    const dir = repo(`${JSON.stringify(withKeys()).slice(0, -1)},${extra}}`)
    expectError(dir, [], needle)
    expect(api(dir, 'm.readWorkTreeSettings()')).toMatchObject({ ok: false, settings: DEFAULTS })
  })

  it('a settings file in error excuses nothing: no exceptions, no baselines, no floor commands', () => {
    const good = { ...EVERYTHING, commands: { ...withKeys().commands, ...EVERYTHING.commands } }
    expect(api(repo(withKeys(good)), 'm.readWorkTreeSettings().ok')).toBe(true)
    const { ok, settings } = api(repo(withKeys({ ...good, fullCheck: { timeoutMinutes: 0 } })), 'm.readWorkTreeSettings()')
    expect(ok).toBe(false)
    expect(settings.qualityFloor).toEqual({ exceptions: {}, baselines: [] })
    expect(settings.commands).toEqual(DEFAULTS.commands)
    expect(settings.optIn).toEqual(DEFAULTS.optIn)
  })
})

describe('story 101.1, DW-4: a switch needs its value', () => {
  it.each([
    ['checksRan', 'ci.expectedChecks', { ci: undefined }],
    ['checksRan', 'ci.expectedChecks', { ci: {} }],
    ['judgeFromMain', 'judgeFiles', { judgeFiles: undefined }],
    ['depsGate', 'deps.approvedFile', { deps: undefined }],
    ['depsGate', 'deps.approvedFile', { deps: {} }],
    ['nightly', 'nightly.window', { nightly: undefined }],
    ['nightly', 'nightly.window', { nightly: { maxLoad: 1, turn: 'x', branch: 'main' } }],
  ])('optIn.%s without %s is an error that names it', (name, key, keys) => {
    const dir = repo(withKeys({ ...ON, ...keys }))
    expectError(dir, [], `${key}: missing; it is required when optIn.${name} is true`)
    expect(api(dir, 'm.readWorkTreeSettings()')).toMatchObject({ ok: false, settings: DEFAULTS })
  })

  it('frozenTests alone is good, and nightly with only its window reads the defaults of the rest', () => {
    expect(api(repo(withKeys({ optIn: { frozenTests: true } })), 'm.readWorkTreeSettings()')).toEqual({
      ok: true,
      errors: [],
      settings: { ...DEFAULTS, optIn: { ...DEFAULTS.optIn, frozenTests: true } },
    })
    const { ok, settings } = api(repo(withKeys({ optIn: { nightly: true }, nightly: { window: '22:00-06:00' } })), 'm.readWorkTreeSettings()')
    expect(ok).toBe(true)
    expect(settings.nightly).toEqual({ window: '22:00-06:00', maxLoad: 0.5, turn: 'full-run', branch: null })
  })

  it('each group without its switch is checked and allowed', () => {
    for (const keys of [expected(['build']), { judgeFiles: ['**'] }, { deps: { approvedFile: 'deps.json' } }, nightly({})]) {
      const reading = api(repo(withKeys(keys)), 'm.readWorkTreeSettings()')
      expect(reading.ok, JSON.stringify(keys)).toBe(true)
      expect(reading.settings.optIn).toEqual(DEFAULTS.optIn)
    }
    for (const [keys, needle] of [
      [expected([]), 'ci.expectedChecks:'],
      [{ judgeFiles: ['../x'] }, 'judgeFiles[0]:'],
      [{ deps: { approvedFile: '*.json' } }, 'deps.approvedFile:'],
      [nightly({ window: '1-2' }), 'nightly.window:'],
    ]) {
      expectError(repo(withKeys(keys)), [], needle)
    }
  })
})

describe('story 101.1, DW-5: commands is an open group', () => {
  const SEVEN = {
    verifyCommit: 'npm run check',
    verifyPr: 'npm run verify',
    verifyChanged: 'npm test -- --changed',
    worktreeSetup: 'scripts/setup.sh {story} {port}',
    failureList: 'docs/failures.json',
    checksForChange: 'node scripts/checks.mjs',
    runChecks: 'node scripts/run.mjs',
  }

  it("the seven 1.4 command keys and commands.build pass check, and none of them is returned", () => {
    const dir = repo(withKeys({ commands: { ...SEVEN, build: 'npm run build {story}', other: { nested: 1 }, list: [1] } }))
    expect(optIn(dir, ['check'])).toMatchObject({ status: 0, stderr: '' })
    expect(api(dir, 'm.readWorkTreeSettings().settings.commands')).toEqual(DEFAULTS.commands)
    const both = repo(withKeys({ commands: { ...SEVEN, build: 'x', lint: 'eslint .', deps: 'npm audit' } }))
    expect(api(both, 'm.readWorkTreeSettings().settings.commands')).toEqual({ ...DEFAULTS.commands, lint: 'eslint .', deps: 'npm audit' })
  })

  it.each(['Lint', 'typeCheck', 'type-check', 'secret', 'dep'])('%s under commands is an error naming commands.%s', (key) => {
    expectError(repo(withKeys(cmds({ [key]: 'x' }))), [], `commands.${key}: unknown key`)
  })

  it('lint given twice is an error, verifyPr given twice is not', () => {
    const text = JSON.stringify(withKeys())
    const twice = (key) => text.replace('"commands":{', `"commands":{"${key}":"a","${key}":"b",`)
    expect(twice('lint')).not.toBe(text)
    expectError(repo(twice('lint')), [], 'commands.lint: the key is there twice')
    for (const key of ['typecheck', 'secrets', 'deps']) expectError(repo(twice(key)), [], `commands.${key}: the key is there twice`)
    for (const key of ['verifyPr', 'build']) expect(optIn(repo(twice(key)), ['check']), key).toMatchObject({ status: 0, stderr: '' })
    // a repeat inside another command's value is not one of the four
    const nested = text.replace('"commands":{', '"commands":{"x":{"lint":1,"lint":2},')
    expect(optIn(repo(nested), ['check'])).toMatchObject({ status: 0, stderr: '' })
    // commands given twice at the top level could hide a floor command
    expectError(repo(`${text.slice(0, -1)},"commands":{"verifyPr":"x"}}`), [], 'commands: the key is there twice')
  })

  it('"commands" that is not an object is an error naming commands', () => {
    for (const value of ['npm test', null, [], 7]) expectError(repo(withKeys({ commands: value })), [], 'commands: must be an object')
  })
})

describe('story 101.1, DW-6: near misses of the new names', () => {
  const NEW_NAMES = [
    'ci', 'judgeFiles', 'commands', 'qualityFloor', 'deps', 'nightly', 'expectedChecks', 'exceptions', 'baselines', 'approvedFile',
    'window', 'maxLoad', 'turn', 'branch', ...NEW_SWITCHES,
  ]
  const REAL_TOP = ['optIn', 'fullCheck', 'fixLane', 'standingServices', 'localGate', 'ci', 'judgeFiles', 'commands', 'qualityFloor', 'deps', 'nightly']

  it.each(NEW_NAMES)('every near miss of %s at the top level is an error that names it', (name) => {
    const other = name.endsWith('s') ? name.slice(0, -1) : `${name}s`
    const keys = [name, other].flatMap((form) => {
      const words = form.split(/(?=[A-Z])/)
      const joined = ['-', '_', ' ', '.', '/', ''].flatMap((by) => [words.join(by), words.join(by).toLowerCase()])
      return [...joined, words.join('_').toUpperCase(), form.toUpperCase(), ` ${form}`, `${form} `, `_${form}`, `${form}:`, `x.${form}.y`]
    })
    const near = [...new Set(keys)].filter((key) => !REAL_TOP.includes(key))
    expect(near.length).toBeGreaterThan(10)
    const { ok, errors } = api(repo(withKeys(Object.fromEntries(near.map((key) => [key, {}])))), 'm.readWorkTreeSettings()')
    expect(ok).toBe(false)
    expect(errors.map((error) => error.split(': unknown key')[0]).sort()).toEqual([...near].sort())
  })

  it('the keys that became near misses in 1.5: commands.verifyPr and branch', () => {
    for (const key of ['commands.verifyPr', 'branch']) expectError(repo(withKeys({ [key]: {} })), [], `${key}: unknown key`)
  })

  it('names that only share a word are still not errors', () => {
    const harmless = ['lintNotes', 'checks', 'run', 'lint', 'typecheck', 'secrets', 'commandsFile', 'ciNotes', 'qualityFloorOwner', 'nightlyLog', 'turns2', 'windowed', 'loads']
    expect(optIn(repo(withKeys({ ...ON, ...Object.fromEntries(harmless.map((key) => [key, {}])) })), ['check'])).toMatchObject({ status: 0, stderr: '' })
  })
})

describe('story 101.1, DW-7: from a commit', () => {
  it("a switch or an exception added only in the PR's commit is absent from the merge base's settings", () => {
    const dir = repo(withKeys())
    commitAll(dir)
    git(dir, 'switch', '-q', '-c', 'pr')
    const floor = { qualityFloor: { exceptions: { lint: EXCEPTION }, baselines: [{ file: 'x.json', kind: 'count' }] } }
    put(dir, withKeys({ ...ON, ...floor, ...cmds({ lint: 'true' }) }))
    const head = commitAll(dir)
    const base = git(dir, 'merge-base', 'main', head)
    expect(api(dir, `m.readCommitSettings("${base}")`)).toEqual({ ok: true, errors: [], settings: DEFAULTS })
    expect(optIn(dir, ['show', '--commit', base])).toEqual({ status: 0, stdout: `${DEFAULT_LINES.join('\n')}\n`, stderr: '' })
    const atHead = api(dir, `m.readCommitSettings("${head}")`)
    expect(atHead.ok).toBe(true)
    expect(atHead.settings.qualityFloor).toEqual(floor.qualityFloor)
    expect(atHead.settings.optIn).toEqual(ALL_ON)
  })
})

describe('story 101.1, DW-9: the settings contract', () => {
  it('states the three approval points and that the floor reads the four commands, the exceptions and the baselines', () => {
    const text = readFileSync(CONTRACT, 'utf8').replace(/\s+/g, ' ')
    expect(text).not.toContain('no other kit script checks them, so a bad value here cannot block a PR')
    expect(text).toContain('The quality floor reads the four commands')
    expect(text).toContain('the exceptions and the baselines with no switch')
    expect(text).toContain('it is a record, not a proof')
    expect(text).toContain('reads `qualityFloor.exceptions` from the settings on disk')
    expect(text).toContain('"exception <key> added on this branch: it counts once the owner merges"')
    expect(text).toContain("The owner's merge is the approval")
    expect(text).not.toContain("only from the merge base's copy")
    expect(text).toContain('What the kit cannot prove')
  })
})

describe('story 101.1, DW-10: the header of opt-in.mjs', () => {
  it('lists each new key, the new fields of the reader, and how an exception is approved', () => {
    const header = readFileSync(SCRIPT, 'utf8').split('\nimport ')[0]
    expect(header).toContain('// AN EXCEPTION TO THE QUALITY FLOOR')
    for (const key of [
      ...NEW_SWITCHES.map((name) => `optIn.${name}`), 'ci.expectedChecks', 'judgeFiles', 'commands.lint', 'commands.typecheck',
      'commands.secrets', 'commands.deps', 'qualityFloor.exceptions', 'qualityFloor.baselines', 'deps.approvedFile', 'nightly.window',
      'nightly.maxLoad', 'nightly.turn', 'nightly.branch', 'ci: { expectedChecks }', 'commands: { lint, typecheck, secrets, deps }',
      'qualityFloor: { exceptions, baselines }', 'deps: { approvedFile }', 'nightly: { window, maxLoad, turn, branch }', 'matchesPath(pattern, path)',
    ]) {
      expect(header, key).toContain(key)
    }
  })
})

describe('story 102.4, DW-1: the workers group', () => {
  it('with no workers group, show prints workers.max: 4 and workers.maxLoad: 0.5', () => {
    const dir = repo(withKeys({}))
    const shown = optIn(dir, ['show'])
    expect(shown).toMatchObject({ status: 0, stderr: '' })
    expect(shown.stdout.trimEnd().split('\n').slice(0, 34).slice(-5, -3)).toEqual(['workers.max: 4', 'workers.maxLoad: 0.5'])
    expect(api(dir, 'm.readWorkTreeSettings()').settings.workers).toEqual({ max: 4, maxLoad: 0.5 })
  })

  it('with { workers: { max: 8, maxLoad: 0.25 } }, show prints 8 and 0.25, on disk and from a commit', () => {
    const dir = repo(withKeys({ workers: { max: 8, maxLoad: 0.25 } }))
    const commit = commitAll(dir)
    for (const args of [[], ['--commit', commit]]) {
      const shown = optIn(dir, ['show', ...args])
      expect(shown).toMatchObject({ status: 0, stderr: '' })
      expect(shown.stdout.trimEnd().split('\n').slice(0, 34).slice(-5, -3)).toEqual(['workers.max: 8', 'workers.maxLoad: 0.25'])
      expect(optIn(dir, ['check', ...args])).toMatchObject({ status: 0, stderr: '' })
    }
  })

  it('the edges of each range are good values: max 1 and 8, maxLoad 1 and a small number', () => {
    for (const workers of [{ max: 1, maxLoad: 1 }, { max: 8, maxLoad: 0.001 }]) {
      const reading = api(repo(withKeys({ workers })), 'm.readWorkTreeSettings()')
      expect(reading).toMatchObject({ ok: true, errors: [] })
      expect(reading.settings.workers).toEqual(workers)
    }
  })

  it('the header lists both keys and the reader field', () => {
    const header = readFileSync(SCRIPT, 'utf8').split('\nimport ')[0]
    for (const key of ['workers.max', 'workers.maxLoad', 'workers: { max, maxLoad }', 'os.cpus()']) {
      expect(header, key).toContain(key)
    }
  })
})

// The pattern cases of tests/kit/process-kit-fix-lane-check.test.mjs, copied as fixed lists: [pattern, fits, does not fit].
const FIX_LANE_REPO_PATHS = [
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
  ['données/*', ['données/a', 'DONNÉES/a', 'données/a', 'DONNÉES/a'], ['donnees/a']],
  ['straße/*', ['straße/a', 'STRASSE/a', 'STRAẞE/a'], ['strase/a']],
  ['οδοσ*/x', ['οδοσα/x', 'ΟΔΟΣ/x', 'οδος/x', 'ΟΔΟΣΑ/x'], ['οδο/x']],
  ['kits/*', ['kits/a', 'Kits/a', 'kitſ/a', 'k​its/a', 'kits﻿/a'], ['kit/a', 'xits/a']],
  ['k​its/*', ['k​its/a', 'kits/a'], ['kit/a']],
  ['é*/x', ['éa/x', 'ẹ́a/x', 'Éa/x'], ['ea/x', 'ẹa/x']],
  ['😀*/x', ['😀a/x', '😀/x'], ['😁a/x', 'a/x']],
]
/** The built-in names, matched anywhere: each fits at the top and in a folder, in either letter case. */
const FIX_LANE_ANYWHERE = [
  ['**/.*/**', ['.env', '.github/w.yml', '.saen/fix-lane-check.mjs', '.a/b/c/d.txt', '...'], ['environment.ts', 'a.env', 'a.github/b.c/w.yml', 'a./b']],
  ['**/CLAUDE.md', ['claude.md'], ['claude.md.txt', 'my-claude.md', 'claude.mdx', 'claude']],
  ['**/AGENTS.md', ['agents.md'], ['agents.md.txt', 'my-agents.md', 'agent.md', 'agents/a.md']],
  ['**/*.sql', ['a.sql', 'a.b.sql'], ['a.sql.md', 'sql', 'asql', 'sql/a.ts']],
  ['**/migrations/*/**', ['migrations/a.ts', 'migrations/a/b/c.ts'], ['migrations.ts', 'migration/a.ts', 'my-migrations/a.ts', 'migrations2/a.ts', 'migrations']],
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
  ['**/Dockerfile*', ['dockerfile', 'dockerfile.prod', 'dockerfile-dev', 'dockerﬁle'], ['my-dockerfile.md', 'docker', 'docker.file']],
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
const FIX_LANE_AT_THE_TOP = [
  ['docs/WORKFLOW.md', ['docs/workflow.md'], ['docs/workflow.md.txt', 'docs/a/workflow.md', 'a/docs/workflow.md', 'workflow.md']],
  ['docs/workflow/**', ['docs/workflow/build.md', 'docs/workflow/a/b.md'], ['docs/workflows/a.md', 'docs/workflow.md.txt', 'a/docs/workflow/build.md']],
  ['docs/process/**', ['docs/process/rules.md', 'docs/process/a/b.txt'], ['docs/process.md', 'docs/processes/rules.md', 'a/docs/process/rules.md', 'process/rules.md']],
  ['docs/epics/EPIC-BLUEPRINT.md', ['docs/epics/epic-blueprint.md'], ['docs/epics/epic-blueprint.txt', 'docs/epics/1/epic-blueprint.md', 'a/docs/epics/epic-blueprint.md']],
  ['docs/epics/_*.md', ['docs/epics/_story-template.md', 'docs/epics/_.md'], ['docs/epics/a_b.md', 'docs/epics/_a.txt', 'docs/epics/1/_a.md', 'a/docs/epics/_a.md']],
]
/** Names that only look different from the one a built-in pattern names (fix-lane: "a name that only looks different"). */
const FIX_LANE_LOOKALIKES = [
  ['**/package.json', 'pacKage.json'], ['**/*.sql', 'a.ſql'], ['**/Dockerfile*', 'dockerﬁle'],
  ['**/package.json', 'pack‌age.json'], ['**/.*/**', '﻿.env'], ['**/.*/**', '​.env'],
]

describe('story 101.1, DW-12: the shared path matcher', () => {
  /** [pattern, path, expected] rows, answered in one node process. */
  function expectAnswers(rows) {
    const answers = api(temp(), `${JSON.stringify(rows.map(([pattern, path]) => [pattern, path]))}.map(([p, f]) => m.matchesPath(p, f))`)
    rows.forEach(([pattern, path, want], i) => expect(answers[i], `${JSON.stringify(pattern)} on ${JSON.stringify(path)}`).toBe(want))
  }
  const rowsOf = (table, place = (path) => [path]) =>
    table.flatMap(([pattern, fit, other]) => [
      ...fit.flatMap((path) => place(path)).map((path) => [pattern, path, true]),
      ...other.flatMap((path) => place(path)).map((path) => [pattern, path, false]),
    ])

  it('is exported', () => {
    expect(readFileSync(SCRIPT, 'utf8')).toMatch(/^export function matchesPath\(/m)
    expect(api(temp(), 'typeof m.matchesPath')).toBe('function')
  })

  it.each([
    ['*', 'a', true], ['*', 'a/b', false], ['src/*', 'src/a.ts', true], ['src/*', 'src/a/b.ts', false],
    ['**', 'a', true], ['**', 'a/b/c', true], ['src/**', 'src', true], ['src/**', 'src/a/b/c.ts', true], ['src/**', 'srcx/a', false],
    ['**/x.ts', 'x.ts', true], ['**/x.ts', 'a/b/x.ts', true],
    ['.saen/process.json', '.SAEN/Process.json', true], ['.SAEN/Process.json', '.saen/process.json', true],
    ['.saen/process.json', '.saen/pro​cess.json', true], ['.saen/process.json', '﻿.saen/process.json', true],
    ['.saen/process.json', '.saen/process.jsonx', false],
  ])('%j fits %j: %s', (pattern, path, want) => expectAnswers([[pattern, path, want]]))

  it('a pattern that pathPatternProblem refuses fits nothing, not even its own text', () => {
    const refused = ['', '/x', '!x', '../x', 'a//b', 'a/**b', 'a?', '[a]', 'a\nb', 'a‮b', 'x'.repeat(201), 'a/', './a']
    const answers = api(temp(), `${JSON.stringify(refused)}.map((p) => [m.pathPatternProblem(p) !== null, m.matchesPath(p, p), m.matchesPath(p, 'x')])`)
    answers.forEach((answer, i) => expect(answer, JSON.stringify(refused[i])).toEqual([true, false, false]))
  })

  it('never throws on an argument that is not text, and fits nothing then', () => {
    const answers = api(
      temp(),
      `[[null, 'a'], [undefined, 'a'], [7, '7'], [{}, 'a'], [['a'], 'a'], ['**', null], ['**', 7], ['**', ['a']], ['**', undefined], ['**', new String('a')], [new String('**'), 'a'],
        [{ toString() { throw new Error('x') } }, 'a'], ['**', { toString() { throw new Error('x') } }]].map(([p, f]) => m.matchesPath(p, f))
        .concat([m.matchesPath(), m.matchesPath(Symbol('a'), 'a'), m.matchesPath('**', Symbol('a'))])`,
    )
    expect(answers).toEqual(Array(16).fill(false))
  })

  it("gives fix-lane-check's answer for each of its repo path cases", () => expectAnswers(rowsOf(FIX_LANE_REPO_PATHS)))

  it("gives fix-lane-check's answer for each built-in name, at the top and in a folder, in either letter case", () => {
    const cases = (path) => [path.toLowerCase(), path.toUpperCase()]
    expectAnswers([
      ...rowsOf(FIX_LANE_ANYWHERE.map(([p, fit]) => [p, fit, []]), (path) => ['', 'x/y.z/'].flatMap((folder) => cases(folder + path))),
      ...rowsOf(FIX_LANE_ANYWHERE.map(([p, , other]) => [p, [], other]), (path) => ['', 'x/y/'].flatMap((folder) => [folder + path, (folder + path).toUpperCase()])),
      ...rowsOf(FIX_LANE_AT_THE_TOP, (path) => [path, path.toUpperCase()]),
      ...FIX_LANE_LOOKALIKES.map(([pattern, path]) => [pattern, path, true]),
    ])
  })

  it('a hostile pattern or path cannot make it slow', () => {
    const name = 'a'.repeat(240)
    const started = Date.now()
    const answers = api(
      temp(),
      `[m.matchesPath(${JSON.stringify(`${'*a'.repeat(98)}*b`)}, ${JSON.stringify(`${name}`)}),
        m.matchesPath(${JSON.stringify(`${'**/a/'.repeat(38)}**/b`)}, ${JSON.stringify(Array.from({ length: 60 }, () => 'a').join('/'))}),
        m.matchesPath(${JSON.stringify(`${'**/a/'.repeat(38)}**/b`)}, ${JSON.stringify(`${'a/'.repeat(38)}b`)})]`,
    )
    expect(answers).toEqual([false, false, true])
    expect(Date.now() - started).toBeLessThan(10_000)
  })
})

describe('story 101.1, DW-13: the binding formats (R4)', () => {
  it('expectedChecks with a name, a name with an app id and a context is returned as written', () => {
    const checks = ['build', { name: 'test', appId: 15368 }, { context: 'local-verify' }]
    const dir = repo(withKeys({ optIn: { checksRan: true }, ...expected(checks) }))
    expect(api(dir, 'm.readWorkTreeSettings()')).toEqual({
      ok: true,
      errors: [],
      settings: { ...DEFAULTS, optIn: { ...DEFAULTS.optIn, checksRan: true }, ci: { expectedChecks: checks } },
    })
    const story = repo(withKeys(expected(['build', { name: 'build-app', appId: 15368 }, { context: 'local-verify' }])))
    expect(api(story, 'm.readWorkTreeSettings().settings.ci.expectedChecks')).toEqual(['build', { name: 'build-app', appId: 15368 }, { context: 'local-verify' }])
  })

  it('an exception with all four fields, reviewBy the same day as date, is good', () => {
    const same = { ...EXCEPTION, date: '2026-12-04', reviewBy: '2026-12-04' }
    const dir = repo(withKeys(exceptions({ typecheck: same })))
    expect(api(dir, 'm.readWorkTreeSettings()')).toEqual({
      ok: true,
      errors: [],
      settings: { ...DEFAULTS, qualityFloor: { exceptions: { typecheck: same }, baselines: [] } },
    })
  })

  it('baselines with one entry of each kind are returned as written', () => {
    const list = ['eslint', 'gitleaks', 'lines', 'count'].map((kind) => ({ file: `.saen/baselines/${kind}.json`, kind }))
    const dir = repo(withKeys(baselines(list)))
    expect(api(dir, 'm.readWorkTreeSettings()')).toEqual({
      ok: true,
      errors: [],
      settings: { ...DEFAULTS, qualityFloor: { exceptions: {}, baselines: list } },
    })
  })
})

describe('story 104.5, DW-1: the header of opt-in.mjs lists the keys of kit 1.7.0', () => {
  it('names each broker key, the two hooks and the reader fields', () => {
    const header = readFileSync(SCRIPT, 'utf8').split('\nimport ')[0]
    for (const key of [
      'broker.reserveCpu', 'broker.reserveMemGb', 'broker.caps', 'commands.storyDbUp', 'commands.storyDbDown',
      'broker: { reserveCpu, reserveMemGb, caps }', '{ storyDbUp, storyDbDown }',
    ]) {
      expect(header, key).toContain(key)
    }
  })
})

describe('story 104.11, DW-2: story.companions, the extra companion patterns of story-scope.mjs', () => {
  const companions = (value) => ({ story: { companions: value } })

  it('missing: the reader returns [] and show prints "none" right before the workers lines', () => {
    const dir = repo(withKeys({}))
    expect(api(dir, 'm.readWorkTreeSettings()').settings.story).toEqual({ companions: [] })
    const lines = optIn(dir, ['show']).stdout.trimEnd().split('\n')
    expect(lines.slice(0, 34).slice(-6, -5)).toEqual(['story.companions: none'])
  })

  it('set: each pattern is read, on disk and from a commit, and show prints the list', () => {
    const list = ['generated/**', '**/*.golden', 'docs/api.md']
    const dir = repo(withKeys(companions(list)))
    const commit = commitAll(dir)
    for (const args of [[], ['--commit', commit]]) {
      const shown = optIn(dir, ['show', ...args])
      expect(shown).toMatchObject({ status: 0, stderr: '' })
      expect(shown.stdout).toContain(`story.companions: ${JSON.stringify(list)}\n`)
      expect(optIn(dir, ['check', ...args])).toMatchObject({ status: 0, stderr: '' })
    }
    expect(api(dir, 'm.readWorkTreeSettings()')).toEqual({ ok: true, errors: [], settings: { ...DEFAULTS, ...companions(list) } })
    expect(api(dir, `m.readCommitSettings(${JSON.stringify(commit)})`)).toEqual({ ok: true, errors: [], settings: { ...DEFAULTS, ...companions(list) } })
  })

  it('the edges are good: one pattern, and 64 patterns', () => {
    for (const list of [['a'], Array.from({ length: 64 }, (_, i) => `gen${i}/**`)]) {
      expect(api(repo(withKeys(companions(list))), 'm.readWorkTreeSettings()')).toMatchObject({ ok: true, settings: { story: { companions: list } } })
    }
  })

  it.each([
    ['an empty list', [], 'story.companions'],
    ['65 patterns', Array.from({ length: 65 }, (_, i) => `gen${i}/**`), 'story.companions'],
    ['a text, not a list', 'generated/**', 'story.companions'],
    ['an object', { a: 'b' }, 'story.companions'],
    ['an empty pattern', ['ok/**', ''], 'story.companions[1]'],
    ['a blank pattern', ['  '], 'story.companions[0]'],
    ['a number', [7], 'story.companions[0]'],
    ['a .. part', ['../x'], 'story.companions[0]'],
    ['an absolute path', ['/etc/**'], 'story.companions[0]'],
    ['a control character', ['a\u0007b'], 'story.companions[0]'],
  ])('%s is an error that names its key; every switch is off', (_, value, key) => {
    const dir = repo(withKeys(besideOn(companions(value))))
    expectError(dir, [], `${key}:`)
    const reading = api(dir, 'm.readWorkTreeSettings()')
    expect(reading).toMatchObject({ ok: false, settings: DEFAULTS })
    expect(reading.errors.join('\n')).toContain(`${key}:`)
  })

  it('story is an object with companions only: another key, or a story that is not an object, is an error', () => {
    expectError(repo(withKeys({ story: { companion: ['a'] } })), [], 'story.companion:')
    expectError(repo(withKeys({ story: ['a'] })), [], 'story:')
    expectError(repo(`${JSON.stringify(withKeys()).slice(0, -1)},"story":{"companions":["a"],"companions":["b"]}}`), [], 'companions: the key is there twice')
  })

  it('the header names the key and the reader field', () => {
    const header = readFileSync(SCRIPT, 'utf8').split('\nimport ')[0]
    for (const key of ['story.companions', 'story: { companions }', 'story-scope.mjs']) expect(header, key).toContain(key)
  })
})

// ── story 106.5: the settings of kit 1.8.0 ───────────────────────────────────

/** The keys 1.8.0 adds to the reader's settings, so a 1.7.0 reading can be cut out of a 1.8.0 one. */
const NEW_TOP = ['reviewTiers', 'sizeLimit', 'kitFeedback', 'watchman', 'tokenWeights', 'approvals', 'checks', 'drift', 'sessions'] // 1.8.1, 1.8.2
const NEW_BROKER = ['stacks', 'idle', 'maxWall', 'psi', 'commands', 'classCpu']
const STACK_HOOKS = ['stackUp', 'stackDown', 'stackReset', 'stackDoctor']
const without18 = (settings) => ({
  ...Object.fromEntries(Object.entries(settings).filter(([key]) => ![...NEW_TOP, 'batchCheck', 'settingsSilenced', 'guard', 'context', 'alerts', 'riskyPaths'].includes(key))),
  broker: Object.fromEntries(Object.entries(settings.broker).filter(([key]) => ![...NEW_BROKER, 'stackHoldMinutes'].includes(key))),
  commands: Object.fromEntries(Object.entries(settings.commands).filter(([key]) => ![...STACK_HOOKS, ...COMMANDS_185].includes(key))),
  fullCheck: Object.fromEntries(Object.entries(settings.fullCheck).filter(([key]) => !['timeScale', 'maxScale', 'minShards', 'cpuPerShard', 'only'].includes(key))), // 1.8.2, 1.8.5
})
/** The 1.7.0 part of EVERYTHING: every key of 1.7.0 set, none of 1.8.0. */
const EVERYTHING_17 = without18(EVERYTHING)
/** The keys show prints after broker.caps, in order (DW-5). */
const KEYS_18 = KIT18_DEFAULT_LINES.map((line) => line.split(':')[0])

const stacks = (keys) => ({ broker: { stacks: keys } })
const idle = (keys) => ({ broker: { idle: keys } })
const wall = (value) => ({ broker: { maxWall: value } })
const psi = (keys) => ({ broker: { psi: keys } })
const brokerCommands = (value) => ({ broker: { commands: value } })
const classCpu = (value) => ({ broker: { classCpu: value } })
const tiers = (keys) => ({ reviewTiers: keys })
const size = (keys) => ({ sizeLimit: keys })
const feedback = (value) => ({ kitFeedback: value })
const watchman = (keys) => ({ watchman: keys })
const weights = (value) => ({ tokenWeights: value })
const WEIGHT = { in: 1, out: 5, cacheRead: 0.1, cacheWrite: 1.25 }
const patterns = (n, make = (i) => `src/${i}/**`) => Array.from({ length: n }, (_, i) => make(i))
const entry = (pattern, more = {}) => ({ pattern, ...more })
/** A file's text with a key whose name is `__proto__`: an object literal would set a prototype instead. */
const rawProto = (value) => JSON.parse(`{"__proto__":${JSON.stringify(value)}}`)

/** Bad 1.8.0 values: what is bad, the keys to add, and the key the error must name (story 106.5, DW-2 to DW-4). */
const BAD_18 = [
  // broker.stacks
  ['stacks is a list', stacks([]), 'broker.stacks'],
  ['stacks is text', stacks('auto'), 'broker.stacks'],
  ['an unknown key: broker.stacks.minimum', stacks({ minimum: 1 }), 'broker.stacks.minimum'],
  ...[-1, 65, 1.5, '1', null, true, []].map((v) => [`stacks.min is ${JSON.stringify(v)}`, stacks({ min: v }), 'broker.stacks.min']),
  ...[0, 65, -1, 1.5, 'AUTO', 'Auto', 'auto ', '2', null, true, []].map((v) => [
    `stacks.max is ${JSON.stringify(v)}`,
    stacks({ max: v }),
    'broker.stacks.max',
  ]),
  ['stacks.max under min', stacks({ min: 3, max: 2 }), 'broker.stacks.max'],
  ['stacks.max 1 under a min of 64', stacks({ min: 64, max: 1 }), 'broker.stacks.max'],
  ...[0, 1441, 1.5, '20', null, true].map((v) => [`stacks.idleStopMin is ${JSON.stringify(v)}`, stacks({ idleStopMin: v }), 'broker.stacks.idleStopMin']),
  ...['true', 1, 0, null, 'on'].map((v) => [`stacks.lean is ${JSON.stringify(v)}`, stacks({ lean: v }), 'broker.stacks.lean']),
  // broker.idle
  ['idle is a list', idle([15, 30]), 'broker.idle'],
  ['an unknown key: broker.idle.report', idle({ report: 5 }), 'broker.idle.report'],
  ...[0, 1441, 1.5, '15', null, true].map((v) => [`idle.reportMin is ${JSON.stringify(v)}`, idle({ reportMin: v }), 'broker.idle.reportMin']),
  ...[0, 1441, 1.5, '30', null, true].map((v) => [`idle.stopMin is ${JSON.stringify(v)}`, idle({ stopMin: v }), 'broker.idle.stopMin']),
  ['stopMin equal to reportMin', idle({ reportMin: 20, stopMin: 20 }), 'broker.idle.stopMin'],
  ['stopMin under reportMin', idle({ reportMin: 20, stopMin: 10 }), 'broker.idle.stopMin'],
  ['stopMin alone, under the reportMin default of 15', idle({ stopMin: 15 }), 'broker.idle.stopMin'],
  ['reportMin alone, not under the stopMin default of 30', idle({ reportMin: 30 }), 'broker.idle.stopMin'],
  // broker.maxWall
  ['maxWall is a list', wall([60]), 'broker.maxWall'],
  ['maxWall is null', wall(null), 'broker.maxWall'],
  ...['Builder', 'FINAL', 'release ', 'batch', 'toString', 'constructor', ''].map((key) => [
    `a maxWall key that is not a class: ${JSON.stringify(key)}`,
    wall({ [key]: 60 }),
    `broker.maxWall.${key}`,
  ]),
  ['a maxWall key __proto__', wall(rawProto({ final: 5 })), 'broker.maxWall.__proto__'],
  ...[0, 10081, -1, 1.5, '60', null, true, []].map((v) => [`maxWall.final is ${JSON.stringify(v)}`, wall({ final: v }), 'broker.maxWall.final']),
  ['maxWall.nightly is 0', wall({ nightly: 0 }), 'broker.maxWall.nightly'],
  // broker.psi
  ['psi is a list', psi([10]), 'broker.psi'],
  ['an unknown key: broker.psi.holdAvg', psi({ holdAvg: 10 }), 'broker.psi.holdAvg'],
  ...[0, -0.1, 100.01, 101, '10', null, true, []].map((v) => [`psi.holdAvg10 is ${JSON.stringify(v)}`, psi({ holdAvg10: v }), 'broker.psi.holdAvg10']),
  ...[0, -5, 100.01, '25', null, false].map((v) => [`psi.disturbAvg10 is ${JSON.stringify(v)}`, psi({ disturbAvg10: v }), 'broker.psi.disturbAvg10']),
  // broker.classCpu
  ['classCpu is a list', classCpu(['half-3/4']), 'broker.classCpu'],
  ['an unknown key: broker.classCpu.builder', classCpu({ builder: '1-4' }), 'broker.classCpu.builder'],
  ...['half', '3/4', 'HALF-3/4', 'half-3/4 ', '0', '0-4', '4-2', '1-', '-4', '1-2-3', '10000', '1.5', ' 2', '', 5, null, true, []].map((v) => [
    `classCpu.final is ${JSON.stringify(v)}`,
    classCpu({ final: v }),
    'broker.classCpu.final',
  ]),
  ['classCpu.release is half', classCpu({ release: 'half' }), 'broker.classCpu.release'],
  // broker.commands: the shape, and the pattern (DW-4)
  ['commands is an object', brokerCommands({}), 'broker.commands'],
  ['commands is text', brokerCommands('npx vitest'), 'broker.commands'],
  ['commands has 65 entries', brokerCommands(patterns(65, (i) => entry(`run${i}`))), 'broker.commands'],
  ['an entry is text', brokerCommands(['npx vitest']), 'broker.commands[0]'],
  ['an entry is null', brokerCommands([entry('a'), null]), 'broker.commands[1]'],
  ['an entry is a list', brokerCommands([['a']]), 'broker.commands[0]'],
  ['an entry has an unknown key', brokerCommands([entry('a', { need: 'x' })]), 'broker.commands[0].need'],
  ['an entry has Needs', brokerCommands([entry('a', { Needs: 'x' })]), 'broker.commands[0].Needs'],
  ['an entry has no pattern', brokerCommands([{ needs: 'stack' }]), 'broker.commands[0].pattern'],
  ...[
    '', ' ', ' a', 'a ', 'a  b', 'a\tb', 'a\nb', '*', 'a *', '* a', '**', 'a**', 'a*b', '*a', 'a/*/b*', '"a"', "it's", 'say "hi"', '$HOME', 'a$b', 'a;b',
    'a|b', 'a&b', 'a(b)', 'a<b', 'a>b', 'a`b`', 'a\\b', 'a b c d e f g h i', 'a'.repeat(65), 'é', 'a\u0007b', 7, null, true, ['a'], {},
  ].map((v) => [`a pattern of ${JSON.stringify(v)}`, brokerCommands([entry('ok'), entry(v)]), 'broker.commands[1].pattern']),
  ...['needs', 'quiet', 'changes'].flatMap((kind) =>
    ['', 'Stack', 'a b', ',a', 'a,', 'a,,b', 'a_b', 'x'.repeat(33), 'a;b', 7, null, true, [7], ['A'], ['a b'], [''], [['a']], {}].map((v) => [
      `${kind} is ${JSON.stringify(v)}`,
      brokerCommands([entry('a', { [kind]: v })]),
      `broker.commands[0].${kind}`,
    ]),
  ),
  ['nine names in all', brokerCommands([entry('a', { needs: 'a,b,c,d,e', quiet: ['f', 'g'], changes: 'h,i' })]), 'broker.commands[0]'],
  ['the same name quiet and changes', brokerCommands([entry('a', { quiet: 'x', changes: ['x'] })]), 'broker.commands[0].changes'],
  // commands.stackUp, stackDown, stackReset, stackDoctor (DW-3)
  ...STACK_HOOKS.flatMap((key) =>
    ['', ' ', '\t', 'x'.repeat(4001), 'a\nb', '\u0007', 'up‮', 'up {story}', 'up {port}', 'up {stack} {story}', 42, null, true, ['up'], {}].map((v) => [
      `commands.${key} is ${JSON.stringify(v)?.slice(0, 40)}`,
      cmds({ [key]: v }),
      `commands.${key}`,
    ]),
  ),
  ...['stackup', 'stack_down', 'StackReset', 'stack-doctor', 'stackUps', 'STACKDOWN', 'stack.up', 'stack doctor', 'stackDoctors'].map((key) => [
    `a near miss under commands: ${key}`,
    cmds({ [key]: 'x' }),
    `commands.${key}`,
  ]),
  // reviewTiers
  ['reviewTiers is a list', tiers(['docs/**']), 'reviewTiers'],
  ['reviewTiers is true', tiers(true), 'reviewTiers'],
  ['an unknown key: reviewTiers.tier', tiers({ tier: ['a'] }), 'reviewTiers.tier'],
  ['an unknown key: reviewTiers.tiera', tiers({ tiera: ['a'] }), 'reviewTiers.tiera'],
  ...['tierA', 'rules'].flatMap((key) => [
    [`${key} is text`, tiers({ [key]: 'docs/**' }), `reviewTiers.${key}`],
    [`${key} is null`, tiers({ [key]: null }), `reviewTiers.${key}`],
    [`${key} is an object`, tiers({ [key]: { 0: 'a', length: 1 } }), `reviewTiers.${key}`],
    [`${key} has 101 patterns`, tiers({ [key]: patterns(101) }), `reviewTiers.${key}`],
    [`${key} holds a number`, tiers({ [key]: ['docs/**', 7] }), `reviewTiers.${key}[1]`],
    [`${key} holds a blank pattern`, tiers({ [key]: [' '] }), `reviewTiers.${key}[0]`],
    ...['', '../x', '/x', '!x', 'a//b', 'a/**b', 'a?', 'a[b]', 'a{b,c}', 'a\\b', 'a\nb', 'x'.repeat(201)].map((p) => [
      `${key} holds ${JSON.stringify(p).slice(0, 30)}`,
      tiers({ [key]: ['docs/**', p] }),
      `reviewTiers.${key}[1]`,
    ]),
  ]),
  // sizeLimit
  ['sizeLimit is a list', size([500]), 'sizeLimit'],
  ['sizeLimit is a number', size(500), 'sizeLimit'],
  ['an unknown key: sizeLimit.line', size({ line: 5 }), 'sizeLimit.line'],
  ['an unknown key: sizeLimit.sizeWarn', size({ sizeWarn: 5 }), 'sizeLimit.sizeWarn'],
  ...[0, -1, 100001, 1.5, '500', true, [], {}, 'null'].map((v) => [`sizeLimit.lines is ${JSON.stringify(v)}`, size({ lines: v }), 'sizeLimit.lines']),
  ...[0, -0.5, 1.01, 2, '0.9', null, true, []].map((v) => [`sizeLimit.warnAt is ${JSON.stringify(v)}`, size({ warnAt: v }), 'sizeLimit.warnAt']),
  ['include is text', size({ include: '**/*.js' }), 'sizeLimit.include'],
  ['include is empty', size({ include: [] }), 'sizeLimit.include'],
  ['include is null', size({ include: null }), 'sizeLimit.include'],
  ['include has 101 patterns', size({ include: patterns(101) }), 'sizeLimit.include'],
  ['include holds a number', size({ include: ['**/*.js', 7] }), 'sizeLimit.include[1]'],
  ...[
    '', '../x', '/x', '!x', 'a//b', 'a/**b', 'a?', 'a[b]', 'a\\b', 'a\nb', 'x'.repeat(201),
    '**/*.{js}', '**/*.{js,}', '**/*.{,js}', '**/*.{a/b,c}', '**/*.{a,{b,c}}', '**/*.{a,b', '**/*.a,b}', '**/*.{a,b}}', '**/*.}{a,b}',
    `${'{a,b}'.repeat(7)}`, // 128 forms
  ].map((p) => [`include holds ${JSON.stringify(p).slice(0, 30)}`, size({ include: ['**/*.js', p] }), 'sizeLimit.include[1]']),
  ...['*.json', '../x.json', '/etc/x', 'a//b', '', ' ', '!x', 'a/**', 'a{b}', 7, ['a'], null, true].map((v) => [
    `sizeLimit.baseline is ${JSON.stringify(v)}`,
    size({ baseline: v }),
    'sizeLimit.baseline',
  ]),
  // kitFeedback (R19)
  ...['ask', 'on', 'true', 'Off', 'OFF', 'draft_only', 'Draft-only', 'form ', ' form', '', true, false, null, 7, ['off'], {}].map((v) => [
    `kitFeedback is ${JSON.stringify(v)}`,
    feedback(v),
    'kitFeedback',
  ]),
  // watchman
  ['watchman is a list', watchman([]), 'watchman'],
  ['watchman is true', watchman(true), 'watchman'],
  ['an unknown key: watchman.enable', watchman({ enable: true }), 'watchman.enable'],
  ['an unknown key: watchman.every', watchman({ every: 5 }), 'watchman.every'],
  ...['true', 1, 0, null, 'on', []].map((v) => [`watchman.enabled is ${JSON.stringify(v)}`, watchman({ enabled: v }), 'watchman.enabled']),
  ...[0, 1441, -1, 1.5, '10', null, true].map((v) => [`watchman.everyMin is ${JSON.stringify(v)}`, watchman({ everyMin: v }), 'watchman.everyMin']),
  ...['kit_owned', 'Kit-Owned', 'kit-owned ', 'owned', 'on', 'ask', 'ALL', 'Off', '', true, null, 7, ['all']].map((v) => [
    `watchman.fix is ${JSON.stringify(v)}`,
    watchman({ fix: v }),
    'watchman.fix',
  ]),
  // tokenWeights (R33)
  ['tokenWeights is a list', weights([]), 'tokenWeights'],
  ['tokenWeights is text', weights('sonnet'), 'tokenWeights'],
  ['tokenWeights is null', weights(null), 'tokenWeights'],
  ['tokenWeights has 17 models', weights(Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`m${i}`, WEIGHT]))), 'tokenWeights'],
  ...['Sonnet', 'a_b', 'a b', 'a/b', '', 'x'.repeat(33), 'é', 'a:b', 'toString'].map((name) => [
    `a model name part of ${JSON.stringify(name)}`,
    weights({ ok: WEIGHT, [name]: WEIGHT }),
    `tokenWeights.${name}`,
  ]),
  ['a model name part __proto__', weights(rawProto(WEIGHT)), 'tokenWeights.__proto__'],
  ...[5, null, 'x', [], true].map((v) => [`a weight of ${JSON.stringify(v)}`, weights({ sonnet: v }), 'tokenWeights.sonnet']),
  ['a weight with an extra key', weights({ sonnet: { ...WEIGHT, total: 1 } }), 'tokenWeights.sonnet.total'],
  ['a weight with cache_read', weights({ sonnet: { in: 1, out: 1, cache_read: 1, cacheWrite: 1 } }), 'tokenWeights.sonnet.cache_read'],
  ...['in', 'out', 'cacheRead', 'cacheWrite'].flatMap((field) => [
    [`a weight with no ${field}`, weights({ sonnet: Object.fromEntries(Object.entries(WEIGHT).filter(([k]) => k !== field)) }), `tokenWeights.sonnet.${field}`],
    ...[-0.1, -1, 1000.5, 1001, '1', null, true, [], {}].map((v) => [
      `${field} is ${JSON.stringify(v)}`,
      weights({ sonnet: { ...WEIGHT, [field]: v } }),
      `tokenWeights.sonnet.${field}`,
    ]),
  ]),
]

describe('story 106.5, DW-1: with none of the 1.8.0 keys', () => {
  it.each(REPOS)("%s's settings: the contract's defaults, every 1.7.0 value as it was, no error, on disk and from a commit", (name) => {
    const dir = repo(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'))
    const commit = commitAll(dir)
    for (const args of [[], ['--commit', commit]]) {
      const shown = optIn(dir, ['show', ...args])
      expect(shown).toMatchObject({ status: 0, stderr: '' })
      const lines = shown.stdout.trimEnd().split('\n')
      expect(lines.slice(0, 34), 'the 1.7.0 lines, as they were').toEqual(LINES_17)
      expect(lines.slice(34, 34 + KIT18_DEFAULT_LINES.length)).toEqual(KIT18_DEFAULT_LINES)
      expect(optIn(dir, ['check', ...args])).toMatchObject({ status: 0, stderr: '' })
    }
    for (const reading of api(dir, `[m.readWorkTreeSettings(), m.readCommitSettings("${commit}")]`)) {
      expect(reading).toMatchObject({ ok: true, errors: [] })
      const { settings } = reading
      expect(settings.broker.stacks).toEqual({ min: 0, max: 'auto', idleStopMin: 20, lean: true })
      expect(settings.broker.idle).toEqual({ reportMin: 15, stopMin: 30 })
      expect(settings.broker.maxWall).toEqual({})
      expect(settings.broker.psi).toEqual({ holdAvg10: 10, disturbAvg10: 25 })
      expect(settings.broker.commands).toEqual([])
      expect(settings.broker.classCpu).toEqual({ final: 'half-3/4', release: 'half-3/4' })
      for (const key of STACK_HOOKS) expect(settings.commands[key], key).toBeNull()
      expect(settings.reviewTiers).toEqual({ tierA: [], rules: ['docs/WORKFLOW.md', 'docs/workflow/**', 'docs/process/**', '.saen/**', 'CLAUDE.md', '.claude/agents/**'] })
      expect(settings.sizeLimit).toEqual({
        lines: null,
        warnAt: 0.9,
        include: ['**/*.{js,mjs,cjs,ts,tsx,jsx,py}'],
        baseline: '.saen/size-baseline.json',
      })
      expect(settings.kitFeedback).toBe('off')
      expect(settings.watchman).toEqual({ enabled: false, everyMin: 10, fix: 'kit-owned', sessionIdleMinutes: 20 })
      expect(settings.tokenWeights).toEqual({})
      expect(without18(settings), 'every 1.7.0 value').toEqual(DEFAULTS_17)
      expect(settings).toEqual(defaultsFor(name))
    }
  })

  it('a file with every 1.7.0 key set and no 1.8.0 key: the 1.7.0 values and lines are the same, the 1.8.0 ones are defaults', () => {
    const dir = repo(withKeys(EVERYTHING_17))
    const reading = api(dir, 'm.readWorkTreeSettings()')
    expect(reading).toMatchObject({ ok: true, errors: [] })
    expect(without18(reading.settings)).toEqual(EVERYTHING_17)
    expect(reading.settings.broker).toEqual({ ...EVERYTHING_17.broker, ...KIT18_DEFAULTS.broker, stackHoldMinutes: 30 })
    const shown = optIn(dir, ['show'])
    expect(shown.status, shown.stderr).toBe(0)
    const lines = shown.stdout.trimEnd().split('\n')
    expect(lines.slice(34, 34 + KIT18_DEFAULT_LINES.length)).toEqual(KIT18_DEFAULT_LINES)
    expect(lines.slice(0, 5)).toEqual(['optIn.runLedger: on', 'optIn.fixLane: on', 'optIn.agentLimits: on', 'optIn.localGate: on', 'optIn.checksRan: on'])
    expect(lines.slice(31, 34)).toEqual(['broker.reserveCpu: 0', 'broker.reserveMemGb: 0.5', 'broker.caps: off'])
  })

  it('empty groups are the same as missing ones', () => {
    const dir = repo(withKeys({ broker: {}, reviewTiers: {}, sizeLimit: {}, watchman: {}, tokenWeights: {} }))
    expect(optIn(dir, ['show'])).toEqual({ status: 0, stdout: `${DEFAULT_LINES.join('\n')}\n`, stderr: '' })
    expect(api(dir, 'm.readWorkTreeSettings()')).toEqual({ ok: true, errors: [], settings: DEFAULTS })
    const nested = repo(withKeys({ broker: { stacks: {}, idle: {}, maxWall: {}, psi: {}, commands: [], classCpu: {} } }))
    expect(api(nested, 'm.readWorkTreeSettings()')).toEqual({ ok: true, errors: [], settings: DEFAULTS })
  })

  it('a call changes nothing for the next: the 1.8.0 defaults are new objects each time', () => {
    const code = `const a = m.readWorkTreeSettings().settings
      a.broker.stacks.min = 9; a.broker.maxWall.final = 9; a.broker.commands.push(1); a.reviewTiers.rules.push('x')
      a.sizeLimit.include.push('x'); a.tokenWeights.sonnet = 1; a.watchman.fix = 'all'
      const b = m.readWorkTreeSettings().settings
      return b`
    expect(api(repo(withKeys()), `(() => { ${code} })()`)).toEqual(DEFAULTS)
  })
})

describe('story 106.5, DW-2: each wrong value is an error that names its key', () => {
  it.each(BAD_18)('%s: every switch off, exit 1, the key is named', (_, bad, key) => {
    const dir = repo(withKeys(besideOn(bad)))
    expectError(dir, [], `${key}:`)
    const reading = api(dir, 'm.readWorkTreeSettings()')
    expect(reading).toMatchObject({ ok: false, settings: DEFAULTS })
    expect(reading.errors.join('\n')).toContain(`${key}:`)
  })

  it('the edges of each range are good values, and the reader returns what was written', () => {
    for (const keys of [
      stacks({ min: 0, max: 'auto', idleStopMin: 1, lean: false }),
      stacks({ min: 64, max: 64, idleStopMin: 1440, lean: true }),
      stacks({ min: 2, max: 2 }), // not under min: equal is good
      stacks({ min: 0, max: 1 }),
      stacks({ min: 63, max: 'auto' }),
      idle({ reportMin: 1, stopMin: 2 }),
      idle({ reportMin: 1439, stopMin: 1440 }),
      idle({ reportMin: 14, stopMin: 15 }),
      idle({ reportMin: 1 }), // the default stopMin of 30 is above it
      wall({}),
      wall({ release: 1, final: 10080, builder: 60, nightly: 5 }),
      psi({ holdAvg10: 0.001, disturbAvg10: 100 }),
      psi({ holdAvg10: 100, disturbAvg10: 100 }),
      brokerCommands([]),
      brokerCommands(patterns(64, (i) => entry(`run${i}`))),
      classCpu({}),
      classCpu({ final: '1', release: '9999-9999' }),
      classCpu({ final: '1-4', release: 'half-3/4' }),
      tiers({ tierA: [], rules: [] }),
      tiers({ tierA: patterns(100), rules: patterns(100) }),
      tiers({ rules: ['**'] }),
      size({ lines: null }),
      size({ lines: 1 }),
      size({ lines: 100000, warnAt: 1 }),
      size({ lines: 450, warnAt: 0.001 }),
      size({ include: patterns(100) }),
      size({ include: ['**'] }),
      size({ baseline: 'a b/é.json' }),
      feedback('off'),
      feedback('draft-only'),
      feedback('form'),
      watchman({ enabled: true, everyMin: 1, fix: 'off' }),
      watchman({ enabled: false, everyMin: 1440, fix: 'all' }),
      watchman({ fix: 'kit-owned' }),
      weights({}),
      weights(Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`m${i}`, WEIGHT]))),
      weights({ a: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }, 'x.y-z0': { in: 1000, out: 1000, cacheRead: 1000, cacheWrite: 1000 } }),
      weights({ ['x'.repeat(32)]: WEIGHT, constructor: WEIGHT, '1.5': WEIGHT }),
    ]) {
      const dir = repo(withKeys(keys))
      const label = JSON.stringify(keys).slice(0, 120)
      expect(optIn(dir, ['check']), label).toMatchObject({ status: 0, stderr: '' })
      const reading = api(dir, 'm.readWorkTreeSettings()')
      expect(reading, label).toMatchObject({ ok: true, errors: [] })
      expect(reading.settings, label).toMatchObject(keys)
    }
  })

  it('a key left out reads its default beside one that is set', () => {
    const read = (keys) => api(repo(withKeys(keys)), 'm.readWorkTreeSettings()').settings
    expect(read(stacks({ min: 2 })).broker.stacks).toEqual({ min: 2, max: 'auto', idleStopMin: 20, lean: true })
    expect(read(stacks({ lean: false })).broker.stacks).toEqual({ min: 0, max: 'auto', idleStopMin: 20, lean: false })
    expect(read(idle({ stopMin: 45 })).broker.idle).toEqual({ reportMin: 15, stopMin: 45 })
    expect(read(psi({ disturbAvg10: 50 })).broker.psi).toEqual({ holdAvg10: 10, disturbAvg10: 50 })
    expect(read(classCpu({ release: '2-6' })).broker.classCpu).toEqual({ final: 'half-3/4', release: '2-6' })
    expect(read(tiers({ tierA: ['kit/**'] })).reviewTiers).toEqual({ tierA: ['kit/**'], rules: KIT18_DEFAULTS.reviewTiers.rules })
    expect(read(tiers({ rules: [] })).reviewTiers).toEqual({ tierA: [], rules: [] })
    expect(read(size({ lines: 500 })).sizeLimit).toEqual({ ...KIT18_DEFAULTS.sizeLimit, lines: 500 })
    expect(read(size({ lines: null, warnAt: 0.5 })).sizeLimit).toEqual({ ...KIT18_DEFAULTS.sizeLimit, warnAt: 0.5 })
    expect(read(watchman({ enabled: true })).watchman).toEqual({ enabled: true, everyMin: 10, fix: 'kit-owned', sessionIdleMinutes: 20 })
    expect(read(feedback('draft-only')).kitFeedback).toBe('draft-only')
    expect(read(weights({ sonnet: WEIGHT })).tokenWeights).toEqual({ sonnet: WEIGHT })
  })

  it('the group of one key does not set the rest: a file in error excuses nothing', () => {
    // a good 1.8.0 value beside a bad 1.7.0 one: the reader returns the defaults, not the good value
    const dir = repo(withKeys({ ...stacks({ min: 3 }), ...watchman({ enabled: true }), fullCheck: { timeoutMinutes: 0 } }))
    expect(api(dir, 'm.readWorkTreeSettings()')).toMatchObject({ ok: false, settings: DEFAULTS })
  })

  it('the ask value is an error that names the new values (R19)', () => {
    const reading = api(repo(withKeys(feedback('ask'))), 'm.readWorkTreeSettings()')
    expect(reading.ok).toBe(false)
    expect(reading.errors).toHaveLength(1)
    expect(reading.errors[0]).toMatch(/^kitFeedback: .*off.*draft-only.*form/)
    expect(reading.errors[0]).toContain('"ask"')
  })

  it('the watchman fix values are kit-owned, off and all, and nothing else (R25)', () => {
    for (const fix of ['kit-owned', 'off', 'all']) expect(api(repo(withKeys(watchman({ fix }))), 'm.readWorkTreeSettings().settings.watchman.fix')).toBe(fix)
  })

  it('a class that is not release, final, builder or nightly is no maxWall key, and nothing reaches the prototype', () => {
    const dir = repo(withKeys(wall(rawProto({ final: 5 }))))
    const code = `(() => {
      const r = m.readWorkTreeSettings()
      return [r.ok, r.errors, ({}).final, Object.getPrototypeOf(r.settings.broker.maxWall) === Object.prototype,
        Object.keys(r.settings.broker.maxWall), Object.prototype.hasOwnProperty.call(r.settings.broker.maxWall, '__proto__')]
    })()`
    const [ok, errors, leaked, plain, keys, own] = api(dir, code)
    expect(ok).toBe(false)
    expect(errors.join('\n')).toContain('broker.maxWall.__proto__:')
    expect([leaked ?? null, plain, keys, own]).toEqual([null, true, [], false])
    // a model name part that is an Object.prototype name is a good key: it sits on the object, not on its prototype
    const model = repo(withKeys(weights({ constructor: WEIGHT, 'to-string': WEIGHT })))
    const reading = api(model, '(() => { const r = m.readWorkTreeSettings(); return [r.ok, Object.keys(r.settings.tokenWeights), ({}).in] })()')
    expect(reading[0]).toBe(true)
    expect(reading[1]).toEqual(['constructor', 'to-string'])
    expect(reading[2] ?? null).toBeNull()
  })

  it('a new key given twice is an error, not "the last one wins"', () => {
    const text = JSON.stringify(withKeys()).slice(0, -1)
    for (const [extra, needle] of [
      ['"broker":{"stacks":{"min":1,"min":2}}', 'min: the key is there twice'],
      ['"broker":{"stacks":{"max":2},"stacks":{"max":3}}', 'stacks: the key is there twice'],
      ['"broker":{"maxWall":{"final":5,"final":6}}', 'final: the key is there twice'],
      ['"broker":{"commands":[{"pattern":"a","pattern":"b"}]}', 'pattern: the key is there twice'],
      ['"reviewTiers":{"tierA":["a"],"tierA":["b"]}', 'tierA: the key is there twice'],
      ['"sizeLimit":{"lines":5,"lines":6}', 'lines: the key is there twice'],
      ['"kitFeedback":"off","kitFeedback":"form"', 'kitFeedback: the key is there twice'],
      ['"watchman":{"fix":"all"},"watchman":{"fix":"off"}', 'watchman: the key is there twice'],
      ['"tokenWeights":{"sonnet":{"in":1,"out":1,"cacheRead":1,"cacheWrite":1},"sonnet":{"in":2,"out":2,"cacheRead":2,"cacheWrite":2}}', 'sonnet: the key is there twice'],
    ]) {
      expectError(repo(`${text},${extra}}`), [], needle)
    }
    // each of the four stack hooks, as the floor commands are
    for (const key of STACK_HOOKS) {
      expectError(repo(JSON.stringify(withKeys()).replace('"commands":{', `"commands":{"${key}":"a","${key}":"b",`)), [], `commands.${key}: the key is there twice`)
    }
    // a command that is not one of the hooks given twice is still not an error
    const twice = text.replace('"verifyPr"', '"verifyPr":"a","verifyPr"')
    expect(optIn(repo(`${twice}}`), ['check'])).toMatchObject({ status: 0, stderr: '' })
  })
})

describe('story 106.5, DW-3: the stack hooks', () => {
  const hooks = (extra) => cmds(extra)

  it('each hook is read as written, with {stack} once, repeated or not at all', () => {
    for (const text of ['scripts/stack.sh up {stack}', 'a {stack} b {stack} c {stack}', 'true', 'x', 'x'.repeat(4000), '{stack}', 'up ${stack} {stackx}', 'é 😀 {stack}']) {
      const dir = repo(withKeys(hooks(Object.fromEntries(STACK_HOOKS.map((key) => [key, text])))))
      const reading = api(dir, 'm.readWorkTreeSettings()')
      expect(reading, text.slice(0, 30)).toMatchObject({ ok: true, errors: [] })
      for (const key of STACK_HOOKS) expect(reading.settings.commands[key]).toBe(text)
      expect(optIn(dir, ['check'])).toMatchObject({ status: 0, stderr: '' })
    }
  })

  it('a hook can be set alone, and show prints it and "not set" for the rest', () => {
    const dir = repo(withKeys(hooks({ stackDoctor: 'node scripts/doctor.mjs {stack}' })))
    const lines = optIn(dir, ['show']).stdout.trimEnd().split('\n')
    expect(lines.slice(44, 48)).toEqual(['commands.stackUp: not set', 'commands.stackDown: not set', 'commands.stackReset: not set', 'commands.stackDoctor: node scripts/doctor.mjs {stack}'])
  })

  it('{story} and {port} are errors in a stack hook, as the one placeholder is {stack}; the database hooks still take them', () => {
    expectError(repo(withKeys(hooks({ stackUp: 'up {story}' }))), [], 'commands.stackUp:')
    expectError(repo(withKeys(hooks({ stackDown: 'down {stack} {port}' }))), [], 'commands.stackDown:')
    const db = repo(withKeys(hooks({ storyDbUp: 'up {story} {port}', stackUp: 'up {stack}', stackUp2: 'x' })))
    expect(optIn(db, ['check'])).toMatchObject({ status: 0, stderr: '' })
  })

  it('names that only share a word with a hook are not errors', () => {
    const dir = repo(withKeys(hooks({ stack: 'x', stackLog: 'x', stacks: 'x', up: 'x', down: 'x', reset: 'x', doctor: 'x', stackUpFile: 'x', verifyStack: 'x' })))
    expect(optIn(dir, ['check'])).toMatchObject({ status: 0, stderr: '' })
    expect(api(dir, 'm.readWorkTreeSettings().settings.commands')).toEqual(DEFAULTS.commands)
  })

  it('a hook is read from a commit', () => {
    const dir = repo(withKeys(hooks({ stackUp: 'a {stack}', stackReset: 'b' })))
    const commit = commitAll(dir)
    put(dir, '{')
    expect(api(dir, `m.readCommitSettings("${commit}").settings.commands`)).toEqual({ ...DEFAULTS.commands, stackUp: 'a {stack}', stackReset: 'b' })
  })
})

describe('story 106.5, DW-4: broker.commands', () => {
  it('an entry is read as written: a pattern, and needs, quiet and changes as a comma list or a list', () => {
    const list = [
      entry('npx playwright test', { needs: 'stack,browser', quiet: ['db'] }),
      entry('docker compose up*', { changes: 'ports' }),
      entry('pnpm exec vitest'),
      entry('a', { needs: [] }),
      entry('a', { needs: ['a', 'a', 'b'], quiet: 'c,c' }), // names given twice count once
      entry('A-Za-z0-9@%+=:,./_-'),
      entry('npm* run* build*'),
      entry('a b c d e f g h'), // 8 words
      entry(`${'x'.repeat(64)}*`),
      entry('q', { needs: 'a,b,c,d', quiet: 'e,f', changes: ['g', 'h'] }), // 8 names in all
      entry('q', { needs: ['x'.repeat(32), '0', '-', 'a-b-0'] }),
    ]
    const dir = repo(withKeys(brokerCommands(list)))
    expect(optIn(dir, ['check'])).toMatchObject({ status: 0, stderr: '' })
    expect(api(dir, 'm.readWorkTreeSettings().settings.broker.commands')).toEqual(list)
    const commit = commitAll(dir)
    put(dir, '{')
    expect(api(dir, `m.readCommitSettings("${commit}").settings.broker.commands`)).toEqual(list)
  })

  it('64 entries are good, and 65 are not; no entry at all is good', () => {
    const sixtyFour = patterns(64, (i) => entry(`run${i}`))
    expect(api(repo(withKeys(brokerCommands(sixtyFour))), 'm.readWorkTreeSettings()')).toMatchObject({ ok: true })
    expect(api(repo(withKeys(brokerCommands([]))), 'm.readWorkTreeSettings().settings.broker.commands')).toEqual([])
    expectError(repo(withKeys(brokerCommands([...sixtyFour, entry('x')]))), [], 'broker.commands:')
  })

  it('a pattern of * alone, or of a word with a quote, $ or ;, is an error naming the entry', () => {
    for (const pattern of ['*', 'npx *', "npx 'vitest'", 'npx "vitest"', 'npx $HOME', 'npx a;b', 'npx a$b']) {
      expectError(repo(withKeys(brokerCommands([entry('ok'), entry(pattern)]))), [], 'broker.commands[1].pattern:')
    }
  })

  it('every error of every entry is listed', () => {
    const bad = brokerCommands([entry('*', { needs: 'A' }), { quiet: 'x', changes: 'x', other: 1 }])
    const { errors } = api(repo(withKeys(bad)), 'm.readWorkTreeSettings()')
    const keys = errors.map((error) => error.split(':')[0]).sort()
    expect(keys).toEqual(['broker.commands[0].needs', 'broker.commands[0].pattern', 'broker.commands[1].changes', 'broker.commands[1].other', 'broker.commands[1].pattern'])
  })
})

describe('story 106.5, DW-5: show prints the 1.8.0 keys after broker.caps', () => {
  it('in this order, one line per key', () => {
    for (const keys of [{}, EVERYTHING]) {
      const lines = optIn(repo(withKeys(keys)), ['show']).stdout.trimEnd().split('\n')
      // the last, approvals, by story 107.1; 5 before it by 108.1; the 10 of 111.1 and the 4 of 112.3 only when set
      expect(lines).toHaveLength(keys === EVERYTHING ? 79 : 63) // 79: ruleUnits and riskyPaths, story 112.20
      expect(lines[33]).toMatch(/^broker\.caps: /)
      expect(lines.slice(34, 34 + KIT18_DEFAULT_LINES.length).map((line) => line.split(':')[0])).toEqual(KEYS_18)
      expect(KEYS_18).toEqual([
        'broker.stacks.min', 'broker.stacks.max', 'broker.stacks.idleStopMin', 'broker.stacks.lean', 'broker.idle.reportMin', 'broker.idle.stopMin',
        'broker.maxWall', 'broker.psi.holdAvg10', 'broker.psi.disturbAvg10', 'broker.commands', 'commands.stackUp', 'commands.stackDown',
        'commands.stackReset', 'commands.stackDoctor', 'reviewTiers.tierA', 'reviewTiers.rules', 'sizeLimit.lines', 'kitFeedback', 'watchman.enabled',
        'watchman.everyMin', 'watchman.fix', 'tokenWeights',
      ])
    }
  })

  it('none, not set, on and off, as the 1.7.0 lines print them', () => {
    const shown = (keys) => optIn(repo(withKeys(keys)), ['show']).stdout.trimEnd().split('\n').slice(34, 34 + KIT18_DEFAULT_LINES.length)
    expect(shown({})).toEqual(KIT18_DEFAULT_LINES)
    expect(shown({ ...stacks({ lean: false }), ...watchman({ enabled: true }), ...size({ lines: 450 }) })).toEqual(
      KIT18_DEFAULT_LINES.map((line) => ({
        'broker.stacks.lean: on': 'broker.stacks.lean: off',
        'watchman.enabled: off': 'watchman.enabled: on',
        'sizeLimit.lines: not set': 'sizeLimit.lines: 450',
      })[line] ?? line),
    )
    expect(shown({ ...wall({ builder: 90 }), ...tiers({ tierA: ['kit/**'], rules: [] }), ...feedback('draft-only'), ...weights({ sonnet: WEIGHT }) })).toEqual(
      KIT18_DEFAULT_LINES.map((line) => ({
        'broker.maxWall: none': 'broker.maxWall: {"builder":90}',
        'reviewTiers.tierA: none': 'reviewTiers.tierA: ["kit/**"]',
        'reviewTiers.rules: ["docs/WORKFLOW.md","docs/workflow/**","docs/process/**",".saen/**","CLAUDE.md",".claude/agents/**"]': 'reviewTiers.rules: none',
        'kitFeedback: off': 'kitFeedback: draft-only',
        'tokenWeights: none': `tokenWeights: ${JSON.stringify({ sonnet: WEIGHT })}`,
      })[line] ?? line),
    )
  })

  it('the same from a commit, and the 1.7.0 lines before them do not change', () => {
    const dir = repo(withKeys(EVERYTHING))
    const commit = commitAll(dir)
    const disk = optIn(dir, ['show']).stdout
    expect(optIn(dir, ['show', '--commit', commit]).stdout).toBe(disk)
    const plain = optIn(repo(withKeys(EVERYTHING_17)), ['show']).stdout.trimEnd().split('\n')
    expect(plain.slice(0, 34)).toEqual(disk.trimEnd().split('\n').slice(0, 34))
  })

  it('a file in error prints the defaults', () => {
    const shown = optIn(repo(withKeys({ ...EVERYTHING, kitFeedback: 'ask' })), ['show'])
    expect(shown.status).toBe(1)
    expect(shown.stdout).toBe(`${DEFAULT_LINES.join('\n')}\n`)
  })
})

describe('story 106.5, DW-6: the settings contract and the near-miss names', () => {
  /** [key, a fragment of its "When missing" cell]: a row for each key of 1.8.0, with its default. */
  const ROWS_18 = [
    ['broker.stacks.min', '0'], ['broker.stacks.max', '`"auto"`'], ['broker.stacks.idleStopMin', '20'], ['broker.stacks.lean', '`true`'],
    ['broker.idle.reportMin', '15'], ['broker.idle.stopMin', '30'], ['broker.maxWall', '`{}`'], ['broker.psi.holdAvg10', '10'],
    ['broker.psi.disturbAvg10', '25'], ['broker.commands', 'none'], ['broker.classCpu', '"final": "half-3/4", "release": "half-3/4"'],
    ['commands.stackUp', 'not set'], ['commands.stackDown', 'not set'], ['commands.stackReset', 'not set'], ['commands.stackDoctor', 'not set'],
    ['reviewTiers.tierA', 'none'], ['reviewTiers.rules', '"docs/WORKFLOW.md", "docs/workflow/**", "docs/process/**", ".saen/**", "CLAUDE.md", ".claude/agents/**"'],
    ['sizeLimit.lines', 'not set'], ['sizeLimit.warnAt', '0.9'], ['sizeLimit.include', '"**/*.{js,mjs,cjs,ts,tsx,jsx,py}"'],
    ['sizeLimit.baseline', '`.saen/size-baseline.json`'], ['kitFeedback', '`off`'], ['watchman.enabled', '`false`'], ['watchman.everyMin', '10'],
    ['watchman.fix', '`kit-owned`'], ['tokenWeights', '`{}`'],
  ]
  const rows = () =>
    new Map(
      c4().split('\n').filter((line) => /^\| `/.test(line)).map((line) => {
        const [, first, values, missing] = /^\| (.+?) \| (.+) \| (.+?) \|$/.exec(line) ?? []
        return [first, { values, missing }]
      }),
    )

  it('has a row for each 1.8.0 key, with its default', () => {
    const table = rows()
    for (const [key, fragment] of ROWS_18) {
      const row = table.get(`\`${key}\``)
      expect(row, `a row for ${key}`).toBeDefined()
      expect(row.missing, key).toContain(fragment)
      expect(row.values.length, `${key} says what is good`).toBeGreaterThan(8)
    }
  })

  it('states the ranges of DW-2 and the rules of the hooks, broker.commands and tokenWeights', () => {
    const table = rows()
    const says = (key, ...needles) => needles.forEach((needle) => expect(table.get(`\`${key}\``).values, `${key}: ${needle}`).toContain(needle))
    says('broker.stacks.min', '0 to 64')
    says('broker.stacks.max', '"auto"', '1 to 64', 'not under')
    says('broker.stacks.idleStopMin', '1 to 1440')
    says('broker.idle.stopMin', '1 to 1440', 'above')
    says('broker.maxWall', 'release', 'final', 'builder', 'nightly', '1 to 10080')
    says('broker.psi.holdAvg10', 'above 0', '100')
    says('broker.commands', '64', 'pattern', 'needs', 'quiet', 'changes')
    says('commands.stackUp', '{stack}')
    says('sizeLimit.lines', '1 to 100000')
    says('sizeLimit.warnAt', 'above 0', '1')
    says('kitFeedback', 'off', 'draft-only', 'form')
    says('watchman.fix', 'kit-owned', 'off', 'all')
    says('tokenWeights', 'cacheRead', 'cacheWrite', '0 to 1000')
  })

  it('the near-miss names of 1.8.0 are errors, whatever their case or punctuation', () => {
    for (const key of ['reviewtier', 'watchmen', 'kitfeedbacks', 'tokenweight', 'ReviewTier', 'review-tiers', 'Watchmen', 'WATCHMEN', 'watch-men', 'x.watchmen.y', 'size_limit', 'sizelimits', 'kit-feedback', 'token_weights', 'Watchman']) {
      expectError(repo(withKeys({ [key]: {} })), [], `${key}: unknown key`)
    }
  })

  const NAMES_18 = ['reviewTiers', 'sizeLimit', 'kitFeedback', 'watchman', 'tokenWeights', 'tierA', 'warnAt', 'everyMin', 'stacks', 'maxWall', 'psi', 'idle', 'classCpu']
  const REAL_TOP_18 = [
    'optIn', 'fullCheck', 'fixLane', 'standingServices', 'localGate', 'ci', 'judgeFiles', 'commands', 'qualityFloor', 'deps', 'nightly', 'workers',
    'broker', 'story', 'reviewTiers', 'sizeLimit', 'kitFeedback', 'watchman', 'tokenWeights',
  ]
  it.each(NAMES_18)('every near miss of %s at the top level is an error that names it', (name) => {
    const other = name.endsWith('s') ? name.slice(0, -1) : `${name}s`
    const keys = [name, other].flatMap((form) => {
      const words = form.split(/(?=[A-Z])/)
      const joined = ['-', '_', ' ', '.', '/', ''].flatMap((by) => [words.join(by), words.join(by).toLowerCase()])
      return [...joined, words.join('_').toUpperCase(), form.toUpperCase(), ` ${form}`, `${form} `, `_${form}`, `${form}:`, `x.${form}.y`]
    })
    const near = [...new Set(keys)].filter((key) => !REAL_TOP_18.includes(key))
    expect(near.length).toBeGreaterThan(10)
    const { ok, errors } = api(repo(withKeys(Object.fromEntries(near.map((key) => [key, {}])))), 'm.readWorkTreeSettings()')
    expect(ok).toBe(false)
    expect(errors.map((error) => error.split(': unknown key')[0]).sort()).toEqual([...near].sort())
  })

  it('no 1.7.0 key becomes an error: the keys of the repos, of 1.7.0, and the words that only share one', () => {
    // each name of 1.7.0 and of the four fixture repos is still a good top-level key or a good part of one
    const real = REPOS.flatMap((name) => Object.keys(JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'))))
    const harmless = [
      'fix', 'rules', 'lines', 'include', 'enabled', 'review', 'tier', 'tiers', 'size', 'sizes', 'limit', 'feedback', 'kit', 'token', 'weights',
      'weight', 'watch', 'man', 'every', 'min', 'class', 'cpu', 'wall', 'pressure', 'stackHooks', 'sizeWarn', 'sizeLimitNotes',
      'reviewTiersFile', 'kitFeedbackLog', 'watchmanLog', 'tokenWeightsFile', 'reviewer', 'noWatchman',
    ]
    const keys = Object.fromEntries([...real, ...harmless].map((key) => [key, {}]))
    expect(optIn(repo({ ...keys, ...ON }), ['check'])).toMatchObject({ status: 0, stderr: '' })
    // and every 1.7.0 key still reads as before
    expect(api(repo(withKeys(EVERYTHING_17)), 'm.readWorkTreeSettings()').ok).toBe(true)
  })
})

describe('story 106.5, break-it list', () => {
  it('a file with every new key wrong at once: every error listed, every switch off, every value its default', () => {
    const everyWrong = {
      broker: {
        stacks: { min: 65, max: 'AUTO', idleStopMin: 0, lean: 'yes' },
        idle: { reportMin: 0, stopMin: 1441 },
        maxWall: { Builder: 5 },
        psi: { holdAvg10: 0, disturbAvg10: 101 },
        commands: [{ pattern: '*' }],
        classCpu: { final: 'half', release: '0' },
      },
      commands: { ...withKeys().commands, stackUp: 'up {story}', stackDown: '', stackReset: 5, stackDoctor: 'a\nb' },
      reviewTiers: { tierA: 'kit/**', rules: ['../x'] },
      sizeLimit: { lines: 0, warnAt: 2, include: [], baseline: '*.json' },
      kitFeedback: 'ask',
      watchman: { enabled: 'on', everyMin: 0, fix: 'some' },
      tokenWeights: { Sonnet: WEIGHT },
    }
    const dir = repo(withKeys({ ...ON, ...everyWrong }))
    const wanted = [
      'broker.stacks.min', 'broker.stacks.max', 'broker.stacks.idleStopMin', 'broker.stacks.lean', 'broker.idle.reportMin', 'broker.idle.stopMin',
      'broker.maxWall.Builder', 'broker.psi.holdAvg10', 'broker.psi.disturbAvg10', 'broker.commands[0].pattern', 'broker.classCpu.final',
      'broker.classCpu.release', 'commands.stackUp', 'commands.stackDown', 'commands.stackReset', 'commands.stackDoctor', 'reviewTiers.tierA',
      'reviewTiers.rules[0]', 'sizeLimit.lines', 'sizeLimit.warnAt', 'sizeLimit.include', 'sizeLimit.baseline', 'kitFeedback', 'watchman.enabled',
      'watchman.everyMin', 'watchman.fix', 'tokenWeights.Sonnet',
    ]
    const reading = api(dir, 'm.readWorkTreeSettings()')
    expect(reading.ok).toBe(false)
    expect(reading.errors.map((error) => error.split(': ')[0]).sort()).toEqual([...wanted].sort())
    expect(reading.settings).toEqual(DEFAULTS)
    const shown = optIn(dir, ['show'])
    expect(shown.status).toBe(1)
    expect(shown.stdout).toBe(`${DEFAULT_LINES.join('\n')}\n`)
    for (const key of wanted) expect(shown.stderr, key).toContain(`opt-in: ${key}: `)
    expect(optIn(dir, ['check'])).toMatchObject({ status: 1, stdout: '' })
  })

  it('{stack} repeated is allowed, {story} in a stack hook is an error', () => {
    const good = repo(withKeys(cmds({ stackUp: 'up {stack} {stack} {stack}' })))
    expect(optIn(good, ['check'])).toMatchObject({ status: 0, stderr: '' })
    expectError(repo(withKeys(cmds({ stackUp: 'up {stack} {story}' }))), [], 'commands.stackUp:')
  })

  it('stacks.max of 0 or "AUTO" is an error', () => {
    for (const max of [0, 'AUTO']) expectError(repo(withKeys(stacks({ max }))), [], 'broker.stacks.max:')
  })

  it('a maxWall key of Builder or __proto__ is an error; the four classes are good', () => {
    expectError(repo(withKeys(wall({ Builder: 5 }))), [], 'broker.maxWall.Builder:')
    expectError(repo('{"broker":{"maxWall":{"__proto__":{"final":5}}}}'), [], 'broker.maxWall.__proto__:')
    expectError(repo('{"tokenWeights":{"__proto__":{"in":1,"out":1,"cacheRead":1,"cacheWrite":1}}}'), [], 'tokenWeights.__proto__:')
    expect(optIn(repo(withKeys(wall({ release: 1, final: 2, builder: 3, nightly: 4 }))), ['check'])).toMatchObject({ status: 0, stderr: '' })
  })
})

describe('story 106.5: the header of opt-in.mjs lists the keys of kit 1.8.0', () => {
  it('names each key and each new reader field, and says which words stay out of the near-miss check', () => {
    const header = readFileSync(SCRIPT, 'utf8').split('\nimport ')[0]
    for (const key of [
      'The keys of kit 1.8.0', 'broker.stacks', 'broker.idle', 'broker.maxWall', 'broker.psi', 'broker.commands', 'broker.classCpu',
      'commands.stackUp', 'commands.stackDown', 'commands.stackReset', 'commands.stackDoctor', 'reviewTiers', 'sizeLimit', 'kitFeedback',
      'watchman', 'tokenWeights', 'reviewTiers: { tierA, rules }', 'sizeLimit: { lines, warnAt, include, baseline }',
      'watchman: { enabled, everyMin, fix }', 'kitFeedback,', 'tokenWeights,', 'half-3/4', 'watchmen',
    ]) {
      expect(header, key).toContain(key)
    }
  })

  it('still starts only git, from a list of arguments, and reads nothing of the computer', () => {
    const text = readFileSync(SCRIPT, 'utf8')
    const code = text.split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n')
    expect([...text.matchAll(/^import .* from '(node:[a-z_/]+)'$/gm)].map((m) => m[1])).toEqual([
      'node:child_process', 'node:fs', 'node:module', 'node:path', 'node:process', 'node:url',
    ])
    expect(text).toContain("import { spawnSync } from 'node:child_process'")
    expect(code).not.toMatch(/availableParallelism|totalmem|freemem|os\.cpus|execSync|execFile|shell:\s*true|spawn\(/)
  })
})

// ── story 107.1: the approvals keys of kit 1.8.1 ─────────────────────────────

describe('story 107.1, DW-6: approvals.since and approvals.storyBranch', () => {
  const approvals = (group) => withKeys({ approvals: group })
  it.each([
    ['since', '2026-02-30', 'approvals.since: must be a real date, YYYY-MM-DD, found "2026-02-30"'],
    ['since', '2026-1-1', 'approvals.since: must be a real date'],
    ['since', 20261201, 'approvals.since: must be a real date'],
    ['storyBranch', 'story/*', 'approvals.storyBranch: must hold {story} exactly once'],
    ['storyBranch', 'story/{story}-{story}', 'approvals.storyBranch: must hold {story} exactly once'],
    ['storyBranch', 'story/{story}/**', 'approvals.storyBranch: must not hold **'],
    ['storyBranch', 'a*/b*/{story}*-*', 'approvals.storyBranch: must hold at most 3 *'],
    ['storyBranch', 'story/{story} x', 'approvals.storyBranch: must not hold white space'],
    ['other', true, 'approvals.other: unknown key; approvals can hold since, storyBranch'],
  ])('approvals.%s %j is a settings error', (key, value, needle) => {
    expectError(repo(approvals({ [key]: value })), [], needle)
  })
  it.each([
    ['a text', '2026-12-01', 'approvals: must be an object, found "2026-12-01"'],
    ['null', null, 'approvals: must be an object, found null'],
    ['a list', [], 'approvals: must be an object, found a list'],
    ['a misspelt key', { sinse: '2027-01-01' }, 'approvals.sinse: unknown key; approvals can hold since, storyBranch'],
    ['an extra key', { since: '2026-12-01', extra: 1 }, 'approvals.extra: unknown key; approvals can hold since, storyBranch'],
  ])('review B L9: %s is one error in show, and approvalSettings (the gate\'s reader) reports it too', (_what, group, error) => {
    const dir = repo(approvals(group))
    const shown = optIn(dir, ['show'])
    expect(shown.status).toBe(1)
    expect(shown.stderr.split(error).length - 1, 'reported once').toBe(1)
    expect(api(dir, `m.approvalSettings(${JSON.stringify(group)}).errors`)).toEqual([error])
  })
  it('review B L9: approvalSettings reads a missing group, or a good one, with no error', () => {
    const dir = repo(withKeys())
    expect(api(dir, 'm.approvalSettings(undefined)')).toEqual({ since: null, storyBranch: 'story/{story}-*', errors: [] })
    expect(api(dir, 'm.approvalSettings({})').errors).toEqual([])
    expect(api(dir, 'm.approvalSettings({ since: "2026-12-08", storyBranch: "work/{story}-*" })'))
      .toEqual({ since: '2026-12-08', storyBranch: 'work/{story}-*', errors: [] })
  })
  it('show prints the approvals line: on from the date, with the story branch pattern', () => {
    const dir = repo(approvals({ since: '2026-12-08', storyBranch: 'work/{story}-*' }))
    commitAll(dir)
    for (const args of [[], ['--commit', 'HEAD']]) {
      const shown = optIn(dir, ['show', ...args])
      expect(shown).toMatchObject({ status: 0, stderr: '' })
      expect(shown.stdout.trimEnd().split('\n').at(-1)).toBe('approvals: on from 2026-12-08; story branches work/{story}-*')
    }
    expect(api(dir, 'm.readWorkTreeSettings().settings.approvals')).toEqual({ since: '2026-12-08', storyBranch: 'work/{story}-*' })
    expect(optIn(repo(withKeys()), ['show']).stdout.trimEnd().split('\n').at(-1)).toBe(APPROVALS_DEFAULT_LINE)
  })
  it('108.9 DW-6 (review D L3): with a kit lock list, show says what the gate says: on, whatever approvals.since says', () => {
    const LISTED = "approvals: on (the kit lock's list); story branches story/{story}-*"
    const lock = (extra) => JSON.stringify({ schemaVersion: 1, kitVersion: '1.8.1', layers: [], files: {}, ...extra })
    for (const group of [{ since: '2027-06-01' }, { since: '2026-12-01' }, {}]) {
      const dir = repo(approvals(group))
      writeFileSync(join(dir, '.saen', 'process-kit.lock.json'), lock({ approvalsExempt: ['12-demo'] }))
      commitAll(dir)
      for (const args of [[], ['--commit', 'HEAD']]) {
        const shown = optIn(dir, ['show', ...args])
        expect(shown, JSON.stringify(group)).toMatchObject({ status: 0, stderr: '' })
        expect(shown.stdout.trimEnd().split('\n').at(-1), JSON.stringify(group)).toBe(LISTED)
      }
    }
    // a lock with no list: the date decides, as before
    const dir = repo(approvals({ since: '2027-06-01' }))
    writeFileSync(join(dir, '.saen', 'process-kit.lock.json'), lock({}))
    expect(optIn(dir, ['show']).stdout.trimEnd().split('\n').at(-1)).toBe('approvals: on from 2027-06-01; story branches story/{story}-*')
  })
})

// ── story 108.1: the settings of kit 1.8.2 ───────────────────────────────────

describe('story 108.1, DW-10: checks.*, fullCheck.timeScale and maxScale, watchman.sessionIdleMinutes, drift.allow', () => {
  const GUARD = ['core', 'checkpoint', 'skills', 'guard']
  const reading = (keys) => api(repo(withKeys(keys)), 'm.readWorkTreeSettings()')
  const lines182 = (keys) => optIn(repo(withKeys(keys)), ['show']).stdout.trimEnd().split('\n').slice(-7, -2)

  it('no key and no guard layer: every checks gate off, the contract defaults, the five lines', () => {
    const { ok, settings } = reading({})
    expect(ok).toBe(true)
    expect(settings.checks).toEqual({ ready: false, batch: false, pr: false, testFiles: [], batchWorkers: 6 })
    expect(settings.fullCheck).toMatchObject({ timeScale: 'load', maxScale: 3 })
    expect(settings.watchman.sessionIdleMinutes).toBe(20)
    expect(settings.drift).toEqual({ allow: [] })
    expect(lines182({})).toEqual(KIT182_DEFAULT_LINES)
  })

  it('the guard layer turns each unset checks gate on; a key set wins and show marks only the others', () => {
    expect(reading({ layers: GUARD }).settings.checks).toEqual({ ready: true, batch: true, pr: true, testFiles: [], batchWorkers: 6 })
    expect(lines182({ layers: GUARD })[0]).toBe(GUARD_CHECKS_LINE)
    const mixed = { layers: GUARD, checks: { batch: false } }
    expect(reading(mixed).settings.checks).toEqual({ ready: true, batch: false, pr: true, testFiles: [], batchWorkers: 6 })
    expect(lines182(mixed)[0]).toBe('checks: ready on (default: guard layer), batch off, pr on (default: guard layer)')
    const set = { checks: { ready: true, batch: true, pr: false } } // no guard layer: keys turn gates on
    expect(lines182(set)[0]).toBe('checks: ready on, batch on, pr off')
    // a layers key of another shape is another script's: no error, no guard
    expect(reading({ layers: 'guard' })).toMatchObject({ ok: true, settings: { checks: { ready: false } } })
  })

  it('each good value is read and shown, at the edges of its range', () => {
    const keys = {
      checks: { testFiles: Array.from({ length: 50 }, (_, i) => `e2e/t${i}/**`) },
      fullCheck: { timeScale: 'fixed', maxScale: 4 },
      watchman: { sessionIdleMinutes: 240 },
      drift: { allow: ['CLAUDE.md:builder-suite', 'docs/a b.md:attribution', ...Array.from({ length: 98 }, (_, i) => `x${i}.md:ai-trailer`)] },
    }
    const { ok, settings } = reading(keys)
    expect(ok).toBe(true)
    expect(settings.checks.testFiles).toHaveLength(50)
    expect(settings.fullCheck).toMatchObject({ timeScale: 'fixed', maxScale: 4 })
    expect(settings.watchman.sessionIdleMinutes).toBe(240)
    expect(settings.drift.allow).toHaveLength(100)
    expect(lines182(keys)).toEqual([
      'checks: ready off, batch off, pr off (default: guard layer)', 'checks.testFiles: 50 patterns', 'fullCheck.timeScale: fixed (max 4)',
      'watchman.sessionIdleMinutes: 240', 'drift.allow: 100 entries',
    ])
    for (const maxScale of [1, 1.5, 2.3, 3.9]) expect(reading({ fullCheck: { maxScale } }).settings.fullCheck.maxScale, String(maxScale)).toBe(maxScale)
    expect(reading({ watchman: { sessionIdleMinutes: 5 } }).settings.watchman.sessionIdleMinutes).toBe(5)
  })

  it('M9: batchWorkers is a top-level key that a 1.8.7 reader passes over; checks.batchWorkers is in error', () => {
    const file = { ...JSON.parse(readFileSync(join(FIXTURES, 'repo-d.json'), 'utf8')), batchWorkers: 3 }
    const dir = repo(file)
    expect(api(dir, 'm.readWorkTreeSettings()').settings.checks.batchWorkers).toBe(3)
    const old = runScript(join(REPO, 'tests', 'fixtures', 'rule-units', 'opt-in-1.8.7.mjs'), dir, ['check'], {})
    expect(old.stderr).toBe('')
    expect(old.status).toBe(0)
    const inChecks = repo({ ...file, batchWorkers: undefined, checks: { batchWorkers: 3 } })
    expectError(inChecks, [], 'checks.batchWorkers: unknown key')
    expectError(repo({ ...file, batchWorkers: 65 }), [], 'batchWorkers: must be a whole number from 1 to 64')
  })

  it.each([
    ['checks.ready "yes"', { checks: { ready: 'yes' } }, 'checks.ready: must be true or false, found "yes"'],
    ['checks.pr 1', { checks: { pr: 1 } }, 'checks.pr: must be true or false'],
    ['an unknown checks key', { checks: { merge: true } }, 'checks.merge: unknown key; checks can hold ready, batch, pr, testFiles'],
    ['checks not an object', { checks: true }, 'checks: must be an object'],
    ['51 test patterns', { checks: { testFiles: Array.from({ length: 51 }, (_, i) => `t${i}/**`) } }, 'checks.testFiles: must be a list of 0 to 50'],
    ['a test pattern ../x', { checks: { testFiles: ['../x'] } }, 'checks.testFiles[0]: must not have an empty, . or .. part'],
    ['fullCheck.timeScale "auto"', { fullCheck: { timeScale: 'auto' } }, 'fullCheck.timeScale: must be load or fixed'],
    ['fullCheck.maxScale 4.25', { fullCheck: { maxScale: 4.25 } }, 'fullCheck.maxScale: must be a number from 1 to 4, one decimal at most, found 4.25'],
    ['fullCheck.maxScale 0.9', { fullCheck: { maxScale: 0.9 } }, 'fullCheck.maxScale: must be a number from 1 to 4'],
    ['fullCheck.maxScale 4.1', { fullCheck: { maxScale: 4.1 } }, 'fullCheck.maxScale: must be a number from 1 to 4'],
    ['fullCheck.maxScale "2"', { fullCheck: { maxScale: '2' } }, 'fullCheck.maxScale: must be a number from 1 to 4'],
    ['watchman.sessionIdleMinutes 4', { watchman: { sessionIdleMinutes: 4 } }, 'watchman.sessionIdleMinutes: must be a whole number from 5 to 240, found 4'],
    ['watchman.sessionIdleMinutes 241', { watchman: { sessionIdleMinutes: 241 } }, 'watchman.sessionIdleMinutes: must be a whole number from 5 to 240'],
    ['watchman.sessionIdleMinutes 20.5', { watchman: { sessionIdleMinutes: 20.5 } }, 'watchman.sessionIdleMinutes: must be a whole number'],
    ['drift.allow ["CLAUDE.md"]', { drift: { allow: ['CLAUDE.md'] } }, 'drift.allow[0]: must be "<path>:<rule id>", found "CLAUDE.md"'],
    ['drift.allow with an unknown rule', { drift: { allow: ['CLAUDE.md:other'] } }, 'drift.allow[0]: must end in a rule id'],
    ['drift.allow with a * path', { drift: { allow: ['docs/*.md:ai-trailer'] } }, 'drift.allow[0]: its path must be one path, with no *'],
    ['drift.allow not a list', { drift: { allow: 'CLAUDE.md:ai-trailer' } }, 'drift.allow: must be a list of 0 to 100'],
    ['101 drift.allow entries', { drift: { allow: Array.from({ length: 101 }, (_, i) => `x${i}.md:ai-trailer`) } }, 'drift.allow: must be a list of 0 to 100'],
    ['an unknown drift key', { drift: { deny: [] } }, 'drift.deny: unknown key; drift can hold allow'],
  ])('%s is settings in error with one line naming the key', (_what, keys, needle) => {
    const dir = repo(withKeys({ layers: GUARD, ...keys }))
    expectError(dir, [], needle)
    const { ok, errors, settings } = api(dir, 'm.readWorkTreeSettings()')
    expect(ok).toBe(false)
    expect(errors.filter((error) => error.startsWith(needle.split(':')[0]))).toHaveLength(1)
    expect(settings).toEqual(DEFAULTS) // in error: every gate off, whatever the layers say
  })

  it('a near miss of the new names is an error; the one-word keys they share are not', () => {
    for (const key of ['testfile', 'drifts', 'time-scale', 'max_scale', 'sessionIdleMinute']) expectError(repo(withKeys({ [key]: {} })), [], `${key}: unknown key`)
    const harmless = Object.fromEntries(['check', 'checks', 'ready', 'batch', 'pr', 'allow', 'prs'].map((key) => [key, {}]))
    expect(optIn(repo({ ...harmless, ...ON }), ['check'])).toMatchObject({ status: 0, stderr: '' })
  })

  it('a commit is read as committed: the guard layer and the keys of HEAD, not of the work tree', () => {
    const dir = repo(withKeys({ layers: GUARD, checks: { pr: false }, watchman: { sessionIdleMinutes: 30 } }))
    const commit = commitAll(dir)
    put(dir, withKeys({ checks: { pr: true } }))
    const committed = api(dir, `m.readCommitSettings("${commit}")`).settings
    expect(committed.checks).toEqual({ ready: true, batch: true, pr: false, testFiles: [], batchWorkers: 6 })
    expect(committed.watchman.sessionIdleMinutes).toBe(30)
    expect(api(dir, 'm.readWorkTreeSettings()').settings.checks).toEqual({ ready: false, batch: false, pr: true, testFiles: [], batchWorkers: 6 })
  })

  it('the header of opt-in.mjs names each key of kit 1.8.2', () => {
    const header = readFileSync(SCRIPT, 'utf8').split('\nimport ')[0]
    for (const key of [
      'The keys of kit 1.8.2', 'checks.ready, checks.batch, checks.pr', 'checks.testFiles', 'fullCheck.timeScale', 'fullCheck.maxScale',
      'watchman.sessionIdleMinutes', 'drift.allow', 'checks: { ready, batch, pr, testFiles }', 'drift: { allow }',
    ]) {
      expect(header, key).toContain(key)
    }
  })
})

describe('story 109.1, DW-1: sessions.mode, single or pair', () => {
  const WITH = ['core', 'guard']
  const WITHOUT = ['core']
  const line = (dir) => {
    const shown = optIn(dir, ['show'])
    expect(shown.status, shown.stderr).toBe(0)
    return shown.stdout.split('\n').filter((l) => l.startsWith('sessions.mode'))
  }

  it('a missing key is single; single and pair are read, and show prints the mode', () => {
    for (const layers of [WITH, WITHOUT]) {
      const none = repo(withKeys({ layers }))
      expect(api(none, 'm.readWorkTreeSettings()').settings.sessions).toEqual({ mode: 'single' })
      expect(line(none)).toEqual(['sessions.mode: single'])
      expect(line(repo(withKeys({ layers, sessions: {} })))).toEqual(['sessions.mode: single'])
      expect(line(repo(withKeys({ layers, sessions: { mode: 'single' } })))).toEqual(['sessions.mode: single'])
      const pair = repo(withKeys({ layers, sessions: { mode: 'pair' } }))
      expect(api(pair, 'm.readWorkTreeSettings()')).toMatchObject({ ok: true, errors: [], settings: { sessions: { mode: 'pair' } } })
    }
  })

  it('pair without the guard layer is marked as not enforced', () => {
    expect(line(repo(withKeys({ layers: WITH, sessions: { mode: 'pair' } })))).toEqual(['sessions.mode: pair'])
    expect(line(repo(withKeys({ layers: WITHOUT, sessions: { mode: 'pair' } })))).toEqual(['sessions.mode: pair (not enforced: no guard layer)'])
    const dir = repo(withKeys({ layers: WITHOUT, sessions: { mode: 'pair' } }))
    const commit = commitAll(dir)
    put(dir, withKeys({ layers: WITHOUT }))
    expect(optIn(dir, ['show', '--commit', commit]).stdout).toContain('sessions.mode: pair (not enforced: no guard layer)\n')
    expect(api(dir, `m.readCommitSettings("${commit}")`).settings.sessions).toEqual({ mode: 'pair' })
  })

  it.each([
    ['"Pair"', { sessions: { mode: 'Pair' } }, 'sessions.mode: must be single or pair, found "Pair"'],
    ['1', { sessions: { mode: 1 } }, 'sessions.mode: must be single or pair, found 1'],
    ['null', { sessions: { mode: null } }, 'sessions.mode: must be single or pair, found null'],
    ['an unknown key', { sessions: { mode: 'pair', lead: 'x' } }, 'sessions.lead: unknown key; sessions can hold mode'],
    ['a text', { sessions: 'pair' }, 'sessions: must be an object, found "pair"'],
  ])('%s is settings in error (opt-in exits 1, and a script that reads it exits 3)', (_what, keys, needle) => {
    const dir = repo(withKeys({ layers: WITH, ...keys }))
    expectError(dir, [], needle)
    const { ok, settings } = api(dir, 'm.readWorkTreeSettings()')
    expect(ok).toBe(false)
    expect(settings.sessions).toEqual({ mode: 'single' })
  })

  it('a near miss of the group name is an error; a top-level mode belongs to another script', () => {
    expectError(repo(withKeys({ session: { mode: 'pair' } })), [], 'session: unknown key')
    expect(optIn(repo(withKeys({ mode: 'dark' })), ['check'])).toMatchObject({ status: 0, stderr: '' })
  })

  it('the header of opt-in.mjs names the key of kit 1.8.3', () => {
    const header = readFileSync(SCRIPT, 'utf8').split('\nimport ')[0]
    for (const text of ['The key of kit 1.8.3', 'sessions.mode', 'sessions: { mode }']) expect(header, text).toContain(text)
  })
})

// ── story 110.13: broker.ports, the test ports of the broker (kit 1.8.4) ──────

describe('story 110.13, DW-3: broker.ports', () => {
  const ports = (value) => ({ broker: { ports: value } })
  const BROKER = join(KIT_SAEN, 'broker.mjs')

  it('a missing key is absent (the broker takes 20000-20999); good values and the edges are read back', () => {
    expect(api(repo(withKeys()), 'm.readWorkTreeSettings()').settings.broker.ports).toBeUndefined()
    for (const value of ['20000-20999', '1024-1024', '65535-65535', '1024-5119', '61440-65535', '30000-30009']) {
      const dir = repo(withKeys(ports(value)))
      expect(optIn(dir, ['check']), value).toMatchObject({ status: 0, stderr: '' })
      expect(api(dir, 'm.readWorkTreeSettings()'), value).toMatchObject({ ok: true, errors: [], settings: { broker: { ports: value } } })
    }
  })

  it.each([
    ['a number', 20000],
    ['null', null],
    ['a list', ['20000-20999']],
    ['an object', { from: 20000, to: 20999 }],
    ['one port with no dash', '20000'],
    ['spaces', '20000 - 20999'],
    ['a word', 'auto'],
    ['from over to', '20999-20000'],
    ['from under 1024', '1023-2000'],
    ['to over 65535', '65000-65536'],
    ['4097 ports', '20000-24096'],
    ['a sign', '+2000-3000'],
    ['a decimal', '20000.5-20999'],
    ['six digits', '020000-20999'],
  ])('%s is settings in error that names broker.ports (opt-in exits 1, broker.mjs run exits 3)', (_what, value) => {
    const dir = repo(withKeys(ports(value)))
    expectError(dir, [], 'broker.ports:')
    const reading = api(dir, 'm.readWorkTreeSettings()')
    expect(reading.ok).toBe(false)
    expect(reading.errors.join('\n')).toContain('broker.ports: must be "<from>-<to>"')
    commitAll(dir)
    const state = temp('kit-opt-in-state-')
    const run = runScript(BROKER, dir, ['run', '--ports', '1', '--', process.execPath, '-e', ''], { SAEN_STATE_DIR: state })
    expect(run.status, run.stderr).toBe(3)
    expect(run.stderr).toContain('the settings at HEAD are in error')
    expect(run.stderr).toContain('broker.ports:')
  })

  it('the header of opt-in.mjs names the key of kit 1.8.4', () => {
    const header = readFileSync(SCRIPT, 'utf8').split('\nimport ')[0]
    for (const text of ['The key of kit 1.8.4', 'broker.ports', '"20000-20999"', 'at most 4096 ports']) expect(header, text).toContain(text)
  })
})

// ── story 111.1: the settings of kit 1.8.5 ────────────────────────────────────

describe('story 111.1, DW-9: the keys of kit 1.8.5', () => {
  const reading = (keys) => api(repo(withKeys(keys)), 'm.readWorkTreeSettings()')
  const NEW = { commands: { unitAll: null, unitShared: null, keyChecks: null }, batchCheck: { targetMinutes: 10, mapMaxCommits: 60 },
    fullCheck: { minShards: 6, cpuPerShard: 2, only: [] }, broker: { stackHoldMinutes: 30 } }

  it('a missing key is its default', () => {
    expect(reading({})).toMatchObject({ ok: true, settings: NEW })
    expect(reading({}).settings.settingsSilenced).toEqual({})
  })

  it('good values are read at both ends of each range, and show prints those that are set', () => {
    const low = { commands: { unitAll: 'a', unitShared: 'b', keyChecks: 'c' }, batchCheck: { targetMinutes: 1, mapMaxCommits: 1 },
      fullCheck: { minShards: 1, cpuPerShard: 1, only: ['npx playwright test*'] }, broker: { stackHoldMinutes: 1 } }
    const high = { commands: { unitAll: 'x'.repeat(4000) }, batchCheck: { targetMinutes: 720, mapMaxCommits: 10000 },
      fullCheck: { minShards: 64, cpuPerShard: 64, only: Array.from({ length: 64 }, (_, i) => `run ${i}`) }, broker: { stackHoldMinutes: 1440 } }
    for (const keys of [low, high]) expect(reading(keys)).toMatchObject({ ok: true, errors: [], settings: keys })
    const shown = optIn(repo(withKeys(low)), ['show']).stdout.split('\n')
    const lines = ['commands.unitAll: a', 'commands.unitShared: b', 'commands.keyChecks: c', 'batchCheck.targetMinutes: 1',
      'batchCheck.mapMaxCommits: 1', 'fullCheck.minShards: 1', 'fullCheck.cpuPerShard: 1', 'fullCheck.only: ["npx playwright test*"]',
      'broker.stackHoldMinutes: 1']
    const at = shown.indexOf(lines[0])
    expect(shown.slice(at, at + lines.length)).toEqual(lines)
  })

  const WHOLE = [['batchCheck', 'targetMinutes', 720], ['batchCheck', 'mapMaxCommits', 10000], ['fullCheck', 'minShards', 64],
    ['fullCheck', 'cpuPerShard', 64], ['broker', 'stackHoldMinutes', 1440]]
  it.each([
    ...WHOLE.flatMap(([group, key, max]) => [0, max + 1, 1.5, '5', null].map((value) => [`${group}.${key}`, { [group]: { [key]: value } }])),
    ...['unitAll', 'unitShared', 'keyChecks'].flatMap((key) => [7, '', ' ', null, ['a'], 'a\nb', 'a {story}', 'a {port}', 'a {stack}', 'x'.repeat(4001)]
      .map((value) => [`commands.${key}`, { commands: { [key]: value } }])),
    ['fullCheck.only', { fullCheck: { only: 'npm test' } }],
    ['fullCheck.only', { fullCheck: { only: Array.from({ length: 65 }, () => 'a') } }],
    ['fullCheck.only[1]', { fullCheck: { only: ['a', 'b  c'] } }],
    ['fullCheck.only[0]', { fullCheck: { only: [7] } }],
    ['batchCheck.minutes', { batchCheck: { minutes: 5 } }],
    ['batchCheck', { batchCheck: 5 }],
    ...['a text', [], null].map((value) => ['settingsSilenced', { settingsSilenced: value }]),
    ...['failureList', 'commands.failurelist', 'commands', 'fullCheck', 'settingsSilenced', 'x.y', '']
      .map((name) => [`settingsSilenced.${name}`, { settingsSilenced: { [name]: 'a good long reason' } }]),
    ...['123456789', ' 12345678 ', 'x'.repeat(301), 'a reason\nof two lines', 12345678901, null]
      .map((reason) => ['settingsSilenced.commands.failureList', { settingsSilenced: { 'commands.failureList': reason } }]),
  ])('a wrong value is an error that names %s: %j', (name, keys) => {
    const { ok, errors, settings } = reading(keys)
    expect(ok).toBe(false)
    expect(errors).toHaveLength(1)
    expect(errors[0].startsWith(`${name}: `), errors[0]).toBe(true)
    expect(settings).toEqual(DEFAULTS)
  })

  it('settingsSilenced takes the full name of any setting with a reason of 10 to 300 characters, and show prints it', () => {
    const settingsSilenced = { 'commands.failureList': '1234567890', 'fullCheck.only': 'x'.repeat(300), 'commands.unitShared': 'no shared stack',
      judgeFiles: 'no judge files here' }
    const dir = repo(withKeys({ settingsSilenced }))
    expect(api(dir, 'm.readWorkTreeSettings()')).toMatchObject({ ok: true, errors: [], settings: { settingsSilenced } })
    expect(optIn(dir, ['show']).stdout).toContain('\nsettingsSilenced.commands.failureList: 1234567890\n')
    expectError(repo(withKeys({ 'settings-silenced': {} })), [], 'settings-silenced: unknown key')
  })

  it('a near miss of a name and a command given twice are errors; a top-level only is another script\'s', () => {
    expectError(repo(withKeys({ 'batch-check': {} })), [], 'batch-check: unknown key')
    expectError(repo('{ "commands": { "unitAll": "a", "unitAll": "b" } }'), [], 'commands.unitAll: the key is there twice')
    expect(optIn(repo(withKeys({ only: [] })), ['check'])).toMatchObject({ status: 0, stderr: '' })
  })

  it('the header of opt-in.mjs names each key of kit 1.8.5', () => {
    const header = readFileSync(SCRIPT, 'utf8').split('\nimport ')[0]
    for (const key of ['The keys of kit 1.8.5', 'commands.unitAll, commands.unitShared, commands.keyChecks', 'batchCheck.targetMinutes',
      'batchCheck.mapMaxCommits', 'fullCheck.minShards, fullCheck.cpuPerShard', 'fullCheck.only', 'broker.stackHoldMinutes', 'settingsSilenced']) {
      expect(header, key).toContain(key)
    }
  })
})
