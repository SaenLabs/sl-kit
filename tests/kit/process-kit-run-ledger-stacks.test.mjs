/**
 * process-kit-run-ledger-stacks.test.mjs — story 99.17: stacks, leftovers and the report, in
 * `kit/core/.saen/run-ledger.mjs`. Story 99.2's own tests are in `process-kit-run-ledger.test.mjs`.
 *
 * The kinds of test:
 *
 * - `[fixture]` tests import the script and hand `main` a made-up system (`World`): invented processes, ports and
 *   folders, and a `signal` and `start` that only write down the call. The only real things they run are git, on
 *   a repo in this file's own temp folder, and the state files there. Broken copies of the script run only these.
 * - `[real]` tests run the script with node (`cli`): only `register`, `finish` and `report`, never `run`, and only
 *   after this file's own reading of the ledger finds stack entries alone, so the script has nothing it could
 *   signal. The stand-in stack is a listener in this test process, which the test closes itself. `cli` gives node no
 *   time limit, as node would end a late child with a signal; `afterEach` checks that each child has ended.
 *   Broken copies never run these.
 * - `[blocked]` tests only read this file's text.
 * - No test here starts a program through the script, or signals anything: `process.kill` is blocked in this file,
 *   and the script never signals for a stack entry.
 *
 * The real state folder (`~/.saen-kit`) is only read, after every test, and nothing in it may name a temporary
 * folder of this file (tests/fixtures/kit/real-state.mjs).
 */
import { describe, it, expect, afterAll, afterEach, beforeAll } from 'vitest'
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import nodeProcess from 'node:process'
import { pathToFileURL } from 'node:url'
import { REAL_STATE, tracesOf } from '../fixtures/kit/real-state.mjs'

const REPO = join(__dirname, '..', '..')
const SCRIPT = join(REPO, 'kit', 'core', '.saen', 'run-ledger.mjs')
const LEDGER = 'run-ledger.jsonl'
const USAGE = /^run-ledger: the arguments are missing, unknown or badly shaped\nusage: node \.saen\/run-ledger\.mjs run --story S [^]*report \[--older-than-hours H\] \[--all\]\n.*db-up --story S \[--port P\]\n$/


// ── safety ───────────────────────────────────────────────────────────────────

const kills = []
const blockedKill = ((...args) => {
  kills.push(args)
  throw new Error('process.kill is blocked in these tests')
})
nodeProcess.kill = blockedKill
afterEach(() => expect(kills.splice(0), 'nothing reaches process.kill').toEqual([]))

// The real folder is the user's own and can change while the tests run: only what belongs to this file counts.
afterEach(() => expect(tracesOf(REAL_STATE, scratch), "nothing in the real state folder is this file's").toEqual([]))

const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
function temp() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-run-ledger-stacks-')))
  scratch.push(dir)
  return dir
}
/** Throws unless the state folder is inside a temp folder of this file, and clear of the real one. */
function checkState(state) {
  const inside = scratch.some((dir) => state.startsWith(`${dir}/`))
  if (!isAbsolute(state) || !inside || resolve(state).startsWith(REAL_STATE)) throw new Error(`refused: state folder ${state}`)
  return state
}

let api
let killAtLoad
beforeAll(async () => {
  killAtLoad = nodeProcess.kill
  api = (await import(/* @vite-ignore */ pathToFileURL(SCRIPT).href))
})

// ── repos ────────────────────────────────────────────────────────────────────

const HOME = temp()
const ENV = { PATH: nodeProcess.env.PATH ?? '', HOME, XDG_CONFIG_HOME: HOME, TMPDIR: tmpdir() }
function git(dir, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...ENV, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}
/** A git repo with these settings; by default the switch is on. */
function repo(settings = {}, dir = join(temp(), 'main')) {
  mkdirSync(dir)
  git(dir, 'init', '-q', '-b', 'main')
  mkdirSync(join(dir, '.saen'))
  const text = typeof settings === 'string' ? settings : JSON.stringify({ optIn: { runLedger: true }, ...settings })
  writeFileSync(join(dir, '.saen', 'process.json'), text)
  return dir
}
const repoOf = (dir) => join(dir, '.git')

// ── the made-up system ───────────────────────────────────────────────────────

const CALLER = 900
const BOOT = '0f0e0d0c-1111-2222-3333-444455556666'
const OTHER_BOOT = '0f0e0d0c-9999-2222-3333-444455556666'
const UPTIME = 10_000_000 // seconds, more than any age here
const fsError = (code) => Object.assign(new Error(code), { code })
const hex = (port) => port.toString(16).toUpperCase().padStart(4, '0')


/**
 * A made-up system, as Linux's /proc files or macOS's tools give it. Nothing real is read, started or signalled:
 * `signal` and `start` only write down the call. `outside` are ports held by a process of another user, such as
 * the container service's own.
 */
class World {
  pid = CALLER
  uid = nodeProcess.getuid?.() ?? 1000
  dir
  state
  boot = BOOT
  outside = []
  stdout = ''
  stderr = ''
  signals = []
  started = []
  procs = new Map()
  /** Changes what one read gives: text, or an error to throw. undefined leaves it as it is. */
  patch = () => undefined

  constructor(
    platform = 'linux',
    settings = {},
  ) { this.platform = platform
    this.dir = repo(settings)
    this.state = join(temp(), 'state')
    this.add({ pid: 1, parent: 0, uid: 0, name: 'init', hours: 300 })
    this.add({ pid: 800, parent: 1, name: 'shell', hours: 300 })
    this.add({ pid: CALLER, parent: 800, name: 'node', hours: 0 })
  }
  add(p) {
    const made = { parent: 1, group: p.pid, uid: this.uid, name: 'node', hours: 1, cwd: '/', ports: [], ended: false, ...p }
    this.procs.set(p.pid, made)
    return made
  }
  startOf(p) {
    return this.platform === 'darwin' ? `Mon Nov 30 17:00:${String(p.pid % 60).padStart(2, '0')} 2026` : String(Math.round((UPTIME - p.hours * 3600) * 100))
  }

  cwd = () => this.dir
  home = () => {
    throw new Error('the fixture has no home')
  }
  stateDir = () => checkState(this.state)
  clock = 0
  now = () => this.clock
  sleep = async (ms) => {
    this.clock += ms // only the stop rule of a `run` entry waits
    if (this.clock > 60_000) throw new Error('the script has waited for more than a minute')
  }
  out = (text) => void (this.stdout += text)
  err = (text) => void (this.stderr += text)
  start = (...call) => void this.started.push(call)
  signal = (...args) => void this.signals.push(args)
  docker = () => ({ status: 0, text: '' }) // no container here is labelled with a story (story 104.5)
  hook = () => {
    throw new Error('the fixture runs no hook')
  }

  read(what, make) {
    const patched = this.patch(what)
    if (patched instanceof Error) throw patched
    return patched ?? make()
  }
  readFile = (path) => Buffer.from(this.read(path, () => this.linuxFile(path)), 'utf8') // as a real system: UTF-8 bytes
  linuxFile(path) {
    if (path === '/proc/sys/kernel/random/boot_id' && this.boot !== null) return `${this.boot}\n`
    if (path === '/proc/uptime') return `${UPTIME}.25 123.5\n`
    if (path === '/proc/meminfo') return 'MemTotal:       1000 kB\nSwapTotal:     4194304 kB\nSwapFree:      3145728 kB\n'
    const [, pid, file] = /^\/proc\/(\d+)\/(.+)$/.exec(path) ?? []
    const p = this.procs.get(Number(pid))
    if (!p) throw fsError('ENOENT')
    if (file === 'stat') return `${p.pid} (${p.name}) ${p.ended ? 'Z' : 'S'} ${p.parent} ${p.group} ${p.group} 0 -1 4194304 9 9 0 0 9 9 0 0 20 0 1 0 ${this.startOf(p)} 999 99 1844\n`
    if (file === 'status') return `Name:\tx\nUid:\t${p.uid}\t${p.uid}\t${p.uid}\t${p.uid}\n`
    if (file === 'cmdline') return `${p.name}\0--token\0${SECRET}\0`
    const head = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode'
    const row = (port, state, inode) =>
      `   0: 0100007F:${hex(port)} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1 0000 100 0 0 10 0`
    if (file === 'net/tcp') {
      const held = [...this.procs.values()].flatMap((q) => q.ports).map((port) => row(port, '0A', 70000 + port))
      const outside = this.outside.map((port) => row(port, '0A', 60000 + port))
      return [head, ...held, ...outside, row(7777, '01', 99), ''].join('\n')
    }
    if (/^net\/(tcp6|udp|udp6)$/.test(file)) return `${head}\n`
    throw fsError('ENOENT')
  }
  readDir = (path) =>
    this.read(path, () => {
      if (path === '/proc') return ['self', 'cpuinfo', ...this.procs.keys()].join('\n')
      const p = this.procs.get(Number(/^\/proc\/(\d+)\/fd$/.exec(path)?.[1]))
      if (!p) throw fsError('ENOENT')
      return ['0', ...p.ports.map((_, i) => String(i + 1))].join('\n')
    }).split('\n')
  readLink = (path) =>
    this.read(path, () => {
      if (path === '/proc/self') return String(this.pid)
      const [, pid, rest] = /^\/proc\/(\d+)\/(cwd|fd\/\d+)$/.exec(path) ?? []
      const p = this.procs.get(Number(pid))
      if (!p) throw fsError('ENOENT')
      if (rest === 'cwd') {
        if (p.cwd === null) throw fsError('EACCES')
        return p.cwd
      }
      const fd = Number(rest.slice(3))
      return fd === 0 ? '/dev/null' : `socket:[${70000 + p.ports[fd - 1]}]`
    })

  // macOS: each tool is a child of the caller
  tool = (file, args) => {
    if (this.platform !== 'darwin') throw new Error('Linux facts come from /proc')
    const patched = this.patch(`${file} ${args.join(' ')}`)
    if (patched instanceof Error) return null
    if (patched !== undefined) return { pid: 6000, text: patched }
    return { pid: 6000, text: Buffer.from(this.macTool(file, args), 'utf8').toString('latin1') } // as SYSTEM.tool gives it
  }
  macTool(file, args) {
    if (file === '/usr/sbin/sysctl') return args[1] === 'vm.swapusage' ? 'total = 4096.00M  used = 1024.00M  free = 3072.00M  (encrypted)\n' : `${this.boot}\n`
    if (file === '/usr/sbin/netstat') {
      const held = [...this.procs.values()].flatMap((q) => q.ports).concat(this.outside)
      const title = 'Active Internet connections (including servers)\nProto Recv-Q Send-Q  Local Address          Foreign Address        (state)    \n'
      if (args.includes('udp')) return `${title}udp4       0      0  *.5353                 *.*                               \n`
      const rows = held.map((port) => `tcp4       0      0  127.0.0.1.${port}         *.*                    LISTEN     \n`)
      return `${title}${rows.join('')}tcp4       0      0  10.0.0.1.7777          10.0.0.2.443           ESTABLISHED\n`
    }
    const of = this.procs.get(Number(args[args.indexOf('-p') + 1]))
    if (file === '/usr/sbin/lsof') {
      if (!of) throw new Error('no such process')
      if (args.includes('cwd')) return of.cwd === null ? '' : `p${of.pid}\nfcwd\nn${of.cwd}\n`
      return `p${of.pid}\nfcwd\ntDIR\nn/\n${of.ports.map((port, i) => `f${i + 5}\ntIPv4\nPTCP\nn127.0.0.1:${port}\n`).join('')}`
    }
    if (file !== '/bin/ps') throw new Error(`the script may not start ${file}`)
    if (args.includes('ucomm=')) return of ? `${of.name}\n` : ''
    const ps = { pid: 6000, parent: this.pid, group: this.procs.get(this.pid)?.group ?? 0, uid: this.uid, hours: 0, ended: false }
    const etime = args.includes('etime=')
    return [...this.procs.values(), ps]
      .map((p) => {
        const ids = [p.pid, p.parent, p.group, p.uid, p.uid].map((n) => String(n).padStart(5)).join(' ')
        const h = Math.floor(p.hours)
        const age = `${Math.floor(h / 24)}-${String(h % 24).padStart(2, '0')}:00:00`
        return `${ids} ${p.ended ? 'Z+' : 'Ss'}   ${etime ? age : p.ended ? '-' : this.startOf(p)}\n`
      })
      .join('')
  }
}
const BOTH = [['linux'], ['darwin']]
const SECRET = 'tok-5ecret' // it stands for a token in a process's arguments: nothing may show it

/**
 * `finish` prints one line about containers (story 104.5): the two labels a container must carry when docker answers,
 * or that docker is not available. It is tested in process-kit-story-db.test.mjs; here its shape is checked, and it
 * is taken out, so these tests read as before whether or not this computer has docker.
 */
const CONTAINERS_LINE = /^containers: (?:label saen\.repo=[A-Za-z0-9._-]+ and saen\.story=[A-Za-z0-9._-]+|docker not available(?: \([^)\n]*\))?)\n/m
const withoutContainers = (text) => text.replace(CONTAINERS_LINE, '') // only finish prints it
/** Runs a command on a made-up system: its exit code and what it printed, without the line that names the folder. */
async function command(w, args) {
  w.stdout = w.stderr = ''
  const status = await api.main(args, w)
  const first = `state folder: ${w.state}\n`
  const stdout = w.stdout.startsWith(first) ? w.stdout.slice(first.length) : w.stdout
  expect(w.stdout + w.stderr, 'no argument is ever shown').not.toContain(SECRET)
  return { status, stdout: withoutContainers(stdout), stderr: w.stderr }
}
const ledger = (w) => (existsSync(join(w.state, LEDGER)) ? readFileSync(join(w.state, LEDGER), 'utf8') : null)
const lines = (w) => (ledger(w) ?? '').split('\n').slice(0, -1).map((text) => JSON.parse(text))
const id = (story, stack) => `${story}-${stack}`
/** Adds a stack entry, as register writes it, without asking register. */
function stackEntry(w, story, stack, ports, change = {}) {
  mkdirSync(w.state, { recursive: true, mode: 0o700 })
  const entry = { id: id(story, stack), repo: repoOf(w.dir), story, kind: 'db', pid: null, group: null, bootId: BOOT, start: null, program: null, ports, stack, at: 'x', ...change }
  appendFileSync(join(w.state, LEDGER), `${JSON.stringify(entry)}\n`, { mode: 0o600 })
  return entry.id
}
const REGISTER = ['register', '--story', '99.17', '--kind', 'db', '--stack', 'db', '--port', '8080', '--port', '5432']
const FINISH = (story = '99.17') => ['finish', '--story', story]
const END = (n) => (n === 0 ? '0 left running (state folder overridden)\n' : `not done: left running: ${n} (registered stacks, see above) (state folder overridden)\n`)

// ── DW-1 ─────────────────────────────────────────────────────────────────────

describe('usage', () => {
  const R = (...more) => ['register', '--story', 'A', '--kind', 'db', '--stack', 'db', ...more]
  const BAD = [
    ['register'],
    ['register', '--kind', 'db', '--stack', 'db', '--port', '1'],
    ['register', '--story', 'A', '--stack', 'db', '--port', '1'],
    ['register', '--story', 'A', '--kind', 'db', '--port', '1'],
    R(),
    R('--port'),
    ...['0', '65536', '08', '-1', '1.5', '', ' 1', '1 '].map((port) => R('--port', port)),
    R('--port', '1', '--port', '1'),
    R('--port', '1', '--story', 'B'),
    R('--port', '1', '--log', 'x'),
    R('--port', '1', '--', 'docker'),
    ...['-x', 'a;b', '$(x)', "a'b", 'a|b', 'a\nb', 'a\n', 'x'.repeat(65), '', '.a'].map((stack) => [
      'register', '--story', 'A', '--kind', 'db', '--stack', stack, '--port', '1',
    ]),
    ['report', '--older-than-hours'],
    ...['-1', '1.5', 'x', '01', '1000000', ''].map((hours) => ['report', '--older-than-hours', hours]),
    ['report', '--older-than-hours', '1', '--older-than-hours', '2'],
    ['report', '--all', '--all'],
    ['report', '--all', 'yes'],
    ['report', '--story', 'A'],
    ['report', '--', 'x'],
  ]
  it.each(BAD.map((args) => [JSON.stringify(args), args]))('[fixture] %s exits 2 with the usage, and writes nothing', async (_name, args) => {
    const w = new World()
    expect(await command(w, args)).toEqual({ status: 2, stdout: '', stderr: expect.stringMatching(USAGE) })
    expect([existsSync(w.state), w.signals, w.started]).toEqual([false, [], []])
  })

  it.each(BOTH)('[fixture] %s: the longest id, the ports 1 and 65535, and the options in any order are taken', async (platform) => {
    const w = new World(platform)
    const stack = `a${'b'.repeat(63)}`
    const args = ['register', '--port', '65535', '--stack', stack, '--kind', 'k', '--port', '1', '--story', 'A']
    expect(await command(w, args)).toEqual({ status: 0, stdout: `registered: stack ${stack} 1,65535\n`, stderr: '' })
    const [entry] = lines(w)
    expect(Object.keys(entry)).toEqual(['id', 'repo', 'story', 'kind', 'pid', 'group', 'bootId', 'start', 'program', 'ports', 'stack', 'at'])
    expect(entry).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/), repo: realpathSync(repoOf(w.dir)), story: 'A', kind: 'k', pid: null, group: null,
      bootId: BOOT, start: null, program: null, ports: [1, 65535], stack, at: expect.any(String),
    })
    for (const hours of [['0'], ['999999'], []]) {
      const report = await command(w, ['report', '--all', ...(hours.length ? ['--older-than-hours', ...hours] : [])])
      expect(report.status, hours.join()).toBe(0)
    }
  })

  const OFF = [
    ['the switch is off', { optIn: { runLedger: false } }, 'run-ledger: optIn.runLedger is off, so nothing was done\n'],
    ['the switch is missing', '{}', 'run-ledger: optIn.runLedger is off, so nothing was done\n'],
    ['the settings are in error', '{"optIn": {"runLedger": "yes"}}', 'run-ledger: the settings are in error, so nothing was done\n'],
  ]
  it.each(OFF)('[fixture] %s: register exits 3 and writes nothing; report still works', async (_name, settings, said) => {
    const w = new World('linux', settings)
    w.outside = [5432]
    const ran = await command(w, REGISTER)
    expect([ran.status, ran.stdout, ran.stderr.endsWith(said)]).toEqual([3, '', true])
    expect(existsSync(w.state)).toBe(false)
    const report = await command(w, ['report'])
    expect(report.status).toBe(0)
    expect(report.stdout).toContain('open entries, this repo:\n  none\nstanding services:\n')
    expect(report.stdout).toMatch(settings === OFF[2][1] ? /\n {2}not known: the settings are in error\n/ : /\n {2}none\n/)
    expect([existsSync(w.state), w.signals, w.started]).toEqual([false, [], []])
  })

  it.each([['win32'], ['freebsd']])('[fixture] on %s, register and report exit 3 and write nothing', async (platform) => {
    for (const args of [REGISTER, ['report']]) {
      const w = new World(platform)
      expect(await command(w, args)).toEqual({ status: 3, stdout: '', stderr: `run-ledger: not supported on ${platform}\n` })
      expect(existsSync(w.state)).toBe(false)
    }
  })
})

// ── DW-2 ─────────────────────────────────────────────────────────────────────

const REFUSED = (why) => `run-ledger: ${why}, so nothing was registered\n`
describe('register first', () => {
  it.each(BOTH)('[fixture] %s: free ports are registered', async (platform) => {
    const w = new World(platform)
    w.outside = [3000]
    expect(await command(w, REGISTER)).toEqual({ status: 0, stdout: 'registered: stack db 5432,8080\n', stderr: '' })
    expect(lines(w)).toMatchObject([{ story: '99.17', stack: 'db', ports: [5432, 8080], pid: null }])
  })

  const BUSY = [
    ['held by another user', (w) => void (w.outside = [8080])],
    ['held by this user', (w) => void w.add({ pid: 300, ports: [5432] })],
  ]
  it.each(BOTH.flatMap(([p]) => BUSY.map(([name, act]) => [p, name, act])))('[fixture] %s: a port %s is refused', async (platform, _name, act) => {
    const w = new World(platform)
    act(w)
    const ran = await command(w, REGISTER)
    expect(ran.status).toBe(3)
    expect(ran.stderr).toMatch(/^run-ledger: port (5432|8080) is already listening: register a stack before it starts, so nothing was registered\n$/)
    expect(existsSync(w.state)).toBe(false)
  })

  const UNREAD = [
    ['linux', 'tcp cannot be read', (w) => (w.patch = (what) => (what === '/proc/900/net/tcp' ? fsError('EACCES') : undefined))],
    ['linux', 'udp6 cannot be read', (w) => (w.patch = (what) => (what === '/proc/900/net/udp6' ? fsError('EACCES') : undefined))],
    ['linux', 'a row is odd', (w) => (w.patch = (what) => (what === '/proc/900/net/udp' ? '  sl  local_address rem\n   0: odd\n' : undefined))],
    ['linux', 'the head is odd', (w) => (w.patch = (what) => (what === '/proc/900/net/tcp' ? 'x\n' : undefined))],
    ['darwin', 'netstat fails', (w) => (w.patch = (what) => (what.startsWith('/usr/sbin/netstat') ? new Error('x') : undefined))],
    ['darwin', 'netstat prints nothing', (w) => (w.patch = (what) => (what.startsWith('/usr/sbin/netstat') ? '' : undefined))],
    ['darwin', 'a row is odd', (w) => (w.patch = (what) => (what.endsWith('tcp') ? 'Active Internet connections\nProto x\ntcp4 odd\n' : undefined))],
    ['darwin', 'a udp row is tcp', (w) => (w.patch = (what) => (what.endsWith('udp') ? 'Active Internet connections\nProto x\ntcp4 0 0 *.1 *.* LISTEN\n' : undefined))],
  ]
  it.each(UNREAD)('[fixture] %s: ports that cannot be checked (%s) are refused', async (platform, _name, act) => {
    const w = new World(platform)
    act(w)
    expect(await command(w, REGISTER)).toEqual({ status: 3, stdout: '', stderr: REFUSED('the ports cannot be checked') })
    expect(existsSync(w.state)).toBe(false)
  })

  it('[fixture] a missing tcp6 file is a system without IPv6, and an outgoing connection does not listen', async () => {
    const w = new World()
    w.patch = (what) => (what === '/proc/900/net/tcp6' ? fsError('ENOENT') : undefined)
    expect((await command(w, [...REGISTER.slice(0, -4), '--port', '7777'])).status).toBe(0)
  })

  const STANDING = [
    ['a port', { port: 8080, name: 'api' }],
    ['the stack id', { port: 9999, name: 'api', stack: 'db' }],
  ]
  it.each(STANDING)('[fixture] %s in standingServices is refused, free or not, and also for a join', async (_name, service) => {
    const w = new World('linux', { standingServices: [service] })
    const said = REFUSED(`the stack or one of its ports is the standing service api (port ${service.port})`)
    expect(await command(w, REGISTER)).toEqual({ status: 3, stdout: '', stderr: said })
    stackEntry(w, 'A', 'db', [5432, 8080])
    const before = ledger(w)
    expect(await command(w, REGISTER)).toEqual({ status: 3, stdout: '', stderr: said })
    expect(ledger(w)).toBe(before)
  })

  it.each(BOTH)('[fixture] %s: joining needs the same repo, boot, stack id and every port', async (platform) => {
    const w = new World(platform)
    w.outside = [5432, 8080]
    const other = repo()
    stackEntry(w, 'A', 'db', [5432], {})
    stackEntry(w, 'B', 'db', [5432, 8080, 9000])
    stackEntry(w, 'C', 'other', [5432, 8080])
    stackEntry(w, 'D', 'db', [5432, 8080], { repo: repoOf(other) })
    stackEntry(w, 'E', 'db', [5432, 8080], { bootId: OTHER_BOOT })
    const closed = stackEntry(w, 'F', 'db', [5432, 8080])
    appendFileSync(join(w.state, LEDGER), `${JSON.stringify({ closed })}\n`)
    const before = ledger(w)
    expect((await command(w, REGISTER)).status).toBe(3)
    expect(ledger(w)).toBe(before)
    stackEntry(w, 'G', 'db', [8080, 5432])
    expect(await command(w, REGISTER)).toEqual({ status: 0, stdout: 'registered: stack db 5432,8080, shared with G\n', stderr: '' })
    expect(lines(w).at(-1)).toMatchObject({ story: '99.17', stack: 'db', ports: [5432, 8080], bootId: BOOT })
  })

  it('[fixture] a boot id that cannot be read is refused', async () => {
    const w = new World()
    w.boot = null
    expect(await command(w, REGISTER)).toEqual({ status: 3, stdout: '', stderr: REFUSED('the boot id cannot be read') })
  })

  // K2
  const AGAIN = [
    ['from this boot', {}],
    ['from before a restart', { bootId: OTHER_BOOT }],
    ['with other ports', { ports: [1] }],
    ['of another kind', { kind: 'cache' }],
  ]
  it.each(BOTH.flatMap(([p]) => AGAIN.map(([name, change]) => [p, name, change])))(
    '[fixture] %s: a second open entry of the same story and stack id is refused (K2): one %s',
    async (platform, _name, change) => {
      const w = new World(platform)
      stackEntry(w, '99.17', 'db', [5432, 8080], change)
      const before = ledger(w)
      expect(await command(w, REGISTER)).toEqual({ status: 3, stdout: '', stderr: REFUSED('story 99.17 has an open entry for stack db already') })
      expect(ledger(w)).toBe(before)
    },
  )
  const NOT_AGAIN = [
    ['closed', (w) => appendFileSync(join(w.state, LEDGER), `${JSON.stringify({ closed: id('99.17', 'db') })}\n`)],
    ['of another repo', () => {}],
  ]
  it.each(NOT_AGAIN)('[fixture] an entry of the same story and stack id that is %s does not count (K2)', async (name, act) => {
    const w = new World()
    stackEntry(w, '99.17', 'db', [5432, 8080], name === 'closed' ? {} : { repo: repoOf(repo()) })
    act(w)
    expect(await command(w, REGISTER)).toEqual({ status: 0, stdout: 'registered: stack db 5432,8080\n', stderr: '' })
  })
  it('[fixture] the same story may register another stack id, and another story may join (K2)', async () => {
    const w = new World()
    stackEntry(w, '99.17', 'cache', [6379])
    stackEntry(w, 'A', 'db', [5432, 8080])
    expect(await command(w, REGISTER)).toEqual({ status: 0, stdout: 'registered: stack db 5432,8080, shared with A\n', stderr: '' })
  })
})

// ── K1: run never starts on a standing port ──────────────────────────────────

describe('run on a standing port', () => {
  const RUN = (...ports) => ['run', '--story', '99.17', '--kind', 'db', ...ports.flatMap((port) => ['--port', port]), '--', 'docker', 'compose', 'up']
  const SAID = 'run-ledger: port 5432 is the standing service pg: start a stack with register, so nothing was started\n'
  it.each(BOTH.flatMap(([p]) => [[p, ['5432']], [p, ['8080', '5432']]]))('[fixture] %s: run with --port %j refuses, and starts and writes nothing (K1)', async (platform, ports) => {
    const w = new World(platform, { standingServices: [{ port: 5432, name: 'pg' }] })
    const log = join(w.dir, 'out.log')
    expect(await command(w, [...RUN(...ports).slice(0, -4), '--log', log, ...RUN().slice(-4)])).toEqual({ status: 3, stdout: '', stderr: SAID })
    expect([existsSync(w.state), existsSync(log), w.started, w.signals]).toEqual([false, false, [], []])
  })
  it('[fixture] a stack id alone is not a port, and a port that is not standing is started as before (K1)', async () => {
    const w = new World('linux', { standingServices: [{ port: 5432, name: 'pg', stack: 'db' }] })
    const ran = await command(w, RUN('8080'))
    expect(ran.stderr).toBe('run-ledger: the program could not be started\n') // the made-up start starts nothing
    expect([ran.status, w.started.length]).toEqual([1, 1])
  })
})

// ── DW-3 ─────────────────────────────────────────────────────────────────────

/** What finish printed for the one stack entry `db 5432`, its exit code, and whether it closed the entry. */
async function finishOne(w, story = 'A', ports = [5432]) {
  const ran = await command(w, FINISH(story))
  const closed = lines(w).some((line) => line.closed === id(story, 'db'))
  return { ...ran, closed, line: ran.stdout.split('\n')[0].replace(`db stack db ${ports.join(',')}: `, '') }
}
describe('finish', () => {
  const ROWS = [
    ['a standing port', { standingServices: [{ port: 5432, name: 'pg' }] }, (w) => void (w.outside = [5432]), 'skipped: standing service', 0, false],
    ['a standing stack id', { standingServices: [{ port: 1, name: 'pg', stack: 'db' }] }, () => {}, 'skipped: standing service', 0, false],
    ['ports that cannot be checked', {}, (w) => (w.patch = (x) => (/net\/tcp$|netstat.*tcp$/.test(x) ? fsError('EACCES') : undefined)), 'skipped: cannot check ports', 1, false],
    ['nothing listening', {}, () => {}, 'already gone', 0, true],
    ['a sharer', {}, (w) => void ((w.outside = [5432]), stackEntry(w, 'B', 'db', [5432])), 'skipped: shared with B', 0, true],
    ['a restart', {}, (w) => void ((w.outside = [5432]), (w.boot = OTHER_BOOT)), 'left running: from before a restart', 1, false],
    ['a port listening', {}, (w) => void (w.outside = [5432]), 'left running: registered by this story', 1, false],
  ]
  it.each(BOTH.flatMap(([p]) => ROWS.map((row) => [p, ...row])))('[fixture] %s: %s', async (platform, _name, settings, act, said, left, closes) => {
    const w = new World(platform, settings)
    stackEntry(w, 'A', 'db', [5432])
    act(w)
    const ran = await finishOne(w)
    expect([ran.line, ran.status, ran.closed]).toEqual([said, left, closes])
    expect(ran.stdout).toBe(`db stack db 5432: ${said}\n${END(left)}`)
    expect([w.signals, w.started]).toEqual([[], []])
    const caller = w.procs.get(CALLER)
    expect(lines(w)).toContainEqual({ finishing: id('A', 'db'), pid: CALLER, bootId: w.boot, start: w.startOf(caller) })
    if (!closes) expect((await finishOne(w)).line, 'the entry is still open').toBe(said)
  })

  const ORDER = [
    ['standing before cannot check', { standingServices: [{ port: 5432, name: 'pg' }] }, (w) => (w.patch = (x) => (/net\/tcp$/.test(x) ? fsError('EACCES') : undefined)), 'skipped: standing service'],
    ['cannot check before shared', {}, (w) => void (stackEntry(w, 'B', 'db', [5432]), (w.patch = (x) => (/net\/tcp$/.test(x) ? fsError('EACCES') : undefined))), 'skipped: cannot check ports'],
    ['gone before shared', {}, (w) => void stackEntry(w, 'B', 'db', [5432]), 'already gone'],
    ['shared before a restart', {}, (w) => void ((w.outside = [5432]), (w.boot = OTHER_BOOT), stackEntry(w, 'B', 'db', [5432], { bootId: OTHER_BOOT })), 'skipped: shared with B'],
    ['only one port of two listening', {}, (w) => void (w.outside = [5432]), 'left running: registered by this story'],
    ['a sharer in another repo', {}, (w) => void ((w.outside = [5432]), stackEntry(w, 'B', 'db', [5432], { repo: repoOf(repo()) })), 'left running: registered by this story'],
    ['a sharer from another boot', {}, (w) => void ((w.outside = [5432]), stackEntry(w, 'B', 'db', [5432], { bootId: OTHER_BOOT })), 'left running: registered by this story'],
    ['a sharer with other ports', {}, (w) => void ((w.outside = [5432]), stackEntry(w, 'B', 'db', [5432, 1])), 'left running: registered by this story'],
    ['a sharer with another stack id', {}, (w) => void ((w.outside = [5432]), stackEntry(w, 'B', 'dbx', [5432])), 'left running: registered by this story'],
    ['a second entry of the same story', {}, (w) => void ((w.outside = [5432]), stackEntry(w, 'A', 'db2', [5432], { stack: 'db' })), 'left running: registered by this story'],
  ]
  it.each(ORDER)('[fixture] the first row that fits decides: %s', async (name, settings, act, said) => {
    const w = new World('linux', settings)
    const ports = name.startsWith('only') ? [1, 5432] : [5432]
    stackEntry(w, 'A', 'db', ports)
    act(w)
    expect((await finishOne(w, 'A', ports)).line).toBe(said)
  })

  it('[fixture] a stack entry and a run entry: only the run entry is stopped, and the stack is reported', async () => {
    const w = new World()
    w.add({ pid: 100, ports: [5432] })
    stackEntry(w, 'A', 'db', [5432])
    const start = w.startOf(w.procs.get(100))
    const run = { id: 'run-1', repo: repoOf(w.dir), story: 'A', kind: 'server', pid: 100, group: 100, bootId: BOOT, start, program: 'node', ports: [], stack: null, at: 'x' }
    appendFileSync(join(w.state, LEDGER), `${JSON.stringify(run)}\n`)
    w.signal = (pid, name) => void (w.signals.push([pid, name]), w.procs.delete(pid))
    const ran = await command(w, FINISH('A'))
    expect(ran.stdout).toBe(`db stack db 5432: left running: registered by this story\nserver node 100: stopped\n${END(1)}`)
    expect(w.signals).toEqual([[100, 'SIGTERM']])
  })

  it('[fixture] a stack left running beside an entry that fails: the last line points to the errors', async () => {
    const w = new World()
    const start = w.startOf(w.add({ pid: 100, ports: [5432] }))
    stackEntry(w, 'A', 'db', [5432])
    const run = { id: 'run-1', repo: repoOf(w.dir), story: 'A', kind: 'server', pid: 100, group: 101, bootId: BOOT, start, program: 'node', ports: [], stack: null, at: 'x' }
    appendFileSync(join(w.state, LEDGER), `${JSON.stringify(run)}\n`)
    const ran = await command(w, FINISH('A'))
    const refused = 'server node 100: skipped: refused (this is not a group leader that can be stopped)'
    const end = 'not done: see the errors above; left running: 1 (state folder overridden)'
    expect(ran).toEqual({ status: 1, stdout: `db stack db 5432: left running: registered by this story\n${refused}\n${end}\n`, stderr: '' })
    expect(w.signals).toEqual([])
  })
})

// ── DW-6 ─────────────────────────────────────────────────────────────────────

/** Names, types, modes, sizes, times, inodes and the bytes' hash of all in a folder: any change shows here. */
function picture(dir) {
  return ['', ...readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()].map((name) => {
    const stat = lstatSync(join(dir, name), { bigint: true })
    const bytes = stat.isFile() ? createHash('sha256').update(readFileSync(join(dir, name))).digest('hex') : ''
    return [name, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs, stat.ino, bytes].join(' ')
  })
}
/** Adds a `run` entry for a made-up process, as run writes it. */
function runEntry(w, story, p, change = {}) {
  mkdirSync(w.state, { recursive: true, mode: 0o700 })
  const entry = { id: `run-${p.pid}`, repo: repoOf(w.dir), story, kind: 'server', pid: p.pid, group: p.group, bootId: BOOT, start: w.startOf(p), program: 'vite', ports: [], stack: null, at: 'x', ...change }
  appendFileSync(join(w.state, LEDGER), `${JSON.stringify(entry)}\n`, { mode: 0o600 })
}
const SERVICES = { standingServices: [{ port: 6379, name: 'cache' }, { port: 8080, name: 'api', stack: 'web' }] }

describe('report', () => {
  function made(platform) {
    const w = new World(platform, SERVICES)
    w.outside = [8080, 5432]
    runEntry(w, 'A', w.add({ pid: 100, hours: 2 }))
    stackEntry(w, 'B', 'db', [5432])
    stackEntry(w, 'C', 'old', [7000], { bootId: OTHER_BOOT })
    stackEntry(w, 'D', 'db', [5432], { repo: repoOf(repo()) })
    const closed = stackEntry(w, 'E', 'gone', [9000])
    appendFileSync(join(w.state, LEDGER), `${JSON.stringify({ closed })}\nnot json\n`)
    w.add({ pid: 400, hours: 30, name: 'esbuild', cwd: join(w.dir, 'packages', 'web') })
    return w
  }
  const OPEN = ['  A server vite 100: up', '  B db stack db 5432: up', '  C db stack old 7000: down, from before a restart']
  const REST = ['bad lines skipped: 1', 'standing services:', '  cache 6379: down', '  api 8080 stack web: up', 'leftover: 400 esbuild, 30 hours old, in main/packages/web', 'swap used: 1024 MiB', '']
  it.each(BOTH)('[fixture] %s: it shows open entries, standing services, leftovers and swap, and changes nothing', async (platform) => {
    const w = made(platform)
    const before = [picture(w.state), picture(w.dir)]
    expect(await command(w, ['report'])).toEqual({ status: 0, stdout: ['open entries, this repo:', ...OPEN, ...REST].join('\n'), stderr: '' })
    const all = ['open entries, every repo:', ...OPEN, '  D db stack db 5432 (repo main): up', ...REST]
    expect(await command(w, ['report', '--all', '--older-than-hours', '0'])).toEqual({ status: 0, stdout: all.join('\n'), stderr: '' })
    expect([picture(w.state), picture(w.dir)], 'the state folder and the repo are as they were').toEqual(before)
    expect([w.signals, w.started]).toEqual([[], []])
  })

  it.each(BOTH)('[fixture] %s: names and folders are escaped, folders are relative to their root, and no argument or full path is shown', async (platform) => {
    const w = new World(platform)
    const [rlo, lri, rlm] = [0x202e, 0x2066, 0x200f].map((code) => String.fromCharCode(code)) // direction marks
    runEntry(w, 'A', w.add({ pid: 100, hours: 2 }), { program: `vi\u001b[2Jte${rlo}` })
    w.add({ pid: 400, hours: 30, name: `es\u0007b${lri}`, cwd: join(w.dir, 'a\u001bb', `c${rlm}d`) })
    const ran = await command(w, ['report']) // command() also checks that no argument (SECRET) is shown
    expect(ran.stdout).toContain('\n  A server vi\\x1b[2Jte\\u202e 100: up\n')
    expect(ran.stdout).toContain('\nleftover: 400 es\\x07b\\u2066, 30 hours old, in main/a\\x1bb/c\\u200fd\n')
    const hidden = [...ran.stdout].filter((c) => c !== '\n' && api.safeText(c) !== c)
    expect(hidden, 'nothing is left that the script would escape').toEqual([])
    for (const path of [w.dir, dirname(w.dir), userInfo().homedir]) expect(ran.stdout).not.toContain(`${path}/`)
  })

  it('[fixture] with the settings in error, leftovers say that the standing services are not known', async () => {
    const w = new World('linux', '{"optIn": {"runLedger": "yes"}}')
    w.add({ pid: 400, hours: 30, cwd: w.dir })
    const ran = await command(w, ['report'])
    expect([ran.status, ran.stdout]).toEqual([0, expect.stringContaining('\nleftover: 400 node, 30 hours old, in main; standing services are not known\n')])
  })

  it.each([
    ['the processes', (w) => (w.patch = (x) => (x === '/proc/uptime' ? fsError('EACCES') : undefined)), 'leftovers: cannot read the processes'],
    ['a working folder', (w) => void w.add({ pid: 400, hours: 30, cwd: null }), 'leftovers: the working folder of 1 process(es) cannot be read'],
    ['the swap', (w) => (w.patch = (x) => (x === '/proc/meminfo' ? 'x\n' : undefined)), 'swap used: cannot read'],
  ])('[fixture] when %s cannot be read, it says so', async (_name, act, said) => {
    const w = new World()
    act(w)
    const ran = await command(w, ['report'])
    expect([ran.status, ran.stdout.split('\n')]).toEqual([0, expect.arrayContaining([said])])
  })
})

// ── DW-7 ─────────────────────────────────────────────────────────────────────

const leftLines = (stdout) => stdout.split('\n').filter((line) => line.startsWith('leftover'))
describe('leftovers', () => {
  it.each(BOTH)('[fixture] %s: a parent of PID 1 counts, and on Linux one of this user\'s systemd too; no other parent does', async (platform) => {
    const w = new World(platform)
    const here = { hours: 30, cwd: w.dir }
    w.add({ pid: 500, name: 'systemd', hours: 300, cwd: w.dir }) // this user's service manager: never a leftover itself
    w.add({ pid: 501, name: 'systemd', hours: 300, uid: 0 }) // root's
    w.add({ pid: 502, name: 'systemd', hours: 300, parent: 800 }) // not a child of PID 1
    w.add({ pid: 401, ...here })
    w.add({ pid: 402, parent: 500, ...here })
    w.add({ pid: 403, parent: 501, ...here })
    w.add({ pid: 404, parent: 800, ...here })
    w.add({ pid: 405, parent: 502, ...here })
    // macOS has no systemd: there a process of that name is an ordinary one, and its children do not count
    const expected = platform === 'linux' ? ['401', '402'] : ['500', '401']
    const said = (pid) => `leftover: ${pid} ${pid === '500' ? 'systemd, 300' : 'node, 30'} hours old, in main`
    expect(leftLines((await command(w, ['report'])).stdout)).toEqual(expected.map(said))
  })

  it.each(BOTH)('[fixture] %s: a deleted working folder, a worktree outside worktreeRoot, and worktreeRoot count; other folders do not', async (platform) => {
    const w = new World(platform, { worktreeRoot: '../wts' })
    const outside = join(temp(), 'elsewhere')
    mkdirSync(join(dirname(w.dir), 'wts', 'x'), { recursive: true })
    git(w.dir, 'commit', '-q', '--allow-empty', '-m', 'one')
    git(w.dir, 'worktree', 'add', '-q', '-b', 'wt1', join(outside, 'wt1'))
    w.add({ pid: 401, hours: 30, cwd: `${join(w.dir, 'gone')}${platform === 'linux' ? ' (deleted)' : ''}` }) // Linux's ending only
    w.add({ pid: 402, hours: 30, cwd: join(outside, 'wt1', 'src') })
    w.add({ pid: 403, hours: 30, cwd: join(dirname(w.dir), 'wts', 'x') })
    w.add({ pid: 404, hours: 30, cwd: join(dirname(w.dir), 'other') })
    w.add({ pid: 405, hours: 30, cwd: `${w.dir}x` }) // a name that starts like a root is not inside it
    expect(leftLines((await command(w, ['report'])).stdout)).toEqual([
      'leftover: 401 node, 30 hours old, in main/gone',
      'leftover: 402 node, 30 hours old, in wt1/src',
      'leftover: 403 node, 30 hours old, in wts/x',
    ])
  })

  it.each(BOTH)('[fixture] %s: the age, an open entry\'s group, a standing port, an ended process and the caller decide', async (platform) => {
    const w = new World(platform, SERVICES)
    const here = { hours: 30, cwd: w.dir }
    runEntry(w, 'A', w.add({ pid: 100, ...here }))
    runEntry(w, 'B', w.add({ pid: 101, ...here }), { bootId: OTHER_BOOT })
    w.add({ pid: 420, hours: 23, cwd: w.dir })
    w.add({ pid: 421, group: 100, ...here })
    w.add({ pid: 422, group: 101, ...here })
    w.add({ pid: 423, ports: [6379], ...here })
    w.add({ pid: 424, ended: true, ...here })
    ;(w.procs.get(CALLER)).cwd = w.dir
    ;(w.procs.get(800)).cwd = w.dir // the caller's parent, a child of PID 1
    expect(leftLines((await command(w, ['report'])).stdout)).toEqual([
      'leftover: 101 node, 30 hours old, in main',
      'leftover: 422 node, 30 hours old, in main',
    ])
    expect(leftLines((await command(w, ['report', '--older-than-hours', '0'])).stdout)).toEqual([
      'leftover: 101 node, 30 hours old, in main',
      'leftover: 420 node, 23 hours old, in main',
      'leftover: 422 node, 30 hours old, in main',
    ])
    expect(leftLines((await command(w, ['report', '--older-than-hours', '31'])).stdout)).toEqual(['leftovers: none'])
  })

  it.each(BOTH)('[fixture] %s: the 2026-11-24 case: the orphan is listed, the standing service is up, and both keep running', async (platform) => {
    const w = new World(platform, { standingServices: [{ port: 5432, name: 'pg' }] })
    w.add({ pid: 600, name: 'postgres', hours: 120, cwd: w.dir, ports: [5432] })
    w.add({ pid: 601, hours: 120, cwd: join(w.dir, 'packages', 'app') })
    runEntry(w, 'A', w.add({ pid: 100, hours: 120, cwd: w.dir }))
    w.add({ pid: 101, parent: 100, group: 100, hours: 120, cwd: w.dir })
    const ran = await command(w, ['report', '--older-than-hours', '0'])
    expect(ran.stdout.split('\n')).toEqual(expect.arrayContaining(['  pg 5432: up', 'leftover: 601 node, 120 hours old, in main/packages/app']))
    expect(leftLines(ran.stdout)).toHaveLength(1)
    expect([w.signals, w.started, [...w.procs.keys()]]).toEqual([[], [], [1, 800, CALLER, 600, 601, 100, 101]])
  })
})

// ── DW-4 ─────────────────────────────────────────────────────────────────────

describe('never stops a stack', () => {
  it.each(BOTH)('[fixture] %s: a stand-in stack of this user stays up; once the test stops it, it is already gone', async (platform) => {
    const w = new World(platform)
    expect((await command(w, REGISTER)).status).toBe(0)
    w.add({ pid: 300, ports: [5432] }) // the stack's own group, of this user, as a docker-proxy can be
    w.add({ pid: 301, parent: 300, group: 300, ports: [8080] })
    const ran = await command(w, FINISH())
    expect(ran).toEqual({ status: 1, stdout: `db stack db 5432,8080: left running: registered by this story\n${END(1)}`, stderr: '' })
    expect([w.signals, w.started, [...w.procs.keys()]]).toEqual([[], [], [1, 800, CALLER, 300, 301]])
    w.procs.delete(300)
    w.procs.delete(301)
    expect(await command(w, FINISH())).toEqual({ status: 0, stdout: `db stack db 5432,8080: already gone\n${END(0)}`, stderr: '' })
    expect([w.signals, w.started]).toEqual([[], []])
  })

  it('[fixture] an edited stack line with a pid, a bad id, no ports, a port of 0 or one twice is a bad line: nothing is read for it', async () => {
    const w = new World()
    w.add({ pid: 300, ports: [5432] })
    const changes = [{ pid: 300 }, { group: 300 }, { start: '1' }, { program: 'x' }, { stack: '-x' }, { stack: 'a;b' }, { ports: [] }, { ports: [0] }, { ports: [5432, 5432] }, { stack: 5 }]
    changes.forEach((change, i) => stackEntry(w, 'A', `db${i}`, [5432], change))
    expect(await command(w, FINISH('A'))).toEqual({ status: 0, stdout: `bad lines skipped: ${changes.length}\n${END(0)}`, stderr: '' })
    expect([w.signals, w.started]).toEqual([[], []])
  })
})

// ── DW-5 (fixture part) ──────────────────────────────────────────────────────

describe('shared and restarted', () => {
  it.each(BOTH)('[fixture] %s: of two stories that share a stack, the first is shared and the last reports it', async (platform) => {
    const w = new World(platform)
    w.outside = [5432]
    stackEntry(w, 'A', 'db', [5432])
    stackEntry(w, 'B', 'db', [5432])
    expect(await finishOne(w, 'A')).toMatchObject({ status: 0, line: 'skipped: shared with B', closed: true })
    expect((await command(w, FINISH('A'))).stdout).toBe(END(0))
    expect(await finishOne(w, 'B')).toMatchObject({ status: 1, line: 'left running: registered by this story', closed: false })
  })

  it('[fixture] an entry from before a restart, whose ports another story registered after it, is shared and closed', async () => {
    const w = new World()
    w.outside = [5432]
    stackEntry(w, 'A', 'db', [5432], { bootId: OTHER_BOOT })
    stackEntry(w, 'B', 'db', [5432])
    expect(await finishOne(w, 'A')).toMatchObject({ status: 0, line: 'skipped: shared with B', closed: true })
  })

  // A's finish wrote its line, and A's entry is still open
  const WRITER = [
    ['still runs', () => {}, 'left running: registered by this story'],
    ['cannot be read', (w) => (w.patch = (x) => (x === '/proc/950/stat' ? fsError('EACCES') : undefined)), 'left running: registered by this story'],
    ['has ended', (w) => void w.procs.delete(950), 'skipped: shared with A'],
    ['was killed: a zombie', (w) => void ((w.procs.get(950)).ended = true), 'skipped: shared with A'],
    ['is another process now', (w, line) => void (line.start = '12345'), 'skipped: shared with A'],
    ['is from another boot', (w, line) => void (line.bootId = OTHER_BOOT), 'skipped: shared with A'],
    ['wrote it for another entry', (w, line) => void (line.finishing = 'other'), 'skipped: shared with A'],
  ]
  it.each(WRITER)('[fixture] when the finish that wrote a line above this one %s', async (_name, act, said) => {
    const w = new World()
    w.outside = [5432]
    const writer = w.add({ pid: 950, parent: 800 })
    const a = stackEntry(w, 'A', 'db', [5432])
    stackEntry(w, 'B', 'db', [5432])
    const line = { finishing: a, pid: 950, bootId: BOOT, start: w.startOf(writer) }
    act(w, line)
    appendFileSync(join(w.state, LEDGER), `${JSON.stringify(line)}\n`)
    expect((await finishOne(w, 'B')).line).toBe(said)
  })

  it.each(BOTH)('[fixture] %s: when A closes its entry and ends while B checks whether it runs, B reports the stack', async (platform) => {
    const w = new World(platform)
    w.outside = [5432]
    const writer = w.add({ pid: 950, parent: 800 })
    const a = stackEntry(w, 'A', 'db', [5432])
    stackEntry(w, 'B', 'db', [5432])
    appendFileSync(join(w.state, LEDGER), `${JSON.stringify({ finishing: a, pid: 950, bootId: BOOT, start: w.startOf(writer) })}\n`)
    // A's finish said `shared with B`, as its line is above B's: it closes A's entry and ends just as B looks at it
    const ends = () => {
      // only once B's own line is there: B has read the ledger, and now reads A's writer
      if (!w.procs.has(950) || !lines(w).some((line) => line.finishing === id('B', 'db'))) return
      appendFileSync(join(w.state, LEDGER), `${JSON.stringify({ closed: a })}\n`)
      w.procs.delete(950)
    }
    w.patch = (what) => void (what === '/proc/950/stat' || what.startsWith('/bin/ps -A') ? ends() : undefined)
    expect(await finishOne(w, 'B')).toMatchObject({ status: 1, line: 'left running: registered by this story', closed: false })
  })
})

// ── [real]: the script with node, on stack entries only ──────────────────────

const STACK_KEYS = ['id', 'repo', 'story', 'kind', 'pid', 'group', 'bootId', 'start', 'program', 'ports', 'stack', 'at']
/** Why this ledger may not be given to the script, or null. Read here, not with the script's code. */
function notOnlyStacks(state) {
  const path = join(state, LEDGER)
  if (!existsSync(path)) return null
  for (const line of readFileSync(path, 'utf8').split('\n').slice(0, -1)) {
    const value = JSON.parse(line)
    const keys = Object.keys(value).join()
    if (keys === 'closed' || keys === 'finishing,pid,bootId,start') continue
    const empty = [value.pid, value.group, value.start, value.program].every((field) => field === null)
    if (keys !== STACK_KEYS.join() || typeof value.stack !== 'string' || !empty) return `not a stack entry: ${line}`
  }
  return null
}
const children = []
afterEach(() => expect(children.splice(0).filter((child) => child.exitCode === null), 'every child has ended').toEqual([]))
/** Runs register, finish or report with node, never run, and only on a ledger of stack entries. No time limit. */
async function cli(dir, state, args) {
  if (!['register', 'finish', 'report'].includes(args[0])) throw new Error(`refused: ${args[0]}`)
  const why = notOnlyStacks(checkState(state))
  if (why !== null) throw new Error(`refused: ${why}`)
  const child = spawn(nodeProcess.execPath, [SCRIPT, ...args], { cwd: dir, env: { ...ENV, SAEN_STATE_DIR: state }, stdio: ['ignore', 'pipe', 'pipe'] })
  children.push(child)
  let [stdout, stderr] = ['', '']
  child.stdout?.on('data', (data) => void (stdout += data.toString()))
  child.stderr?.on('data', (data) => void (stderr += data.toString()))
  return new Promise((done, failed) => {
    child.on('error', failed)
    child.on('close', (status) => done({ status, stdout: withoutContainers(stdout), stderr }))
  })
}
const servers = []
afterEach(async () => void (await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))))))
/** A listener in this process, on this port or a free one: the stand-in stack. */
async function listen(port = 0) {
  const server = createServer()
  servers.push(server)
  await new Promise((done, failed) => server.once('error', failed).listen(port, '127.0.0.1', done))
  return { server, port: (server.address()).port }
}
const close = (server) => new Promise((done) => server.close(done))
/** A port that was free a moment ago. */
async function freePort() {
  const { server, port } = await listen()
  await close(server)
  return port
}
const REAL_LIMIT = 60_000
const realEnd = (left) =>
  left === 0 ? `0 left running (state folder overridden)\n` : `not done: left running: ${left} (registered stacks, see above) (state folder overridden)\n`

describe('real', () => {
  it('[real] DW-4: a listening stand-in stays up after finish, which exits 1; once the test closes it, finish says already gone', async () => {
    const dir = repo()
    const state = join(temp(), 'state')
    const port = await freePort()
    const head = `state folder: ${state}\n`
    expect(await cli(dir, state, ['register', '--story', 'A', '--kind', 'db', '--stack', 'db', '--port', String(port)])).toEqual({ status: 0, stdout: `${head}registered: stack db ${port}\n`, stderr: '' })
    const { server } = await listen(port)
    const busy = await cli(dir, state, ['register', '--story', 'B', '--kind', 'db', '--stack', 'other', '--port', String(port)])
    expect(busy.status, 'register refuses a port that listens').toBe(3)
    const said = await cli(dir, state, ['finish', '--story', 'A'])
    expect(said).toEqual({ status: 1, stdout: `${head}db stack db ${port}: left running: registered by this story\n${realEnd(1)}`, stderr: '' })
    expect(server.listening, 'the stand-in is still up').toBe(true)
    await close(server)
    const gone = await cli(dir, state, ['finish', '--story', 'A'])
    expect(gone).toEqual({ status: 0, stdout: `${head}db stack db ${port}: already gone\n${realEnd(0)}`, stderr: '' })
    expect(readFileSync(join(state, LEDGER), 'utf8').trimEnd().split('\n').at(-1)).toMatch(/^\{"closed":"[0-9a-f-]{36}"\}$/)
  }, REAL_LIMIT)

  it('[real] DW-5: when 20 pairs that share a stack finish at the same moment, at least one of each pair reports it', async () => {
    const dir = repo()
    const state = join(temp(), 'state')
    const port = await freePort()
    const pairs = Array.from({ length: 20 }, (_, i) => [`P${i}a`, `P${i}b`])
    for (const [i, pair] of pairs.entries()) {
      for (const story of pair) {
        const ran = await cli(dir, state, ['register', '--story', story, '--kind', 'db', '--stack', `s${i}`, '--port', String(port)])
        expect(ran.status, ran.stderr).toBe(0)
      }
    }
    const { server } = await listen(port)
    const all = await Promise.all(pairs.flat().map((story) => cli(dir, state, ['finish', '--story', story])))
    const line = (k) => all[k].stdout.split('\n')[1]?.replace(/^db stack s\d+ \d+: /, '')
    for (const [i, [a, b]] of pairs.entries()) {
      const both = [line(2 * i), line(2 * i + 1)]
      expect(both.every((one) => ['left running: registered by this story', `skipped: shared with ${a}`, `skipped: shared with ${b}`].includes(one)), both.join(' | ')).toBe(true)
      expect(both, `pair ${i}`).toContain('left running: registered by this story')
    }
    expect(server.listening).toBe(true)
  }, REAL_LIMIT)

  it("[real] DW-5: after A's finish ends with A's entry open, B's finish says shared with A", async () => {
    const dir = repo()
    const state = join(temp(), 'state')
    const port = await freePort()
    for (const story of ['A', 'B']) expect((await cli(dir, state, ['register', '--story', story, '--kind', 'db', '--stack', 'db', '--port', String(port)])).status).toBe(0)
    await listen(port)
    // B's entry is being finished by a finish that still runs (this test's own process), with its line above A's
    const b = (JSON.parse(readFileSync(join(state, LEDGER), 'utf8').trimEnd().split('\n')[1])).id
    const me = api.identity(nodeProcess.pid)
    expect(me.is).toBe('running')
    appendFileSync(join(state, LEDGER), `${JSON.stringify({ finishing: b, pid: me.pid, bootId: me.bootId, start: me.start })}\n`)
    const first = await cli(dir, state, ['finish', '--story', 'A'])
    expect([first.status, first.stdout.split('\n')[1]]).toEqual([1, `db stack db ${port}: left running: registered by this story`])
    const then = await cli(dir, state, ['finish', '--story', 'B'])
    expect([then.status, then.stdout.split('\n')[1]]).toEqual([0, `db stack db ${port}: skipped: shared with A`])
  }, REAL_LIMIT)
})

// ── DW-8: this file's own safety ─────────────────────────────────────────────

describe('safety', () => {
  it('[fixture] process.kill was blocked before the script was loaded, and a blocked call is counted', () => {
    expect([killAtLoad, nodeProcess.kill]).toEqual([blockedKill, blockedKill])
    expect(() => nodeProcess.kill(2, 'SIGTERM')).toThrow('process.kill is blocked')
    expect(kills.splice(0)).toEqual([[2, 'SIGTERM']])
  })

  it('[fixture] a state folder outside this file\'s temp folders, or the real one, is refused', () => {
    for (const state of [REAL_STATE, join(REAL_STATE, 'x'), 'state', join(tmpdir(), 'state'), `${scratch[0]}x/state`]) {
      expect(() => checkState(state), state).toThrow('refused: state folder')
    }
    expect(checkState(join(scratch[0], 'state'))).toBe(join(scratch[0], 'state'))
  })

  it('[fixture] cli refuses run, and any ledger with an entry that is not a stack entry', async () => {
    const w = new World()
    await expect(cli(w.dir, w.state, ['run', '--story', 'A', '--kind', 'k', '--', 'true'])).rejects.toThrow('refused: run')
    runEntry(w, 'A', w.add({ pid: 100 }))
    await expect(cli(w.dir, w.state, ['finish', '--story', 'A'])).rejects.toThrow('refused: not a stack entry')
    expect(children).toEqual([])
  })

  it('[blocked] this file starts node only in cli and git only in git, and has no other way to start or signal', () => {
    const code = readFileSync(__filename, 'utf8').split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*\*)/.test(line)).join('\n')
    const count = (part) => code.split(part).length - 1
    const [k, s, d, t] = [['ki', 'll'], ['spa', 'wn'], ['deta', 'ched'], ['time', 'out:']].map((parts) => parts.join('')) // not counted here
    expect(code.match(/^import .*child_process.*$/gm)).toEqual([`import { ${s}, ${s}Sync } from 'node:child_process'`])
    // node in cli, git in git, the one blocked call in the test above; no time limit, as node would signal a late child
    expect([count(`${s}(`), count(`${s}Sync(`), count(`.${k}(`), count(`${k}Signal`), count(d), count(t)]).toEqual([1, 1, 1, 0, 0, 0])
    expect(count(`${s}(nodeProcess.execPath, [SCRIPT, ...args]`)).toBe(1)
    for (const name of ['exec', 'execSync', 'execFile', 'execFileSync', 'fork']) expect(code).not.toMatch(new RegExp(`(?<![.\\w])${name}\\(`))
  })
})
