// broker-log.mjs: the event log of broker.mjs, the files of a run, and the optional broker modules it calls.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by broker.mjs (and
// broker-status.mjs); it has no command line. It uses Node built-ins and starts only git (the repo's id, through
// run-ledger.mjs and opt-in.mjs) and, when it is on, `node .saen/watchman.mjs pass --quick`, from a list of arguments
// and never through a shell. Importing it runs nothing; the system argument of each function is for tests.
// The CPU readings and the caller's right come through the system it is given (broker-caps.mjs SYSTEM's cpuUsed,
// cpuSecondsOf and inChain, which broker.mjs's SYSTEM has); a system without them reads nothing and refuses every cancel.
//
// THE EVENT LOG: `<state folder>/leases/events.jsonl`, mode 0600, one line of JSON an event (run-ledger.mjs's
// appendLine): { time (ISO), type, lease?, class?, what?, repo?, reason?, waitedS?, ranS?, ... }. `type` is one of
// TYPES. At MAX_BYTES the file moves to `events.jsonl.1` (one kept) before the next line. A write that fails (a full
// disk, a link, another user's file, a looser mode) prints one line on stderr and never fails a run. broker.mjs's
// waiting runs do not look again when this file changes (its waker leaves these names out).
// BOOKED AND USED (story 113.3): `grant` has `booked` ({ cpu, memGb }: its grant) and `machine`; the first `wait` of a
// run has `asked` ({ cpu, memGb }: its minimum) and `machine`; `machine` is { booked (the live leases' grants, summed),
// usedCpu (the CPUs they use by broker-caps.mjs cpuUsed, summed over those measured; null when none is), unmeasured
// (how many are not), idleCpu (the machine's CPUs less the one-minute load, at that moment; null when unread) }.
// SHARED SERVICES (story 113.7, broker-names.mjs): the `grant` and `end` of a lease that uses a broker.shared name have
// `shared` ({ <name>: the live leases that use it, this one counted, when it was granted }), so a report can set a
// run's time beside how many runs shared the service with it.
// USE PER MINUTE: from its grant, the run's process reads the lease's CPU-seconds every 5 s (broker-caps.mjs
// cpuSecondsOf: its scope's cgroup cpu.stat, else its process tree); its `end` has `booked` (its grant as granted),
// `usedCpu` (CPUs on average over the run) and `usedPerMin` (CPUs in each minute, the last one partial), both left
// out when nothing could be read; a lease taken with acquire() alone (a full check) gets the same `end` when this process
// releases it (endTracked). THE STACK WAIT: a run that waits for a pool stack logs `stack-wait` ({ reason }) when that
// wait starts, and again ({ reason, stack (null when none was taken, a throw too), waitedS, waitedMin }) when it ends. `cancel`: a waiting
// run that `broker.mjs cancel` ended ({ by: the caller's pid }). `soft-limit` (1.9.6, macOS): a lease over its grant
// for 30 s, its processes reniced (broker-soft.mjs: { usedCpu, grant, overSince, overS, reniced, failed, restored }).
// THE FILES OF A RUN: `<state folder>/progress/<lease>.txt` (the folder 0700; the file is the command's to write,
// SAEN_PROGRESS_FILE), `<state folder>/idle/<lease>.json` (what rule 6 kept of the lease) and `idle/<lease>.stopped`
// (written by broker-idle.mjs when rule 6 stopped the run); all are removed when the lease ends.
// THE OPTIONAL MODULES: broker-psi.mjs, broker-idle.mjs and broker-stacks.mjs are called only when their file is
// beside broker.mjs (system.here). One that cannot be loaded, or a call of it that throws, is said once a process,
// and the run goes on as without it. Each gets its own SYSTEM with the state folder of the caller and `log`.
//
//   log(event, system)            adds one event; never throws for a write (it throws for an unknown type)
//   write(event, system)          as log, but throws when the line cannot be written (a builder's --why, 112.26)
//   history(filter, system)       the events, oldest first, across events.jsonl.1 and events.jsonl; bad lines skipped.
//                                 filter: { type?, lease?, what?, repo? }, each compared as is
//   expected(what, repo, system)  the median `ranS` of the last 5 `end` events of that `what` and repo, or null
//   repoOf(cwd)                   { repo, worktree } of the repo cwd is in, or {} outside a repo: repo is the repo id,
//                                 `<folder name>-<12 hex>` (the main checkout's folder name, then the sha256 of the
//                                 real path of the shared git folder, so two repos with one name differ, M3); worktree
//                                 the work tree's top folder
//   progressFile(id, system)      the progress file's path (the folder made 0700), or null with one line
//   stoppedAfter(id, system)      the idle minutes in the rule 6 marker of the lease, or null when it has none
//   dropRun(id, system)           removes the run's progress file, rule 6 file and rule 6 marker
//   optional(name, system)        a promise of the module beside broker.mjs, or null (missing, or failed to load)
//   call(module, fn, args, system) module[fn](...args) awaited, or null when it is missing or throws (said once)
//   moduleSystem(module, system)  the system a module is called with: its own SYSTEM, the caller's state folder, log
//   kickWatchman(settings, system) starts `node <here>/watchman.mjs pass --quick` detached, when watchman.enabled
//                                 and the file is there; its output dropped, any failure ignored, never waited for.
//                                 Kit 1.9.5: when <state>/watchman/installed.json names another version than this
//                                 copy's lock, `node <state>/watchman/<version>/watchman.mjs pass --quick --installed`
//                                 in that folder instead (the installed copy; nothing when it is not there)
//   modules(system)               a promise of { found: { psi, idle, stacks }, on(name, fn, ...args) } (call above)
//   takeStack(lease, settings, stacks, note, system)  broker-stacks.mjs take, again every STACK_MS while it says
//                                 wait (broker-status.mjs's wait line); note(stack, answer) records it (answer: take's,
//                                 with `stacks` for a lease of stackCount N); the (first) stack or null
//   endRun(lease, { stack, settings, on, free }, system)  a run's lease end; the rule 6 idle minutes, or null
//   tagOf(lease)                  { lease, class, what, repo? } for an event
//   granted(lease, leases, waitedS, system)  logs `grant` (BOOKED AND USED; leases: the others live) and track()s it;
//                                 a lease granted by age (broker.mjs AGED GRANT) has `aged: true` on its `grant` and
//                                 an `aged` event besides ({ waitedS, reason, cpu: its grant, the CPU minimum })
//   track(lease, system) / untrack(id)  USE PER MINUTE: starts the readings / stops them: { usedCpu, usedPerMin } or {}
//   endTracked(id, system)        broker.mjs release: the `end` of a lease tracked here that endRun did not end
//   bookedOf(lease), machineOf(leases, system)  the `booked` and `machine` fields of BOOKED AND USED
//   cancelWait(id, h, system)     broker.mjs cancel (see the function)
//   runCommand(argv, cpus, env, started, system)  broker.mjs run's command: system.spawn (its own process group, M2)
//                                 with `{cpus}` replaced; signals passed on to its group (system.killGroup, else the
//                                 child); started({ pgid, pgidStart }) once it runs; its exit code (128 + a signal;
//                                 127 not found, 126 cannot start). When the system has `ended` (check-records.mjs
//                                 recorded), it calls ended({ signal, ranS, lease }) once the command is over: the
//                                 signal's name or null, the command's seconds, and the SAEN_LEASE it ran with
//   factsOf(what, who, system, settings)  { repo?, worktree?, expectedS?, pool? } a new lease records; pool:
//                                 true when settings set commands.stackUp and broker-stacks.mjs is here (M1)
//   tellWait(wait, me, got, hold, settings, system)  a look of a waiting run: the `wait` and `psi-hold` events and the
//                                 wait line; returns the wait state for the next look (pass null at first)
//   givebacks(changes, system)    a `giveback` event for each give-back of broker-caps.mjs rebalance's changes, and a
//                                 `take-back` event ({ reason, cpu: the new grant }) for each of its takeBack's
//                                 (broker.lend); a `grant` on lent room has `lent: true`; a `memory-raise` event
//                                 ({ reason, memGb: the new grant, usedGb }) for each of its squeeze's (story 113.3)
//   SYSTEM                        run-ledger.mjs's system and what this file needs besides
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync } from 'node:fs'
import { constants as osConstants } from 'node:os'
import { basename, dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openRepo } from './opt-in.mjs'
import { waitLine, waitReason } from './broker-status.mjs'
import { appendLine, openState, repoPath, safeText, SYSTEM as LEDGER_SYSTEM } from './run-ledger.mjs'

const NAME = 'broker'
export const TYPES = Object.freeze(['wait', 'grant', 'giveback', 'end', 'stop', 'reap', 'stack-start', 'stack-stop', 'psi-hold', 'disturbed', 'why', 'take-back', 'cancel', 'stack-wait', 'memory-raise', 'aged', 'soft-limit'])
export const EVENTS = 'leases/events.jsonl'
const MAX_BYTES = 10 * 1024 * 1024
const LAST = 5 // ended runs that make the expected time
const MODULES = ['psi', 'idle', 'stacks']
const TELL_MS = 10 * 60_000 // a waiting run says again why it waits
const STACK_MS = 5_000 // between two takes
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.-]{1,32})?$/ // a kit version, as watchman-install.mjs names its copy folder
const TRACK_MS = 5_000 // between two readings of a lease's CPU-seconds (USE PER MINUTE)
const tenth = (n) => Math.round(n * 10) / 10
const why =(error) => (error instanceof Error ? error.message : String(error))
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }

export const SYSTEM = Object.freeze({
  ...LEDGER_SYSTEM,
  repo: (cwd) => repoOf(cwd),
  wall: () => Date.now(),
  timer: (ms, done) => clearTimeout.bind(null, setTimeout(done, ms)),
  here: () => dirname(fileURLToPath(import.meta.url)),
  exists: (path) => existsSync(path),
  /** Starts a program detached, without a shell or output, and forgets it. */
  detach: (program, args, cwd) => {
    const child = spawn(program, args, { cwd, detached: true, shell: false, stdio: 'ignore' })
    child.on('error', () => {})
    child.unref()
  },
})

/** The folder `name` of the state folder, checked to be this user's own (0700); made when `make`. Throws when not. */
function ownFolder(name, system, make) {
  const state = openState(system)
  const path = join(state.path, name)
  if (make) for (const one of [state.path, path]) attempt(() => mkdirSync(one, { mode: 0o700 }))
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat === undefined && !make) return null
  if (!stat?.isDirectory() || stat.uid !== system.uid || (stat.mode & 0o077) !== 0) throw new Error(`${path} must be this user's own folder (mode 0700)`)
  return path
}

/** Adds one event, or throws. See the top of this file. */
export function write(event, system = SYSTEM) {
  if (!TYPES.includes(event?.type)) throw new Error(`not an event type: ${safeText(String(event?.type))}`)
  const state = openState(system)
  const path = join(state.path, EVENTS)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  // one kept: the full file moves aside before the next line (a link or another user's file is left to appendLine)
  if (stat?.isFile() && stat.uid === system.uid && stat.size >= MAX_BYTES) renameSync(path, `${path}.1`)
  const { time, ...rest } = event
  appendLine(state, EVENTS, { time: time ?? new Date(system.wall()).toISOString(), ...rest })
}

/** Adds one event. See the top of this file. */
export function log(event, system = SYSTEM) {
  if (!TYPES.includes(event?.type)) throw new Error(`not an event type: ${safeText(String(event?.type))}`)
  try {
    write(event, system)
  } catch (error) {
    system.err(`${NAME}: an event could not be logged (${safeText(why(error))}); the run goes on\n`)
  }
}

/** The events, oldest first. See the top of this file. */
export function history(filter = {}, system = SYSTEM) {
  const state = attempt(() => openState(system))
  if (state === null) return []
  const found = []
  for (const name of [`${EVENTS}.1`, EVENTS]) {
    const text = attempt(() => state.read(name)?.toString() ?? '', '')
    for (const line of text.split('\n')) {
      const value = attempt(() => JSON.parse(line))
      if (value === null || typeof value !== 'object' || !TYPES.includes(value.type)) continue
      if (Object.entries(filter).every(([key, want]) => want === undefined || value[key] === want)) found.push(value)
    }
  }
  return found
}

/** The median run time of the last ended runs of that what and repo, or null. */
export function expected(what, repo, system = SYSTEM) {
  const ends = history({ type: 'end', what }, system).filter((one) => (one.repo ?? null) === (repo ?? null))
  const times = ends.map((one) => one.ranS).filter(Number.isFinite).slice(-LAST).sort((a, b) => a - b)
  if (times.length === 0) return null
  const mid = Math.floor(times.length / 2)
  return times.length % 2 === 1 ? times[mid] : (times[mid - 1] + times[mid]) / 2
}

/** The repo's id (as run-ledger.mjs labels containers) and the work tree's top folder; {} outside a repo. */
export function repoOf(cwd) {
  const found = attempt(() => openRepo(cwd))
  if (!found?.ok || typeof found.top !== 'string') return {}
  const shared = attempt(() => repoPath(found.top), { is: 'cannot read' })
  const named = shared.is !== 'read' ? found.top : basename(shared.path) === '.git' ? dirname(shared.path) : shared.path
  // two repos with one folder name are two repos (M3): the hash of the shared git folder's real path tells them apart
  const real = attempt(() => realpathSync(shared.is === 'read' ? shared.path : found.top), named)
  const base = basename(named).replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 40) || 'repo'
  return { repo: `${base}-${createHash('sha256').update(real).digest('hex').slice(0, 12)}`, worktree: found.top }
}

/** The progress file of a lease, its folder made; null with one line when the folder is not this user's own. */
export function progressFile(id, system = SYSTEM) {
  try {
    return join(ownFolder('progress', system, true), `${id}.txt`)
  } catch (error) {
    system.err(`${NAME}: no progress file for this run (${safeText(why(error))})\n`)
    return null
  }
}

/** The idle minutes of the rule 6 marker of a lease (its `idleS` when it says, else `stopMin`), or null. */
export function stoppedAfter(id, stopMin, system = SYSTEM) {
  const text = attempt(() => openState(system).read(`idle/${id}.stopped`))
  if (text === null) return null
  const idleS = attempt(() => JSON.parse(text.toString()))?.idleS
  return Math.floor(Number.isFinite(idleS) && idleS >= 0 ? idleS / 60 : stopMin)
}

/** Removes the progress file and the rule 6 files of a lease; a folder that is not this user's own is left alone. */
export function dropRun(id, system = SYSTEM) {
  for (const [folder, name] of [['progress', `${id}.txt`], ['idle', `${id}.json`], ['idle', `${id}.stopped`]]) {
    attempt(() => { const path = ownFolder(folder, system, false); if (path !== null) unlinkSync(join(path, name)) })
  }
}

const loaded = new Map() // path -> a promise of the module or null: each is loaded, and a failure said, once a process
const said = new WeakMap() // module -> the names of its functions whose failure was said
const sayOnce = (key, text, system, of = loaded) => {
  const keys = said.get(of) ?? said.set(of, new Set()).get(of)
  if (!keys.has(key)) { keys.add(key); system.err(text) }
}

/** The module beside broker.mjs, or null. See the top of this file. */
export function optional(name, system = SYSTEM) {
  const path = join(system.here(), name)
  if (!system.exists(path)) return Promise.resolve(null)
  if (!loaded.has(path)) {
    const fail = (error) => (sayOnce(path, `${NAME}: ${name} could not be loaded (${safeText(why(error))}); going on without it\n`, system), null)
    loaded.set(path, import(pathToFileURL(path).href).catch(fail))
  }
  return loaded.get(path)
}

/** The system a module is called with: its own, the caller's state folder, and log. */
export function moduleSystem(module, system = SYSTEM) {
  return { ...(module?.SYSTEM ?? {}), stateDir: system.stateDir, log: (event) => attempt(() => log(event, system)) }
}

/** module[fn](...args), awaited; null when the module or the function is missing, or the call throws (said once). */
export async function call(module, fn, args, system = SYSTEM) {
  if (typeof module?.[fn] !== 'function') return null
  try {
    return await module[fn](...args)
  } catch (error) {
    sayOnce(fn, `${NAME}: ${fn} failed (${safeText(why(error))}); going on without it\n`, system, module)
    return null
  }
}

/** The quick pass to start: [script, args, cwd]. Kit 1.9.5: with an installed record (watchman-version.mjs) of another
 * version than this copy's, the installed copy's pass, so the repo keeps its quick pass (this copy's would only say so). */
function quickPass(system) {
  const read = (fn) => attempt(() => JSON.parse(fn()))
  const installed = read(() => openState(system).read('watchman/installed.json').toString('utf8'))?.version
  const mine = (name) => read(() => readFileSync(join(system.here(), name), 'utf8'))?.kitVersion
  if (typeof installed !== 'string' || !VERSION.test(installed) || (mine('process-kit.lock.json') ?? mine('timer.json')) === installed) return [join(system.here(), 'watchman.mjs'), ['pass', '--quick'], system.cwd()]
  const dir = join(openState(system).path, 'watchman', installed) // where watchman-install.mjs install copies it
  // the installed copy only when it is a regular file there (watchman-version.mjs installedCopy); else nothing starts
  return attempt(() => lstatSync(join(dir, 'watchman.mjs')).isFile(), false) ? [join(dir, 'watchman.mjs'), ['pass', '--quick', '--installed'], dir] : null
}

/** Starts a quick watchman pass, detached, when it is on and its file is there. Never throws, never waits. */
export function kickWatchman(settings, system = SYSTEM) {
  if (settings?.watchman?.enabled !== true) return
  attempt(() => { const [path, args, cwd] = quickPass(system) ?? []; return path !== undefined && system.exists(path) && system.detach(process.execPath, [path, ...args], cwd) })
}

/** The optional modules ({ psi, idle, stacks }, each null when missing) and on(name, fn, ...args), which calls one. */
export async function modules(system = SYSTEM) {
  const found = {}
  for (const name of MODULES) found[name] = await optional(`broker-${name}.mjs`, system)
  return { found, on: (name, fn, ...args) => call(found[name], fn, [...args, moduleSystem(found[name], system)], system) }
}

/** Takes a pool stack (take), waiting while it says wait; note(stack) records it in the lease. The stack, or null. */
export async function takeStack(lease, settings, stacks, note, system = SYSTEM) {
  let [said, from, taken] = [null, null, null]
  try {
    for (let at = 0; ;) {
      const got = await stacks.take(lease, settings, moduleSystem(stacks, system)) // a stack that cannot start throws
      if (typeof got?.wait !== 'string') return Number.isInteger(got?.stack) ? ((taken = got.stack), await note(got.stack, got), got.stack) : null
      if (from === null) stackWait(lease, got.wait, (from = system.wall()), undefined, system)
      if (got.wait !== said || system.wall() - at >= TELL_MS) {
        system.err(`${waitLine({ class: lease.class, what: lease.what, since: lease.since, reason: (said = got.wait), place: 1 }, system)}\n`)
        at = system.wall()
      }
      await new Promise((done) => system.timer(STACK_MS, done))
    }
  } finally {
    if (from !== null) stackWait(lease, said, from, taken, system) // the wait closes however it ends (a throw: stack null)
  }
}

/** A `stack-wait` event: when the wait starts (stack undefined), and when it ends (the stack taken, or null) with the
 * minutes it waited. See THE STACK WAIT at the top of this file. */
function stackWait(lease, reason, from, stack, system) {
  const waitedS = Math.max(0, Math.round((system.wall() - from) / 1000))
  log({ type: 'stack-wait', ...tagOf(lease), reason, ...(stack === undefined ? {} : { stack, waitedS, waitedMin: tenth(waitedS / 60) }) }, system)
}

// ── booked and used (USE PER MINUTE at the top of this file) ─────────────────
const TRACKS = new Map() // lease id -> { stop, base, marks, last }
/** What a lease booked: { cpu, memGb } of its grant. */
export const bookedOf = (lease) => ({ cpu: lease.cpu.grant, memGb: tenth(lease.mem.grant) })
/** The machine as a wait or a grant sees it: the live leases' booking, their measured use, the CPUs idle by load. */
export function machineOf(leases, system = SYSTEM) {
  const used = leases.map((one) => attempt(() => system.cpuUsed(one))).filter(Number.isFinite)
  const [cpus, load] = [attempt(() => system.cpus()), attempt(() => system.loadavg()[0])]
  const idleCpu = Number.isFinite(cpus) && Number.isFinite(load) ? Math.max(0, tenth(cpus - load)) : null
  const booked = leases.reduce((all, one) => ({ cpu: all.cpu + one.cpu.grant, memGb: tenth(all.memGb + one.mem.grant) }), { cpu: 0, memGb: 0 })
  return { booked, usedCpu: used.length === 0 ? null : tenth(used.reduce((a, b) => a + b, 0)), unmeasured: leases.length - used.length, idleCpu }
}
/** Starts reading the lease's CPU-seconds every TRACK_MS (an unref'd timer), for its `end` event. */
export function track(lease, system = SYSTEM) {
  if (TRACKS.has(lease.id)) return
  const kept = { base: lease.scope === undefined ? null : { at: lease.since, cpuS: 0 }, marks: [], last: null } // a new scope starts at 0
  const tick = () => {
    const cpuS = attempt(() => system.cpuSecondsOf(lease))
    if (!Number.isFinite(cpuS)) return
    const now = { at: system.wall(), cpuS }
    kept.base ??= now
    if (now.cpuS < kept.base.cpuS) return
    if (now.at - (kept.marks.at(-1) ?? kept.base).at >= 60_000) kept.marks.push(now)
    kept.last = now
  }
  const timer = setInterval(tick, TRACK_MS)
  timer.unref?.()
  TRACKS.set(lease.id, { lease, kept, tick, stop: () => clearInterval(timer) })
  tick()
}
/** A lease that this process tracks and that ends without endRun (acquire and release alone, as full-check.mjs and
 * parallel-suite.mjs do): untrack it and log its `end` with booked and used. Nothing when it is not tracked here. */
export function endTracked(id, system = SYSTEM) {
  const lease = TRACKS.get(id)?.lease
  if (lease === undefined) return
  const use = untrack(id)
  log({ type: 'end', ...tagOf(lease), ranS: Math.max(0, Math.round((system.wall() - lease.since) / 1000)), booked: bookedOf(lease), ...use }, system)
}
/** Stops the reading of a lease, after a last one; its use: { usedCpu, usedPerMin } (CPUs: the run's average, each
 * minute's), or {} when nothing was read. */
export function untrack(id) {
  const found = TRACKS.get(id)
  if (found === undefined) return {}
  found.stop()
  TRACKS.delete(id)
  found.tick() // a scope that has gone by now is not read: the last reading stands
  const { base, marks, last } = found.kept
  if (base === null || last === null || last.at <= base.at) return {}
  const points = [base, ...marks, ...(marks.at(-1) === last ? [] : [last])]
  const rate = (a, b) => Math.max(0, tenth((b.cpuS - a.cpuS) / ((b.at - a.at) / 1000)))
  return { usedCpu: rate(base, last), usedPerMin: points.slice(1).map((one, at) => rate(points[at], one)) }
}

/** The end of a run's lease, its command ended: give the stack, reap (R15), free() the lease, drop its files, log
 * `end` (booked and used), sweep the pool, a quick watchman pass. The idle minutes when rule 6 stopped it, else null. */
export async function endRun(lease, { stack, settings, on, free }, system = SYSTEM) {
  const use = untrack(lease.id) // before free(), which stops it too
  if (stack !== null) await on('stacks', 'give', { ...lease, stack })
  await on('idle', 'reap', lease) // before the lease file goes
  const idleMin = stoppedAfter(lease.id, settings.broker?.idle?.stopMin ?? 30, system)
  await free()
  dropRun(lease.id, system)
  log({ type: 'end', ...tagOf(lease), ranS: Math.max(0, Math.round((system.wall() - lease.since) / 1000)), booked: bookedOf(lease), ...use, ...(lease.shared ? { shared: lease.shared } : {}) }, system)
  await on('stacks', 'sweep', settings)
  kickWatchman(settings, system)
  return idleMin
}

/** The fields of a lease that an event names. */
export const tagOf = (lease) => ({ lease: lease.id, class: lease.class, what: lease.what, ...(lease.repo ? { repo: lease.repo } : {}) })

/** One look of a waiting run that did not start: logs its first wait (and a memory pressure hold, once a wait) and
 * prints the wait line when it starts to wait, when the reason changes and every TELL_MS. The new wait state. */
export function tellWait(wait, me, got, hold, settings, system = SYSTEM) {
  const [reason, now] = [waitReason({ me, ...got, hold }, system), system.wall()]
  if (wait === null) log({ type: 'wait', ...tagOf(me), reason, asked: { cpu: me.cpu.min, memGb: tenth(me.mem.min) }, machine: machineOf(got.leases ?? [], system) }, system), kickWatchman(settings, system)
  if (reason === hold && !wait?.held) log({ type: 'psi-hold', ...tagOf(me), reason }, system)
  const tell = wait === null || reason !== wait.reason || now - wait.at >= TELL_MS
  if (tell) system.err(`${waitLine({ class: me.class, what: me.what, since: me.arrival, reason, place: got.place }, system)}\n`)
  return { reason, at: tell ? now : wait.at, held: Boolean(wait?.held || reason === hold) }
}

/** Logs each give-back of broker-caps.mjs rebalance's changes, and each take-back of its takeBack's. */
export function givebacks(changes, system = SYSTEM) {
  for (const { lease, cpu, mem, for: head, back, squeeze } of changes) {
    const given = `${Math.max(0, -cpu)} CPUs, ${Math.floor(Math.max(0, -mem) * 10 + 1e-9) / 10} GB`
    if (squeeze) log({ type: 'memory-raise', ...tagOf(lease), reason: `at its MemoryHigh of ${squeeze.highGb} GB`, memGb: lease.mem.grant, usedGb: squeeze.useGb }, system)
    else if (back) log({ type: 'take-back', ...tagOf(lease), reason: `${-cpu} CPUs: lent room short`, cpu: lease.cpu.grant }, system)
    else if (head && (cpu < 0 || mem < 0)) log({ type: 'giveback', ...tagOf(lease), reason: `${given} for ${head.class} '${head.what}'` }, system)
  }
}

/** broker.mjs cancel <id>: under the lock, marks a waiting run cancelled (`leases/<id>.cancel`; its own look then ends it
 * with exit 4) when the caller is in its parent chain (broker-caps.mjs inChain). h: broker.mjs's folder, locked,
 * readEntries, writeEntry and self. The exit code: 0 marked; 1 no such waiting run, or refused (one line each). */
export async function cancelWait(id, h, system = SYSTEM) {
  const [where, caller] = [h.folder(system, false), attempt(() => system.identity(system.ppid()))]
  const refused = !existsSync(where.dir) ? `no waiting run ${id}` : await h.locked(where, h.self(system), system, () => {
    const wait = h.readEntries(where, system).waits.find((one) => one.id === id)
    if (wait === undefined) return `no waiting run ${id}`
    if (attempt(() => system.inChain(wait, caller?.is === 'running' ? caller : null)) !== true) return `cancel refused: the caller (process ${system.ppid()}) is not in the parent chain of the waiting run's process ${wait.pid}`
    h.writeEntry(where.dir, `${id}.cancel`, { by: caller.pid, at: system.wall() })
    log({ type: 'cancel', ...tagOf(wait), by: caller.pid }, system)
    return null
  })
  return refused === null ? (system.out(`${NAME}: cancelled ${id}\n`), 0) : (system.err(`${NAME}: ${refused}\n`), 1)
}

/** Logs a `grant` (its booking and the machine at that moment) and starts reading its use. */
export function granted(lease, leases, waitedS, system = SYSTEM) {
  const shared = sharedOf(lease, leases)
  if (shared.shared) lease.shared = shared.shared // kept on the granted lease for its `end`
  log({ type: 'grant', ...tagOf(lease), waitedS, ...(lease.lent ? { lent: true } : {}), ...(lease.aged ? { aged: true } : {}), booked: bookedOf(lease), machine: machineOf(leases, system), ...shared }, system)
  if (lease.aged) log({ type: 'aged', ...tagOf(lease), waitedS, reason: 'aged grant: its CPU minimum, which the booking held and the measured room did not', cpu: lease.cpu.grant }, system)
  track(lease, system)
}
/** SHARED SERVICES: { shared: { <name>: users } } of a lease that uses broker.shared names (leases: the others live), or {}. */
function sharedOf(lease, leases) {
  const uses = (one) => (Array.isArray(one?.uses) ? one.uses.filter((name) => typeof name === 'string') : [])
  if (uses(lease).length === 0) return {}
  return { shared: Object.fromEntries(uses(lease).map((name) => [name, 1 + leases.filter((one) => one.id !== lease.id && uses(one).includes(name)).length])) }
}

/** What a new lease records besides its grant: repo and worktree (system.repo, none outside a repo), expectedS
 * (expected), pool (M1). `who` ({ pid, group }) is the broker's process. */
export function factsOf(what, who, system = SYSTEM, settings = {}) {
  const place = attempt(() => system.repo(system.cwd()), {}) ?? {}
  const expectedS = attempt(() => expected(what, place.repo, system))
  const pool = typeof settings?.commands?.stackUp === 'string' && settings.commands.stackUp !== '' && attempt(() => system.exists(join(system.here(), 'broker-stacks.mjs')), false)
  // never the group the broker was started in (M2): runCommand records the command's own group
  return { ...place, ...(Number.isFinite(expectedS) ? { expectedS } : {}), ...(pool ? { pool: true } : {}) }
}

/** Runs broker.mjs run's command in a process group of its own, passing signals on. See the top of this file. */
export async function runCommand([program, ...args], cpus, env, started, system = SYSTEM) {
  let child = null
  const live = () => Number.isSafeInteger(child?.pid) && child.pid > 1 && child.exitCode === null && child.signalCode === null
  // to the command's group (as a terminal would), else the child alone; never PID 0 or -1 (a spawn that failed)
  const pass = (name) => live() && (attempt(() => (system.killGroup(child.pid, name), true)) ?? attempt(() => child.kill(name)))
  const off = system.onSignals(pass)
  const since = system.ended ? system.wall() : 0
  const lease = env.SAEN_LEASE ?? null
  const facts = (signal) => ({ signal, ranS: Math.max(0, (system.wall() - since) / 1000), lease })
  const over = (signal) => system.ended && attempt(() => system.ended(facts(signal)))
  try {
    const ended = await new Promise((done) => {
      child = attempt(() => system.spawn(program, args.map((arg) => arg.replaceAll('{cpus}', String(cpus))), env))
      if (child === null) return done({ error: {} })
      child.on('error', (error) => done({ error })).on('exit', (code, signal) => done({ code, signal }))
      // a detached child leads its own group from its first instruction (setsid before exec); a short command may have
      // ended by now: until node sees its exit it is a zombie whose PID is not reused, so it still names its group
      const leader = live() ? attempt(() => (system.leader ?? system.identity)(child.pid)) : null
      if (leader?.is === 'running') attempt(() => started?.({ pgid: child.pid, pgidStart: leader.start }))?.catch?.(() => {})
    })
    const missing = ended.error?.code === 'ENOENT'
    const shown = safeText(String(ended.error?.code ?? 'an error')) // never the command's text
    over(ended.error ? null : (ended.signal ?? null))
    if (ended.error) return system.err(`${NAME}: the command could not be ${missing ? 'found' : 'started'} (${shown})\n`), missing ? 127 : 126
    return ended.signal ? 128 + (osConstants.signals[ended.signal] ?? 0) : ended.code
  } finally {
    off()
  }
}
