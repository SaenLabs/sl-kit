/**
 * setup-no-real-home.test.mjs (story 119.10): a test run cannot change the owner's real ~/.saen-kit, ~/.claude or
 * ~/.config/saen-kit, in its own process or in a node child it starts (tests/setup/no-real-home.mjs), and on CI the
 * run fails when those folders change (tests/setup/real-home-watch.mjs).
 *
 * Safety: every path this file aims at a real folder sits under a folder that does not exist (a fresh unique name), so
 * a write the guard failed to stop would end with ENOENT, never with a file in the real home; the assertions want
 * EACCES. No recursive mkdir or cp is aimed at a real folder.
 */
import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { writeFile as namedWriteFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { homedir, tmpdir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SETUP_RAN = fs[Symbol.for('saen-kit.tests.no-real-home')] !== undefined
const setup = await import('./setup/no-real-home.mjs')
const watchModule = await import('./setup/real-home-watch.mjs')
const { childEnv, redirect, PROTECTED, REAL_HOME, isProtected } = setup

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..')
const SETUP_URL = pathToFileURL(join(HERE, 'setup', 'no-real-home.mjs')).href
const REAL = userInfo().homedir
const made = []
const temp = (prefix = 'kit-119-10-') => {
  const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), prefix)))
  made.push(dir)
  return dir
}
afterAll(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }) })
let n = 0
const unique = () => `kit-119-10-${process.pid}-${Date.now()}-${n++}`
// A path in a real folder under a folder that does not exist: an unguarded write ends with ENOENT.
const realPath = (folder = '.saen-kit') => join(REAL, folder, unique(), 'x')
const node = (code, env) => spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env, timeout: 30_000 })
const gitEnv = (extra = {}) => {
  const env = childEnv(extra)
  for (const name of Object.keys(env)) if (/^GIT_(AUTHOR|COMMITTER)_/.test(name)) delete env[name]
  return env
}

describe('DW-1: every test process has a fresh temp home', () => {
  it('the setup ran from vitest.config.mjs, which lists it and the CI watch', async () => {
    expect(SETUP_RAN).toBe(true)
    const config = (await import(pathToFileURL(join(REPO, 'vitest.config.mjs')).href)).default
    expect(config.test.setupFiles).toContain('tests/setup/no-real-home.mjs')
    expect(config.test.globalSetup).toContain('tests/setup/real-home-watch.mjs')
  })
  it('HOME and XDG_CONFIG_HOME point to a 0700 folder under the OS temp folder, not the real home', () => {
    const home = process.env.HOME
    expect(home.startsWith(fs.realpathSync(tmpdir()))).toBe(true)
    expect(home).not.toBe(REAL)
    expect(homedir()).toBe(home)
    expect(fs.statSync(home).mode & 0o777).toBe(0o700)
    expect(process.env.XDG_CONFIG_HOME).toBe(join(home, '.config'))
    expect(REAL_HOME).toBe(REAL)
  })
  it('lead ruling 2: SAEN_STATE_DIR is not set, so the state folder follows HOME; one in the real home is removed', () => {
    const state = process.env.SAEN_STATE_DIR
    expect(state === undefined || !state.startsWith(REAL + '/')).toBe(true)
    expect(redirect({}).SAEN_STATE_DIR).toBeUndefined()
    expect('SAEN_STATE_DIR' in redirect({ SAEN_STATE_DIR: join(REAL, '.saen-kit') })).toBe(false)
    const elsewhere = temp()
    expect(redirect({ SAEN_STATE_DIR: elsewhere }).SAEN_STATE_DIR).toBe(elsewhere)
  })
  it('GIT_CONFIG_GLOBAL is a fixture file there with a test user, and git commit works in a temp repo (M10)', () => {
    const file = process.env.GIT_CONFIG_GLOBAL
    expect(file).toBe(join(process.env.HOME, '.gitconfig'))
    expect(fs.readFileSync(file, 'utf8')).toMatch(/name = Kit Test[\s\S]*email = kit-test@example\.invalid/)
    const repo = temp()
    const env = gitEnv({ GIT_CONFIG_NOSYSTEM: '1' })
    const git = (...args) => spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', env })
    expect(git('init', '-q').status).toBe(0)
    const commit = git('commit', '-q', '--allow-empty', '-m', 'first')
    expect(commit.stderr).toBe('')
    expect(commit.status).toBe(0)
    expect(git('log', '-1', '--format=%an <%ae>').stdout.trim()).toBe('Kit Test <kit-test@example.invalid>')
  })
  it('redirect: an unset value or one in the real home is redirected; one a test chose elsewhere is kept', () => {
    const elsewhere = temp()
    expect(redirect({ HOME: elsewhere, XDG_CONFIG_HOME: join(elsewhere, 'c'), SAEN_STATE_DIR: join(elsewhere, 's') }))
      .toMatchObject({ HOME: elsewhere, XDG_CONFIG_HOME: join(elsewhere, 'c'), SAEN_STATE_DIR: join(elsewhere, 's') })
    const fromReal = redirect({ HOME: REAL, XDG_CONFIG_HOME: join(REAL, '.config'), GIT_CONFIG_GLOBAL: join(REAL, '.gitconfig') })
    expect(fromReal.HOME).toBe(process.env.HOME)
    expect(fromReal.XDG_CONFIG_HOME).toBe(join(process.env.HOME, '.config'))
    expect(fromReal.GIT_CONFIG_GLOBAL).toBe(join(process.env.HOME, '.gitconfig'))
    const unset = redirect({})
    expect(unset.HOME).toBe(process.env.HOME)
    // a HOME a test chose keeps its own ~/.gitconfig: GIT_CONFIG_GLOBAL is not set for it
    expect(redirect({ HOME: elsewhere }).GIT_CONFIG_GLOBAL).toBeUndefined()
  })
})

// Each write call with the arguments that aim it at `p` (a real path); `t` is a temp file, `m` a temp path that is
// not there. Only the second argument of copyFile, cp and symlink is the written path.
const CALLS = [
  ['writeFile', (p) => [p, 'x']],
  ['appendFile', (p) => [p, 'x']],
  ['open', (p) => [p, 'w']],
  ['open', (p) => [p, fs.constants.O_WRONLY | fs.constants.O_CREAT]],
  ['mkdir', (p) => [p]],
  ['mkdtemp', (p) => [`${p}-`]],
  ['truncate', (p) => [p]],
  ['chmod', (p) => [p, 0o600]],
  ['chown', (p) => [p, process.getuid?.() ?? 0, process.getgid?.() ?? 0]],
  ['lchown', (p) => [p, process.getuid?.() ?? 0, process.getgid?.() ?? 0]],
  ['utimes', (p) => [p, 1, 1]],
  ['lutimes', (p) => [p, 1, 1]],
  ['copyFile', (p, t, m) => [m, p]],
  ['cp', (p, t, m) => [m, p]],
  ['rename', (p, t, m) => [m, p]],
  ['rename', (p, t, m) => [p, m]],
  ['rm', (p) => [p]],
  ['rmdir', (p) => [p]],
  ['unlink', (p) => [p]],
  ['symlink', (p) => ['/nowhere', p]],
  ['link', (p, t) => [t, p]],
]
const eaccesNaming = (err, p) => {
  expect(err?.code).toBe('EACCES')
  expect(err.message).toContain(p)
}

describe('DW-2: writes into the real folders throw EACCES naming the path, in every form', () => {
  const lab = () => {
    const dir = temp()
    const t = join(dir, 'file')
    fs.writeFileSync(t, 'x')
    return { t, m: join(dir, 'missing') }
  }
  it('the three real folders are guarded, as written and with links resolved', () => {
    for (const name of ['.saen-kit', '.claude', join('.config', 'saen-kit')]) expect(PROTECTED).toContain(join(REAL, name))
    expect(isProtected(join(REAL, '.claude', 'a', 'b'))).toBe(true)
    expect(isProtected(join(REAL, '.claude-other'))).toBe(false)
    expect(isProtected(join(REAL, 'Documents'))).toBe(false)
  })
  for (const [name, argsOf] of CALLS) {
    it(`${name}: sync, callback and promise forms`, async () => {
      const { t, m } = lab()
      const p = realPath()
      const args = argsOf(p, t, m)
      let thrown
      try { fs[`${name}Sync`](...args) } catch (err) { thrown = err }
      eaccesNaming(thrown, p)
      eaccesNaming(await new Promise((done) => fs[name](...args, done)), p)
      eaccesNaming(await fs.promises[name](...args).then(() => null, (err) => err), p)
    })
  }
  it('each of the three real folders: a sync, a callback and a promise write', async () => {
    for (const folder of ['.saen-kit', '.claude', join('.config', 'saen-kit')]) {
      const p = realPath(folder)
      expect(() => fs.writeFileSync(p, 'x')).toThrow(expect.objectContaining({ code: 'EACCES' }))
      eaccesNaming(await new Promise((done) => fs.appendFile(p, 'x', done)), p)
      eaccesNaming(await fs.promises.mkdir(p).then(() => null, (err) => err), p)
    }
  })
  it('B-1: fs.promises.writeFile, the named node:fs/promises import and createWriteStream under ~/.saen-kit throw', async () => {
    const p = realPath('.saen-kit')
    eaccesNaming(await fs.promises.writeFile(p, 'x').then(() => null, (err) => err), p)
    eaccesNaming(await namedWriteFile(p, 'x').then(() => null, (err) => err), p)
    let thrown
    try { fs.createWriteStream(p) } catch (err) { thrown = err }
    eaccesNaming(thrown, p)
    try { fs.createWriteStream(p, { flags: 'a' }) } catch (err) { thrown = err }
    eaccesNaming(thrown, p)
  })
  it('B-2: a link in the temp folder pointing into the real ~/.claude, then a write through it, throws', () => {
    const dir = temp()
    fs.symlinkSync(join(REAL, '.claude'), join(dir, 'to-claude'))
    const through = join(dir, 'to-claude', unique(), 'x')
    expect(() => fs.writeFileSync(through, 'x')).toThrow(expect.objectContaining({ code: 'EACCES' }))
    fs.symlinkSync(REAL, join(dir, 'to-home'))
    expect(() => fs.writeFileSync(join(dir, 'to-home', '.claude', unique(), 'x'), 'x')).toThrow(expect.objectContaining({ code: 'EACCES' }))
    // a link to a path that is not there yet (its own folder missing too): resolved by reading the link
    fs.symlinkSync(join(REAL, '.claude', unique(), 'x'), join(dir, 'dangling'))
    expect(() => fs.writeFileSync(join(dir, 'dangling'), 'x')).toThrow(expect.objectContaining({ code: 'EACCES' }))
  })
  it('lead ruling 2: code that takes the state folder from the user record\'s home is refused too', () => {
    const state = join(userInfo().homedir, '.saen-kit', unique())
    expect(() => fs.mkdirSync(join(state, 'leases'))).toThrow(expect.objectContaining({ code: 'EACCES' }))
    expect(fs.existsSync(state)).toBe(false)
  })
  it('reads of the real folders, and writes anywhere else, go on as before', async () => {
    const dir = temp()
    expect(() => fs.openSync(realPath(), 'r')).toThrow(expect.objectContaining({ code: 'ENOENT' }))
    expect(() => fs.readFileSync(realPath())).toThrow(expect.objectContaining({ code: 'ENOENT' }))
    fs.writeFileSync(join(dir, 'a'), '1')
    await fs.promises.appendFile(join(dir, 'a'), '2')
    await new Promise((done) => fs.appendFile(join(dir, 'a'), '3', done))
    await namedWriteFile(join(dir, 'b'), 'b')
    fs.renameSync(join(dir, 'b'), join(dir, 'c'))
    fs.mkdirSync(join(dir, 'd', 'e'), { recursive: true })
    await new Promise((done, fail) => fs.createWriteStream(join(dir, 'f')).on('error', fail).end('f', done))
    fs.rmSync(join(dir, 'd'), { recursive: true })
    expect(fs.readFileSync(join(dir, 'a'), 'utf8')).toBe('123')
    expect(fs.readdirSync(dir).sort()).toEqual(['a', 'c', 'f'])
  })
})

describe('DW-3: node children load the setup too', () => {
  it('NODE_OPTIONS imports the setup file by its URL; childEnv has it, the redirect, and extra on top', () => {
    expect(process.env.NODE_OPTIONS).toContain(`--import=${SETUP_URL}`)
    const env = childEnv({ EXTRA: '1' })
    expect(env.NODE_OPTIONS).toContain(`--import=${SETUP_URL}`)
    expect(env.NODE_OPTIONS.split(SETUP_URL)).toHaveLength(2)
    expect(env).toMatchObject({ HOME: process.env.HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, EXTRA: '1', PATH: process.env.PATH })
    expect(childEnv({ HOME: '/elsewhere' }).HOME).toBe('/elsewhere')
  })
  it('a node child started with childEnv() or with process.env passed on has the temp home and cannot write a real folder', () => {
    const p = realPath('.saen-kit')
    const code = `import fs from 'node:fs'; import { homedir } from 'node:os'
      let code = 'none'; try { fs.writeFileSync(${JSON.stringify(p)}, 'x') } catch (e) { code = e.code }
      let promise = 'none'; await fs.promises.writeFile(${JSON.stringify(p)}, 'x').catch((e) => { promise = e.code })
      console.log(JSON.stringify({ home: homedir(), code, promise }))`
    for (const env of [childEnv(), { ...process.env }]) {
      const r = node(code, env)
      expect(r.stderr).toBe('')
      const seen = JSON.parse(r.stdout)
      expect(seen).toEqual({ home: process.env.HOME, code: 'EACCES', promise: 'EACCES' })
    }
  })
  it('a node child given the real HOME back makes its own temp home', () => {
    const r = node("import { homedir, tmpdir } from 'node:os'; console.log(JSON.stringify({ home: homedir(), git: process.env.GIT_CONFIG_GLOBAL }))", childEnv({ HOME: REAL, GIT_CONFIG_GLOBAL: '' }))
    const seen = JSON.parse(r.stdout)
    expect(seen.home).not.toBe(REAL)
    expect(seen.home).not.toBe(process.env.HOME)
    expect(seen.home.startsWith(fs.realpathSync(tmpdir()))).toBe(true)
    expect(seen.git).toBe(join(seen.home, '.gitconfig'))
  })
  it('B-4: a shell child with the env passed on writes ~/.saen-kit/x into the temp home, not the real one', () => {
    const env = childEnv()
    expect(env.HOME).not.toBe(REAL) // never run the shell line with the real home
    const name = unique()
    const r = spawnSync('/bin/sh', ['-c', `mkdir -p ~/.saen-kit && echo > ~/.saen-kit/${name}`], { encoding: 'utf8', env })
    expect(r.status).toBe(0)
    expect(fs.existsSync(join(process.env.HOME, '.saen-kit', name))).toBe(true)
    expect(fs.existsSync(join(REAL, '.saen-kit', name))).toBe(false)
    fs.rmSync(join(process.env.HOME, '.saen-kit', name))
  })
})

describe('the end of each test file removes its temp home (macOS left an empty kit-test-home-* for each file)', () => {
  it('dropHome removes the home and sets HOME, XDG_CONFIG_HOME and GIT_CONFIG_GLOBAL back to their values before', () => {
    const env = childEnv({ GIT_CONFIG_GLOBAL: '' })
    for (const name of ['HOME', 'XDG_CONFIG_HOME']) delete env[name]
    const r = node(`import { existsSync } from 'node:fs'; const s = await import(${JSON.stringify(SETUP_URL)}); const home = s.testHome(); s.dropHome()
console.log(JSON.stringify({ home, there: existsSync(home), after: s.testHome(), HOME: process.env.HOME ?? null, XDG: process.env.XDG_CONFIG_HOME ?? null, git: process.env.GIT_CONFIG_GLOBAL }))`, env)
    const seen = JSON.parse(r.stdout)
    expect(seen.home).toMatch(/kit-test-home-/)
    expect(seen).toEqual({ home: seen.home, there: false, after: null, HOME: null, XDG: null, git: '' })
  })
  it('a vitest run of one test file leaves no kit-test-home-* folder in its temp folder', () => {
    const dir = temp('kit-119-pr-tmp-')
    const config = join(dir, 'vitest.config.mjs')
    fs.writeFileSync(config, `export default { test: { root: ${JSON.stringify(REPO)}, include: ['tests/fixtures/kit/no-real-home-end.fixture.mjs'], setupFiles: [${JSON.stringify(join(HERE, 'setup', 'no-real-home.mjs'))}] } }\n`)
    const env = { ...childEnv({ TMPDIR: dir }), NODE_OPTIONS: '' }
    for (const name of ['HOME', 'XDG_CONFIG_HOME', 'GIT_CONFIG_GLOBAL']) delete env[name] // so each worker makes a home of its own there
    const r = spawnSync(process.execPath, [join(REPO, 'node_modules', 'vitest', 'vitest.mjs'), 'run', '--config', config, '--root', REPO],
      { cwd: REPO, encoding: 'utf8', timeout: 120_000, env })
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).toMatch(/1 passed/)
    expect(fs.readdirSync(dir).filter((name) => name.startsWith('kit-test-home-'))).toEqual([])
  }, 150_000)
})

describe('DW-4: the real-home watch (a globalSetup), on CI only', () => {
  const fixture = () => {
    const home = temp()
    const folders = watchModule.realFolders(home)
    fs.mkdirSync(folders[0], { recursive: true })
    fs.writeFileSync(join(folders[0], 'a'), 'a')
    fs.mkdirSync(folders[1], { recursive: true })
    return { home, folders }
  }
  const run = (env, folders, change, limit) => {
    let out = ''
    const teardown = watchModule.watch({ env, folders, out: (text) => { out += text }, limit })
    change()
    let error = null
    try { teardown() } catch (err) { error = err }
    return { out, error }
  }
  it('lists the three real folders of the user record\'s home', () => {
    expect(watchModule.realFolders()).toEqual([join(REAL, '.saen-kit'), join(REAL, '.claude'), join(REAL, '.config', 'saen-kit')])
  })
  it('off CI it prints "real home: not watched (not CI)" and fails nothing (H12)', () => {
    const { folders } = fixture()
    const r = run({}, folders, () => fs.writeFileSync(join(folders[0], 'b'), 'b'))
    expect(r.out).toBe('real home: not watched (not CI)\n')
    expect(r.error).toBe(null)
  })
  it('on CI, an unchanged home prints "real home: unchanged"', () => {
    const { folders } = fixture()
    const r = run({ CI: 'true' }, folders, () => {})
    expect(r.error).toBe(null)
    expect(r.out).toBe('real home: unchanged\n')
  })
  it('on CI, an added, a changed and a removed entry each fail the run, named', () => {
    const { folders } = fixture()
    const r = run({ CI: 'true' }, folders, () => {
      fs.writeFileSync(join(folders[1], 'new'), 'n')
      fs.writeFileSync(join(folders[0], 'a'), 'longer')
      fs.mkdirSync(join(folders[2]), { recursive: true })
    })
    expect(r.error.message).toContain(`added ${join(folders[1], 'new')}`)
    expect(r.error.message).toContain(`changed ${join(folders[0], 'a')}`)
    expect(r.error.message).toContain(`added ${folders[2]}`)
    const gone = run({ CI: '1' }, folders, () => fs.rmSync(join(folders[0], 'a')))
    expect(gone.error.message).toContain(`removed ${join(folders[0], 'a')}`)
  })
  it('the listing stops at its limit (10,000 entries by default)', () => {
    expect(watchModule.LIMIT).toBe(10_000)
    const { folders } = fixture()
    for (let i = 0; i < 5; i++) fs.writeFileSync(join(folders[0], `f${i}`), 'x')
    const capped = watchModule.listing(folders, 3)
    expect(capped.entries.size).toBe(3)
    expect(capped.full).toBe(true)
    expect(watchModule.listing(folders).full).toBe(false)
  })
  it('a change found at the end fails a vitest run (exit 1), and the line names it', () => {
    const { folders } = fixture()
    const root = temp()
    fs.symlinkSync(join(REPO, 'node_modules'), join(root, 'node_modules'))
    const watchUrl = pathToFileURL(join(HERE, 'setup', 'real-home-watch.mjs')).href
    fs.writeFileSync(join(root, 'watch.mjs'), `import { watch } from ${JSON.stringify(watchUrl)}\nexport default () => watch({ folders: ${JSON.stringify(folders)} })\n`)
    fs.writeFileSync(join(root, 'vitest.config.mjs'), "export default { test: { include: ['*.test.mjs'], globalSetup: ['watch.mjs'] } }\n")
    fs.writeFileSync(join(root, 'a.test.mjs'), `import { it } from 'vitest'\nimport { writeFileSync } from 'node:fs'\nit('writes', () => { if (process.env.WRITE) writeFileSync(${JSON.stringify(join(folders[0], 'written'))}, 'x') })\n`)
    const vitest = (extra) => spawnSync(process.execPath, [join(REPO, 'node_modules', 'vitest', 'vitest.mjs'), 'run', '--root', root], { cwd: root, encoding: 'utf8', env: childEnv({ CI: '1', ...extra }), timeout: 60_000 })
    const clean = vitest({})
    expect(clean.stdout).toContain('real home: unchanged')
    expect(clean.status).toBe(0)
    const dirty = vitest({ WRITE: '1' })
    expect(`${dirty.stdout}${dirty.stderr}`).toContain(`added ${join(folders[0], 'written')}`)
    expect(dirty.status).toBe(1)
  }, 90_000)
})

// The child-process scan (DW-3, lead ruling 1): a spawn, spawnSync, execFile, execFileSync or fork call in a test file
// whose options set `env` to something that neither spreads process.env, nor calls childEnv(, nor sets HOME (to a
// value not taken from the real home: process.env.HOME, homedir() or userInfo()). An env given by name, or spread from
// a name, is looked up in the same file (its const/let), a few steps deep. Strings, comments and regular expressions
// are blanked first, so a call written inside a string (a child's own code) is not one. Returns { line, call, text }
// for each such call, `text` being the trimmed line it starts on.
const CALLS_RE = /(?<![.\w])(spawn|spawnSync|execFile|execFileSync|fork)\s*\(/g
const REALISH = /process\.env\.HOME|\bhomedir\(|\buserInfo\(/
const ALLOWED = join(REPO, 'tests', 'fixtures', 'kit', 'env-scan-allowed.json')
// The allow-list's size when 119.10 recorded it: it may only shrink (lead ruling 1).
const ALLOWED_AT_119_10 = 133
// The index of the quote that ends the string starting at `at` (', " or `, with ${} parts in a template).
function quoted(text, at) {
  const q = text[at]
  let k = at + 1
  while (k < text.length && text[k] !== q) {
    if (text[k] === '\\') k++
    else if (q === '`' && text[k] === '$' && text[k + 1] === '{') k = closing(text, k + 1) - 1
    k++
  }
  return k
}
// The index after the bracket that closes the one at `at`.
function closing(text, at) {
  const stack = []
  for (let k = at; k < text.length; k++) {
    const c = text[k]
    if (c === '"' || c === "'" || c === '`') { k = quoted(text, k); continue }
    if (c === '/' && text[k + 1] === '/') { while (k < text.length && text[k] !== '\n') k++; continue }
    if ('({['.includes(c)) stack.push(c)
    else if (')}]'.includes(c)) { stack.pop(); if (stack.length === 0) return k + 1 }
  }
  return text.length
}
function topLevel(text) {
  const parts = []
  let depth = 0
  let start = 0
  for (let k = 0; k < text.length; k++) {
    const c = text[k]
    if (c === '"' || c === "'" || c === '`') { k = quoted(text, k); continue }
    if ('({['.includes(c)) depth++
    else if (')}]'.includes(c)) depth--
    else if (c === ',' && depth === 0) { parts.push(text.slice(start, k).trim()); start = k + 1 }
  }
  if (text.slice(start).trim()) parts.push(text.slice(start).trim())
  return parts
}
// The text with strings, comments and regular expressions blanked (newlines kept, so line numbers hold).
function masked(text) {
  let out = ''
  let last = '\n' // the last code character before this point, to tell a regular expression from a division
  for (let k = 0; k < text.length; k++) {
    const c = text[k]
    let end = -1
    if (c === '/' && text[k + 1] === '/') end = text.indexOf('\n', k) < 0 ? text.length : text.indexOf('\n', k)
    else if (c === '/' && text[k + 1] === '*') end = text.indexOf('*/', k + 2) < 0 ? text.length : text.indexOf('*/', k + 2) + 2
    else if (c === '"' || c === "'" || c === '`') end = quoted(text, k) + 1
    else if (c === '/' && /[(,=:[!&|?{};\n]/.test(last)) {
      let j = k + 1
      for (let inClass = false; j < text.length && text[j] !== '\n' && (inClass || text[j] !== '/'); j++) {
        if (text[j] === '\\') j++
        else if (text[j] === '[') inClass = true
        else if (text[j] === ']') inClass = false
      }
      end = j + 1
    }
    if (end < 0) {
      out += c
      if (!/\s/.test(c) || c === '\n') last = c
      continue
    }
    out += text.slice(k, end).replace(/[^\n]/g, ' ')
    last = 'x'
    k = end - 1
  }
  return out
}
// The value a name is given in the file (`const NAME = ...`), its arrow function's body for `() => (...)`; or null.
function definition(code, name) {
  const def = new RegExp(`(?:const|let|var)\\s+${name.replace(/[$]/g, '\\$')}\\s*=\\s*(?:(?:\\([^)]*\\)|\\w+)\\s*=>\\s*)?`).exec(code)
  if (!def) return null
  const from = def.index + def[0].length
  return code.slice(from, '{(['.includes(code[from]) ? closing(code, from) : (code.indexOf('\n', from) + 1 || code.length)).trim()
}
// Whether an env value passes: it spreads process.env, calls childEnv(, or sets HOME not from the real home.
function passes(code, value, depth = 0) {
  if (/\.\.\.\s*process\.env\b|\bchildEnv\(/.test(value)) return true
  if (depth > 4) return false
  let v = value.trim()
  if (v.startsWith('(') && closing(v, 0) === v.length) v = v.slice(1, -1).trim()
  if (/^(?:this\.)?[\w$]+$/.test(v)) {
    const def = definition(code, v.replace(/^this\./, ''))
    return def !== null && passes(code, def, depth + 1)
  }
  if (!v.startsWith('{') || closing(v, 0) !== v.length) return false
  return topLevel(v.slice(1, -1)).some((part) => {
    if (/^HOME\s*:/.test(part)) return !REALISH.test(part)
    if (part === 'HOME') return !REALISH.test(definition(code, 'HOME') ?? '')
    return part.startsWith('...') && passes(code, part.slice(3), depth + 1)
  })
}
function envScan(text) {
  const code = masked(text)
  const lines = text.split('\n')
  const found = []
  for (const m of code.matchAll(CALLS_RE)) {
    if (/function\s*$/.test(code.slice(Math.max(0, m.index - 10), m.index))) continue
    const open = m.index + m[0].length - 1
    const options = topLevel(code.slice(open + 1, closing(code, open) - 1)).at(-1) ?? ''
    if (!options.startsWith('{')) continue
    const env = topLevel(options.slice(1, -1)).find((part) => /^env\s*(?::|$)/.test(part))
    if (env === undefined) continue
    const value = env.includes(':') ? env.slice(env.indexOf(':') + 1) : 'env'
    if (passes(code, value)) continue
    const line = code.slice(0, m.index).split('\n').length
    found.push({ line, call: m[1], text: lines[line - 1].trim() })
  }
  return found
}
/** Every scanned call of tests/**\/*.test.mjs that fails, as { path, line, text }. */
function repoScan() {
  const found = []
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const path = join(dir, name)
      if (fs.statSync(path).isDirectory()) walk(path)
      else if (name.endsWith('.test.mjs')) {
        for (const f of envScan(fs.readFileSync(path, 'utf8'))) found.push({ path: path.slice(REPO.length + 1), line: f.line, text: f.text })
      }
    }
  }
  walk(join(REPO, 'tests'))
  return found
}
/** The entries of `a` (by path and line text, counted) that `b` does not hold. */
function minus(a, b) {
  const left = new Map()
  for (const e of b) left.set(`${e.path}\n${e.text}`, (left.get(`${e.path}\n${e.text}`) ?? 0) + 1)
  return a.filter((e) => {
    const key = `${e.path}\n${e.text}`
    if (!left.get(key)) return true
    left.set(key, left.get(key) - 1)
    return false
  })
}

describe('DW-3: the child-process scan', () => {
  it('B-3: a child started with env: { PATH: process.env.PATH } is named by its line', () => {
    const text = [
      "import { spawnSync, spawn, execFileSync, fork, execFile } from 'node:child_process'",
      "spawnSync('git', ['status'], { cwd: '/', env: { PATH: process.env.PATH } })",
      "spawnSync('git', ['status'], { cwd: '/', env: { ...process.env, X: '1' } })",
      "spawn('node', [], { env: childEnv({ X: '1' }) })",
      "execFileSync('node', [], { encoding: 'utf8' })",
      'const CLEAN = { PATH: process.env.PATH }',
      'const FULL = { ...process.env, A: `${1}` }',
      'fork(file, [], { env: CLEAN })',
      'fork(file, [], { env: FULL })',
      'const run = (env) => execFile("x", [], { cwd, env })',
      "system.spawn('x', [], { env: {} })",
    ].join('\n')
    expect(envScan(text).map(({ line, call }) => ({ line, call }))).toEqual([{ line: 2, call: 'spawnSync' }, { line: 8, call: 'fork' }, { line: 10, call: 'execFile' }])
  })
  it('lead ruling 1: an env that sets HOME passes, unless HOME comes from the real home', () => {
    const text = [
      "spawnSync('git', [], { env: { PATH: '/usr/bin', HOME: dir } })",
      "spawnSync('git', [], { env: { PATH: '/usr/bin', HOME: process.env.HOME } })",
      "spawnSync('git', [], { env: { HOME: homedir() } })",
      'const BASE = { PATH: process.env.PATH, HOME: temp() }',
      "spawnSync('git', [], { env: { ...BASE, X: '1' } })",
      'const HOME = join(tmpdir(), "h")',
      "spawnSync('git', [], { env: { PATH: '/bin', HOME } })",
      "const env = () => ({ PATH: '/bin', HOME: home })",
      "spawnSync('git', [], { env: env() })",
      "spawnSync('git', [], { env: { PATH: '/bin', HOME: userInfo().homedir } })",
    ].join('\n')
    expect(envScan(text).map((f) => f.line)).toEqual([2, 3, 9, 10])
  })
  it('a call over several lines is named by the line it starts on; a call inside a string or comment is not a call', () => {
    const text = "const a = 1\nconst r = spawnSync(process.execPath, [\n  'x',\n], {\n  env: { PATH: '/tmp' },\n})\n// spawnSync('x', [], { env: {} })\nconst s = \"spawnSync('x', [], { env: {} })\"\nconst re = /'/\nspawnSync('y', [], { env: { A: 1 } })\n"
    expect(envScan(text)).toEqual([{ line: 2, call: 'spawnSync', text: 'const r = spawnSync(process.execPath, [' }, { line: 10, call: 'spawnSync', text: "spawnSync('y', [], { env: { A: 1 } })" }])
  })
  it('lead ruling 1: every failing call of tests/**/*.test.mjs is in the recorded allow-list, and every entry is still a call', () => {
    const list = JSON.parse(fs.readFileSync(ALLOWED, 'utf8'))
    const found = repoScan()
    const unlisted = minus(found, list.calls).map((e) => `${e.path}:${e.line}: ${e.text}`)
    expect(unlisted, 'a child process whose env neither spreads process.env, nor calls childEnv(, nor sets HOME').toEqual([])
    const gone = minus(list.calls, found).map((e) => `${e.path}: ${e.text}`)
    expect(gone, 'allow-list entries whose call is gone: remove them').toEqual([])
    expect(list.count).toBe(list.calls.length)
    expect(list.count).toBeLessThanOrEqual(ALLOWED_AT_119_10)
    expect(list.calls.filter((e) => e.path === 'tests/setup-no-real-home.test.mjs')).toEqual([])
  })
  it('lead ruling 1: a new call not in the list, and a list entry whose call is gone, are both found', () => {
    const list = JSON.parse(fs.readFileSync(ALLOWED, 'utf8'))
    const extra = { path: 'tests/new.test.mjs', line: 3, text: "spawnSync('git', [], { env: { PATH: '/bin' } })" }
    expect(minus([...repoScan(), extra], list.calls)).toEqual([extra])
    const ghost = { path: 'tests/kit/gone.test.mjs', text: 'spawn(x, [], { env: E })' }
    expect(minus([...list.calls, ghost], repoScan())).toEqual([ghost])
  })
})
