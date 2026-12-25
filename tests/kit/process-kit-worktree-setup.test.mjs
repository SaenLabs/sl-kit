/**
 * process-kit-worktree-setup.test.mjs — story 119.15: the settings checks.worktreeReady and tools.python
 * (`kit/core/.saen/opt-in.mjs`, DW-1), the setup command and its record (`kit/core/.saen/worktree-setup.mjs`, DW-2,
 * DW-3), and break-it B-1, B-2, B-5, B-7, B-8 and B-9.
 *
 * Each case makes a git repo (local main as the default ref), a linked worktree and a state folder in a temporary
 * folder; the command runs as a program with SAEN_STATE_DIR set there, so ~/.saen-kit is never read or written.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readDefaultChecks, readWorkTreeSettings } from '../../kit/core/.saen/opt-in.mjs'
import * as WS from '../../kit/core/.saen/worktree-setup.mjs'
import { childEnv } from '../setup/no-real-home.mjs'

const CORE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'kit', 'core', '.saen')
const SCRIPT = join(CORE, 'worktree-setup.mjs')
const scratch = []
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
const temp = (prefix) => { const d = realpathSync(mkdtempSync(join(tmpdir(), prefix))); scratch.push(d); return d }
const sha = (text) => createHash('sha256').update(text).digest('hex')

function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8', env: childEnv({ GIT_CONFIG_NOSYSTEM: '1' }) })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
const put = (dir, path, text) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), typeof text === 'string' ? text : JSON.stringify(text)) }

/** A repo on main whose committed settings are `settings`, with package.json and package-lock.json; a linked worktree
 * on story/1.1-a at `wt`; a state folder; `ran`: a file outside both that the setup text may write. */
function lab(settings = {}) {
  const base = temp('kit-wt-setup-')
  const [repo, wt, state, ran] = [join(base, 'repo'), join(base, 'wt'), join(base, 'state'), join(base, 'ran.txt')]
  mkdirSync(repo)
  mkdirSync(state, { mode: 0o700 })
  git(repo, 'init', '-q', '-b', 'main')
  put(repo, '.saen/process.json', { schemaVersion: 1, ...settings })
  put(repo, 'package.json', '{"name":"x"}\n')
  put(repo, 'package-lock.json', '{"lockfileVersion":3}\n')
  put(repo, 'src/a.txt', 'a\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'base')
  git(repo, 'worktree', 'add', '-q', '-b', 'story/1.1-a', wt, 'main')
  const run = (args, cwd = wt, env = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8', env: childEnv({ SAEN_STATE_DIR: state, ...env }) })
  const record = (cwd = wt) => git(cwd, 'rev-parse', '--path-format=absolute', '--git-path', 'saen-setup.json')
  const system = { ...WS.SYSTEM, env: () => ({ ...process.env, SAEN_STATE_DIR: state }) }
  return { base, repo, wt, state, ran, run, record, system, state_: (cwd = wt) => WS.setupState(cwd, system).state }
}
const SETUP = (ran) => `echo "{story} {port}" >> '${ran}'; env > '${ran}.env'; read x; echo "read:$?" >> '${ran}'`

describe('DW-1: checks.worktreeReady and tools.python, from the default refs only', () => {
  const read = (file) => { const d = temp('kit-wt-keys-'); put(d, '.saen/process.json', file); git(d, 'init', '-q', '-b', 'main'); return readWorkTreeSettings(d) }
  it('good values are read; missing ones are absent (worktreeReady false, tools.python not set)', () => {
    expect(read({ checks: { worktreeReady: true }, tools: { python: '/opt/py312/bin/python3' } }).settings).toMatchObject({ checks: { worktreeReady: true }, tools: { python: '/opt/py312/bin/python3' } })
    expect(read({ checks: { worktreeReady: false }, tools: { python: 'python3.12' } }).settings).toMatchObject({ checks: { worktreeReady: false }, tools: { python: 'python3.12' } })
    const none = read({}).settings
    expect(none.checks.worktreeReady).toBeUndefined()
    expect(none.tools).toBeUndefined()
    expect(read({ tools: { python: `/${'p'.repeat(199)}` } }).ok).toBe(true)
  })
  it.each([
    [{ checks: { worktreeReady: 'yes' } }, 'checks.worktreeReady: must be true or false'],
    [{ tools: { python: 'bin/python3' } }, 'tools.python: must be a path starting with /'],
    [{ tools: { python: 'py thon' } }, 'tools.python: must be'],
    [{ tools: { python: 'p'.repeat(201) } }, 'tools.python: must be'],
    [{ tools: { python: `/${'p'.repeat(200)}` } }, 'tools.python: must be'],
    [{ tools: { python: '/usr/bin/py\nthon' } }, 'tools.python: must be'],
    [{ tools: { python: 3 } }, 'tools.python: must be'],
    [{ tools: { node: 'x' } }, 'tools.node: unknown key'],
  ])('a wrong value is settings in error naming the key: %j', (file, said) => {
    const { ok, errors } = read(file)
    expect(ok).toBe(false)
    expect(errors.join('\n')).toContain(said)
  })
  it('readDefaultChecks: from the default refs, never the branch or the work tree; refs that disagree on tools.python are in error', () => {
    const l = lab({ checks: { worktreeReady: true }, tools: { python: '/opt/a/python3' } })
    put(l.wt, '.saen/process.json', { schemaVersion: 1, checks: { worktreeReady: false }, tools: { python: '/opt/b/python3' } })
    git(l.wt, 'commit', '-qam', 'branch settings')
    put(l.wt, '.saen/process.json', { schemaVersion: 1, tools: { python: '/opt/c/python3' } })
    expect(readDefaultChecks(l.wt)).toMatchObject({ checks: { worktreeReady: true }, tools: { python: '/opt/a/python3' } })
    git(l.repo, 'branch', 'master', 'main')
    expect(readDefaultChecks(l.repo).tools).toEqual({ python: '/opt/a/python3' }) // two refs, one value
    git(l.repo, 'checkout', '-q', '-b', 'side')
    put(l.repo, '.saen/process.json', { schemaVersion: 1, tools: { python: '/opt/d/python3' } })
    git(l.repo, 'commit', '-qam', 'other python')
    git(l.repo, 'branch', '-f', 'master', 'side')
    expect(readDefaultChecks(l.repo)).toEqual({ error: 'tools.python: the default refs disagree' })
  })
  it('the adoption step is said in the key\'s settings row', () => {
    expect(readFileSync(join(CORE, 'opt-in.mjs'), 'utf8')).toMatch(/checks\.worktreeReady[\s\S]{0,400}set it only after every linked worktree of the repo has run\s*\/\/\s*`node \.saen\/worktree-setup\.mjs\s*(\/\/\s*)?run` once/)
  })
})

describe('DW-2: worktree-setup.mjs run', () => {
  it('runs the default refs\' text with {story} and {port} filled, no input, in the top folder, without GIT_* or tokens, and no lease', () => {
    const l = lab()
    put(l.repo, '.saen/process.json', { schemaVersion: 1, commands: { worktreeSetup: `${SETUP(l.ran)}; pwd >> '${l.ran}'` } })
    git(l.repo, 'commit', '-qam', 'setup')
    const r = l.run(['run', '--story', '1.1', '--port', '4123'], l.wt, { GIT_TRACE_X: '1', GH_TOKEN: 'secret', NPM_TOKEN: 'secret', CLAUDE_CODE_SESSION_ID: 's',
      OPENAI_API_KEY: 'secret', STRIPE_SECRET: 'secret', DB_PASSWORD: 'secret', ANTHROPIC_BASE_URL: 'secret', AWS_REGION: 'secret', KIT_KEEP_ME: 'kept' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain('worktree-setup: set up')
    expect(readFileSync(l.ran, 'utf8').split('\n')).toEqual(['1.1 4123', 'read:1', l.wt, ''])
    const env = readFileSync(`${l.ran}.env`, 'utf8')
    expect(env).not.toMatch(/^(GIT_|GH_TOKEN|NPM_TOKEN|CLAUDE)/m)
    expect(env).not.toMatch(/secret/) // S-L7: *_KEY, *_SECRET, *PASSWORD, ANTHROPIC_*, AWS_* too
    expect(env).toContain('KIT_KEEP_ME=kept')
    const given = { PATH: '/bin', GH_TOKEN: 't', AWS_PROFILE: 'p', api_key: 'k', KEYS: 'x' } // the driver's push and pr steps keep them (tokens)
    expect([WS.scriptEnv(given, '/s'), WS.scriptEnv(given, '/s', true)]).toEqual([{ PATH: '/bin', KEYS: 'x', SAEN_STATE_DIR: '/s' }, { ...given, SAEN_STATE_DIR: '/s' }])
    expect(env).toContain(`SAEN_STATE_DIR=${l.state}`)
    expect(existsSync(join(l.state, 'leases'))).toBe(false)
  })
  it('B-9: a text with {port} run with no --port is refused, exit 2, nothing run; the same for {story}', () => {
    const l = lab({ commands: { worktreeSetup: 'echo {story} {port} >> ../ran.txt' } }) // ../ran.txt: l.ran, from the top folder
    const r = l.run(['run', '--story', '1.1'])
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('commands.worktreeSetup holds {port}: give --port <1-65535>; nothing ran')
    expect(l.run(['run', '--port', '4100']).stderr).toContain('commands.worktreeSetup holds {story}: give --story <XX.N>; nothing ran')
    expect(existsSync(l.ran)).toBe(false)
    expect(existsSync(l.record())).toBe(false)
    expect(l.run(['run', '--story', '1.1', '--port', '4100']).status).toBe(0)
    expect(readFileSync(l.ran, 'utf8')).toBe('1.1 4100\n')
  })
  it('bad arguments are a usage error; no default ref setting the command is one line, exit 0, no record', () => {
    const l = lab()
    for (const args of [[], ['go'], ['run', '--port', '0'], ['run', '--port', '65536'], ['run', '--story', 'x'], ['run', '--what']]) expect(l.run(args).status, args.join(' ')).toBe(2)
    const r = l.run(['run'])
    expect([r.status, r.stdout.trim()]).toEqual([0, 'worktree-setup: no default ref sets commands.worktreeSetup: nothing to set up'])
    expect(existsSync(l.record())).toBe(false)
  })
  it('the 30-minute limit: the run asks for 1,800,000 ms; past its limit the process group is stopped (exit 124)', () => {
    const l = lab({ commands: { worktreeSetup: 'true' } })
    const asked = []
    expect(WS.setupRun(l.wt, {}, { ...l.system, run: (text, cwd, env, timeout) => (asked.push([text, cwd, timeout]), { code: 0 }) }).code).toBe(0)
    expect(asked).toEqual([['true', l.wt, 1_800_000]])
    const pid = join(l.base, 'pid')
    const t0 = Date.now()
    expect(WS.SYSTEM.run(`sleep 30 & echo $! > '${pid}'; wait`, l.base, process.env, 500, true)).toEqual({ code: 124 })
    expect(Date.now() - t0).toBeLessThan(10_000)
    const child = Number(readFileSync(pid, 'utf8'))
    let alive = true
    for (let i = 0; i < 50 && alive; i++) { try { process.kill(child, 0); spawnSync('sleep', ['0.05']) } catch { alive = false } }
    expect(alive).toBe(false)
  })
  it('B-1: a branch\'s own settings with another command or worktreeReady false change nothing: the default refs\' text runs and is hashed', () => {
    const text = 'echo main > ../ran.txt'
    const l = lab({ commands: { worktreeSetup: text }, checks: { worktreeReady: true } })
    put(l.wt, '.saen/process.json', { schemaVersion: 1, commands: { worktreeSetup: 'echo branch > ../ran.txt' }, checks: { worktreeReady: false } })
    git(l.wt, 'commit', '-qam', 'branch settings')
    put(l.wt, '.saen/process.json', { schemaVersion: 1, commands: { worktreeSetup: 'echo tree > ../ran.txt' } })
    expect(WS.setupRefusal(l.wt, l.system)).toBe(WS.SETUP_LINE) // the key holds from main
    expect(l.run(['run']).status).toBe(0)
    expect(readFileSync(l.ran, 'utf8')).toBe('main\n')
    expect(JSON.parse(readFileSync(l.record(), 'utf8')).command).toBe(sha(text))
  })
})

describe('DW-3: the record and setupState', () => {
  it('the record is in the worktree\'s own git folder, 0600, { v, time, command, manifests, exit }; set-up after a good run', () => {
    const text = 'true'
    const l = lab({ commands: { worktreeSetup: text } })
    expect(l.state_()).toBe('never')
    expect(l.run(['run']).status).toBe(0)
    const path = l.record()
    expect(path.startsWith(join(l.repo, '.git', 'worktrees'))).toBe(true)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    const rec = JSON.parse(readFileSync(path, 'utf8'))
    expect(Object.keys(rec)).toEqual(['v', 'time', 'command', 'manifests', 'exit'])
    expect(rec).toMatchObject({ v: 1, command: sha(text), manifests: WS.manifestsHash(l.wt), exit: 0 })
    expect(readdirSync(l.wt).filter((n) => n.startsWith('saen-setup'))).toEqual([])
    expect(git(l.wt, 'status', '--porcelain')).toBe('')
    expect(l.state_()).toBe('set-up')
  })
  it('manifests: HEAD\'s blobs of the manifest files only, never the work tree', () => {
    const l = lab({ commands: { worktreeSetup: 'true' } })
    l.run(['run'])
    const before = WS.manifestsHash(l.wt)
    put(l.wt, 'package-lock.json', '{"changed":"in the work tree"}\n')
    put(l.wt, 'src/a.txt', 'b\n')
    expect([WS.manifestsHash(l.wt), l.state_()]).toEqual([before, 'set-up'])
    git(l.wt, 'checkout', '-q', '--', '.')
    put(l.wt, 'src/a.txt', 'c\n')
    git(l.wt, 'commit', '-qam', 'not a manifest')
    expect([WS.manifestsHash(l.wt), l.state_()]).toEqual([before, 'set-up'])
    for (const file of ['.python-version', 'sub/pyproject.toml', 'requirements-dev.txt', 'Cargo.lock']) {
      put(l.wt, file, 'x\n')
      git(l.wt, 'add', file)
      git(l.wt, 'commit', '-qm', file)
      expect(WS.manifestsHash(l.wt), file).not.toBe(before)
    }
  })
  it('B-3 (the state): package-lock.json changed and committed after a good setup is stale; so is a changed command and a failed setup', () => {
    const l = lab({ commands: { worktreeSetup: 'true' } })
    l.run(['run'])
    put(l.wt, 'package-lock.json', '{"lockfileVersion":3,"x":1}\n')
    git(l.wt, 'commit', '-qam', 'lock')
    expect(WS.setupState(l.wt, l.system)).toEqual({ state: 'stale', why: 'the package files changed since' })
    l.run(['run'])
    expect(l.state_()).toBe('set-up')
    put(l.repo, '.saen/process.json', { schemaVersion: 1, commands: { worktreeSetup: 'exit 7' } })
    git(l.repo, 'commit', '-qam', 'another command')
    expect(WS.setupState(l.wt, l.system).why).toBe('commands.worktreeSetup changed since')
    const r = l.run(['run'])
    expect([r.status, r.stderr.trim()]).toEqual([7, 'worktree-setup: commands.worktreeSetup failed (exit 7)'])
    expect(JSON.parse(readFileSync(l.record(), 'utf8')).exit).toBe(7)
    expect(WS.setupState(l.wt, l.system)).toEqual({ state: 'stale', why: 'the last setup exited 7' })
  })
  it('never: no record, a link, a file of another shape; B-2: a saen-setup.json in the work tree\'s top folder is not read', () => {
    const l = lab({ commands: { worktreeSetup: 'true' } })
    l.run(['run'])
    const path = l.record()
    const good = readFileSync(path, 'utf8')
    rmSync(path)
    put(l.wt, 'saen-setup.json', good) // B-2
    expect(l.state_()).toBe('never')
    const elsewhere = join(l.base, 'record.json')
    writeFileSync(elsewhere, good, { mode: 0o600 })
    symlinkSync(elsewhere, path)
    expect(l.state_()).toBe('never')
    rmSync(path)
    for (const bad of [{ ...JSON.parse(good), more: 1 }, { ...JSON.parse(good), v: 2 }, { ...JSON.parse(good), exit: '0' }, { ...JSON.parse(good), command: 'abc' }, [1], 'text']) {
      writeFileSync(path, JSON.stringify(bad), { mode: 0o600 })
      expect(l.state_(), JSON.stringify(bad)).toBe('never')
    }
    writeFileSync(path, good, { mode: 0o600 })
    expect(l.state_()).toBe('set-up')
  })
  it('off: no default ref sets commands.worktreeSetup; B-5: the main worktree with no record', () => {
    expect(WS.setupState(lab().wt)).toEqual({ state: 'off', why: 'no default ref sets commands.worktreeSetup' })
    const l = lab({ commands: { worktreeSetup: 'true' }, checks: { worktreeReady: true } })
    expect(WS.setupState(l.repo, l.system)).toEqual({ state: 'off', why: 'the main worktree' })
    expect(WS.setupRefusal(l.repo, l.system)).toBe(null)
  })
  it('B-7: the kit\'s own detached worktrees (under the state folder, under saen-nightly/) are off; B-8: the user\'s own detached one is not', () => {
    const l = lab({ commands: { worktreeSetup: 'true' }, checks: { worktreeReady: true } })
    const head = git(l.repo, 'rev-parse', 'HEAD')
    const kits = [join(l.state, 'merge-check', 'repo-12-x-tree'), join(l.base, 'wt-root', 'saen-nightly', 'worktree')]
    for (const tree of kits) {
      mkdirSync(dirname(tree), { recursive: true })
      git(l.repo, 'worktree', 'add', '-q', '--detach', tree, head)
      expect(WS.setupState(tree, l.system), tree).toEqual({ state: 'off', why: "a worktree of the kit's own" })
      expect(WS.setupRefusal(tree, l.system)).toBe(null)
    }
    const own = join(l.base, 'mine')
    git(l.repo, 'worktree', 'add', '-q', '--detach', own, head)
    expect(WS.setupState(own, l.system).state).toBe('never')
    expect(WS.setupRefusal(own, l.system)).toBe(WS.SETUP_LINE)
    const named = join(l.base, 'saen-nightly') // a folder of that name is the top itself, not above it: not the kit's
    git(l.repo, 'worktree', 'add', '-q', '--detach', named, head)
    expect(WS.setupState(named, l.system).state).toBe('never')
    git(l.repo, 'worktree', 'add', '-q', '-b', 'on-branch', join(l.state, 'branch-tree'), head) // on a branch: the rule holds
    expect(WS.setupState(join(l.state, 'branch-tree'), l.system).state).toBe('never')
  })
  it('B-7 (R33): rule-units.mjs\'s and fail-before.mjs\'s detached worktrees in their temp folders are off; another temp folder, or a branch, is not', () => {
    const l = lab({ commands: { worktreeSetup: 'true' }, checks: { worktreeReady: true } })
    const head = git(l.repo, 'rev-parse', 'HEAD')
    const add = (prefix, name, detached = true) => {
      const folder = temp(prefix)
      const tree = join(folder, name)
      git(l.repo, 'worktree', 'add', '-q', ...(detached ? ['--detach', tree] : ['-b', `b-${prefix}${name}`, tree]), head)
      return tree
    }
    for (const [prefix, name] of [['saen-rule-units-', 'tree'], ['saen-fail-before-', 'base']]) {
      const tree = add(prefix, name)
      expect(WS.setupState(tree, l.system), tree).toEqual({ state: 'off', why: "a worktree of the kit's own" })
      expect(WS.setupRefusal(tree, l.system)).toBe(null)
      expect(WS.setupState(add(prefix, name, false), l.system).state, 'on a branch').toBe('never')
    }
    const other = add('kit-wt-other-', 'tree', false) // a temp folder with another name, on a branch
    expect(WS.setupState(other, l.system).state).toBe('never')
    expect(WS.setupRefusal(other, l.system)).toBe(WS.SETUP_LINE)
    expect(WS.setupState(add('kit-wt-other-', 'tree'), l.system).state, 'another name, detached').toBe('never')
    const deeper = join(temp('saen-rule-units-'), 'a', 'tree') // not directly in the prefixed folder
    git(l.repo, 'worktree', 'add', '-q', '--detach', deeper, head)
    expect(WS.setupState(deeper, l.system).state).toBe('never')
  })
  it('KIT_TEMP holds the prefixes rule-units.mjs and fail-before.mjs make their worktree folders with', () => {
    expect(readFileSync(join(CORE, 'rule-units.mjs'), 'utf8')).toContain(`mkdtempSync(join(tmpdir(), '${WS.KIT_TEMP[0]}'))`)
    expect(readFileSync(join(CORE, 'fail-before.mjs'), 'utf8')).toContain(`mkdtempSync(join(system.tmp(), '${WS.KIT_TEMP[1]}'))`)
  })
  it('setupRefusal: only with checks.worktreeReady true on the default refs', () => {
    const l = lab({ commands: { worktreeSetup: 'true' } })
    expect([l.state_(), WS.setupRefusal(l.wt, l.system)]).toEqual(['never', null])
    put(l.repo, '.saen/process.json', { schemaVersion: 1, commands: { worktreeSetup: 'true' }, checks: { worktreeReady: true } })
    git(l.repo, 'commit', '-qam', 'on')
    expect(WS.setupRefusal(l.wt, l.system)).toBe('this worktree was never set up (or its package files changed since): node .saen/worktree-setup.mjs run, then run again. Nothing ran')
    l.run(['run'])
    expect(WS.setupRefusal(l.wt, l.system)).toBe(null)
  })
  it('MANIFESTS is merge-story.mjs\'s, as written there', () => {
    const there = /^const MANIFESTS = (\/.*\/)$/m.exec(readFileSync(join(CORE, 'merge-story.mjs'), 'utf8'))[1]
    expect(String(WS.MANIFESTS)).toBe(there)
  })
})
