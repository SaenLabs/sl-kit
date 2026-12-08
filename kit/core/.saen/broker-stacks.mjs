// broker-stacks.mjs: a pool of each repo's own stacks for the runs broker.mjs starts with `--needs stack`.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by broker.mjs (and
// the watchman); it has no command line. Importing it runs nothing; the system argument of each function is for tests.
// It starts only the repo's own commands.stackUp, stackDown and stackReset, each as `/bin/bash -c <the repo's text>`
// with `{stack}` replaced by the stack's number (digits only) and nothing else on the command line, and `git worktree
// list` from a list of arguments. It never starts a container tool itself and never deletes data: what stackDown does
// is the repo's. With commands.stackUp not set nothing changes: take answers {stack: null} (the run holds `stack` as a
// name, as in 1.7.0).
//
// THE POOL of a repo is <stateDir>/stacks/<name>-<hash>.json (mode 0600; the name is the repo id with every other
// character than A-Za-z0-9 . _ - made `-`, the hash its sha256): { repo, commands, limits, sizes, stacks: [{ n, state,
// lease?, for?, worktree, since, freeSince?, by? }] }. Each change is made holding stacks/.lock (broker-names.mjs withLock);
// the commands run after the lock is given back. A state is busy (a lease holds it), free, starting (its stackUp
// runs), resetting (its stackReset runs), stopping (its stackDown runs) or `stop failed`; `by` names the process of a
// starting, resetting or stopping stack. A pool file that is a link, another user's, looser than 0600 or not a pool:
// not used and not written, one line, and take answers {stack: null}.
// A STACK'S SIZE is the drop in MemAvailable across its stackUp (at least 0.1 GB), the median of the repo's last 3;
// 1.5 GB before the first. ROOM FOR ONE MORE: fewer stacks than broker.stacks.max (a whole number; "auto": no count
// limit), and free memory (MemAvailable less broker.reserveMemGb as broker.mjs caps it: at most a quarter of the
// memory, broker-caps.mjs reserveOf; less the size of each stack still starting) at
// least the size.
//
// FOR broker.mjs AND THE WATCHMAN. settings: the settings as opt-in.mjs reads them ({ commands, broker }). lease: the
// lease file ({ id, repo, worktree, ... }). Events go to system.log({ type, repo, lease?, reason }).
//   take(lease, settings, system)  a promise: {stack: null} without commands.stackUp; else {stack: <n>}, a free stack
//                       of the lease's repo marked busy; else, with room, it runs stackUp with SAEN_STACK_ID=<n>,
//                       SAEN_LEASE and, when broker.stacks.lean (default true), SAEN_STACK_LEAN=1 in the lease's
//                       worktree, logs `stack-start` and answers {stack: <n>} after exit 0; else {wait: 'stack: <k> of
//                       <k> busy; one more needs <g> GB, <f> GB free'}. A stackUp that exits non-zero, or runs over
//                       10 minutes (its process group is stopped), rejects: `stack <n> could not start:
//                       commands.stackUp exit <c>`; its slot is free again and nothing retries
//   give(lease, system)  a promise: the lease's stack runs stackReset (when set) and is free; a reset that fails runs
//                       stackDown instead (`stack-stop`). {stack, act: free|stop|stop failed}, or null when it held none
//   sweep(settings, system)  a promise of [{stack, repo, act: stop|free|start, why}] over every pool, in this order: a
//                       busy stack whose lease is not live (read under the pool lock) is freed as give does (stopped when git no longer lists its
//                       worktree); a starting, resetting or stopping stack whose process is gone, and a `stop failed`
//                       one, gets stackDown once; a free stack whose worktree git no longer lists is stopped, from a
//                       listed worktree of the repo; a free stack idle for broker.stacks.idleStopMin (20) minutes is
//                       stopped, the longest idle first, keeping broker.stacks.min (0); then, when a run waits for
//                       `stack` (a leases/<id>.wait entry naming it and the repo) and the repo has no free stack but
//                       room for one more, it starts one stack, free for that run (stackUp with that run's id as
//                       SAEN_LEASE, R49), `stack-start` logged. At most one
//                       start a sweep. A pool's commands and broker.stacks are those of its repo's last take; settings
//                       fills what a pool lacks. A stackDown that fails leaves the stack `stop failed`: tried once at
//                       each later sweep, never in a loop
//   list(system)        [{stack, repo, state, lease?, idleMin}] of every pool, for `status`
//   startOf(repo, n, system)  { for, by } of the repo's stack n while a sweep starts it for a waiting run (`for` its
//                       lease id, `by` the sweeping process), else null: require-lease.mjs's proof for R49 (M6)
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { reserveOf, SYSTEM as CAPS_SYSTEM } from './broker-caps.mjs'
import { withLock } from './broker-names.mjs'
import { identity, openState, SYSTEM as LEDGER_SYSTEM, safeText } from './run-ledger.mjs'

const GIB = 1024 ** 3
const FIRST_SIZE_GB = 1.5
const LEAST_SIZE_GB = 0.1
const SIZES_KEPT = 3
const START_LIMIT_MS = 10 * 60_000
const KILL_AFTER_MS = 5_000
const GIT_MS = 10_000
const LIMITS = Object.freeze({ min: 0, max: 'auto', idleStopMin: 20, lean: true })
const COMMANDS = ['stackUp', 'stackDown', 'stackReset']
const STATES = ['busy', 'free', 'starting', 'resetting', 'stopping', 'stop failed']
const MOVING = ['starting', 'resetting', 'stopping']
const ENTRY = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(json|wait)$/
const POOL_FILE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}-[0-9a-f]{16}\.json$/
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const why = (error) => (error instanceof Error ? error.message : String(error))
const tenth = (n) => Math.round(n * 10) / 10
const gb = (n) => String(tenth(n))
const isText = (value) => typeof value === 'string' && value.length > 0

/** What this file needs beside broker-caps.mjs's system (memory, env, identity, state folder). Tests pass their own. */
export const SYSTEM = Object.freeze({
  ...CAPS_SYSTEM,
  wall: () => Date.now(),
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
  identity: (pid) => identity(pid, LEDGER_SYSTEM),
  log: () => {}, // broker.mjs passes broker-log.mjs's
  startLimitMs: START_LIMIT_MS,
  /**
   * Runs a repo's command text with /bin/bash -c in its own process group, input closed, output to stderr: a promise
   * of its exit code (128 + a signal that ended it; 127 when it cannot start). Past limitMs the group gets SIGTERM,
   * then SIGKILL after KILL_AFTER_MS.
   */
  run: (text, { cwd, env, limitMs }) => new Promise((done) => {
    let child
    try {
      child = spawn('/bin/bash', ['-c', text], { cwd, env, detached: true, shell: false, stdio: ['ignore', 2, 2] })
    } catch {
      done(127)
      return
    }
    const group = (signal) => attempt(() => process.kill(-child.pid, signal))
    const late = setTimeout(() => (group('SIGTERM'), setTimeout(() => group('SIGKILL'), KILL_AFTER_MS)), limitMs)
    child.on('error', () => (clearTimeout(late), done(127)))
    child.on('exit', (code, signal) => (clearTimeout(late), done(code ?? 128 + (signal === null ? 0 : osSignal(signal)))))
  }),
  /** The worktrees `git worktree list` lists, from a folder of the repo; null when git cannot tell. */
  worktrees: (cwd) => {
    const ran = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd, encoding: 'utf8', timeout: GIT_MS, shell: false, stdio: ['ignore', 'pipe', 'ignore'] })
    if (ran.error || ran.status !== 0) return null
    return ran.stdout.split('\n').filter((line) => line.startsWith('worktree ')).map((line) => line.slice('worktree '.length))
  },
})
const osSignal = (name) => ({ SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 })[name] ?? 0

/** A pool file that cannot be used: its message is printed. */
class BadPool extends Error {}

// ── the pool files ───────────────────────────────────────────────────────────
const fileOf = (repo) => {
  const name = repo.replace(/[^A-Za-z0-9_.-]/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 32) || 'repo'
  return `${name}-${createHash('sha256').update(repo).digest('hex').slice(0, 16)}.json`
}
/** The stacks folder, made 0700 when missing; throws unless it is this user's own. */
function folder(system, make) {
  let state
  try { state = openState(system) } catch (error) { throw new BadPool(why(error)) }
  const dir = join(state.path, 'stacks')
  if (make) for (const path of [state.path, dir]) attempt(() => mkdirSync(path, { mode: 0o700 }))
  const stat = lstatSync(dir, { throwIfNoEntry: false })
  if (stat === undefined) return null
  if (!stat.isDirectory() || stat.uid !== system.uid || (stat.mode & 0o077) !== 0) throw new BadPool(`${dir} must be this user's own folder (mode 0700)`)
  return { state, dir }
}
const shaped = (stack) =>
  Number.isSafeInteger(stack?.n) && stack.n > 0 && STATES.includes(stack.state) && typeof stack.worktree === 'string' && Number.isFinite(stack.since)
/** A repo's pool: a new one when it has no file; throws BadPool when its file cannot be used. */
function readPool(where, file, repo) {
  let value
  try {
    const bytes = where.state.read(`stacks/${file}`)
    if (bytes === null) return { repo, commands: {}, limits: {}, sizes: [], stacks: [] }
    value = JSON.parse(bytes.toString())
  } catch (error) {
    throw new BadPool(why(error))
  }
  const ok = (repo === undefined ? isText(value?.repo) : value?.repo === repo) && Array.isArray(value.stacks) && value.stacks.every(shaped) &&
    Array.isArray(value.sizes) && value.sizes.every(Number.isFinite) && typeof value.commands === 'object' && typeof value.limits === 'object'
  if (!ok) throw new BadPool('it is not a stack pool')
  return value
}
/** Writes a whole pool: a draft, then a rename, so a reader never sees half of it. */
function writePool(where, file, pool) {
  const draft = join(where.dir, `.${randomUUID()}`)
  writeFileSync(draft, JSON.stringify(pool), { flag: 'wx', mode: 0o600 })
  renameSync(draft, join(where.dir, file))
}
/** The pool files there are. */
const poolFiles = (where) => attempt(() => readdirSync(where.dir), []).filter((name) => POOL_FILE.test(name)).sort()

/** True unless the entry's process is surely gone or another process now (as broker.mjs). */
function alive(entry, system) {
  const now = attempt(() => system.identity(entry.pid), { is: 'cannot read' })
  return now.is === 'cannot read' || (now.is === 'running' && now.bootId === entry.bootId && now.start === entry.start)
}
/** Runs work(pool) (synchronous) holding stacks/.lock; a pool it changed (work returns { pool, ... }) is written. */
async function locked(where, file, repo, system, work) {
  const me = system.identity(system.pid)
  const holder = { pid: system.pid, bootId: me.bootId, start: me.start }
  return withLock(where.dir, holder, system, (other) => alive(other, system), () => {
    const pool = readPool(where, file, repo)
    const out = work(pool)
    if (out?.write !== false) writePool(where, file, pool)
    return out
  })
}

// ── leases and waiting runs (broker.mjs's leases folder) ────────────────────
/** The live entries of the leases folder: [{ value, kind: json|wait }]. */
function entries(where, system) {
  const dir = join(where.state.path, 'leases')
  return attempt(() => readdirSync(dir), []).flatMap((name) => {
    const match = ENTRY.exec(name) // events.jsonl, idle/, a lock or a draft beside the leases is not one (gate 1 D1)
    if (match === null) return []
    const value = attempt(() => JSON.parse(where.state.read(`leases/${name}`)?.toString() ?? 'null'))
    const ok = value?.id === match[1] && Number.isSafeInteger(value.pid) && value.pid > 0 && alive(value, system)
    return ok ? [{ value, kind: match[2] }] : []
  })
}
const leaseLive = (id, live) => live.some((entry) => entry.value.id === id)

// ── settings, room and commands ──────────────────────────────────────────────
function commandsOf(settings) {
  const given = settings?.commands ?? {}
  return Object.fromEntries(COMMANDS.filter((name) => isText(given[name])).map((name) => [name, given[name]]))
}
function limitsOf(settings) {
  const given = settings?.broker?.stacks ?? {}
  const limits = { ...LIMITS }
  if (Number.isSafeInteger(given.min) && given.min >= 0) limits.min = given.min
  if (given.max === 'auto' || (Number.isSafeInteger(given.max) && given.max >= 1)) limits.max = given.max
  if (Number.isFinite(given.idleStopMin) && given.idleStopMin > 0) limits.idleStopMin = given.idleStopMin
  if (typeof given.lean === 'boolean') limits.lean = given.lean
  const reserve = settings?.broker?.reserveMemGb
  if (Number.isFinite(reserve) && reserve >= 0) limits.reserveMemGb = reserve // else broker.mjs's default (reserveOf)
  return limits
}
/** The size of the next stack: the median of the last sizes, at least 0.1 GB; 1.5 GB before the first. */
function sizeOf(pool) {
  const sizes = pool.sizes.slice(-SIZES_KEPT).sort((a, b) => a - b)
  if (sizes.length === 0) return FIRST_SIZE_GB
  const middle = sizes.length / 2
  const median = sizes.length % 2 === 1 ? sizes[Math.floor(middle)] : (sizes[middle - 1] + sizes[middle]) / 2
  return Math.max(LEAST_SIZE_GB, tenth(median))
}
const availableGb = (system) => {
  const memory = attempt(() => system.memory())
  return Number.isFinite(memory?.available) ? memory.available / GIB : 0
}
/** The broker's reserve as broker.mjs applies it: at most a quarter of the memory (M5). */
const reserveGb = (limits, system) => {
  const total = attempt(() => system.memory()?.total) / GIB
  const set = { broker: limits.reserveMemGb === undefined ? {} : { reserveMemGb: limits.reserveMemGb } }
  return Number.isFinite(total) && total > 0 ? reserveOf(set, 1, total).reserveMemGb : set.broker.reserveMemGb ?? 8
}
/** { ok, n, size, reason }: whether one more stack fits now (under the lock). */
function roomOf(pool, limits, system) {
  const size = sizeOf(pool)
  const starting = pool.stacks.filter((stack) => stack.state === 'starting').length
  const free = Math.max(0, tenth(availableGb(system) - reserveGb(limits, system) - starting * size))
  const busy = pool.stacks.filter((stack) => ['busy', 'starting', 'resetting'].includes(stack.state)).length
  const counted = limits.max === 'auto' || pool.stacks.length < limits.max
  let n = 1
  while (pool.stacks.some((stack) => stack.n === n)) n += 1
  return { ok: counted && free >= size, n, size, reason: `stack: ${busy} of ${busy} busy; one more needs ${gb(size)} GB, ${gb(free)} GB free` }
}
const isDir = (path) => isText(path) && isAbsolute(path) && attempt(() => statSync(path).isDirectory(), false)
/** Runs one of the repo's commands for stack n: its exit code (127 when it is not set or has no folder to run in). */
async function command(name, pool, n, cwd, extra, system) {
  const text = pool.commands[name]
  if (!isText(text) || !isDir(cwd)) return 127
  const env = { ...attempt(() => system.env(), {}) }
  for (const key of ['SAEN_STACK_ID', 'SAEN_STACK_LEAN', 'SAEN_LEASE']) delete env[key] // only what extra gives
  Object.assign(env, extra, { SAEN_STACK_ID: String(n) })
  const limitMs = name === 'stackUp' ? system.startLimitMs : START_LIMIT_MS
  try {
    const code = await system.run(text.replaceAll('{stack}', String(n)), { cwd, env, limitMs })
    return Number.isSafeInteger(code) ? code : 127
  } catch {
    return 127
  }
}
const upEnv = (pool, lease) => ({ ...(isText(lease) ? { SAEN_LEASE: lease } : {}), ...(pool.limits.lean === false ? {} : { SAEN_STACK_LEAN: '1' }) })

/** Runs stackUp for stack n (its slot is taken already): the code, and the pool's sizes updated after exit 0. lease:
 * the taker (the stack is busy for it); without one it is free, and `forLease` (the waiter it starts for) is its SAEN_LEASE. */
async function startOne(where, file, repo, n, cwd, lease, system, forLease = lease) {
  const before = availableGb(system)
  const pool = readPool(where, file, repo)
  const code = await command('stackUp', pool, n, cwd, upEnv(pool, forLease), system)
  const drop = Math.max(LEAST_SIZE_GB, tenth(before - availableGb(system)))
  await locked(where, file, repo, system, (now) => {
    const at = now.stacks.findIndex((stack) => stack.n === n && stack.state === 'starting')
    if (code !== 0) {
      if (at >= 0) now.stacks.splice(at, 1)
      return
    }
    now.sizes = [...now.sizes, drop].slice(-SIZES_KEPT)
    if (at >= 0) Object.assign(now.stacks[at], lease === undefined ? { state: 'free', freeSince: system.wall() } : { state: 'busy' }, { by: undefined })
  })
  return code
}
const log = (system, event) => attempt(() => system.log(event))
const mine = (system) => {
  const me = attempt(() => system.identity(system.pid), {})
  return { pid: system.pid, bootId: me.bootId, start: me.start }
}

/** A run's stack. See the top of this file. */
export async function take(lease, settings, system = SYSTEM) {
  const sys = { ...SYSTEM, ...system }
  const commands = commandsOf(settings)
  if (!isText(commands.stackUp)) return { stack: null }
  if (!isText(lease?.id) || !isText(lease.repo) || !isText(lease.worktree)) throw new TypeError('a lease with id, repo and worktree is needed')
  const [repo, file, limits] = [lease.repo, fileOf(lease.repo), limitsOf(settings)]
  let where
  let got
  try {
    where = folder(sys, true)
    got = await locked(where, file, repo, sys, (pool) => {
      Object.assign(pool, { commands, limits })
      const held = pool.stacks.find((stack) => stack.lease === lease.id && stack.state === 'busy')
      if (held !== undefined) return { stack: held.n }
      const free = pool.stacks.filter((stack) => stack.state === 'free').sort((a, b) => a.n - b.n)[0]
      if (free !== undefined) {
        Object.assign(free, { state: 'busy', lease: lease.id, worktree: lease.worktree, freeSince: undefined })
        return { stack: free.n }
      }
      const room = roomOf(pool, limits, sys)
      if (!room.ok) return { wait: room.reason }
      pool.stacks.push({ n: room.n, state: 'starting', lease: lease.id, worktree: lease.worktree, since: sys.wall(), by: mine(sys) })
      return { start: room.n }
    })
  } catch (error) {
    if (!(error instanceof BadPool)) throw error
    attempt(() => sys.err(`broker: the stack pool ${file} cannot be used (${safeText(why(error)).slice(0, 200)}); the run holds stack alone\n`))
    return { stack: null }
  }
  if (got.start === undefined) return got
  const n = got.start
  const code = await startOne(where, file, repo, n, lease.worktree, lease.id, sys)
  if (code !== 0) throw new Error(`stack ${n} could not start: commands.stackUp exit ${code}`)
  log(sys, { type: 'stack-start', repo, lease: lease.id, reason: `stack ${n}` })
  return { stack: n }
}

/** Stops stack n with stackDown from cwd: true when it is gone. The stack is `stopping` already. */
async function stopOne(where, file, repo, n, cwd, why_, system) {
  const pool = readPool(where, file, repo)
  const code = await command('stackDown', pool, n, cwd, {}, system)
  await locked(where, file, repo, system, (now) => {
    const at = now.stacks.findIndex((stack) => stack.n === n)
    if (at < 0) return
    if (code === 0) now.stacks.splice(at, 1)
    else Object.assign(now.stacks[at], { state: 'stop failed', lease: undefined, by: undefined, failedAt: system.wall() })
  })
  if (code === 0) log(system, { type: 'stack-stop', repo, reason: `stack ${n}: ${why_}` })
  return code === 0 ? why_ : `${why_}; stop failed (commands.stackDown exit ${code})`
}

/** Resets stack n for reuse (it is `resetting`): free, or stopped when the reset fails. */
async function resetOne(where, file, repo, n, cwd, otherCwd, system) {
  const pool = readPool(where, file, repo)
  const code = isText(pool.commands.stackReset) ? await command('stackReset', pool, n, cwd, {}, system) : 0
  const out = await locked(where, file, repo, system, (now) => {
    const stack = now.stacks.find((one) => one.n === n)
    if (stack === undefined) return { act: null, write: false }
    if (code === 0) Object.assign(stack, { state: 'free', lease: undefined, by: undefined, freeSince: system.wall() })
    else Object.assign(stack, { state: 'stopping', lease: undefined, by: mine(system) })
    return { act: code === 0 ? 'free' : 'stop' }
  })
  if (out.act !== 'stop') return { act: out.act, why: null }
  const said = await stopOne(where, file, repo, n, isDir(cwd) ? cwd : otherCwd, `commands.stackReset exit ${code}`, system)
  return { act: said.includes('stop failed') ? 'stop failed' : 'stop', why: said }
}

/** Gives a lease's stack back. See the top of this file. */
export async function give(lease, system = SYSTEM) {
  const sys = { ...SYSTEM, ...system }
  if (!isText(lease?.id) || !isText(lease.repo)) return null
  const [repo, file] = [lease.repo, fileOf(lease.repo)]
  try {
    const where = folder(sys, false)
    if (where === null) return null
    const got = await locked(where, file, repo, sys, (pool) => {
      const stack = pool.stacks.find((one) => one.lease === lease.id && one.state === 'busy')
      if (stack === undefined) return { write: false }
      Object.assign(stack, { state: 'resetting', by: mine(sys) })
      return { n: stack.n, cwd: isDir(lease.worktree) ? lease.worktree : stack.worktree }
    })
    if (got.n === undefined) return null
    const done = await resetOne(where, file, repo, got.n, got.cwd, got.cwd, sys)
    return { stack: got.n, act: done.act }
  } catch (error) {
    if (!(error instanceof BadPool)) throw error
    attempt(() => sys.err(`broker: the stack pool ${file} cannot be used (${safeText(why(error)).slice(0, 200)})\n`))
    return null
  }
}

/** The worktrees of a pool's repo git lists now, as real paths, and one to run from; null when none can be asked. */
function listedOf(pool, waiting, system) {
  const known = [...pool.stacks.map((stack) => stack.worktree), ...waiting.map((entry) => entry.value.worktree)].filter(isDir)
  if (known.length === 0) return null
  const listed = attempt(() => system.worktrees(known[0]))
  if (!Array.isArray(listed)) return null
  const real = new Set(listed.filter(isText).map((path) => attempt(() => realpathSync(path), resolve(path))))
  const has = (path) => isText(path) && (real.has(resolve(path)) || real.has(attempt(() => realpathSync(path), '')))
  return { has, from: [...real].find(isDir) ?? null }
}

/** One pool's sweep: its actions; `started` says whether this sweep has started a stack already. */
async function sweepPool(where, file, settings, started, system) {
  let pool
  try {
    pool = readPool(where, file, undefined)
  } catch (error) {
    attempt(() => system.err(`broker: the stack pool ${file} cannot be used (${safeText(why(error)).slice(0, 200)})\n`))
    return []
  }
  const repo = pool.repo
  pool.commands = Object.keys(pool.commands).length > 0 ? pool.commands : commandsOf(settings)
  const limits = { ...limitsOf(settings), ...pool.limits }
  const waitersOf = (live) => live.filter((entry) => entry.kind === 'wait' && entry.value.repo === repo && Array.isArray(entry.value.needs) && entry.value.needs.includes('stack'))
  const listed = listedOf(pool, waitersOf(entries(where, system)), system)
  const gone = (stack) => listed !== null && !listed.has(stack.worktree)
  const now = system.wall()
  const actions = []
  const act = (stack, kind, reason) => actions.push({ stack: stack.n, repo, act: kind, why: reason })
  // what to do, chosen under the lock; the commands run after it
  const plan = await locked(where, file, repo, system, (pool_) => {
    const [steps, live] = [[], entries(where, system)] // read under the pool's lock, as take marks a stack busy (H1)
    const stopping = (stack, reason) => (Object.assign(stack, { state: 'stopping', lease: undefined, by: mine(system) }), steps.push({ stack, stop: reason }))
    for (const stack of pool_.stacks) {
      if (stack.state === 'busy' && !leaseLive(stack.lease, live)) {
        if (gone(stack)) stopping(stack, 'worktree removed')
        else {
          steps.push({ stack, reset: `lease ${stack.lease} ended` })
          Object.assign(stack, { state: 'resetting', by: mine(system) })
        }
      } else if ((MOVING.includes(stack.state) && !alive(stack.by ?? {}, system)) || stack.state === 'stop failed') {
        stopping(stack, stack.state === 'stop failed' ? 'stop failed before' : `${stack.state} did not finish`)
      } else if (stack.state === 'free' && gone(stack)) stopping(stack, 'worktree removed')
    }
    const idle = pool_.stacks.filter((stack) => stack.state === 'free' && now - (stack.freeSince ?? now) >= limits.idleStopMin * 60_000)
    let keep = pool_.stacks.filter((stack) => stack.state !== 'stopping').length
    for (const stack of idle.sort((a, b) => a.freeSince - b.freeSince || a.n - b.n)) {
      if (keep <= limits.min) break
      stopping(stack, `idle ${Math.floor((now - stack.freeSince) / 60_000)} min`)
      keep -= 1
    }
    return { steps, waiting: waitersOf(live) }
  })
  for (const step of plan.steps) {
    const cwd = isDir(step.stack.worktree) && !gone(step.stack) ? step.stack.worktree : listed?.from ?? step.stack.worktree
    if (step.reset !== undefined) {
      const done = await resetOne(where, file, repo, step.stack.n, cwd, listed?.from ?? cwd, system)
      if (done.act !== null) act(step.stack, done.act === 'free' ? 'free' : 'stop', done.why ?? step.reset)
    } else act(step.stack, 'stop', await stopOne(where, file, repo, step.stack.n, cwd, step.stop, system))
  }
  if (started.done || plan.waiting.length === 0 || !isText(pool.commands.stackUp)) return actions
  const first = [...plan.waiting].sort((a, b) => (a.value.arrival ?? 0) - (b.value.arrival ?? 0) || (a.value.id < b.value.id ? -1 : 1))[0].value
  const got = await locked(where, file, repo, system, (pool_) => {
    if (pool_.stacks.some((stack) => stack.state === 'free' || stack.state === 'starting')) return { write: false }
    const room = roomOf(pool_, { ...limits, ...pool_.limits }, system)
    if (!room.ok) return { write: false }
    pool_.stacks.push({ n: room.n, state: 'starting', for: first.id, worktree: first.worktree, since: system.wall(), by: mine(system) })
    return { start: room.n }
  })
  if (got.start === undefined) return actions
  started.done = true
  const code = await startOne(where, file, repo, got.start, first.worktree, undefined, system, first.id) // R49: its SAEN_LEASE
  const reason = `${first.class} '${safeText(String(first.what)).slice(0, 64)}' waits for a stack`
  if (code === 0) log(system, { type: 'stack-start', repo, lease: first.id, reason: `stack ${got.start}` })
  actions.push({ stack: got.start, repo, act: 'start', why: code === 0 ? reason : `${reason}; commands.stackUp exit ${code}` })
  return actions
}

/** The pool's upkeep. See the top of this file. */
export async function sweep(settings, system = SYSTEM) {
  const sys = { ...SYSTEM, ...system }
  let where
  try {
    where = folder(sys, false)
  } catch (error) {
    attempt(() => sys.err(`broker: ${safeText(why(error)).slice(0, 200)}\n`))
    return []
  }
  if (where === null) return []
  const started = { done: false }
  const actions = []
  for (const file of poolFiles(where)) actions.push(...(await sweepPool(where, file, settings, started, sys)))
  return actions
}

/** The pool stacks, for `status`. See the top of this file. */
export function list(system = SYSTEM) {
  const sys = { ...SYSTEM, ...system }
  const where = attempt(() => folder(sys, false))
  if (where === null) return []
  const now = sys.wall()
  return poolFiles(where).flatMap((file) => {
    const pool = attempt(() => readPool(where, file, undefined))
    if (pool === null) return []
    return [...pool.stacks].sort((a, b) => a.n - b.n).map((stack) => ({
      stack: stack.n, repo: pool.repo, state: stack.state, ...(isText(stack.lease) ? { lease: stack.lease } : {}),
      idleMin: stack.state === 'free' ? Math.max(0, Math.floor((now - (stack.freeSince ?? now)) / 60_000)) : 0,
    }))
  })
}

/** The start record of a stack a sweep starts for a waiting run. See the top of this file. */
export function startOf(repo, n, system = SYSTEM) {
  const sys = { ...SYSTEM, ...system }
  const where = isText(repo) ? attempt(() => folder(sys, false)) : null
  const stack = where ? attempt(() => readPool(where, fileOf(repo), repo))?.stacks.find((one) => one.n === n) : undefined
  return stack?.state === 'starting' && isText(stack.for) && Number.isSafeInteger(stack.by?.pid) ? { for: stack.for, by: stack.by } : null
}
