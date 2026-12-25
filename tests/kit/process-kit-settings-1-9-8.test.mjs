/**
 * process-kit-settings-1-9-8.test.mjs — story 119.1: the keys of kit 1.9.8 in `kit/core/.saen/opt-in.mjs`
 * (releaseChecks.routeMap, releaseChecks.branch, mainRun, guard.editToolOnly, failBefore.fileMinutes) and
 * `readDefaultRelease` in `kit/core/.saen/rules-198.mjs`, which reads them from the default refs only.
 *
 * DW-1: each key is accepted and read; DW-2: each wrong value is settings in error naming the key (one case per key and
 * per wrong shape; `opt-in.mjs check` exits 1 and names it); DW-3: readDefaultRelease reads the default refs' committed
 * copies, never HEAD or the work tree, joins and lowers across refs, and gives { error } with no default ref. Break-it
 * B-1 to B-5. Each case makes a git repo in a temporary folder.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readWorkTreeSettings } from '../../kit/core/.saen/opt-in.mjs'
import { readDefaultRelease } from '../../kit/core/.saen/rules-198.mjs'
import { childEnv } from '../setup/no-real-home.mjs'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const OPT_IN = join(REPO, 'kit', 'core', '.saen', 'opt-in.mjs')
const SETTINGS = join('.saen', 'process.json')

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})

function git(dir, ...args) {
  const r = spawnSync(
    'git',
    ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: dir, encoding: 'utf8', env: childEnv({ GIT_CONFIG_NOSYSTEM: '1' }) },
  )
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

function put(dir, path, content) {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), typeof content === 'string' ? content : JSON.stringify(content, null, 2))
}

/** A git repo on main whose settings file holds `settings`, committed when `commit` is true. */
function repo(settings, commit = true) {
  const dir = mkdtempSync(join(tmpdir(), 'kit-settings-198-'))
  scratch.push(dir)
  git(dir, 'init', '-q', '-b', 'main')
  put(dir, SETTINGS, settings)
  if (commit) {
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'settings')
  }
  return dir
}

/** The settings of `file` as the work tree holds them: { ok, errors, settings }. */
const read = (file) => readWorkTreeSettings(repo(file, false))

/** The errors of `file`, which must be in error. */
function errorsOf(file) {
  const { ok, errors } = read(file)
  expect(ok, JSON.stringify(file)).toBe(false)
  return errors.join('\n')
}

const ROUTES = { 'app/pay/**': ['route:/pay', 'flow:checkout'], 'app/*.tsx': ['screen:home', 'device:iphone 13'] }

describe('DW-1: the five keys are accepted and read', () => {
  it('a good value of each key is read; missing keys are absent, so 1.9.7 settings read as before', () => {
    const file = {
      releaseChecks: { routeMap: ROUTES, branch: 'release/*' },
      mainRun: { window: '22:00-06:00', maxLoad: 2 },
      guard: { warnAt: 0.5, editToolOnly: ['kit/**'] },
      failBefore: { fileMinutes: 30 },
    }
    const { ok, errors, settings } = read(file)
    expect(errors).toEqual([])
    expect(ok).toBe(true)
    expect(settings.releaseChecks).toEqual({ routeMap: ROUTES, branch: 'release/*' })
    expect(settings.mainRun).toEqual({ window: '22:00-06:00', maxLoad: 2 })
    expect(settings.guard).toEqual({ warnAt: 0.5, editToolOnly: ['kit/**'] })
    expect(settings.failBefore).toEqual({ fileMinutes: 30 })
    const none = read({}).settings
    expect([none.releaseChecks, none.mainRun, none.guard.editToolOnly, none.failBefore]).toEqual([undefined, undefined, undefined, undefined])
  })

  it('mainRun takes "off", a window without maxLoad (0.5), and the idle form', () => {
    expect(read({ mainRun: 'off' }).settings.mainRun).toBe('off')
    expect(read({ mainRun: { window: '09:30-17:00' } }).settings.mainRun).toEqual({ window: '09:30-17:00', maxLoad: 0.5 })
    expect(read({ mainRun: { idle: { minutes: 5, maxLoadShare: 1 } } }).settings.mainRun).toEqual({ idle: { minutes: 5, maxLoadShare: 1 } })
    expect(read({ mainRun: { idle: { minutes: 720, maxLoadShare: 0.25 } } }).ok).toBe(true)
    expect(read({ mainRun: { window: '23:00-01:00', maxLoad: 1024 } }).ok).toBe(true)
  })

  it('the ends of each range are accepted: 1 and 200 patterns, 1 and 50 names, 120 characters, 0 and 100 edit patterns, 1 and 120 minutes', () => {
    const many = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`a/${i}/**`, ['route:x']]))
    expect(read({ releaseChecks: { routeMap: many } }).ok).toBe(true)
    expect(read({ releaseChecks: { routeMap: { a: Array.from({ length: 50 }, (_, i) => `flow:${i}`) } } }).ok).toBe(true)
    expect(read({ releaseChecks: { routeMap: { a: [`route:${'~'.repeat(120)}`] } } }).ok).toBe(true)
    expect(read({ guard: { editToolOnly: [] } }).settings.guard.editToolOnly).toEqual([])
    expect(read({ guard: { editToolOnly: Array.from({ length: 100 }, (_, i) => `d${i}/**`) } }).ok).toBe(true)
    expect(read({ failBefore: { fileMinutes: 1 } }).ok).toBe(true)
    expect(read({ failBefore: { fileMinutes: 120 } }).ok).toBe(true)
    expect(read({ releaseChecks: { branch: 'main' } }).ok).toBe(true)
  })

  it('B-3: guard.editToolOnly ["**"] is accepted', () => {
    expect(read({ guard: { editToolOnly: ['**'] } }).settings.guard.editToolOnly).toEqual(['**'])
  })

  it('settingsSilenced may not name a 1.9.8 key (an older reader calls such a name an error)', () => {
    for (const name of ['releaseChecks.routeMap', 'releaseChecks.branch', 'guard.editToolOnly', 'failBefore.fileMinutes', 'mainRun']) {
      expect(errorsOf({ settingsSilenced: { [name]: 'not needed in this repo' } })).toContain(`settingsSilenced.${name}`)
    }
  })
})

describe('DW-2: a wrong value of each key is settings in error naming the key', () => {
  const cases = [
    ['releaseChecks.routeMap', { releaseChecks: { routeMap: [] } }],
    ['releaseChecks.routeMap', { releaseChecks: { routeMap: {} } }],
    ['releaseChecks.routeMap', { releaseChecks: { routeMap: 'app/**' } }],
    ['releaseChecks.routeMap', { releaseChecks: { routeMap: Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`a${i}`, ['route:x']])) } }],
    ['releaseChecks.routeMap.../x', { releaseChecks: { routeMap: { '../x': ['route:x'] } } }],
    ['releaseChecks.routeMap./abs', { releaseChecks: { routeMap: { '/abs': ['route:x'] } } }],
    ['releaseChecks.routeMap.app', { releaseChecks: { routeMap: { app: [] } } }],
    ['releaseChecks.routeMap.app', { releaseChecks: { routeMap: { app: 'route:x' } } }],
    ['releaseChecks.routeMap.app', { releaseChecks: { routeMap: { app: ['page:x'] } } }],
    ['releaseChecks.routeMap.app', { releaseChecks: { routeMap: { app: ['route:'] } } }],
    ['releaseChecks.routeMap.app', { releaseChecks: { routeMap: { app: [`route:${'a'.repeat(121)}`] } } }],
    ['releaseChecks.routeMap.app', { releaseChecks: { routeMap: { app: [['route:x']] } } }],
    ['releaseChecks.routeMap.app', { releaseChecks: { routeMap: { app: Array.from({ length: 51 }, (_, i) => `route:${i}`) } } }],
    ['releaseChecks.routeMap.app', { releaseChecks: { routeMap: { app: ['route:caf\u00e9'] } } }],
    ['releaseChecks.branch', { releaseChecks: { branch: 'release/*/*' } }],
    ['releaseChecks.branch', { releaseChecks: { branch: 'a b' } }],
    ['releaseChecks.branch', { releaseChecks: { branch: '' } }],
    ['releaseChecks.branch', { releaseChecks: { branch: 7 } }],
    ['releaseChecks.branch', { releaseChecks: { branch: 'rel/**' } }],
    ['releaseChecks.other', { releaseChecks: { other: 1 } }],
    ['releaseChecks', { releaseChecks: [] }],
    ['mainRun', { mainRun: 'on' }],
    ['mainRun', { mainRun: null }],
    ['mainRun', { mainRun: [] }],
    ['mainRun', { mainRun: {} }],
    ['mainRun', { mainRun: { maxLoad: 1 } }],
    ['mainRun', { mainRun: { window: '22:00' } }],
    ['mainRun', { mainRun: { window: '22:00-06:00', maxLoad: 0 } }],
    ['mainRun', { mainRun: { window: '22:00-06:00', maxLoad: 1025 } }],
    ['mainRun', { mainRun: { window: '22:00-06:00', other: 1 } }],
    ['mainRun', { mainRun: { idle: { minutes: 4, maxLoadShare: 0.5 } } }],
    ['mainRun', { mainRun: { idle: { minutes: 721, maxLoadShare: 0.5 } } }],
    ['mainRun', { mainRun: { idle: { minutes: 30.5, maxLoadShare: 0.5 } } }],
    ['mainRun', { mainRun: { idle: { minutes: 30, maxLoadShare: 0 } } }],
    ['mainRun', { mainRun: { idle: { minutes: 30, maxLoadShare: 1.5 } } }],
    ['mainRun', { mainRun: { idle: { minutes: 30 } } }],
    ['mainRun', { mainRun: { idle: { minutes: 30, maxLoadShare: 0.5, extra: 1 } } }],
    ['mainRun', { mainRun: { idle: 'yes' } }],
    ['guard.editToolOnly', { guard: { editToolOnly: 'kit/**' } }],
    ['guard.editToolOnly', { guard: { editToolOnly: Array.from({ length: 101 }, (_, i) => `d${i}`) } }],
    ['guard.editToolOnly[0]', { guard: { editToolOnly: [''] } }],
    ['guard.editToolOnly[0]', { guard: { editToolOnly: [3] } }],
    ['failBefore.fileMinutes', { failBefore: { fileMinutes: 0 } }],
    ['failBefore.fileMinutes', { failBefore: { fileMinutes: 121 } }],
    ['failBefore.fileMinutes', { failBefore: { fileMinutes: 2.5 } }],
    ['failBefore.fileMinutes', { failBefore: { fileMinutes: '10' } }],
    ['failBefore.other', { failBefore: { other: 1 } }],
    ['failBefore', { failBefore: 10 }],
  ]
  for (const [key, file] of cases) {
    it(`${key}: ${JSON.stringify(file).slice(0, 90)}`, () => {
      expect(errorsOf(file)).toContain(`${key}: `)
    })
  }

  it('in error, every 1.9.8 value is absent (the defaults), as for any other key', () => {
    const { settings } = read({ releaseChecks: { routeMap: ROUTES }, failBefore: { fileMinutes: 0 } })
    expect([settings.releaseChecks, settings.failBefore]).toEqual([undefined, undefined])
  })

  it('opt-in.mjs check exits 1 and names the key', () => {
    const dir = repo({ mainRun: { window: '25:00-01:00' } }, false)
    const r = spawnSync(process.execPath, [OPT_IN, 'check'], { cwd: dir, encoding: 'utf8', env: childEnv(), timeout: 20_000 })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('opt-in: mainRun: ')
  })
})

describe('the break-it cases', () => {
  it('B-2: idle minutes 0, an hour of 25, the same start and end, and both window and idle are settings in error', () => {
    expect(errorsOf({ mainRun: { idle: { minutes: 0 } } })).toContain('mainRun: ')
    expect(errorsOf({ mainRun: { window: '25:00-01:00' } })).toContain('mainRun: ')
    expect(errorsOf({ mainRun: { window: '09:00-09:00' } })).toContain('mainRun: ')
    expect(errorsOf({ mainRun: { window: '22:00-06:00', idle: { minutes: 30, maxLoadShare: 0.5 } } })).toContain('mainRun: ')
  })

  it('B-3: guard.editToolOnly ["../x"] or an absolute path is settings in error', () => {
    expect(errorsOf({ guard: { editToolOnly: ['../x'] } })).toContain('guard.editToolOnly[0]: ')
    expect(errorsOf({ guard: { editToolOnly: ['/etc/x'] } })).toContain('guard.editToolOnly[0]: ')
    expect(errorsOf({ guard: { editToolOnly: ['a/../b'] } })).toContain('guard.editToolOnly[0]: ')
  })

  it('B-5: a route name with | or a control character is settings in error', () => {
    expect(errorsOf({ releaseChecks: { routeMap: { app: ['route:a|b'] } } })).toContain('releaseChecks.routeMap.app: ')
    expect(errorsOf({ releaseChecks: { routeMap: { app: ['route:a\tb'] } } })).toContain('releaseChecks.routeMap.app: ')
    expect(errorsOf({ releaseChecks: { routeMap: { app: ['flow:a\u007fb'] } } })).toContain('releaseChecks.routeMap.app: ')
    expect(errorsOf({ releaseChecks: { routeMap: { app: ['screen:a\nb'] } } })).toContain('releaseChecks.routeMap.app: ')
  })
})

describe('DW-3: readDefaultRelease reads the default refs only', () => {
  it('a repo with no 1.9.8 keys gets every default; the branch is the default branch', () => {
    expect(readDefaultRelease(repo({}))).toEqual({ routeMap: {}, branch: 'main', mainRun: 'off', editToolOnly: ['.saen/**'], fileMinutes: 10 })
  })

  it('B-1: a branch whose work tree widens routeMap or turns mainRun off reads the default ref\'s values', () => {
    const dir = repo({ releaseChecks: { routeMap: { 'app/**': ['route:/'] } }, mainRun: { window: '22:00-06:00' }, failBefore: { fileMinutes: 5 } })
    git(dir, 'checkout', '-q', '-b', 'feature/epic-1-x')
    put(dir, SETTINGS, { releaseChecks: { routeMap: { 'app/**': ['route:/'], 'lib/**': ['flow:x'] } }, mainRun: 'off', failBefore: { fileMinutes: 120 }, guard: { editToolOnly: [] } })
    const want = { routeMap: { 'app/**': ['route:/'] }, branch: 'main', mainRun: { window: '22:00-06:00', maxLoad: 0.5 }, editToolOnly: ['.saen/**'], fileMinutes: 5 }
    expect(readDefaultRelease(dir)).toEqual(want)
    git(dir, 'commit', '-q', '-am', 'the branch loosens its own settings') // committed on the branch: HEAD is not read either
    expect(readDefaultRelease(dir)).toEqual(want)
  })

  it('B-4: two default refs, fileMinutes 5 and 60: 5; routeMap and editToolOnly are joined', () => {
    const dir = repo({ failBefore: { fileMinutes: 60 }, releaseChecks: { routeMap: { 'app/**': ['route:/'] } }, guard: { editToolOnly: ['kit/**'] } })
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    put(dir, SETTINGS, { failBefore: { fileMinutes: 5 }, releaseChecks: { routeMap: { 'app/**': ['flow:pay', 'route:/'], 'lib/**': ['screen:x'] } } })
    git(dir, 'commit', '-q', '-am', 'master')
    git(dir, 'update-ref', 'refs/remotes/origin/master', 'HEAD')
    expect(readDefaultRelease(dir)).toEqual({
      routeMap: { 'app/**': ['route:/', 'flow:pay'], 'lib/**': ['screen:x'] },
      branch: 'main',
      mainRun: 'off',
      editToolOnly: ['kit/**', '.saen/**'],
      fileMinutes: 5,
    })
  })

  it('refs that disagree on releaseChecks.branch or mainRun are settings in error', () => {
    const dir = repo({ releaseChecks: { branch: 'release/*' } })
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    put(dir, SETTINGS, {})
    git(dir, 'commit', '-q', '-am', 'no branch')
    git(dir, 'update-ref', 'refs/remotes/origin/master', 'HEAD')
    expect(readDefaultRelease(dir).error).toMatch(/^releaseChecks\.branch: the default refs disagree/)
    put(dir, SETTINGS, { releaseChecks: { branch: 'release/*' }, mainRun: 'off' })
    git(dir, 'commit', '-q', '-am', 'main run off')
    git(dir, 'update-ref', 'refs/remotes/origin/master', 'HEAD')
    put(dir, SETTINGS, { releaseChecks: { branch: 'release/*' }, mainRun: { idle: { minutes: 30, maxLoadShare: 0.5 } } })
    git(dir, 'commit', '-q', '-am', 'main run idle')
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    expect(readDefaultRelease(dir).error).toMatch(/^mainRun: the default refs disagree/)
  })

  it('mainRun: missing with optIn.nightly on reads as the nightly window; set, it wins over optIn.nightly', () => {
    const nightly = { optIn: { nightly: true }, nightly: { window: '01:00-05:00', maxLoad: 0.75 } }
    expect(readDefaultRelease(repo(nightly)).mainRun).toEqual({ window: '01:00-05:00', maxLoad: 0.75 })
    expect(readDefaultRelease(repo({ ...nightly, mainRun: 'off' })).mainRun).toBe('off')
    expect(readDefaultRelease(repo({ ...nightly, mainRun: { idle: { minutes: 20, maxLoadShare: 0.5 } } })).mainRun).toEqual({ idle: { minutes: 20, maxLoadShare: 0.5 } })
  })

  it('releaseChecks.branch set is read as set; the default branch name follows origin/HEAD', () => {
    expect(readDefaultRelease(repo({ releaseChecks: { branch: 'release/*' } })).branch).toBe('release/*')
    const dir = repo({})
    git(dir, 'branch', '-q', 'trunk')
    git(dir, 'update-ref', 'refs/remotes/origin/trunk', 'refs/heads/trunk')
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    git(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk')
    expect(readDefaultRelease(dir).branch).toBe('trunk')
  })

  it('a default ref whose settings are in error gives { error } naming the key, never the defaults', () => {
    const r = readDefaultRelease(repo({ failBefore: { fileMinutes: 0 } }))
    expect(Object.keys(r)).toEqual(['error'])
    expect(r.error).toContain('failBefore.fileMinutes')
  })

  it('no default ref gives { error }, whatever the work tree holds', () => {
    const dir = repo({ failBefore: { fileMinutes: 5 } }, false)
    expect(readDefaultRelease(dir)).toEqual({ error: 'no default branch to read the 1.9.8 settings from' })
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'one')
    git(dir, 'branch', '-q', '-m', 'work')
    expect(readDefaultRelease(dir)).toEqual({ error: 'no default branch to read the 1.9.8 settings from' })
  })

  it('a default ref with no settings file has every default', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kit-settings-198-'))
    scratch.push(dir)
    git(dir, 'init', '-q', '-b', 'main')
    put(dir, 'README.md', 'x\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'one')
    put(dir, SETTINGS, { failBefore: { fileMinutes: 5 } })
    expect(readDefaultRelease(dir)).toEqual({ routeMap: {}, branch: 'main', mainRun: 'off', editToolOnly: ['.saen/**'], fileMinutes: 10 })
  })
})
