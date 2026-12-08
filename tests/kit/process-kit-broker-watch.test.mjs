/**
 * process-kit-broker-watch.test.mjs — story 104.8: `kit/core/.saen/broker-watch.mjs`, the docker watch of a quiet
 * run: which events it records and prints, where, how it stops, a burst, docker missing, the daemon down, a docker
 * that hangs or dies, and the lines `broker.mjs status` reads.
 *
 * Most tests pass a fake system whose `dockerChild` hands back stand-in processes (a stream the test writes `docker
 * events` lines into) and whose timers the test fires. Each uses its own state folder under the temporary folder.
 * One test (DW-2) watches the real `docker events` on this machine while it starts and removes a throwaway container
 * labelled saen.test=104.8 from an image already present (never pulled); it skips, saying why, when Docker or such
 * an image is missing, and removes the container in any case.
 *
 * KIT_BROKER_WATCH_SCRIPT can name another copy (to show these tests failing on a missing one).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_BROKER_WATCH_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'broker-watch.mjs')
const EVENTS = ['events', '--format', '{{json .}}', '--filter', 'type=network', '--filter', 'type=container']
const LABEL = 'saen.test=104.8'

const scratch = []
const containers = [] // real containers started by DW-2
afterAll(() => {
  for (const id of containers) spawnSync('docker', ['rm', '-f', id], { stdio: 'ignore', timeout: 30_000 })
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function newState() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-broker-watch-')))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return join(d, 'state')
}

let watch
beforeAll(async () => {
  watch = await import(pathToFileURL(SCRIPT).href)
})

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(test, what, limit = 20_000) {
  const end = Date.now() + limit
  for (;;) {
    if (await test()) return
    if (Date.now() > end) throw new Error(`waited ${limit} ms for ${what}`)
    await sleep(20)
  }
}

let nextPid = 960_000
/** A stand-in docker process (a PID, as a started one has): stdout is a stream the test writes into; kill records the signal and ends it. */
function fakeChild(args, env, timeout) {
  const child = new EventEmitter()
  Object.assign(child, { pid: nextPid++, args, env, timeout, stdout: new PassThrough(), killed: [], exited: false })
  child.exit = (code, signal = null) => {
    if (child.exited) return
    child.exited = true
    child.emit('exit', code, signal)
  }
  child.kill = (signal) => (child.killed.push(signal), child.exit(null, signal), true)
  return child
}

/** A fake system: its own state folder, stderr kept in f.err, timers the test fires, docker children in f.children. */
function fakeSystem({ env = { PATH: '/usr/bin', HOME: '/var/empty/x', DOCKER_HOST: 'unix:///d.sock', SECRET: 's', SAEN_LEASE: 'x' } } = {}) {
  const f = { lines: [], children: [], timers: [], stateDirPath: newState() }
  f.system = {
    ...watch.SYSTEM,
    stateDir: () => f.stateDirPath,
    env: () => env,
    err: (text) => f.lines.push(...text.trimEnd().split('\n')),
    wall: () => Date.UTC(2026, 11, 5),
    timer: (ms, done) => {
      const timer = { ms, done, cancelled: false }
      f.timers.push(timer)
      return () => void (timer.cancelled = true)
    },
    dockerChild: (args, childEnv, timeout) => {
      const child = fakeChild(args, childEnv, timeout)
      f.children.push(child)
      return child
    },
  }
  f.events = () => f.children.find((child) => child.args[0] === 'events')
  f.check = () => f.children.find((child) => child.args[0] === 'version')
  f.fire = (ms) => f.timers.filter((t) => t.ms === ms && !t.cancelled).forEach((t) => ((t.cancelled = true), t.done()))
  return f
}

const lease = (what = 'e2e final') => ({ id: randomUUID(), what, quiet: ['docker'] })
/** A `docker events --format '{{json .}}'` line as docker 29 writes it. */
const line = (Type, Action, name, at = 1_765_000_000) =>
  `${JSON.stringify({ status: Action, id: 'f'.repeat(64), Type, Action, Actor: { ID: 'a'.repeat(64), Attributes: { name, image: 'x' } }, scope: 'local', time: at, timeNano: at * 1e9 + 5e8 })}\n`
const flushIo = () => new Promise((done) => setImmediate(done))
const changed = (what, rest) => `broker: docker changed during quiet run '${what}': ${rest}`

// ── DW-1: which events, where, printed once, stopped with the lease ──────────

describe('story 104.8, DW-1: watchDocker records and prints the listed events', () => {
  const LISTED = [
    ['network', 'connect', 'bridge'], ['network', 'disconnect', 'bridge'], ['network', 'create', 'net-a'], ['network', 'destroy', 'net-a'],
    ['container', 'start', 'db-1'], ['container', 'stop', 'db-1'], ['container', 'die', 'db-1'],
  ]
  const OTHERS = [['container', 'create', 'x'], ['container', 'kill', 'x'], ['container', 'exec_start: sh', 'x'], ['container', 'destroy', 'x'], ['network', 'prune', 'n'], ['volume', 'create', 'v'], ['image', 'pull', 'i']]

  it('each listed event is recorded with time, type, action and name, and printed once; others are ignored', async () => {
    const f = fakeSystem()
    const l = lease()
    const w = watch.watchDocker(l, f.system)
    expect(f.events().args).toEqual(EVENTS)
    const all = [...LISTED.slice(0, 3), ...OTHERS, ...LISTED.slice(3)]
    const text = all.map(([type, action, name], at) => line(type, action, name, 1_765_000_000 + at)).join('') + 'not json\n{"Type":"container"}\n'
    // written in pieces that cut lines in two, as a pipe may give them
    for (let at = 0; at < text.length; at += 97) f.events().stdout.write(text.slice(at, at + 97))
    await flushIo()
    w.stop()
    const recorded = watch.eventsOf(l.id, f.system)
    expect(recorded.map(({ type, action, name }) => [type, action, name])).toEqual(LISTED)
    expect(recorded[0]).toEqual({ time: new Date(1_765_000_000_500).toISOString(), type: 'network', action: 'connect', name: 'bridge' })
    expect(f.lines).toEqual(LISTED.map(([type, action, name]) => changed('e2e final', `${type} ${action} ${name}`)))
  })

  it('the record is <state>/quiet/<lease id>.jsonl, mode 0600, in a 0700 folder; one JSON line per event', async () => {
    const f = fakeSystem()
    const l = lease()
    const w = watch.watchDocker(l, f.system)
    f.events().stdout.write(line('container', 'start', 'web'))
    await flushIo()
    w.stop()
    const path = join(f.stateDirPath, 'quiet', `${l.id}.jsonl`)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(statSync(join(f.stateDirPath, 'quiet')).mode & 0o777).toBe(0o700)
    expect(readFileSync(path, 'utf8').trimEnd().split('\n').map((one) => Object.keys(JSON.parse(one)))).toEqual([['time', 'type', 'action', 'name']])
  })

  it('docker gets a list of arguments, no shell, and only the environment broker-caps.mjs gives it', () => {
    const f = fakeSystem()
    const w = watch.watchDocker(lease(), f.system)
    expect(f.events().env).toEqual({ PATH: '/usr/bin', HOME: '/var/empty/x', DOCKER_HOST: 'unix:///d.sock', LC_ALL: 'C' })
    expect([f.check().args, f.check().timeout]).toEqual([['version', '--format', '{{.Server.Version}}'], 10_000])
    w.stop()
    const text = readFileSync(SCRIPT, 'utf8')
    expect(text).not.toMatch(/shell: true|\/bin\/(?:ba)?sh|execSync|exec\(/)
  })

  it('stop() ends both docker processes, takes no event after it, and can be called again', async () => {
    const f = fakeSystem()
    const l = lease()
    const w = watch.watchDocker(l, f.system)
    w.stop()
    expect([f.events().killed, f.check().killed]).toEqual([['SIGTERM'], ['SIGTERM']])
    f.events().stdout.write(line('container', 'start', 'late'))
    await flushIo()
    w.stop()
    expect(watch.eventsOf(l.id, f.system)).toEqual([])
    expect(f.lines, 'a stop of our own says nothing').toEqual([])
  })

  it('a check that answers leaves the watch on; a name with control characters is printed escaped', async () => {
    const f = fakeSystem()
    const w = watch.watchDocker(lease(), f.system)
    f.check().exit(0)
    f.events().stdout.write(line('container', 'start', 'a\u001b[31mb'))
    await flushIo()
    w.stop()
    expect(f.lines).toEqual([changed('e2e final', 'container start a\\x1b[31mb')])
  })

  it('eventsOf: none for an unknown lease or an id that is not a lease id', () => {
    const f = fakeSystem()
    expect(watch.eventsOf(randomUUID(), f.system)).toEqual([])
    expect(watch.eventsOf('../../etc/passwd', f.system)).toEqual([])
  })
})

// ── break-it ─────────────────────────────────────────────────────────────────

describe('story 104.8, break-it: docker events hangs or dies; a burst', () => {
  it('docker events dies: one line says the watch stopped, nothing throws, the record so far is kept', async () => {
    const f = fakeSystem()
    const l = lease()
    const w = watch.watchDocker(l, f.system)
    f.events().stdout.write(line('network', 'connect', 'bridge'))
    await flushIo()
    f.events().exit(1)
    f.events().emit('exit', 1, null) // a second exit says nothing more
    w.stop()
    expect(f.lines).toEqual([changed('e2e final', 'network connect bridge'), "broker: docker watch for quiet run 'e2e final' stopped: docker events ended (exit 1); the run goes on"])
    expect(watch.eventsOf(l.id, f.system)).toHaveLength(1)
  })

  it('docker hangs (no answer to docker version): one line after 10 s, the events process is ended', () => {
    const f = fakeSystem()
    watch.watchDocker(lease(), f.system)
    f.fire(11_000)
    expect(f.lines).toEqual(["broker: docker watch for quiet run 'e2e final' is off: docker gave no answer in 10 s; the run goes on"])
    expect(f.events().killed).toEqual(['SIGTERM'])
  })

  it('docker version killed by its own 10 s limit says the same, once', () => {
    const f = fakeSystem()
    watch.watchDocker(lease(), f.system)
    f.check().exit(null, 'SIGTERM')
    f.fire(11_000)
    expect(f.lines).toEqual(["broker: docker watch for quiet run 'e2e final' is off: docker gave no answer in 10 s; the run goes on"])
  })

  it('a burst of 1,000 events: all recorded; the console gets 20 lines and one summary line', async () => {
    const f = fakeSystem()
    const l = lease()
    const w = watch.watchDocker(l, f.system)
    f.events().stdout.write(Array.from({ length: 1000 }, (_, at) => line('network', at % 2 ? 'disconnect' : 'connect', `n${at}`)).join(''))
    await flushIo()
    expect(f.lines).toHaveLength(20)
    f.fire(10_000) // the window ends
    expect(f.lines).toHaveLength(21)
    expect(f.lines[20]).toBe(changed('e2e final', `980 more events, recorded in ${join(f.stateDirPath, 'quiet', `${l.id}.jsonl`)}`))
    f.events().stdout.write(line('container', 'die', 'after'))
    await flushIo()
    expect(f.lines[21], 'a new window prints again').toBe(changed('e2e final', 'container die after'))
    w.stop()
    expect(watch.eventsOf(l.id, f.system)).toHaveLength(1001)
  })

  it('a summary still owed is printed at stop()', async () => {
    const f = fakeSystem()
    const w = watch.watchDocker(lease(), f.system)
    f.events().stdout.write(Array.from({ length: 25 }, (_, at) => line('container', 'start', `c${at}`)).join(''))
    await flushIo()
    w.stop()
    expect(f.lines.at(-1)).toMatch(/: 5 more events, recorded in /)
  })

  it('a state folder that cannot be written: said once, the events are still printed', async () => {
    const f = fakeSystem()
    f.system = { ...f.system, stateDir: () => 'not-a-full-path' }
    const w = watch.watchDocker(lease(), f.system)
    f.events().stdout.write(line('container', 'start', 'a') + line('container', 'stop', 'a'))
    await flushIo()
    w.stop()
    expect(f.lines).toEqual([
      "broker: the docker events of quiet run 'e2e final' cannot be recorded: SAEN_STATE_DIR must be a full path",
      changed('e2e final', 'container start a'),
      changed('e2e final', 'container stop a'),
    ])
  })
})

// ── DW-4: status, docker missing, the daemon down ────────────────────────────

describe('story 104.8, DW-4: status lines; docker missing or the daemon down', () => {
  it('statusLines: each live quiet run of docker with its count and last event; other leases are left out', async () => {
    const f = fakeSystem()
    const [quiet, none, other] = [lease('browser final'), lease('quiet idle'), { id: randomUUID(), what: 'builder', quiet: [] }]
    const w = watch.watchDocker(quiet, f.system)
    f.events().stdout.write(line('container', 'start', 'x', 1_765_000_000) + line('network', 'disconnect', 'bridge', 1_765_000_001))
    await flushIo()
    w.stop()
    expect(watch.statusLines([quiet, none, other, { id: 'x' }], f.system)).toEqual([
      `  quiet docker 'browser final': 2 docker events (last: ${new Date(1_765_000_001_500).toISOString()} network disconnect bridge)`,
      "  quiet docker 'quiet idle': 0 docker events",
    ])
  })

  it('docker missing (a real spawn with no docker on the PATH): said once, the run goes on', async () => {
    const f = fakeSystem({ env: { PATH: '/nonexistent-104-8' } })
    const { dockerChild, ...rest } = f.system
    const system = { ...rest, dockerChild: watch.SYSTEM.dockerChild }
    expect(dockerChild).toBeTypeOf('function')
    const w = watch.watchDocker(lease(), system)
    await until(() => f.lines.length > 0, 'the line')
    await sleep(100)
    w.stop()
    expect(f.lines).toEqual(["broker: docker watch for quiet run 'e2e final' is off: docker is missing; the run goes on"])
  })

  it('R16: docker missing never signals the process group (a child that failed to start has no PID: kill() would be kill(0))', () => {
    // run in its own process group, so a kill(0, SIGTERM) there cannot reach this test runner
    const probe = [
      `import { watchDocker, SYSTEM } from ${JSON.stringify(pathToFileURL(SCRIPT).href)}`,
      "process.on('SIGTERM', () => { process.stdout.write('group-signalled'); process.exit(3) })",
      `const system = { ...SYSTEM, stateDir: () => ${JSON.stringify(newState())}, env: () => ({ PATH: '/nonexistent-104-8' }), err: () => {} }`,
      "const w = watchDocker({ id: '00000000-0000-4000-8000-000000000000', what: 'probe', quiet: ['docker'] }, system)",
      // stop() too must signal no group; then end at once (node's own 10 s spawn timer would keep it alive)
      "setTimeout(() => { w.stop(); setTimeout(() => { process.stdout.write('quiet'); process.exit(0) }, 200) }, 300)",
    ].join('\n')
    const r = spawnSync('/usr/bin/setsid', ['-w', process.execPath, '--input-type=module', '-e', probe], { encoding: 'utf8', timeout: 30_000 })
    expect([r.status, r.signal, r.stdout], r.stderr).toEqual([0, null, 'quiet'])
  })

  it('the daemon down (docker version exits 1): said once, the run goes on', () => {
    const f = fakeSystem()
    const w = watch.watchDocker(lease(), f.system)
    f.check().exit(1)
    f.events().exit(1)
    w.stop()
    expect(f.lines).toEqual(["broker: docker watch for quiet run 'e2e final' is off: the docker daemon does not answer (docker version ended with exit 1); the run goes on"])
  })

  it('a system without the watch\'s own parts (broker.mjs\'s) gets them from broker-watch.mjs', () => {
    const f = fakeSystem()
    const { wall, timer, ...brokerLike } = f.system
    expect([wall, timer].every((fn) => typeof fn === 'function')).toBe(true)
    const w = watch.watchDocker(lease(), brokerLike)
    w.stop()
    expect(f.children).toHaveLength(2)
  })

  it('broker-watch.mjs imports only node: modules, run-ledger.mjs and broker-caps.mjs, exports the contract, ≤ 500 lines and 40,960 bytes', () => {
    const text = readFileSync(SCRIPT, 'utf8')
    const from = [...text.matchAll(/^import .* from '([^']+)'$/gm)].map((m) => m[1])
    for (const name of from) expect(name).toMatch(/^(?:node:[a-z_/]+|\.\/run-ledger\.mjs|\.\/broker-caps\.mjs)$/)
    expect(Object.keys(watch).sort()).toEqual(['SYSTEM', 'eventsOf', 'statusLines', 'watchDocker'])
    expect(text.split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40_960)
  })
})

// ── DW-2: a real quiet run on this machine ───────────────────────────────────

/** Why DW-2 cannot run here, or null; and the image it starts. */
function dockerHere() {
  const version = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8', timeout: 10_000 })
  if (version.error?.code === 'ENOENT') return { skip: 'docker is not installed' }
  if (version.status !== 0) return { skip: 'the docker daemon does not answer' }
  const listed = spawnSync('docker', ['images', '--format', '{{.Repository}}:{{.Tag}}'], { encoding: 'utf8', timeout: 10_000 })
  const images = listed.stdout.split('\n').filter((one) => one !== '' && !one.includes('<none>'))
  const preferred = ['alpine:latest', 'busybox:latest'].filter((one) => images.includes(one))
  return { images: [...preferred, ...images] }
}
const here = dockerHere()

describe('story 104.8, DW-2: a real quiet run records a throwaway container started and removed', () => {
  it.skipIf(here.skip !== undefined)(`records start and die/stop of a labelled container${here.skip ? ` (skipped: ${here.skip})` : ''}`, async (ctx) => {
    const f = fakeSystem({ env: process.env })
    const { dockerChild, timer, wall, ...rest } = f.system // the real docker, timers and clock
    expect([dockerChild, timer, wall].every((fn) => typeof fn === 'function')).toBe(true)
    const system = { ...rest, dockerChild: watch.SYSTEM.dockerChild, timer: watch.SYSTEM.timer, wall: watch.SYSTEM.wall }
    const l = lease('dw-2 real')
    const w = watch.watchDocker(l, system)
    await sleep(1_500) // docker events is following
    let id = null
    for (const image of here.images.slice(0, 5)) {
      const ran = spawnSync('docker', ['run', '-d', '--rm', '--pull', 'never', '--label', LABEL, '--entrypoint', 'sleep', image, '30'], { encoding: 'utf8', timeout: 60_000 })
      if (ran.status === 0) {
        id = ran.stdout.trim()
        containers.push(id)
        break
      }
    }
    if (id === null) {
      w.stop()
      ctx.skip('no image present here runs `sleep`, and none is pulled')
    }
    const name = spawnSync('docker', ['inspect', '--format', '{{.Name}}', id], { encoding: 'utf8' }).stdout.trim().replace(/^\//, '')
    expect(spawnSync('docker', ['rm', '-f', id], { encoding: 'utf8', timeout: 30_000 }).status).toBe(0)
    const ours = () => watch.eventsOf(l.id, system).filter((one) => one.type === 'container' && one.name === name)
    await until(() => ours().some((one) => one.action === 'start') && ours().some((one) => one.action === 'die'), 'the start and die events')
    w.stop()
    expect(ours().map((one) => one.action)).toEqual(expect.arrayContaining(['start', 'die']))
    expect(f.lines).toEqual(expect.arrayContaining([changed('dw-2 real', `container start ${name}`), changed('dw-2 real', `container die ${name}`)]))
    expect(spawnSync('docker', ['ps', '-aq', '--filter', `label=${LABEL}`], { encoding: 'utf8' }).stdout.trim(), 'the container is removed').toBe('')
  }, 120_000)
})

// ── story 106.2, DW-7: old quiet files are removed when a docker watch starts ──

describe('story 106.2, DW-7: a docker watch removes old quiet files of leases that are not live', () => {
  const DAY = 24 * 3600 * 1000
  /** A quiet folder with files of the given ages (days, against the fake wall); a live lease file per name in live. */
  function quietFolder(f, files, live = []) {
    const quiet = join(f.stateDirPath, 'quiet')
    mkdirSync(quiet, { recursive: true, mode: 0o700 })
    mkdirSync(join(f.stateDirPath, 'leases'), { recursive: true, mode: 0o700 })
    for (const [name, days] of Object.entries(files)) {
      const path = join(quiet, name)
      writeFileSync(path, `${JSON.stringify({ time: 'x', type: 'container', action: 'start', name: 'db' })}\n`, { mode: 0o600 })
      const at = (f.system.wall() - days * DAY) / 1000
      utimesSync(path, at, at)
    }
    for (const id of live) {
      writeFileSync(join(f.stateDirPath, 'leases', `${id}.json`), JSON.stringify({ id, pid: 4242, bootId: 'b', start: 's' }), { mode: 0o600 })
    }
    return quiet
  }
  const liveIdentity = (pid) => (pid === 4242 ? { is: 'running', pid, bootId: 'b', start: 's' } : { is: 'gone' })

  it('older than 7 days and its lease not live: removed; a live lease keeps its file at any age; a newer file stays', () => {
    const f = fakeSystem()
    f.system.identity = liveIdentity
    const [old, live, young, edge, ownLease, deadLease] = Array.from({ length: 6 }, () => randomUUID())
    const quiet = quietFolder(f, { [`${old}.jsonl`]: 8, [`${live}.jsonl`]: 400, [`${young}.jsonl`]: 6, [`${edge}.jsonl`]: 7.01, [`${deadLease}.jsonl`]: 30 }, [live])
    // a lease file whose process is gone is not live
    writeFileSync(join(f.stateDirPath, 'leases', `${deadLease}.json`), JSON.stringify({ id: deadLease, pid: 777, bootId: 'b', start: 's' }), { mode: 0o600 })
    const w = watch.watchDocker({ id: ownLease, what: 'q', quiet: ['docker'] }, f.system)
    w.stop()
    expect(readdirSync(quiet).sort()).toEqual([`${live}.jsonl`, `${young}.jsonl`].sort())
  })

  it('a link, another user\'s file, or a name that is not <uuid>.jsonl is left alone; a link is not followed', () => {
    const f = fakeSystem()
    f.system.identity = liveIdentity
    const [linked, theirs, mine] = Array.from({ length: 3 }, () => randomUUID())
    const quiet = quietFolder(f, { [`${theirs}.jsonl`]: 30, 'notes.jsonl': 30, [`${mine}.jsonl.bak`]: 30, [`${mine.toUpperCase()}.jsonl`]: 30 })
    const outside = join(f.stateDirPath, '..', 'outside.jsonl')
    writeFileSync(outside, 'keep\n')
    const at = (f.system.wall() - 30 * DAY) / 1000
    utimesSync(outside, at, at)
    symlinkSync(outside, join(quiet, `${linked}.jsonl`))
    const own = f.system.uid
    f.system.lstat = (path) => {
      const stat = lstatSync(path, { throwIfNoEntry: false })
      return stat && path.endsWith(`${theirs}.jsonl`) ? Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { uid: own + 1 }) : stat
    }
    const w = watch.watchDocker(lease(), f.system)
    w.stop()
    expect(readdirSync(quiet).sort()).toEqual([`${linked}.jsonl`, `${theirs}.jsonl`, 'notes.jsonl', `${mine}.jsonl.bak`, `${mine.toUpperCase()}.jsonl`].sort())
    expect(lstatSync(join(quiet, `${linked}.jsonl`)).isSymbolicLink()).toBe(true)
    expect(readFileSync(outside, 'utf8')).toBe('keep\n')
  })

  it('no quiet folder, no state folder, or a folder it cannot read: the watch starts as before', () => {
    const f = fakeSystem()
    const w = watch.watchDocker(lease(), f.system)
    expect(f.events().args).toEqual(EVENTS)
    w.stop()
    expect(existsSync(join(f.stateDirPath, 'quiet'))).toBe(false)
    expect(f.lines).toEqual([])
  })
})
