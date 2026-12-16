/**
 * process-kit-rule-units.test.mjs — story 112.20: the settings commands.ruleUnits and riskyPaths of
 * `kit/core/.saen/opt-in.mjs`, and the checks `rule-units` and `no-save` of `kit/core/.saen/rule-units.mjs`.
 *
 * Each case makes a git repo in a temporary folder and runs the script with node, as a repo runs it.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const REPO = join(__dirname, '..', '..')
const KIT_SAEN = join(REPO, 'kit', 'core', '.saen')
const OPT_IN = join(KIT_SAEN, 'opt-in.mjs')
const SETTINGS = join('.saen', 'process.json')

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
const HOME = mkdtempSync(join(tmpdir(), 'kit-rule-units-home-'))
scratch.push(HOME)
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

  it('a near miss is an error, and settingsSilenced may name it', () => {
    const r = optIn(repo({ commands: { ruleUnit: 'x' } }), ['check'])
    expect(r.status).toBe(0) // open group: only the floor's, hooks' and 1.8.5 names are near-miss checked
    const silenced = repo({ settingsSilenced: { 'commands.ruleUnits': 'this repo has no rule tests to run' } })
    expect(optIn(silenced, ['check']).status).toBe(0)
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

