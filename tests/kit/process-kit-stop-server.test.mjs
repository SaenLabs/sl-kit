/**
 * process-kit-stop-server.test.mjs — story 112.6 DW-29 and story 112.41 (kit 1.9.1): stop-server.mjs. The listeners and
 * the connected client are real child processes of this test, found read-only; the signal is always a fake, so no
 * process is ever signalled by stop-server here (on 1.9.0 too). The children end when their stdin closes; afterAll
 * signals only the children this file started, by their own pids.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

let S
const children = []
const scratch = []
beforeAll(async () => { S = await import(pathToFileURL(join(__dirname, '..', '..', 'kit', 'core', '.saen', 'stop-server.mjs')).href) })
afterAll(() => {
  for (const child of children) { try { child.stdin.end() } catch {} }
  for (const child of children) if (child.exitCode === null && child.signalCode === null) { try { child.kill() } catch {} } // only our own children
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true })
})

const start = async (code, { program = process.execPath, cwd } = {}) => {
  // detached: a session of its own, so no terminal, wherever the test runs (a terminal no Claude holds is refused, L8)
  const child = spawn(program, ['-e', `${code};process.stdin.on('end',()=>process.exit(0)).resume()`], { cwd, stdio: ['pipe', 'pipe', 'inherit'], detached: true })
  children.push(child)
  const [line] = await once(child.stdout, 'data')
  return { child, said: String(line).trim() }
}
const LISTEN = "const s=require('net').createServer(()=>{});s.listen(0,'127.0.0.1',()=>console.log(s.address().port))"

function fake(extra = {}) {
  const f = { killed: [], out: [], err: [] }
  f.system = { ...S.SYSTEM, kill: (pid) => f.killed.push(pid), out: (t) => f.out.push(t), err: (t) => f.err.push(t), ...extra }
  return f
}
const has = (cmd) => !spawnSync(cmd, ['-v']).error
const linux = process.platform === 'linux' && (has('lsof') || has('ss'))

describe('DW-29 stop-server', () => {
  let state
  beforeAll(() => { state = realpathSync(mkdtempSync(join(tmpdir(), 'kit-stop-state-'))); scratch.push(state) })
  it.skipIf(!has('lsof') && !has('ss'))('signals only the listener, never the connected client', async () => {
    const server = await start(LISTEN)
    await start(`require('net').connect(${server.said},'127.0.0.1',()=>console.log('on'))`)
    const f = fake({ stateDir: () => state })
    expect(S.main([server.said], f.system)).toBe(0)
    expect(f.killed).toEqual([server.child.pid])
  })
  it('a port that is no number, no listener, and another user: exit 1, one line, nothing signalled', () => {
    const none = fake({ run: () => ({ status: 1, stdout: '' }) })
    for (const args of [['abc'], ['0'], ['70000'], [], ['80', '81'], ['5000']]) expect(S.main(args, none.system)).toBe(1)
    expect(none.err).toHaveLength(6)
    const other = fake({ run: () => ({ status: 0, stdout: '321\n' }), uidOf: () => 0, uid: 1000 })
    expect(S.main(['5000'], other.system)).toBe(1)
    expect(other.err.join('')).toContain("another user's")
    expect([...none.killed, ...other.killed]).toEqual([])
  })
  const node = (pid) => ({ pid, parent: 1, group: pid, tty: 0, start: '1', name: 'node', exe: '/usr/bin/node' })
  const pids = (extra) => fake({ run: () => ({ status: 0, stdout: '321\n322\n' }), uid: 1000, uidOf: () => 1000, pid: 900, parentOf: () => 1, nameOf: () => 'node',
    tree: () => '/w/repo', cwdOf: () => '/w/repo/app', standing: () => ({ ports: new Set(), unread: [] }), processes: () => new Map([[321, node(321)], [322, node(322)]]),
    identity: () => ({ is: 'running', bootId: 'b', start: '1' }), ...extra })
  it('a container or tunnel program, or a nameless one: refused with one line, nothing signalled', () => {
    for (const name of ['rootlesskit', 'docker-proxy', 'slirp4netns', 'pasta.avx2', 'vpnkit', 'conmon', 'ssh', null]) {
      const f = pids({ nameOf: (pid) => (pid === 322 ? name : 'node') })
      expect(S.main(['5000'], f.system)).toBe(1)
      expect(f.err).toHaveLength(1)
      expect(f.killed).toEqual([])
    }
  })
  it('security review L8: a listener with a terminal no live Claude program holds is refused; on a Claude terminal it stops', () => {
    const claude = { pid: 700, parent: 1, group: 700, tty: 34817, start: '1', name: 'claude', exe: '/usr/bin/claude' }
    const person = pids({ processes: () => new Map([[321, node(321)], [322, { ...node(322), tty: 34816 }], [700, claude]]) })
    expect(S.main(['5000'], person.system)).toBe(1)
    expect(person.err).toEqual(["stop-server: port 5000: pid 322 has a terminal no live Claude program holds (a person's server): nothing stopped\n"])
    expect(person.killed).toEqual([])
    const agent = pids({ processes: () => new Map([[321, node(321)], [322, { ...node(322), tty: 34817 }], [700, claude]]) })
    expect(S.main(['5000'], agent.system)).toBe(0)
    expect(agent.killed).toEqual([321, 322])
  })
  it('never signals any ancestor of this process', () => {
    const f = pids({ parentOf: (pid) => ({ 900: 800, 800: 321 })[pid] ?? 1 })
    expect(S.main(['5000'], f.system)).toBe(0)
    expect(f.killed).toEqual([322])
  })
  it('a failed second signal says what was already stopped', () => {
    const f = pids({ kill: (pid) => { if (pid === 322) throw new Error('no') } })
    expect(S.main(['5000'], f.system)).toBe(1)
    expect(f.err.join('')).toContain('stopped already: 321')
  })
  it('only a listener inside this work tree: outside, a look-alike folder, unreadable, or no work tree is refused', () => {
    for (const [extra, said] of [
      [{ cwdOf: (pid) => (pid === 322 ? '/w/other' : '/w/repo') }, 'pid 322 (node) runs outside this work tree'],
      [{ cwdOf: (pid) => (pid === 322 ? '/w/repo-2/app' : '/w/repo') }, 'pid 322 (node) runs outside this work tree'],
      [{ cwdOf: (pid) => (pid === 322 ? null : '/w/repo') }, 'pid 322 (node) has a working folder that cannot be read'],
      [{ tree: () => null }, 'not inside a git work tree'],
    ]) {
      const f = pids(extra)
      expect(S.main(['5000'], f.system)).toBe(1)
      expect(f.err).toHaveLength(1)
      expect(f.err[0]).toContain(said)
      expect(f.killed).toEqual([])
    }
    const top = pids({ cwdOf: () => '/w/repo' })
    expect(S.main(['5000'], top.system)).toBe(0)
    expect(top.killed).toEqual([321, 322])
  })
  it('falls back to ss where lsof is missing', () => {
    const run = (cmd) => (cmd === 'lsof' ? { error: new Error('ENOENT') } : { status: 0, stdout: 'LISTEN 0 5 127.0.0.1:5000 0.0.0.0:* users:(("node",pid=55,fd=3))\nLISTEN 0 5 *:15000 *:* users:(("x",pid=66,fd=3))\n' })
    expect(S.listenersOn(5000, run)).toEqual([55])
  })
})

/**
 * Story 112.41: real listeners, each this test's own child, in a throwaway git repo. A fake kill records what would be
 * signalled; on 1.9.0 every refusal below is not made, so these tests fail there with a recorded (fake) signal.
 */
describe.skipIf(!linux)('112.41 stop-server never touches a Claude program, its ancestors or a standing service', () => {
  let root, repo, bare, other, state, bin, ports
  const git = (cwd, ...args) => {
    const got = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' })
    if (got.status !== 0) throw new Error(`git ${args.join(' ')}: ${got.stderr}`)
  }
  const repoWith = (dir, settings) => {
    mkdirSync(join(dir, '.saen'), { recursive: true })
    git(dir, 'init', '-q')
    if (settings) writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify(settings))
    writeFileSync(join(dir, 'a.txt'), 'a\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'one')
  }
  const real = {}
  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-stop-real-')))
    scratch.push(root)
    ;[repo, bare, other, state, bin] = ['repo', 'bare', 'other', 'state', 'bin'].map((name) => join(root, name))
    for (const dir of [repo, bare, other, join(bin, 'claude', 'versions'), join(bin, 'named')]) mkdirSync(dir, { recursive: true })
    mkdirSync(state, { mode: 0o700 }) // the state folder is this user's alone
    const nodeFile = realpathSync(process.execPath)
    symlinkSync(nodeFile, join(bin, 'named', 'claude')) // its process is named `claude`
    try { linkSync(nodeFile, join(bin, 'claude', 'versions', '2.1.0')) } catch { copyFileSync(nodeFile, join(bin, 'claude', 'versions', '2.1.0')) } // named by its version
    real.claude = await start(LISTEN, { program: join(bin, 'named', 'claude'), cwd: repo })
    real.version = await start(LISTEN, { program: join(bin, 'claude', 'versions', '2.1.0'), cwd: repo })
    real.parent = await start(`const c=require('child_process').spawn(${JSON.stringify(join(bin, 'named', 'claude'))},['-e',"process.stdin.on('end',()=>process.exit(0)).resume()"],{stdio:['pipe','ignore','ignore']});process.stdin.on('end',()=>c.stdin.end());${LISTEN}`, { cwd: repo })
    real.standing = await start(LISTEN, { cwd: repo })
    real.known = await start(LISTEN, { cwd: repo })
    real.plain = await start(LISTEN, { cwd: repo })
    real.unread = await start(LISTEN, { cwd: bare })
    // this work tree's settings name one standing port; another repo the watchman knows names another
    repoWith(repo, { schemaVersion: 1, layers: ['core'], standingServices: [{ port: Number(real.standing.said), name: 'svc' }] })
    repoWith(other, { schemaVersion: 1, layers: ['core'], standingServices: [{ port: Number(real.known.said), name: 'other-svc' }] })
    repoWith(bare, null) // no settings at HEAD: they cannot be read
    mkdirSync(join(state, 'watchman'), { recursive: true, mode: 0o700 })
    writeFileSync(join(state, 'watchman', 'repos.json'), JSON.stringify({ other: [other], gone: [join(root, 'no-such-folder')] }))
    // the parent's child must be up (named `claude`) before the tests read the process list
    for (let i = 0; i < 100 && !spawnSync('pgrep', ['-P', String(real.parent.child.pid)]).stdout?.toString().trim(); i += 1) await new Promise((r) => setTimeout(r, 20))
  })
  const stop = (one, tree = repo, extra = {}) => {
    const f = fake({ tree: () => tree, stateDir: () => state, ...extra })
    return { code: S.main([one.said], f.system), f }
  }
  const refused = (one, said, tree, extra) => {
    const { code, f } = stop(one, tree, extra)
    expect(f.killed).toEqual([])
    expect(code).toBe(1)
    expect(f.err).toHaveLength(1)
    expect(f.err[0]).toContain(said)
    expect(f.err[0]).toContain('nothing stopped')
  }

  it('DW-1: a listener named claude is refused', () => refused(real.claude, `pid ${real.claude.child.pid} is a Claude program`))
  it('DW-1: a listener whose executable is under a claude versions folder is refused', () => refused(real.version, `pid ${real.version.child.pid} is a Claude program`))
  it('DW-1: an ancestor of a live Claude program is refused', () => refused(real.parent, `pid ${real.parent.child.pid} is an ancestor of a live Claude program`))
  it('DW-1: a port in standingServices of this work tree is refused', () => refused(real.standing, `port ${real.standing.said} is a standing service`))
  it('DW-1: a port in standingServices of another repo the watchman knows is refused', () => refused(real.known, `port ${real.known.said} is a standing service`))
  it('DW-1: settings that cannot be read are refused', () => refused(real.unread, 'cannot be read', bare))
  it('DW-1: a known list of repos that cannot be read is refused', () => {
    const broken = join(root, 'state-broken')
    mkdirSync(broken, { mode: 0o700 })
    mkdirSync(join(broken, 'watchman'), { mode: 0o700 })
    writeFileSync(join(broken, 'watchman', 'repos.json'), '{not json')
    refused(real.plain, 'cannot be read', repo, { stateDir: () => broken })
  })
  it('DW-2: a listener whose start time changed before the signal is not signalled', () => {
    let calls = 0
    const identity = (pid) => { const got = S.SYSTEM.identity(pid); calls += 1; return calls > 1 ? { ...got, start: `${got.start}9` } : got }
    refused(real.plain, 'changed before the signal', repo, { identity })
  })
  it('DW-2: a listener that no longer holds the port before the signal is not signalled', () => {
    let calls = 0
    const run = (cmd, args) => { const got = S.SYSTEM.run(cmd, args); calls += 1; return calls > 1 && cmd === 'lsof' ? { ...got, stdout: '' } : got }
    refused(real.plain, 'changed before the signal', repo, { run })
  })
  it('a plain listener of this work tree, on no standing port, is still stopped (fake signal)', () => {
    const { code, f } = stop(real.plain)
    expect(f.err).toEqual([])
    expect(code).toBe(0)
    expect(f.killed).toEqual([real.plain.child.pid])
  })
})

describe('119.19 DW-8: temp-folder repos of the watchman\'s list that are gone or unreadable are left out', () => {
  let root
  const git = (cwd, ...args) => {
    const got = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' })
    if (got.status !== 0) throw new Error(`git ${args.join(' ')}: ${got.stderr}`)
  }
  const repoWith = (dir, settings) => {
    mkdirSync(join(dir, '.saen'), { recursive: true })
    git(dir, 'init', '-q')
    if (settings) writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify(settings))
    writeFileSync(join(dir, 'a.txt'), 'a\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'one')
    return dir
  }
  /** A state folder whose watchman list of repos is `list`. */
  const stateWith = (list) => {
    const state = join(root, `state-${Math.random().toString(16).slice(2)}`)
    mkdirSync(join(state, 'watchman'), { recursive: true, mode: 0o700 })
    writeFileSync(join(state, 'watchman', 'repos.json'), JSON.stringify(list))
    return state
  }
  let tree, bare, kept
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-stop-temp-')))
    scratch.push(root)
    tree = repoWith(join(root, 'tree'), { schemaVersion: 1, layers: ['core'] })
    bare = repoWith(join(root, 'bare'), null) // under the temp folder, no settings at HEAD
    kept = repoWith(join(root, 'kept'), { schemaVersion: 1, layers: ['core'], standingServices: [{ port: 4321, name: 'svc' }] })
  })
  const standing = (state) => S.SYSTEM.standing(tree, { ...S.SYSTEM, stateDir: () => state })
  /** main() for a fake listener on `port` in `tree`, with the real standing of `state`. */
  const stop = (state, port = 5000) => {
    const f = fake({ run: () => ({ status: 0, stdout: '321\n' }), uid: 1000, uidOf: () => 1000, pid: 900, parentOf: () => 1, nameOf: () => 'node',
      tree: () => tree, cwdOf: () => tree, processes: () => new Map([[321, { pid: 321, parent: 1, group: 321, tty: 0, start: '1', name: 'node', exe: '/usr/bin/node' }]]),
      identity: () => ({ is: 'running', bootId: 'b', start: '1' }), stateDir: () => state, standing: (at, system) => S.SYSTEM.standing(at, system) })
    return { code: S.main([String(port)], f.system), f }
  }

  it('a gone temp folder and an unreadable temp repo: left out, with one note line naming how many', () => {
    const state = stateWith({ old: [join(root, 'no-such-folder')], test: [bare], live: [kept] })
    const got = standing(state)
    expect([got.unread, got.left, [...got.ports]]).toEqual([[], 2, [4321]])
    const { f } = stop(state)
    expect(f.out.filter((t) => t.includes('note:'))).toEqual(["stop-server: note: 2 folder(s) under the temp folder in the watchman's list of repos left out (gone, or their settings cannot be read)\n"])
    expect(f.err.join('')).not.toContain('cannot be read')
  })
  it('B-12: a readable temp-folder repo counts as in 1.9.7: its standing port still refuses', () => {
    const { code, f } = stop(stateWith({ live: [kept], test: [bare] }), 4321)
    expect([code, f.killed, f.err]).toEqual([1, [], ['stop-server: port 4321 is a standing service: nothing stopped\n']])
  })
  it('another folder whose settings cannot be read still refuses, naming the folder (escaped) and the fix', () => {
    const state = stateWith({ elsewhere: ['/'] }) // the root folder: not under the temp folder, no settings to read
    expect(standing(state)).toMatchObject({ unread: ['repo elsewhere'], left: 0 })
    const { code, f } = stop(state)
    expect([code, f.killed]).toEqual([1, []])
    expect(f.err).toEqual([`stop-server: the settings of repo elsewhere at / cannot be read: restore its .saen/process.json, or remove the folder from ${join(state, 'watchman', 'repos.json')}; nothing stopped\n`])
  })
  it('B-6: /tmp/../<a folder outside> is not a temp folder; a link in the temp folder to a folder outside is not either', () => {
    expect(S.underTemp('/tmp/../home/someone/repo')).toBe(false)
    expect(S.underTemp('/tmp/../tmp/x')).toBe(true)
    expect(S.underTemp(join(root, 'no', 'such', 'folder'))).toBe(true)
    expect(S.underTemp(bare)).toBe(true)
    symlinkSync('/', join(root, 'link-out'))
    expect(S.underTemp(join(root, 'link-out'))).toBe(false)
    expect(S.underTemp(join(root, 'link-out', 'gone-folder'))).toBe(false)
    expect(standing(stateWith({ out: [join(root, 'link-out')] }))).toMatchObject({ unread: ['repo out'], left: 0 })
  })
})
