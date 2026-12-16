/**
 * process-kit-rule-units.test.mjs — story 112.20: the settings commands.ruleUnits and riskyPaths of
 * `kit/core/.saen/opt-in.mjs`, and the checks `rule-units` and `no-save` of `kit/core/.saen/rule-units.mjs`.
 *
 * Each case makes a git repo in a temporary folder and runs the script with node, as a repo runs it.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir, userInfo } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const KIT_SAEN = join(REPO, 'kit', 'core', '.saen')
const OPT_IN = join(KIT_SAEN, 'opt-in.mjs')
const RULE_UNITS = join(KIT_SAEN, 'rule-units.mjs')
const SETTINGS = join('.saen', 'process.json')

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
const HOME = mkdtempSync(join(tmpdir(), 'kit-rule-units-home-'))
scratch.push(HOME)
// the kit takes the home folder from the user record, not $HOME, so the state folder is moved by name
const STATE = join(HOME, 'state')
const ENV = { PATH: process.env.PATH ?? '', HOME, XDG_CONFIG_HOME: HOME, TMPDIR: tmpdir(), SAEN_STATE_DIR: STATE }

function git(dir, ...args) {
  const r = spawnSync(
    'git',
    ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: dir, encoding: 'utf8', env: { ...ENV, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } },
  )
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

function put(dir, path, content) {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), typeof content === 'string' ? content : JSON.stringify(content, null, 2))
}

/** A git repo whose settings file holds `settings`. */
function repo(settings) {
  const dir = mkdtempSync(join(tmpdir(), 'kit-rule-units-'))
  scratch.push(dir)
  git(dir, 'init', '-q', '-b', 'main')
  put(dir, SETTINGS, settings)
  return dir
}

function run(script, dir, args) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8', env: ENV, timeout: 20_000 })
  expect(r.error, 'the process ended on its own').toBeUndefined()
  expect(r.stderr, 'the script loads').not.toMatch(/Cannot find module|ERR_MODULE_NOT_FOUND|SyntaxError: /)
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}
const optIn = (dir, args) => run(OPT_IN, dir, args)
const shown = (dir) => optIn(dir, ['show'])
const api = (dir, expression) => {
  const code = `import * as m from ${JSON.stringify(`file://${OPT_IN}`)}\nconsole.log(JSON.stringify(${expression}))`
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: dir, encoding: 'utf8', env: ENV, timeout: 20_000 })
  expect(r.status, r.stderr).toBe(0)
  return JSON.parse(r.stdout)
}

describe('story 112.20 DW-1: commands.ruleUnits', () => {
  it('is null when not set, and not shown', () => {
    const dir = repo({})
    expect(api(dir, 'm.readWorkTreeSettings().settings.commands.ruleUnits')).toBeNull()
    expect(shown(dir).stdout).not.toContain('commands.ruleUnits')
  })

  it('is read as text, and shown', () => {
    const dir = repo({ commands: { ruleUnits: 'npm run test:rules' } })
    expect(optIn(dir, ['check']).status).toBe(0)
    expect(api(dir, 'm.readWorkTreeSettings().settings.commands.ruleUnits')).toBe('npm run test:rules')
    expect(shown(dir).stdout).toContain('commands.ruleUnits: npm run test:rules')
  })

  it.each([7, '', '  ', null, ['a'], 'a\nb', 'a {story}', 'a {port}', 'a {stack}', 'x'.repeat(4001)])(
    'the value %j is an error naming commands.ruleUnits',
    (value) => {
      const r = optIn(repo({ commands: { ruleUnits: value } }), ['check'])
      expect(r.status).toBe(1)
      expect(r.stderr).toContain('commands.ruleUnits: must be text of 1 to 4000 characters')
    },
  )

  it('given twice is an error', () => {
    const dir = repo('{"commands":{"ruleUnits":"a","ruleUnits":"b"}}')
    const r = optIn(dir, ['check'])
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('commands.ruleUnits: the key is there twice')
  })

  it('a near miss of the name is not an error: commands is an open group', () => {
    expect(optIn(repo({ commands: { ruleUnit: 'x' } }), ['check']).status).toBe(0)
  })

  it.each(['commands.ruleUnits', 'riskyPaths'])('settingsSilenced may not name %s: a 1.8.x reader would refuse it', (name) => {
    const r = optIn(repo({ settingsSilenced: { [name]: 'this repo has no use for it' } }), ['check'])
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(`settingsSilenced.${name}: no setting of the kit has this name`)
  })

  it('the 1.8.7 reader passes over a settings file holding the 1.9.0 settings', () => {
    const dir = repo({ commands: { ruleUnits: 'npm run test:rules' }, riskyPaths: { money: ['a/**'], 'user data': ['db/**'] } })
    const old = run(join(REPO, 'tests', 'fixtures', 'rule-units', 'opt-in-1.8.7.mjs'), dir, ['check'])
    expect(old.stderr).toBe('')
    expect(old.status).toBe(0)
  })
})

describe('story 112.20 DW-8: riskyPaths', () => {
  const GOOD = { money: ['src/billing/**'], permissions: ['src/rls/*.sql'], auth: ['src/auth/**', 'src/session.ts'], 'user data': ['db/**'],
    'untrusted input': ['src/upload/**'], migration: ['migrations/**'] }

  it('is {} when not set, and not shown', () => {
    const dir = repo({})
    expect(api(dir, 'm.readWorkTreeSettings().settings.riskyPaths')).toEqual({})
    expect(shown(dir).stdout).not.toContain('riskyPaths')
  })

  it('reads the six keys, and shows them', () => {
    const dir = repo({ riskyPaths: GOOD })
    expect(optIn(dir, ['check']).status).toBe(0)
    expect(api(dir, 'm.readWorkTreeSettings().settings.riskyPaths')).toEqual(GOOD)
    expect(shown(dir).stdout).toContain('riskyPaths: {"money":["src/billing/**"]')
  })

  it.each([
    ['another key', { payments: ['a/**'] }, 'riskyPaths.payments: unknown key'],
    ['not an object', ['a'], 'riskyPaths: must be an object'],
    ['an empty list', { money: [] }, 'riskyPaths.money: must be a list of 1 to 50'],
    ['51 globs', { money: Array.from({ length: 51 }, (_, i) => `a${i}/**`) }, 'riskyPaths.money: must be a list of 1 to 50'],
    ['a .. part', { auth: ['../x'] }, 'riskyPaths.auth[0]'],
    ['an absolute path', { auth: ['/etc/x'] }, 'riskyPaths.auth[0]'],
    ['a value that is not text', { migration: [7] }, 'riskyPaths.migration[0]'],
    ['a value that is not a list', { migration: 'db/**' }, 'riskyPaths.migration: must be a list'],
  ])('%s is an error', (_name, value, needle) => {
    const r = optIn(repo({ riskyPaths: value }), ['check'])
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(needle)
  })

  it('is read from the default ref, not from the work tree', () => {
    const dir = repo({ riskyPaths: { money: ['a/**'] } })
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'one')
    put(dir, SETTINGS, { riskyPaths: { money: ['b/**'], auth: ['c/**'] } })
    expect(api(dir, `m.readDefaultRiskyPaths(${JSON.stringify(dir)})`)).toEqual({ riskyPaths: { money: ['a/**'] } })
  })

  it('a bad committed copy on the default ref is an error, never {}', () => {
    const dir = repo({ riskyPaths: { cash: ['a/**'] } })
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'one')
    expect(api(dir, `m.readDefaultRiskyPaths(${JSON.stringify(dir)})`).error).toContain('riskyPaths.cash')
  })
})


// ── the checks (T2: units; T3: no-save) ─────────────────────────────────────────

const mod = await import(pathToFileURL(RULE_UNITS).href)

/** A repo on main with `base` files and the settings, and the branch story/1.1-x with `change` files on top. */
function storyRepo({ settings = {}, base = { 'README.md': 'x\n' }, change = { 'note.txt': 'x\n' }, branch = 'story/1.1-x' } = {}) {
  const dir = repo(settings)
  for (const [path, text] of Object.entries(base)) put(dir, path, text)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'base')
  if (branch !== null) {
    git(dir, 'checkout', '-q', '-b', branch)
    for (const [path, text] of Object.entries(change)) put(dir, path, text)
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'story')
  }
  return dir
}

/** Runs main() in `dir` with a fake broker run; returns { code, out, err, ran }. */
function check(dir, name, extra = {}) {
  const out = []
  const err = []
  const ran = []
  const system = {
    ...mod.SYSTEM,
    cwd: () => dir,
    broker: '/kit/broker.mjs',
    run: (args, cwd) => (ran.push({ args, cwd }), extra.exit ?? 0),
    out: (t) => out.push(t),
    err: (t) => err.push(t),
  }
  const code = mod.main([name, '--epic', 'e-1', '--story', extra.story ?? '1.1'], system)
  return { code, out: out.join(''), err: err.join(''), ran }
}

describe('story 112.20 DW-2: rule-units finds what a story adds', () => {
  const RULES = { commands: { ruleUnits: 'npm run test:rules' } }
  const found = (change, settings = RULES, base) => {
    const r = check(storyRepo({ settings, change, base }), 'units')
    return r.ran.length > 0 || /set commands\.ruleUnits/.test(r.out)
  }

  it('a new check file under e2e, checks or tests', () => {
    for (const path of ['e2e/a.spec.ts', 'src/checks/b.mjs', 'pkg/tests/c.test.js']) expect(found({ [path]: 'x\n' }), path).toBe(true)
  })
  it('a new file under test or __tests__, or named *.test.* or *.spec.*', () => {
    for (const path of ['test/a.ts', 'src/__tests__/b.ts', 'src/a.test.ts', 'src/a.spec.mjs']) expect(found({ [path]: 'x\n' }), path).toBe(true)
  })
  it('a compose ports entry', () => {
    for (const text of ['    - "5433:5432"\n', '  - 127.0.0.1:8080:80\n', '    ports: ["3000:3000"]\n', '      published: 8080\n']) {
      expect(found({ 'docker-compose.yml': text }), text).toBe(true)
    }
    expect(found({ 'compose.yml': '    - 192.0.2.10\n    - ./a:/b\n' })).toBe(false)
  })
  it('reads a path with non-ASCII characters and spaces, and a line that starts with ++', () => {
    expect(found({ 'src/é b.js': 'const a = process.env.API_URL\n' })).toBe(true)
    expect(found({ 'src/a.js': '++ x\nconst a = process.env.API_URL\n' })).toBe(true)
  })
  it('a new file that commands.checksForChange names', () => {
    const settings = { commands: { ruleUnits: 'x', checksForChange: 'node scripts/changed.mjs lib/gate.mjs' } }
    expect(found({ 'lib/gate.mjs': 'x\n' }, settings)).toBe(true)
    expect(found({ 'lib/other.mjs': 'x\n' }, settings)).toBe(false)
  })
  it('a changed (not new) check file is not an added one', () => {
    expect(found({ 'tests/a.js': 'two\n' }, RULES, { 'README.md': 'x\n', 'tests/a.js': 'one\n' })).toBe(false)
  })
  it('a new env name: process.env.X, import.meta.env.X, a key in .env.example', () => {
    expect(found({ 'src/a.js': 'const a = process.env.API_URL\n' })).toBe(true)
    expect(found({ 'src/b.js': 'const a = import.meta.env.VITE_X\n' })).toBe(true)
    expect(found({ '.env.example': 'DB_URL=x\n' })).toBe(true)
    expect(found({ 'src/c.js': 'const a = env.API_URL\n' })).toBe(false)
  })
  it('a new port in a config file, not in code', () => {
    expect(found({ 'app.config.js': 'export default { port: 4100 }\n' })).toBe(true)
    expect(found({ 'compose.yml': 'ports:\n  port: 5433\n' })).toBe(true)
    expect(found({ 'src/a.js': 'const port = 4100\n' })).toBe(false)
  })
  it('an import into scripts/', () => {
    expect(found({ 'scripts/a.mjs': "import { x } from './b.mjs'\n" })).toBe(true)
    expect(found({ 'scripts/c.cjs': "const x = require('node:fs')\n" })).toBe(true)
    expect(found({ 'src/d.js': "import run from '../scripts/run.mjs'\n" })).toBe(true)
    expect(found({ 'src/e.js': "import run from './run.mjs'\n" })).toBe(false)
  })
})

describe('story 112.20 DW-3 and DW-4: the run, and the repo that has not set it', () => {
  const change = { 'e2e/a.spec.ts': 'x\n' }

  it('runs commands.ruleUnits through the broker as --record rule-units --story and exits with its code', () => {
    const dir = storyRepo({ settings: { commands: { ruleUnits: 'npm run test:rules' } }, change })
    for (const exit of [0, 3]) {
      const r = check(dir, 'units', { exit })
      expect(r.code).toBe(exit)
      expect(r.ran).toHaveLength(1)
      expect(r.ran[0].args).toEqual(['/kit/broker.mjs', 'run', '--record', 'rule-units', '--story', '1.1', '--epic', 'e-1', '--', '/bin/bash', '-c', 'npm run test:rules'])
    }
  })

  it('the real broker takes the arguments and returns the command exit code', () => {
    const dir = storyRepo({
      settings: { commands: { ruleUnits: 'exit 3' } },
      base: { 'docs/epics/e-1/stories/STORY-1.1-x.md': '# Story 1.1\n' },
      change,
    })
    const r = spawnSync(process.execPath, [RULE_UNITS, 'units', '--epic', 'e-1', '--story', '1.1'],
      { cwd: dir, encoding: 'utf8', env: { ...ENV, SAEN_BROKER: 'off' }, timeout: 20_000 })
    expect(r.status, r.stderr).toBe(3)
  })

  it('prints that nothing was added and exits 0, running nothing', () => {
    const r = check(storyRepo({ settings: { commands: { ruleUnits: 'x' } }, change: { 'src/a.js': 'let a\n' } }), 'units')
    expect(r).toMatchObject({ code: 0, out: 'rule-units: nothing added that the rule tests read\n', ran: [] })
  })

  it('names what was added and asks for commands.ruleUnits when it is not set, exit 0', () => {
    const r = check(storyRepo({ change }), 'units')
    expect(r.code).toBe(0)
    expect(r.ran).toEqual([])
    expect(r.out).toBe("rule-units: a check file e2e/a.spec.ts; set commands.ruleUnits to run the repo's rule tests\n")
  })
})

describe('story 112.20 DW-6: the diff is read from git, and a missing branch is exit 1', () => {
  it('reads the commands from the integration commit, not from the story or the work tree', () => {
    const dir = storyRepo({ settings: { commands: { ruleUnits: 'npm run test:rules' } }, change: { 'e2e/a.js': 'x\n', [SETTINGS]: '{}' } })
    put(dir, SETTINGS, { commands: { ruleUnits: 'true' } })
    const r = check(dir, 'units')
    expect(r.ran).toHaveLength(1)
    expect(r.ran[0].args.at(-1)).toBe('npm run test:rules')
  })
  it.each(['units', 'no-save'])('%s: a branch that adds nothing over its merge base exits 1', (name) => {
    const r = check(storyRepo({ change: {} }), name)
    expect(r.code).toBe(1)
    expect(r.err).toContain('adds nothing over its merge base: not checked')
  })
  it('git failing while the diff is read exits 1', () => {
    const dir = storyRepo({ change: { 'e2e/a.js': 'x\n' } })
    const err = []
    const git = (top, args) => (args.includes('diff') ? { status: null, stdout: '', stderr: '' } : mod.SYSTEM.git(top, args))
    const code = mod.main(['units', '--epic', 'e-1', '--story', '1.1'], { ...mod.SYSTEM, cwd: () => dir, git, err: (t) => err.push(t) })
    expect(code).toBe(1)
    expect(err.join('')).toContain('git could not answer')
  })
  it('a story branch that cannot be found exits 1 with the reason', () => {
    const r = check(storyRepo({ branch: null, settings: { commands: { ruleUnits: 'x' } } }), 'units')
    expect(r.code).toBe(1)
    expect(r.err).toContain('no local branch fits story/1.1-*')
    expect(r.ran).toEqual([])
  })
  it('two branches that fit exit 1', () => {
    const dir = storyRepo({ change: { 'e2e/a.js': 'x\n' } })
    git(dir, 'branch', 'story/1.1-y')
    const r = check(dir, 'units')
    expect(r.code).toBe(1)
    expect(r.err).toContain('more than one local branch')
  })
  it('settings in error exit 1', () => {
    const r = check(storyRepo({ settings: { commands: { ruleUnits: 7 } }, change: {} }), 'units')
    expect(r.code).toBe(1)
    expect(r.err).toContain('commands.ruleUnits')
  })
  it('a diff of more than 2000 paths exits 1 naming the rest as not read', () => {
    const change = Object.fromEntries(Array.from({ length: 2001 }, (_, i) => [`f/${i}.txt`, 'x\n']))
    const r = check(storyRepo({ change }), 'units')
    expect(r.code).toBe(1)
    expect(r.err).toContain('1 were not read')
  })
  it('the command line: a bad one exits 2, and the real script runs as a file', () => {
    expect(check(storyRepo({ change: {} }), 'bogus').code).toBe(2)
    const dir = storyRepo({ branch: null })
    const r = spawnSync(process.execPath, [RULE_UNITS, 'units', '--epic', 'e-1', '--story', '1.1'], { cwd: dir, encoding: 'utf8', env: ENV })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('no local branch fits')
  })
  it('it starts git without a shell (the script never imports a shell runner)', () => {
    const text = readFileSync(RULE_UNITS, 'utf8')
    expect(text).not.toMatch(/(?<![.\w])exec(?:Sync)?\(|shell:\s*true/)
  })
})

describe('review fixes: M4 the story tree, M15 integrationBranch', () => {
  it("M4: the rule tests run on the story's tree, also when the caller's HEAD is elsewhere", () => {
    const dir = storyRepo({
      settings: { commands: { ruleUnits: 'test -f e2e/a.spec.ts && test "$(git rev-parse --abbrev-ref HEAD)" = HEAD' } },
      base: { 'docs/epics/e-1/stories/STORY-1.1-x.md': '# Story 1.1\n' },
      change: { 'e2e/a.spec.ts': 'x\n' },
    })
    git(dir, 'checkout', '-q', 'main')
    const r = spawnSync(process.execPath, [RULE_UNITS, 'units', '--epic', 'e-1', '--story', '1.1'],
      { cwd: dir, encoding: 'utf8', env: { ...ENV, SAEN_BROKER: 'off' }, timeout: 20_000 })
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(git(dir, 'worktree', 'list').split('\n')).toHaveLength(1)
  })

  it('M15: the diff starts at the integration branch the integrationBranch setting names', () => {
    const dir = storyRepo({ settings: { integrationBranch: 'int/{NN}-{slug}', commands: { ruleUnits: 'x' } }, branch: null })
    git(dir, 'checkout', '-q', '-b', 'int/7-demo')
    put(dir, 'e2e/int.spec.ts', 'x\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'on the integration branch')
    git(dir, 'checkout', '-q', '-b', 'story/1.1-x')
    put(dir, 'note.txt', 'x\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'story')
    const out = []
    const code = mod.main(['units', '--epic', '7-demo', '--story', '1.1'],
      { ...mod.SYSTEM, cwd: () => dir, run: () => 9, out: (t) => out.push(t), err: (t) => out.push(t) })
    expect(out.join('')).toBe('rule-units: nothing added that the rule tests read\n')
    expect(code).toBe(0)
  })
})

describe('story 112.39 DW-5: the check record stays in the scratch state folder', () => {
  const records = (folder) => (existsSync(folder) ? readdirSync(folder) : [])

  it('writes the rule-units record there and no file in the real ~/.saen-kit', () => {
    const dir = storyRepo({
      settings: { commands: { ruleUnits: 'true' } },
      base: { 'docs/epics/e-1/stories/STORY-1.1-x.md': '# Story 1.1\n' },
      change: { 'e2e/a.spec.ts': 'x\n' },
    })
    const r = spawnSync(process.execPath, [RULE_UNITS, 'units', '--epic', 'e-1', '--story', '1.1'],
      { cwd: dir, encoding: 'utf8', env: { ...ENV, SAEN_BROKER: 'off' }, timeout: 20_000 })
    expect(r.status, r.stdout + r.stderr).toBe(0)
    const own = (name) => name.startsWith(`${basename(dir)}-`)
    expect(records(join(STATE, 'check-records')).filter(own)).not.toEqual([])
    expect(records(join(userInfo().homedir, '.saen-kit', 'check-records')).filter(own)).toEqual([])
  })
})

describe('story 112.20 DW-5: no-save', () => {
  const PKG = { name: 'root', dependencies: { left: '1' }, devDependencies: { vitest: '1' }, peerDependencies: { peer: '1' } }
  const noSave = (change, base = {}, settings = {}) =>
    check(storyRepo({ settings, base: { 'package.json': JSON.stringify(PKG), ...base }, change }), 'no-save')
  const passes = (change, base) => {
    const r = noSave(change, base)
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
  }

  it('refuses a package that is in no package.json, naming the file and line, in every import form', () => {
    const text = [
      "import a from 'ghost'", 'import {', '  b,', "} from '@scope/ghost2/sub'", "const c = require('ghost3')",
      "const d = await import('ghost4')", "import 'ghost5'", "export { e } from 'ghost6'",
    ].join('\n')
    const r = noSave({ 'tests/a.test.ts': `${text}\n` })
    expect(r.code).toBe(1)
    for (const [line, name] of [[1, 'ghost'], [4, '@scope/ghost2'], [5, 'ghost3'], [6, 'ghost4'], [7, 'ghost5'], [8, 'ghost6']]) {
      expect(r.err).toContain(`tests/a.test.ts:${line}: the package ${name} is not`)
    }
  })

  it('a peer dependency only is refused', () => {
    expect(noSave({ 'e2e/a.js': "import 'peer'\n" }).code).toBe(1)
  })

  it('passes optionalDependencies and the aliases of an extended tsconfig', () => {
    passes({ 'tests/a.ts': "import 'opt'\nimport '$b/x'\n" }, {
      'package.json': JSON.stringify({ optionalDependencies: { opt: '1' } }),
      'tsconfig.json': '{ "extends": "./tsconfig.base" }',
      'tsconfig.base.json': '{ "compilerOptions": { "paths": { "$b/*": ["src/*"] } } }',
    })
  })

  it('passes dependencies, devDependencies, sub paths and the nearest package.json', () => {
    passes({ 'pkg/tests/a.js': "import 'left/x'\nimport 'vitest'\nimport 'own'\n" },
      { 'pkg/package.json': JSON.stringify({ dependencies: { own: '1' } }) })
  })

  it('passes Node built-ins', () => passes({ 'tests/a.js': "import 'node:fs'\nimport 'path'\nimport 'fs/promises'\n" }))
  it('passes relative paths', () => passes({ 'tests/a.js': "import './b.js'\nimport '../c.js'\n" }))
  it('passes workspace packages of package.json workspaces', () => {
    passes({ 'tests/a.js': "import '@w/one'\n" }, {
      'package.json': JSON.stringify({ workspaces: ['packages/*'] }),
      'packages/one/package.json': JSON.stringify({ name: '@w/one' }),
    })
  })
  it('passes workspace packages of pnpm-workspace.yaml', () => {
    passes({ 'tests/a.js': "import '@w/two'\n" }, {
      'pnpm-workspace.yaml': "packages:\n  - 'libs/*' # the libraries\n",
      'libs/two/package.json': JSON.stringify({ name: '@w/two' }),
    })
  })
  it('passes aliases of tsconfig.json paths (comments allowed)', () => {
    passes({ 'tests/a.ts': "import '@/x'\nimport 'exact'\n" },
      { 'tsconfig.json': '{\n  // c\n  "compilerOptions": { "paths": { "@/*": ["src/*"], "exact": ["src/e"], }, },\n}\n' })
  })
  it('passes aliases of jsconfig.json paths', () => {
    passes({ 'tests/a.js': "import '~/x'\n" }, { 'jsconfig.json': '{ "compilerOptions": { "paths": { "~/*": ["src/*"] } } }' })
  })
  it('passes the imports of the nearest package.json', () => {
    passes({ 'tests/a.js': "import '#x'\n" }, { 'package.json': JSON.stringify({ imports: { '#x': './x.js' } }) })
  })

  it('an import in a comment or a string is not one, nor import(name)', () => {
    passes({ 'tests/a.js': "// import 'ghost'\nconst s = \"require('ghost')\"\nconst t = `\nimport x from 'ghost'\n`\nawait import(name)\n" })
  })

  it('reads only check files the story adds or changes', () => {
    passes({ 'src/a.js': "import 'ghost'\n" }, { 'tests/old.js': "import 'ghost'\n" })
    expect(noSave({ 'tests/old.js': "import 'ghost' // changed\n" }, { 'tests/old.js': "import 'ghost'\n" }).code).toBe(1)
    expect(noSave({ 'lib/gate.mjs': "import 'ghost'\n" }, {}, { commands: { checksForChange: 'node lib/gate.mjs' } }).code).toBe(1)
  })

  it('refuses a script the story adds that installs with --no-save, naming the line', () => {
    const r = noSave({
      'scripts/a.sh': 'set -e\nnpm install --no-save ghost\n',
      'scripts/b.sh': 'npm i \\\n  ghost --no-save\n',
      'scripts/c.mjs': "spawnSync('pnpm', ['add', '--no-save', 'ghost'])\n",
    })
    expect(r.code).toBe(1)
    for (const at of ['scripts/a.sh:2', 'scripts/b.sh:1', 'scripts/c.mjs:1']) expect(r.err).toContain(`${at}: installs a package with --no-save`)
  })

  it('passes a script that saves, or only says so in a comment', () => {
    passes({ 'scripts/a.sh': '# never npm install --no-save\nnpm install ghost\nnpm ci\n' })
  })
})
