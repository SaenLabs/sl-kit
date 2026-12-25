// broker-stacks.mjs: a pool of each repo's own stacks for the runs broker.mjs starts with `--needs stack`.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by broker.mjs (and
// the watchman); it has no command line. Importing it runs nothing; the system argument of each function is for tests.
// It starts only the repo's own commands.stackUp, stackDown and stackReset, each as `/bin/bash -c <the repo's text>` with
// `{stack}` replaced by the stack's name (nameOf: digits, or letters, digits, _ and -) and nothing else on the command
// line, and `git worktree list` from a list of arguments. It never starts a container tool itself and never deletes
// data: what stackDown does is the repo's. With commands.stackUp not set nothing changes: take answers {stack: null}.
//
// THE POOL of a repo is <stateDir>/stacks/<name>-<hash>.json (mode 0600; the name is the repo id with every other
// character than A-Za-z0-9 . _ - made `-`, the hash its sha256): { repo, commands, limits, sizes, waits?, fresh?, rests?, stacks: [{ n,
// state, lease?, for?, worktree, since, freeSince?, by?, ports? }] }. Each change is made holding stacks/.lock
// (broker-names.mjs withLock); the commands run after the lock is given back. A state is busy (a lease holds it), free,
// starting (its stackUp runs), resetting (its stackReset runs, or stack-fresh.mjs asks it), stopping (its stackDown runs) or `stop failed`; `by`
// names the process of a starting, resetting or stopping stack. A pool file that is a link, another user's, looser than
// 0600 or not a pool: not used and not written, one line, and take answers {stack: null}.
// A STACK'S SIZE is the drop in MemAvailable across its stackUp (at least 0.1 GB), the median of the repo's last 3;
// 1.5 GB before the first. ROOM FOR ONE MORE: fewer stacks than broker.stacks.max (a whole number; "auto": no count
// limit), and free memory (MemAvailable less broker.reserveMemGb as broker.mjs caps it: at most a quarter of the memory,
// broker-caps.mjs reserveOf, and prod-guard.mjs's prod reserve beside it; less the size of each stack still starting) at
// least the size. PROD (118.12): no command runs for a stack named as a protected container, nor while the machine file is unsure.
// ONE ALLOCATOR (1.9.2, story 113.7). broker.stacks.names adopts the repo's own stacks; names, OLD LEASES and stack ports
// are broker-ports.mjs's. An entry keeps its `name`; its commands get `{stack}` and SAEN_STACK_NAME = it, SAEN_STACK_ID
// = n. A listed name's live old lease: take throws; a stack's own: it is not handed out, started or stopped, and sweep
// stops and starts none. A named stack needs room as any other but is not measured (it may be up already: its stackUp
// must succeed then). N TOGETHER: a lease with `stackCount` N gets N stacks in one take or none (give frees all); N
// over a whole broker.stacks.max throws; while it waits (`wants`, id to N) a run that came later waits behind it. A
// lease take tells to wait is kept in `waits` (id to time) for sweep. QUIET RUNS: while another lease is quiet on
// limits.quietName and not still taking its stacks (quietRun), take starts no stack (a free one is still given), sweep
// starts and stops none, and a failed reset leaves the stack `stop failed`; broker.mjs grants no quiet lease while a stack
// starts or stops (moving). With broker.stacks.ports the pool's lock is taken inside leases/.lock (review L1).
//
// FOR broker.mjs AND THE WATCHMAN. settings: the settings as opt-in.mjs reads them ({ commands, broker }). lease: the
// lease file ({ id, repo, worktree, ... }). Events go to system.log({ type, repo, lease?, reason }).
//   take(lease, settings, system)  a promise: {stack: null} without commands.stackUp; else {stack: <n>}, a free stack
//                       of the lease's repo (fresh: stack-fresh.mjs) marked busy; else, with room, it runs stackUp with SAEN_STACK_ID=<n>,
//                       SAEN_LEASE and, when broker.stacks.lean (default true), SAEN_STACK_LEAN=1 in the lease's
//                       worktree, logs `stack-start` and answers {stack: <n>} after exit 0; else {wait: 'stack: <k> of
//                       <k> busy; one more needs <g> GB, <f> GB free'}. A stackUp that exits non-zero, or runs over
//                       10 minutes (its process group is stopped), rejects: `stack <n> could not start:
//                       commands.stackUp exit <c>; its last lines: <log>`; its slot is free again, its number rests 30 min. lease.stackCount N
//                       (1 to 64; 1): N stacks or none (N TOGETHER), {stack: <first>, stacks: [...]} when N > 1
//   give(lease, system)  a promise: the lease's stack runs stackReset (when set) and is free; a reset that fails runs
//                       stackDown instead (`stack-stop`). {stack, act: free|stop|stop failed}, or null when it held none
//   sweep(settings, system)  a promise of [{stack, repo, act: stop|free|start, why}] over every pool, in this order: a
//                       busy stack whose lease is not live (read under the pool lock) is freed as give does (stopped
//                       when git no longer lists its worktree); a starting, resetting or stopping stack whose process
//                       is gone, and a `stop failed` one, gets stackDown once; a free stack whose worktree git no
//                       longer lists is stopped, from a listed worktree of the repo; a free stack idle for
//                       broker.stacks.idleStopMin (20) minutes is stopped, the longest idle first, keeping
//                       broker.stacks.min (0); then, when a run waits for `stack` (a leases/<id>.wait entry naming it
//                       and the repo, or a STACK WAIT) and the repo has no free stack but room for one more, it starts
//                       one stack, free for that run (stackUp with that run's id as SAEN_LEASE, R49), `stack-start`
//                       logged. At most one start a sweep. A pool's commands and broker.stacks are those of its repo's
//                       last take; settings fills what a pool lacks. A stackDown that fails leaves the stack `stop
//                       failed`: tried once at each later sweep, never in a loop
//   list(system)        [{stack, name? (its own, when not its number), repo, state, lease?, ports?, idleMin, fresh?, rest?}], for `status`
//   startOf(repo, n, system)  { for, by } of the repo's stack n while a sweep starts it for a waiting run (`for` its
//                       lease id, `by` the sweeping process), else null: require-lease.mjs's proof for R49 (M6)
//   moving(system)      { name, state, repo } of a stack starting or stopping (its process alive), else null
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { reserveOf, SYSTEM as CAPS_SYSTEM } from './broker-caps.mjs'
import { withLock } from './broker-names.mjs'
import { clearOld, liveOldLeases, markOld, nameIn, nameOf, poolKeys, portsOf, shortOf, stackPortsFor, withPorts } from './broker-ports.mjs'
import * as PROD from './prod-guard.mjs'; import { freshStep, freshTurn, lastLines, listed, restAfter, restRows, rested } from './stack-fresh.mjs'
import { identity, openState, SYSTEM as LEDGER_SYSTEM, safeText } from './run-ledger.mjs'

const [GIB, FIRST_SIZE_GB, LEAST_SIZE_GB, SIZES_KEPT] = [1024 ** 3, 1.5, 0.1, 3]
const [START_LIMIT_MS, KILL_AFTER_MS, GIT_MS] = [10 * 60_000, 5_000, 10_000]
const LIMITS = Object.freeze({ min: 0, max: 'auto', idleStopMin: 20, lean: true })
const COMMANDS = ['stackUp', 'stackDown', 'stackReset']
const STATES = ['busy', 'free', 'starting', 'resetting', 'stopping', 'stop failed']
const MOVING = ['starting', 'resetting', 'stopping']
const [ENTRY, POOL_FILE] = [/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(json|wait)$/, /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}-[0-9a-f]{16}\.json$/]
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const why = (error) => (error instanceof Error ? error.message : String(error))
const [tenth, isText, gb] = [(n) => Math.round(n * 10) / 10, (value) => typeof value === 'string' && value.length > 0, (n) => String(tenth(n))]

/** What this file needs beside broker-caps.mjs's system (memory, env, identity, state folder). Tests pass their own. */
export const SYSTEM = Object.freeze({
  ...CAPS_SYSTEM,
  wall: () => Date.now(),
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
  identity: (pid) => identity(pid, LEDGER_SYSTEM),
  log: () => {}, // broker.mjs passes broker-log.mjs's
  startLimitMs: START_LIMIT_MS,
  /** Runs a repo's command text with /bin/bash -c in its own process group, input closed, output to stderr (stack-fresh.mjs lastLines):
   * a promise of { code (128 + a signal that ended it; 127 when it cannot start), tail, first, late }. Past limitMs (late) the group gets SIGTERM, then SIGKILL after KILL_AFTER_MS. */
  run: (text, { cwd, env, limitMs }) => new Promise((resolve_) => {
    let [child, kept, over] = [null, null, false]; const done = (code) => resolve_({ code, tail: kept?.tail() ?? '', first: kept?.first() ?? '', late: over })
    try { child = spawn('/bin/bash', ['-c', text], { cwd, env, detached: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] }); kept = lastLines(child) } catch { return done(127) }
    const group = (signal) => attempt(() => process.kill(-child.pid, signal))
    const late = setTimeout(() => ((over = true), group('SIGTERM'), setTimeout(() => group('SIGKILL'), KILL_AFTER_MS)), limitMs)
    child.on('error', () => (clearTimeout(late), done(127)))
    child.on('exit', (code, signal) => (clearTimeout(late), kept.settle().then(() => done(code ?? 128 + (signal === null ? 0 : osSignal(signal))))))
  }),
  /** The worktrees `git worktree list` lists, from a folder of the repo; null when git cannot tell. */
  worktrees: (cwd) => {
    const ran = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd, encoding: 'utf8', timeout: GIT_MS, shell: false, stdio: ['ignore', 'pipe', 'ignore'] })
    if (ran.error || ran.status !== 0) return null
    return ran.stdout.split('\n').filter((line) => line.startsWith('worktree ')).map((line) => line.slice('worktree '.length))
  },
})
const osSignal = (name) => ({ SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 })[name] ?? 0
class BadPool extends Error {} // a pool file that cannot be used: its message is printed

// ── the pool files ───────────────────────────────────────────────────────────
const fileOf = (repo, name = repo.replace(/[^A-Za-z0-9_.-]/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 32) || 'repo') =>
  `${name}-${createHash('sha256').update(repo).digest('hex').slice(0, 16)}.json`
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
const shaped = (stack) => Number.isSafeInteger(stack?.n) && stack.n > 0 && STATES.includes(stack.state) && typeof stack.worktree === 'string' && Number.isFinite(stack.since)
/** A repo's pool: a new one when it has no file; throws BadPool when its file cannot be used. */
function readPool(where, file, repo) {
  let [bytes, value] = [null, null]
  try { bytes = where.state.read(`stacks/${file}`); value = bytes === null ? null : JSON.parse(bytes.toString()) } catch (error) { throw new BadPool(why(error)) }
  if (bytes === null) return { repo, commands: {}, limits: {}, sizes: [], stacks: [] }
  const ok = (repo === undefined ? isText(value?.repo) : value?.repo === repo) && Array.isArray(value.stacks) && value.stacks.every(shaped) &&
    Array.isArray(value.sizes) && value.sizes.every(Number.isFinite) && typeof value.commands === 'object' && typeof value.limits === 'object'
  if (!ok) throw new BadPool('it is not a stack pool')
  return value
}
/** Writes a whole pool: a draft, then a rename, so a reader never sees half of it. */
function writePool(where, file, pool, draft = join(where.dir, `.${randomUUID()}`)) {
  writeFileSync(draft, JSON.stringify(pool), { flag: 'wx', mode: 0o600 }), renameSync(draft, join(where.dir, file))
}
/** The pool files there are; every pool of them that can be read (none when the folder cannot be used). */
const poolFiles = (where) => attempt(() => readdirSync(where.dir), []).filter((name) => POOL_FILE.test(name)).sort()
const pools = (sys, where = attempt(() => folder(sys, false))) => (where ? poolFiles(where).map((file) => attempt(() => readPool(where, file, undefined))).filter(Boolean) : [])

/** True unless the entry's process is surely gone or another process now (as broker.mjs). */
const alive = (entry, system, now = attempt(() => system.identity(entry.pid), { is: 'cannot read' })) =>
  now.is === 'cannot read' || (now.is === 'running' && now.bootId === entry.bootId && now.start === entry.start)
/** Runs work(pool) (synchronous) holding leases/.lock, then stacks/.lock; a pool it changed (work returns { pool, ... })
 * is written. broker.mjs picks a lease's ports and checks moving under leases/.lock (reviews L1, 113.7b L1). */
async function locked(where, file, repo, system, work) {
  const [me, held, leases] = [mine(system), (other) => alive(other, system), join(where.state.path, 'leases')]
  attempt(() => mkdirSync(leases, { mode: 0o700 }))
  return withLock(leases, me, system, held, () => withLock(where.dir, me, system, held, () => {
    const pool = readPool(where, file, repo)
    const out = work(pool)
    if (out?.write !== false) writePool(where, file, pool)
    return out
  }))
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
const commandsOf = (settings) => Object.fromEntries(COMMANDS.filter((name) => isText(settings?.commands?.[name])).map((name) => [name, settings.commands[name]]))
function limitsOf(settings) {
  const given = settings?.broker?.stacks ?? {}
  const limits = { ...LIMITS }
  if (Number.isSafeInteger(given.min) && given.min >= 0) limits.min = given.min
  if (given.max === 'auto' || (Number.isSafeInteger(given.max) && given.max >= 1)) limits.max = given.max
  if (Number.isFinite(given.idleStopMin) && given.idleStopMin > 0) limits.idleStopMin = given.idleStopMin
  if (typeof given.lean === 'boolean') limits.lean = given.lean
  Object.assign(limits, poolKeys(settings)) // names, oldLeases, ports and portRange of 1.9.2
  const reserve = settings?.broker?.reserveMemGb // else broker.mjs's default (reserveOf)
  if (Number.isFinite(reserve) && reserve >= 0) limits.reserveMemGb = reserve
  return limits
}
/** The size of the next stack: the median of the last sizes, at least 0.1 GB; 1.5 GB before the first. */
function sizeOf(pool) {
  const sizes = pool.sizes.slice(-SIZES_KEPT).sort((a, b) => a - b)
  if (sizes.length === 0) return FIRST_SIZE_GB
  const middle = sizes.length / 2 // the median, below
  return Math.max(LEAST_SIZE_GB, tenth(sizes.length % 2 === 1 ? sizes[Math.floor(middle)] : (sizes[middle - 1] + sizes[middle]) / 2))
}
const availableGb = (system) => { const memory = attempt(() => system.memory()); return Number.isFinite(memory?.available) ? memory.available / GIB : 0 }
/** The broker's reserve as broker.mjs applies it: at most a quarter of the memory (M5). */
const reserveGb = (limits, system) => {
  const total = attempt(() => system.memory()?.total) / GIB
  const set = { broker: limits.reserveMemGb === undefined ? {} : { reserveMemGb: limits.reserveMemGb } }
  return (Number.isFinite(total) && total > 0 ? reserveOf(set, 1, total).reserveMemGb : set.broker.reserveMemGb ?? 8) + PROD.memGbOf(system) // prod's: a term beside it
}
export { nameOf }
const adopted = (n, limits) => n <= (limits?.names?.length ?? 0)
/** { ok, n, name, size, reason, ports? }: whether one more stack fits now (under the lock); a named one as any other. */
function roomOf(pool, limits, system, where) {
  const size = sizeOf(pool)
  const starting = pool.stacks.filter((stack) => stack.state === 'starting').length
  const free = Math.max(0, tenth(availableGb(system) - reserveGb(limits, system) - starting * size))
  const busy = pool.stacks.filter((stack) => ['busy', 'starting', 'resetting'].includes(stack.state)).length
  const counted = limits.max === 'auto' || pool.stacks.length < limits.max
  let n = 1 // a number and a name no entry has (an entry keeps the name it was started with) and not rested (stack-fresh.mjs)
  while (pool.stacks.some((stack) => stack.n === n || nameIn(stack) === nameOf(n, limits.names)) || rested(pool, n, system.wall())) n += 1
  const name = nameOf(n, limits.names)
  if (limits.oldLeases && liveOldLeases(limits.oldLeases, [name], system).length > 0) return { ok: false, n, name, size, reason: `stack: ${name} is held by the repo's own lease file` }
  const reason = `stack: ${busy} of ${busy} busy; one more needs ${gb(size)} GB, ${gb(free)} GB free`
  const ok = counted && free >= size
  if (!ok || !limits.ports) return { ok, n, name, size, reason }
  const got = attempt(() => stackPortsFor(limits, [...pool.stacks, ...(where ? entries(where, system).map((entry) => entry.value) : [])], system), { ports: null, free: 0 })
  return got.ports === null ? { ok: false, n, name, size, reason: shortOf(limits.ports, got.free) } : { ok, n, name, size, reason, ports: got.ports }
}
/** A new pool entry for room (roomOf): its number, its own name and its ports. */
const slotOf = (room, more) => ({ n: room.n, name: room.name, ...more, ...(room.ports ? { ports: room.ports } : {}) })
const isDir = (path) => isText(path) && isAbsolute(path) && attempt(() => statSync(path).isDirectory(), false)
/** Runs one of the repo's commands for stack n: its exit code (127 when it is not set or has no folder to run in); out.tail its last lines. */
async function command(name, pool, n, cwd, extra, system, out = {}) {
  const text = pool.commands[name]
  if (!isText(text) || !isDir(cwd)) return 127
  const stack = pool.stacks.find((one) => one.n === n)
  const env = withPorts({ ...attempt(() => system.env(), {}) }, portsOf(stack)) // the stack's own ports, or none
  for (const key of ['SAEN_STACK_ID', 'SAEN_STACK_NAME', 'SAEN_STACK_LEAN', 'SAEN_LEASE']) delete env[key] // only what extra gives
  const label = stack ? nameIn(stack) : nameOf(n, pool.limits?.names) // the name it was started with
  Object.assign(env, extra, { SAEN_STACK_ID: String(n), SAEN_STACK_NAME: label })
  const limitMs = name === 'stackUp' ? system.startLimitMs : START_LIMIT_MS
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(label) || PROD.stackRefused(label, system)) return 127 // a name only; never prod's (118.12)
  const ran = await Promise.resolve().then(() => system.run(text.replaceAll('{stack}', label), { cwd, env, limitMs })).catch(() => 127)
  const code = ((out.tail = typeof ran?.tail === 'string' ? ran.tail : ''), ran?.code ?? ran) // { code, tail } (a test's runner: the code)
  return Number.isSafeInteger(code) ? code : 127
}
const upEnv = (pool, lease) => ({ ...(isText(lease) ? { SAEN_LEASE: lease } : {}), ...(pool.limits.lean === false ? {} : { SAEN_STACK_LEAN: '1' }) })

/** Runs stackUp for stack n (its slot is taken already): { code, tail }, and the pool's sizes updated after exit 0. lease:
 * the taker (the stack is busy for it); without one it is free, and `forLease` (the waiter it starts for) is its SAEN_LEASE. */
async function startOne(where, file, repo, n, cwd, lease, system, forLease = lease) {
  const [before, out] = [availableGb(system), {}]
  const pool = readPool(where, file, repo)
  const code = await command('stackUp', pool, n, cwd, upEnv(pool, forLease), system, out)
  const drop = Math.max(LEAST_SIZE_GB, tenth(before - availableGb(system)))
  await locked(where, file, repo, system, (now) => {
    const at = now.stacks.findIndex((stack) => stack.n === n && stack.state === 'starting')
    if (restAfter(now, n, { code, tail: out.tail }, system.wall()) !== 0) return void (at >= 0 && now.stacks.splice(at, 1)) // a failure rests (stack-fresh.mjs)
    if (!adopted(n, now.limits)) now.sizes = [...now.sizes, drop].slice(-SIZES_KEPT) // a named stack may be up already
    if (at >= 0) Object.assign(now.stacks[at], lease === undefined ? { state: 'free', freeSince: system.wall() } : { state: 'busy' }, { by: undefined })
  })
  return { code, tail: out.tail }
}
const log = (system, event) => attempt(() => system.log(event))
const mine = (system) => { const me = attempt(() => system.identity(system.pid), {}); return { pid: system.pid, bootId: me.bootId, start: me.start } }

/** A run's stack. See the top of this file. */
export async function take(lease, settings, system = SYSTEM) {
  const sys = { ...SYSTEM, ...system }
  const commands = commandsOf(settings)
  if (!isText(commands.stackUp)) return { stack: null }
  if (!isText(lease?.id) || !isText(lease.repo) || !isText(lease.worktree)) throw new TypeError('a lease with id, repo and worktree is needed')
  const [repo, file, limits] = [lease.repo, fileOf(lease.repo), limitsOf(settings)]
  const want = Number.isSafeInteger(lease.stackCount) && lease.stackCount >= 1 && lease.stackCount <= 64 ? lease.stackCount : 1
  if (limits.max !== 'auto' && want > limits.max) throw new Error(`--stacks ${want} is more than broker.stacks.max (${limits.max}): the pool can never give that many`) // 113.7b M4
  const old = limits.names && limits.oldLeases ? liveOldLeases(limits.oldLeases, limits.names, sys) : []
  if (old.length > 0) throw new Error(`the repo's own stack leases are live (${old.slice(0, 3).join(', ')}): broker.stacks.names is not adopted until they are gone (settings.md, "Handing a repo's own stack pool to the broker")`)
  let [where, got] = [null, null]; const turn = { want, me: mine(sys), pick: (stack) => nameIn(stack) === nameOf(stack.n, limits.names) && !(limits.oldLeases && liveOldLeases(limits.oldLeases, [nameIn(stack)], sys).length > 0), quiet: () => quietRun(where, sys, limits.quietName, lease.id),
    lock: (work) => locked(where, file, repo, sys, work), again: () => take(lease, settings, { ...system, memo: sys.memo }), reset: (n, p = readPool(where, file, repo)) => (isText(p.commands.stackReset) ? command('stackReset', p, n, lease.worktree, {}, sys) : null) } // stack-fresh.mjs
  try {
    where = folder(sys, true)
    got = await locked(where, file, repo, sys, (pool) => {
      Object.assign(pool, { commands, limits })
      const waits = (pool.waits = isWaits(pool.waits) ? pool.waits : {})
      const held = pool.stacks.filter((stack) => stack.lease === lease.id && stack.state === 'busy')
      if (held.length > 0) return { stacks: held.map((stack) => stack.n), names: held.map(nameIn), start: [] }
      // N TOGETHER's turn (113.7b M5): a run that came after a live one waiting for N stacks waits behind it
      const [wants, live] = [(pool.wants = isWaits(pool.wants) ? pool.wants : {}), entries(where, sys)]
      for (const id of Object.keys(wants)) if (!leaseLive(id, live) || !Number.isFinite(waits[id])) delete wants[id]
      const behind = Object.keys(wants).find((id) => id !== lease.id && waits[id] < (waits[lease.id] ?? sys.wall()))
      if (behind) return (waits[lease.id] = waits[lease.id] ?? sys.wall(), { wait: `stack: behind a run that waits for ${wants[behind]} stacks together` })
      const free = freshStep(pool, lease, sys, turn) // the free stacks of the taker's names it may hand out, or { check } (stack-fresh.mjs)
      if (!Array.isArray(free)) return free
      const starts = [] // all N or none: the slots to start are pushed one by one, each counted in the next one's room
      const quiet = free.length < want ? quietRun(where, sys, limits.quietName, lease.id) : undefined
      while (free.length + starts.length < want) {
        const room = quiet ? { reason: `stack: a start waits for ${quiet.class} '${safeText(String(quiet.what)).slice(0, 64)}' (--quiet ${limits.quietName})` } : roomOf(pool, limits, sys, where)
        if (!room.ok) pool.stacks = pool.stacks.filter((stack) => !starts.includes(stack)) // none, never part
        if (!room.ok) return (waits[lease.id] = waits[lease.id] ?? sys.wall(), want > 1 && (wants[lease.id] = want), { wait: room.reason })
        starts.push(slotOf(room, { state: 'starting', lease: lease.id, worktree: lease.worktree, since: sys.wall(), by: mine(sys) }))
        pool.stacks.push(starts.at(-1))
      }
      for (const stack of free) Object.assign(stack, { state: 'busy', lease: lease.id, worktree: lease.worktree, freeSince: undefined, by: undefined })
      delete waits[lease.id], delete wants[lease.id]
      const all = [...free, ...starts]
      return { stacks: all.map((stack) => stack.n), names: all.map(nameIn), start: starts.map((stack) => stack.n) }
    })
  } catch (error) {
    if (!(error instanceof BadPool)) throw error
    attempt(() => sys.err(`broker: the stack pool ${file} cannot be used (${safeText(why(error)).slice(0, 200)}); the run holds stack alone\n`))
    return { stack: null }
  }
  if (got.stacks === undefined) return freshTurn(got, lease, sys, turn) // a wait, a rejection, or a stack to ask (stack-fresh.mjs)
  const nameAt = (n) => got.names[got.stacks.indexOf(n)]
  for (const name of got.names) markOld(limits.oldLeases, name, lease, sys) // the repo's own script sees it held
  const ran = await Promise.all(got.start.map((n) => startOne(where, file, repo, n, lease.worktree, lease.id, sys)))
  const failed = got.start.findIndex((_, i) => ran[i].code !== 0)
  if (failed >= 0) {
    clearOld(limits.oldLeases, nameAt(got.start[failed]), lease, sys)
    if (got.stacks.length > 1) await give(lease, sys) // none, never part: what it took goes back
    throw new Error(`stack ${nameAt(got.start[failed])} could not start: commands.stackUp exit ${ran[failed].code}${ran[failed].tail ? `; its last lines: ${ran[failed].tail}` : ''}`)
  }
  for (const n of got.start) log(sys, { type: 'stack-start', repo, lease: lease.id, reason: `stack ${nameAt(n)}` })
  return { stack: got.stacks[0], ...(got.stacks.length > 1 ? { stacks: got.stacks } : {}) }
}
const isWaits = (value) => typeof value === 'object' && value !== null && !Array.isArray(value) && Object.values(value).every(Number.isFinite)
/** A live lease other than `self` quiet on `name` that is not still taking its stacks: its command runs (`pgid`), it
 * took its stack, or it needs none (review M3: granted, about to run); or a quiet waiting run broker.mjs marked
 * `stilled` (held only by a moving stack, 113.7b M1). Two quiet runs that each take a stack never hold each other off. */
const quietRun = (where, system, name, self) => entries(where, system).find(({ kind, value }) => value.id !== self && (kind === 'json'
  ? Number.isSafeInteger(value.pgid) || Number.isInteger(value.stack) || !(Array.isArray(value.needs) && value.needs.includes('stack'))
  : Number.isFinite(value.stilled)) && Array.isArray(value.quiet) && value.quiet.includes(name ?? poolKeys({}).quietName))?.value
/** The first pool stack (of any repo) starting or stopping while its process lives: { name, state, repo }, or null
 * (broker.mjs's QUIET GRANT, review M3). */
export function moving(system = SYSTEM) {
  const sys = { ...SYSTEM, ...system }
  const all = pools(sys).flatMap((pool) => pool.stacks.map((stack) => ({ stack, repo: pool.repo })))
  const found = all.find(({ stack }) => ['starting', 'stopping'].includes(stack.state) && stack.by && alive(stack.by, sys))
  return found ? { name: nameIn(found.stack), state: found.stack.state, repo: found.repo } : null
}

/** Stops stack n with stackDown from cwd: true when it is gone. The stack is `stopping` already. */
async function stopOne(where, file, repo, n, cwd, why_, system) {
  const pool = readPool(where, file, repo)
  const [code, label] = [await command('stackDown', pool, n, cwd, {}, system), nameIn(pool.stacks.find((stack) => stack.n === n) ?? { n })]
  await locked(where, file, repo, system, (now) => {
    const at = now.stacks.findIndex((stack) => stack.n === n)
    if (at < 0) return
    if (code === 0) now.stacks.splice(at, 1)
    else Object.assign(now.stacks[at], { state: 'stop failed', lease: undefined, by: undefined, failedAt: system.wall() })
  })
  if (code === 0) log(system, { type: 'stack-stop', repo, reason: `stack ${label}: ${why_}` })
  return code === 0 ? why_ : `${why_}; stop failed (commands.stackDown exit ${code})`
}

/** Resets stack n for reuse (it is `resetting`): free, or stopped when the reset fails. */
async function resetOne(where, file, repo, n, cwd, otherCwd, system) {
  const pool = readPool(where, file, repo)
  const code = isText(pool.commands.stackReset) ? await command('stackReset', pool, n, cwd, {}, system) : 0
  const out = await locked(where, file, repo, system, (now) => {
    const stack = now.stacks.find((one) => one.n === n)
    if (stack === undefined) return { act: null, write: false }
    const hold = code !== 0 && quietRun(where, system, now.limits?.quietName) !== undefined // QUIET RUNS: a later sweep stops it
    if (code === 0) Object.assign(stack, { state: 'free', lease: undefined, by: undefined, freeSince: system.wall() })
    else Object.assign(stack, { state: hold ? 'stop failed' : 'stopping', lease: undefined, by: hold ? undefined : mine(system) })
    return { act: code === 0 ? 'free' : hold ? 'stop failed' : 'stop' }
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
      const held = pool.stacks.filter((one) => one.lease === lease.id && one.state === 'busy')
      if (held.length === 0) return { write: false }
      for (const stack of held) Object.assign(stack, { state: 'resetting', by: mine(sys) })
      return { old: pool.limits?.oldLeases, held: held.map((stack) => ({ n: stack.n, name: nameIn(stack), cwd: isDir(lease.worktree) ? lease.worktree : stack.worktree })) }
    })
    if (got.held === undefined) return null
    for (const one of got.held) clearOld(got.old, one.name, lease, sys)
    const done = await Promise.all(got.held.map((one) => resetOne(where, file, repo, one.n, one.cwd, one.cwd, sys)))
    return { stack: got.held[0].n, act: done[0].act, ...(got.held.length > 1 ? { stacks: got.held.map((one, i) => ({ stack: one.n, act: done[i].act })) } : {}) }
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
  const said = (error) => (attempt(() => system.err(`broker: the stack pool ${file} cannot be used (${safeText(why(error)).slice(0, 200)})\n`)), null)
  const pool = (() => { try { return readPool(where, file, undefined) } catch (error) { return said(error) } })()
  if (pool === null) return []
  const repo = pool.repo
  pool.commands = Object.keys(pool.commands).length > 0 ? pool.commands : commandsOf(settings)
  const limits = { ...limitsOf(settings), ...pool.limits }
  // a run queued for its lease that needs a stack, or a run with its lease that take() told to wait (pool.waits)
  const inTake = (entry, waits) => entry.kind === 'json' && isWaits(waits) && Number.isFinite(waits[entry.value.id])
  const waitersOf = (live, waits = pool.waits) => live.filter((entry) => entry.value.repo === repo && Array.isArray(entry.value.needs) && entry.value.needs.includes('stack') &&
    (entry.kind === 'wait' || inTake(entry, waits))).map((entry) => (inTake(entry, waits) ? { ...entry, value: { arrival: waits[entry.value.id], ...entry.value } } : entry))
  const listed = listedOf(pool, waitersOf(entries(where, system)), system)
  const gone = (stack) => listed !== null && !listed.has(stack.worktree)
  const now = system.wall()
  const actions = []
  const act = (stack, kind, reason) => actions.push({ stack: stack.n, repo, act: kind, why: reason })
  // what to do, chosen under the lock; the commands run after it
  const plan = await locked(where, file, repo, system, (pool_) => {
    const [steps, live] = [[], entries(where, system)] // read under the pool's lock, as take marks a stack busy (H1)
    if (isWaits(pool_.waits)) pool_.waits = Object.fromEntries(Object.entries(pool_.waits).filter(([id]) => leaseLive(id, live))) // gone: dropped
    const names = [...new Set([...(limits.names ?? []), ...pool_.stacks.map(nameIn)])] // QUIET RUNS and OLD LEASES: no stop or start
    const hush = quietRun(where, system, limits.quietName) !== undefined || (limits.oldLeases && liveOldLeases(limits.oldLeases, names, system).length > 0)
    const stopping = (stack, reason) => hush || (Object.assign(stack, { state: 'stopping', lease: undefined, by: mine(system) }), steps.push({ stack, stop: reason }))
    for (const stack of pool_.stacks) {
      if (stack.state === 'busy' && !leaseLive(stack.lease, live)) {
        if (gone(stack)) { if (hush) continue; stopping(stack, 'worktree removed') }
        else {
          steps.push({ stack, reset: `lease ${stack.lease} ended` })
          clearOld(limits.oldLeases, nameIn(stack), { id: stack.lease }, system)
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
    return { steps, waiting: hush ? [] : waitersOf(live, pool_.waits) }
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
    const room = roomOf(pool_, { ...limits, ...pool_.limits }, system, where)
    if (!room.ok) return { write: false }
    pool_.stacks.push(slotOf(room, { state: 'starting', for: first.id, worktree: first.worktree, since: system.wall(), by: mine(system) }))
    return { start: room.n, name: room.name }
  })
  if (got.start === undefined) return actions
  started.done = true
  const { code } = await startOne(where, file, repo, got.start, first.worktree, undefined, system, first.id) // R49: its SAEN_LEASE
  const reason = `${first.class} '${safeText(String(first.what)).slice(0, 64)}' waits for a stack`
  if (code === 0) log(system, { type: 'stack-start', repo, lease: first.id, reason: `stack ${got.name}` })
  actions.push({ stack: got.start, repo, act: 'start', why: code === 0 ? reason : `${reason}; commands.stackUp exit ${code}` })
  return actions
}

/** The pool's upkeep. See the top of this file. */
export async function sweep(settings, system = SYSTEM) {
  const sys = { ...SYSTEM, ...system }
  let where = null
  try { where = folder(sys, false) } catch (error) { attempt(() => sys.err(`broker: ${safeText(why(error)).slice(0, 200)}\n`)) }
  if (where === null) return []
  const [started, actions] = [{ done: false }, []]
  for (const file of poolFiles(where)) actions.push(...(await sweepPool(where, file, settings, started, sys)))
  return actions
}

/** The pool stacks, for `status`. See the top of this file. */
export function list(system = SYSTEM) {
  const sys = { ...SYSTEM, ...system }
  const now = sys.wall()
  return pools(sys).flatMap((pool) => [...pool.stacks, ...restRows(pool, now)].sort((a, b) => a.n - b.n).map((stack) => ({ ...listed(pool, stack, now),
    stack: stack.n, ...(nameIn(stack) !== String(stack.n) ? { name: nameIn(stack) } : {}), repo: pool.repo, state: stack.state, ...(isText(stack.lease) ? { lease: stack.lease } : {}),
    ...(portsOf(stack).length > 0 ? { ports: portsOf(stack) } : {}),
    idleMin: stack.state === 'free' ? Math.max(0, Math.floor((now - (stack.freeSince ?? now)) / 60_000)) : 0,
  })))
}

/** The start record of a stack a sweep starts for a waiting run. See the top of this file. */
export function startOf(repo, n, system = SYSTEM) {
  const sys = { ...SYSTEM, ...system }
  const where = isText(repo) ? attempt(() => folder(sys, false)) : null
  const stack = where ? attempt(() => readPool(where, fileOf(repo), repo))?.stacks.find((one) => one.n === n) : undefined
  return stack?.state === 'starting' && isText(stack.for) && Number.isSafeInteger(stack.by?.pid) ? { for: stack.for, by: stack.by } : null
}
