// broker-names.mjs: the named resources and the quiet window of broker.mjs.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins and
// starts nothing itself. Importing it runs nothing; the system argument of each function is for tests.
//
//   node .saen/broker.mjs run ... [--needs <name>[,<name>]] [--quiet <name>[,<name>]] [--changes <name>[,<name>]] -- <command>
//   --needs    the run holds each name alone: while its lease lives, no other lease needs that name (a stack, a port)
//   --quiet    the run keeps the name still (docker: no container or network changes): quiet runs of a name share it,
//              and a quiet run does not start while a run that --changes the name is live
//   --changes  the run changes the name: it does not start while a quiet run of that name is live
// A name is 1 to 32 of a-z, 0-9 and -, at most 8 names a run, none both --quiet and --changes. The names of --needs
// and those of --quiet and --changes are apart: `--needs docker` and `--quiet docker` never meet. A lease that names
// any records all three lists (`needs`, `quiet`, `changes`, each sorted, without repeats) and they are free when the
// lease is: it ends, is released, or its process is gone. The broker checks and takes all of a run's names in the
// one lease it writes under leases/.lock, so two runs never each hold a part of what the other needs (no deadlock).
// The queue stays class, then arrival; a run that a name blocks is passed over, so a run that does not name it starts
// as before, and once the name is free the first run in the queue that names it takes it. Inside a lease (SAEN_LEASE)
// a run's names must be held by that lease; otherwise it exits 2 (the outer run passes them).
// SHARED SERVICES (1.9.2, story 113.7): a name of broker.shared (a service that is one by design, such as a GPU model
// server) is never a lock. A run's `--needs <it>` is kept in the lease's `uses`, not `needs`: no run waits for it, and
// the broker counts its users (the live leases that use it: statusOf, and broker-log.mjs's `grant` event). Inside a
// lease, a name the outer lease uses counts as held. A run that needs the name alone (its worktree's settings do not
// share it) waits for its users, and they for it (canTake).
// STACK-BOUND (1.9.5, story 116.6). `--quiet docker` is machine-wide unless its holder is stack-bound: the broker gave it
// its stacks from the pool (`--needs stack`, the lease's `pool`), or it says `--own-stacks` (with `--stack <n>[,<n>]` for
// stacks it names itself, or none when it uses no pool stack). Its stacks, keyed by its lease's `repo`, are the ones it
// names (`stackIds`) and the ones the pool gave it (`stack`, `stacks`). A run that changes docker names its stack:
// `--changes docker --stack <n>` (`stackIds`). The two do not block each other only when all of these hold: the changer
// names a stack; neither lease is `machineWide` (its repo declares broker.stacks.sharedNetwork or a broker.shared
// service); the holder is stack-bound and, when the pool gives it stacks, has them already; both leases are of one repo
// and the changer's has a pool (`pool`); and no stack the changer names or took is the holder's. In every other case the
// block stays; when the changer named a stack its wait reason says which and why (`docker held by builder 'A' (stack 2:
// the quiet run's own stack)`). The pool's own stack start and stop still wait for every quiet run (waitQuiet,
// broker-stacks.mjs). The watch of a stack-bound holder skips the events of the repo's other pool stacks (stackOfEvent).
//
// FOR THE OTHER KIT SCRIPTS.
//   parseNames(args)          args { needs, quiet, changes, shared?, network?, broker?, stackIds?, ownStacks? }, each list
//                             a comma list, a list or undefined (broker: the settings' broker group, read for its shared
//                             when shared is not given, and for stacks.sharedNetwork, as network true): {} when
//                             none, else { needs, quiet, changes, uses?, stackIds?,
//                             ownStacks?, machineWide? }: the needs that shared (broker.shared) names move to uses
//                             (SHARED SERVICES); stackIds the sorted stack numbers (1 to 64), ownStacks ['docker'] and
//                             machineWide true when docker is named and shared names a service or network (the repo's
//                             broker.stacks.sharedNetwork) is true (STACK-BOUND). Throws an Error whose message may be printed
//   stackArgs(args, parse, fail)  broker.mjs's parse: `--stack <n>` and `--own-stacks` before `--` of a `run` are taken
//                             out (a second one stays, an unknown option to parse), parse(the rest) is called, and its
//                             names get stackIds and ownStacks (parseNames); a bad one throws fail(message)
//   stackBound(lease)         { repo, stacks } of a stack-bound holder that has its stacks, else null (STACK-BOUND)
//   stackOfEvent(event, pool) the pool stack number (pool: [{ n, name }]) a docker event of broker-watch.mjs belongs to,
//                             or null: its saen.stack label, else a stack name (not all digits) that is its compose
//                             project or its name, or begins its name before a _ or -
//   canTake(lease, snapshot)  { ok: true }, or { ok: false, name, holder, text } for the first live lease of
//                             snapshot.leases (not lease itself) that holds a name lease cannot share; text is
//                             `<name> held by <class> '<what>'` for --needs, --quiet and --changes alike, the reason
//                             of broker.mjs's wait line (`broker: builder 'B' waits 0 min: stack held by builder 'A'`).
//                             `--needs stack` is never blocked when either lease takes pool stacks (`pool: true`)
//   blockOf(lease, look)      canTake's answer for a waiting run; when the holder has had the name for
//                             broker.stackHoldMinutes (30) or more, text goes on ` since <HH:MM> UTC, over <n> min;
//                             waiting: <class> '<what>', ...`. look: { leases, queue, settings, now }. The text holds
//                             the start and not the minutes, so broker.mjs's wait line is not printed every minute
//   longHolds(look)           a status line per name held that long: `long hold: <name> held by <class> '<what>' for
//                             <m> min (over <n>, broker.stackHoldMinutes); waiting: <runs, or none>`. It only tells:
//                             nothing is stopped
//   waitQuiet(name, system)   a promise that resolves once no live lease is quiet on name: at once when none is,
//                             otherwise within POLL_MS of the last one's end. For the kit's own container steps
//                             (a system.ledger of { SYSTEM, openState, identity } is used in place of ./run-ledger.mjs)
//   outerMissing(id, names, system)  a promise of the first name the lease `id` does not hold (`--needs stack`), or null
//   watchQuiet(lease, system) when the lease is quiet on docker and ./broker-watch.mjs is there, its watchDocker(lease,
//                             system, { skips }), skips(event) true for an event of a pool stack of the lease's repo that
//                             the lease (read again from its file) does not hold while it is stack-bound; a promise of
//                             { stop() } in any case. A watch that cannot start says so once
//   statusOf(leases, system)  a promise of the status lines: `names: <n>`, a line per held name (a shared one's kind
//                             is `uses`), `shared: <name> <k> users` per shared name in use, then those of
//                             broker-watch.mjs's statusLines when it is there
//   withLock(dir, me, system, alive, work)  broker.mjs's lock: runs work() (synchronous) holding <dir>/.lock (O_EXCL,
//                             O_NOFOLLOW, 0600, naming me { pid, bootId, start }) and returns what it returns. A lock
//                             whose holder is gone (alive(holder) false) is taken over at once; one that cannot be
//                             read once it is older than LOCK_STALE_MS (10 s); one of a live holder once older than
//                             LIVE_STALE_MS (60 s), with one line (a stopped holder never blocks every run for good).
//                             work may also return a promise: the lock is then held until it settles (broker-stacks.mjs
//                             takes stacks/.lock inside leases/.lock, so one lock covers both port picks, review L1).
//                             One robber at a time takes a stale lock over, holding <dir>/.lock.steal (O_EXCL; one
//                             older than LOCK_STALE_MS is a killed robber's and is taken over); it reads the lock
//                             again and moves it aside only when its text is the one it judged stale. When the lock's
//                             text cannot be written, the lock is removed at once and the error is thrown
import { randomUUID } from 'node:crypto'
import { closeSync, constants, existsSync, linkSync, lstatSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import { join } from 'node:path'

const NAME = /^[a-z0-9-]{1,32}$/
const KINDS = ['needs', 'quiet', 'changes']
const MAX_NAMES = 8
const HOLD_MINUTES = 30
const SHOWN_WAITS = 5
const POLL_MS = 500
const LOCK_POLL_MS = 25
const LOCK_STALE_MS = 10_000 // a lock that cannot be read (empty, half written): by the file's age
const LIVE_STALE_MS = 60_000 // a live holder: broker-caps.mjs makes at most one 10 s systemctl call under the lock
const STEAL = '.lock.steal'
const LEASE_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/
const POOL_FILE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}-[0-9a-f]{16}\.json$/ // broker-stacks.mjs's pool files
const STACK_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/ // broker.stacks.names
const [DOCKER, MOST_STACKS, STACK_ID] = ['docker', 64, /^\d{1,2}$/] // the quiet name of the pool (broker-ports.mjs poolKeys)
const WATCH = new URL('./broker-watch.mjs', import.meta.url)
// what blocks a run's name: [its list, the list of another live lease that blocks it]
// (a shared name's users and a run that needs it alone, from a worktree whose settings do not share it, meet too)
const BLOCKS = [['needs', 'needs'], ['changes', 'quiet'], ['quiet', 'changes'], ['needs', 'uses'], ['uses', 'needs']]
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const printable = (text) => String(text).replace(/[^\x20-\x7e]/g, '?').slice(0, 200)

/**
 * What this file needs beside a broker or run-ledger system: run-ledger.mjs imports this file (story 104.8), so its
 * SYSTEM is read when a function runs, never as this file loads.
 */
export const SYSTEM = Object.freeze({
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
  /** broker-watch.mjs (story 104.8) when it is there, else null. */
  loadWatch: () => (existsSync(WATCH) ? import(WATCH.href) : null),
})

/** An entry's list of one kind: only names of the right shape (a broken lease file names nothing). */
const listOf = (entry, kind) => (Array.isArray(entry?.[kind]) ? entry[kind].filter((name) => typeof name === 'string' && NAME.test(name)) : [])

/** The names a run asks for. See the top of this file. */
export function parseNames(args) {
  if (args === null || typeof args !== 'object') throw new Error('the names must be given as { needs, quiet, changes }')
  const lists = {}
  for (const kind of KINDS) {
    const given = args[kind] ?? []
    const parts = typeof given === 'string' ? given.split(',') : given
    if (!Array.isArray(parts) || !parts.every((name) => typeof name === 'string' && NAME.test(name))) {
      throw new Error(`--${kind}: a name is 1 to 32 of a-z, 0-9 and -, several apart by commas`)
    }
    lists[kind] = [...new Set(parts)].sort()
  }
  if (KINDS.reduce((total, kind) => total + lists[kind].length, 0) > MAX_NAMES) throw new Error(`at most ${MAX_NAMES} names a run`)
  const both = lists.quiet.find((name) => lists.changes.includes(name))
  if (both !== undefined) throw new Error(`'${both}' cannot be both --quiet and --changes`)
  // SHARED SERVICES: a needed name of broker.shared is used, never held (no run waits for it)
  const given = args.shared ?? args.broker?.shared // broker: the settings' broker group (broker.mjs)
  const shared = new Set(Array.isArray(given) ? given.filter((name) => typeof name === 'string' && NAME.test(name) && name !== 'stack') : []) // the pool's
  const uses = lists.needs.filter((name) => shared.has(name))
  lists.needs = lists.needs.filter((name) => !shared.has(name))
  const network = args.network === true || args.broker?.stacks?.sharedNetwork === true
  const bound = stackPart(args, lists, shared.size > 0 || network || args.machineWide === true)
  if (uses.length > 0) return { ...lists, uses, ...bound }
  return KINDS.some((kind) => lists[kind].length > 0) ? { ...lists, ...bound } : {}
}
/** The STACK-BOUND part of parseNames: { stackIds?, ownStacks?, machineWide? }. */
function stackPart(args, lists, wide) {
  const [out, given, docker] = [{}, args.stackIds, lists.quiet.includes(DOCKER) || lists.changes.includes(DOCKER)]
  if (given !== undefined) {
    const parts = typeof given === 'string' ? given.split(',') : Array.isArray(given) ? given.map(String) : []
    const ids = [...new Set(parts.map(Number))].sort((a, b) => a - b)
    if (parts.length === 0 || !parts.every((one) => STACK_ID.test(one) && Number(one) >= 1 && Number(one) <= MOST_STACKS) || ids.length > MAX_NAMES) {
      throw new Error(`--stack: a pool stack number, 1 to ${MOST_STACKS}, at most ${MAX_NAMES} apart by commas`)
    }
    out.stackIds = ids
  }
  const own = args.ownStacks === true || (Array.isArray(args.ownStacks) && args.ownStacks.length > 0)
  if (own && !lists.quiet.includes(DOCKER)) throw new Error(`--own-stacks needs --quiet ${DOCKER}`)
  if (out.stackIds !== undefined && !lists.changes.includes(DOCKER) && !own) throw new Error(`--stack <n> needs --changes ${DOCKER}, or --quiet ${DOCKER} with --own-stacks`)
  if (own) out.ownStacks = [DOCKER]
  if (docker && wide) out.machineWide = true
  return out
}
/** `--stack` and `--own-stacks` of a `run`, taken out of broker.mjs's arguments. See the top of this file. */
export function stackArgs(args, parse, fail) {
  const { rest, more } = stackOptions(args)
  const asked = parse(rest)
  if (more === null) return asked
  try { return { ...asked, names: parseNames({ ...asked.names, ...more }) } } catch (error) { throw fail(error.message) }
}
function stackOptions(args) {
  if (!Array.isArray(args) || args[0] !== 'run') return { rest: args, more: null }
  const [rest, more] = [[args[0]], {}]
  let at = 1
  while (at < args.length && args[at] !== '--') {
    const [option, value] = [args[at], args[at + 1]]
    if (option === '--own-stacks' && more.ownStacks === undefined) [more.ownStacks, at] = [[DOCKER], at + 1]
    else if (option === '--stack' && more.stackIds === undefined && value !== undefined && value !== '--') [more.stackIds, at] = [value, at + 2]
    else [at] = [at + 2, rest.push(...args.slice(at, at + 2))] // in pairs, as broker-run.mjs reads them
  }
  rest.push(...args.slice(at))
  return { rest, more: Object.keys(more).length > 0 ? more : null }
}

/** An entry's stack numbers of the given keys (a number or a list each). */
const idsOf = (entry, keys) => keys.flatMap((key) => (Array.isArray(entry?.[key]) ? entry[key] : [entry?.[key]])).filter((n) => Number.isSafeInteger(n) && n >= 1 && n <= MOST_STACKS)
const pooled = (entry) => entry?.pool === true && listOf(entry, 'needs').includes('stack')
/** Why a holder quiet on docker does not let a changer of docker by, or null when it does (STACK-BOUND). */
function stackWhy(holder, changer) {
  const named = idsOf(changer, ['stackIds'])
  if (named.length === 0) return '' // no stack named: as before 1.9.5
  const targets = [...new Set([...named, ...idsOf(changer, ['stack', 'stacks'])])].sort((a, b) => a - b)
  const at = `stack ${targets.join(',')}`
  if (holder.machineWide === true || changer.machineWide === true) return `${at}: a shared network or broker.shared service is declared`
  if (!(Array.isArray(holder.ownStacks) && holder.ownStacks.includes(DOCKER)) && !pooled(holder)) return `${at}: the quiet run is quiet on every stack`
  if (pooled(holder) && idsOf(holder, ['stack', 'stacks']).length === 0) return `${at}: the quiet run has not taken its pool stacks yet`
  if (typeof holder.repo !== 'string' || holder.repo !== changer.repo || changer.pool !== true) return `${at}: another repo's pool`
  const own = targets.find((n) => stackBound(holder).stacks.includes(n))
  return own === undefined ? null : `stack ${own}: the quiet run's own stack`
}
/** The stacks of a stack-bound holder. See the top of this file. */
export function stackBound(lease) {
  if (!listOf(lease, 'quiet').includes(DOCKER) || lease.machineWide === true || typeof lease.repo !== 'string') return null
  const took = idsOf(lease, ['stack', 'stacks'])
  if (pooled(lease) ? took.length === 0 : !(Array.isArray(lease.ownStacks) && lease.ownStacks.includes(DOCKER))) return null
  return { repo: lease.repo, stacks: [...new Set([...idsOf(lease, ['stackIds']), ...took])].sort((a, b) => a - b) }
}
/** The pool stack a docker event belongs to. See the top of this file. */
export function stackOfEvent(event, pool) {
  const label = event?.tags?.stack
  if (typeof label === 'string' && STACK_ID.test(label) && Number(label) >= 1 && Number(label) <= MOST_STACKS) return Number(label)
  const name = typeof event?.name === 'string' ? event.name : ''
  const found = (Array.isArray(pool) ? pool : []).find((one) => typeof one?.name === 'string' && STACK_NAME.test(one.name) &&
    (event?.tags?.project === one.name || name === one.name || name.startsWith(`${one.name}_`) || name.startsWith(`${one.name}-`)))
  return found === undefined ? null : found.n
}

/** Whether a run may take its names now. See the top of this file. */
export function canTake(lease, snapshot) {
  const others = (snapshot?.leases ?? []).filter((other) => other?.id !== lease?.id).sort((a, b) => (a.since ?? 0) - (b.since ?? 0))
  for (const [mine, theirs] of BLOCKS) {
    for (const name of listOf(lease, mine)) {
      // a pool stack (lease `pool`: its repo sets commands.stackUp) is the pool's to share out, not a name (R31, M1)
      const shared = (other) => name === 'stack' && mine === 'needs' && (lease?.pool === true || other?.pool === true)
      // STACK-BOUND: docker quiet against docker changes, the holder and the changer in either place
      const why = (other) => (name !== DOCKER || !['quiet', 'changes'].includes(mine) || !['quiet', 'changes'].includes(theirs) ? '' : mine === 'quiet' ? stackWhy(lease, other) : stackWhy(other, lease))
      const holder = others.find((other) => listOf(other, theirs).includes(name) && !shared(other) && why(other) !== null)
      if (holder !== undefined) {
        const reason = why(holder)
        return { ok: false, name, holder, text: `${name} held by ${holder.class} '${holder.what}'${reason ? ` (${reason})` : ''}` }
      }
    }
  }
  return { ok: true }
}

const runName = (one) => `${one.class} '${one.what}'`
/** The minutes after which a holder is reported. */
function holdMinutes(settings) {
  const set = settings?.broker?.stackHoldMinutes
  return Number.isFinite(set) && set > 0 ? set : HOLD_MINUTES
}
const heldLong = (holder, { settings, now }) => Number.isFinite(holder.since) && now - holder.since >= holdMinutes(settings) * 60_000
/** The runs of the queue that this holder's name blocks, as text. */
function waitersOf(name, holder, queue) {
  const runs = queue.filter((one) => BLOCKS.some(([mine]) => listOf(one, mine).includes(name) && canTake({ ...one, needs: [], quiet: [], changes: [], [mine]: [name] }, { leases: [holder] }).ok === false))
  const more = runs.length > SHOWN_WAITS ? ` and ${runs.length - SHOWN_WAITS} more` : ''
  return runs.length === 0 ? 'none' : `${runs.slice(0, SHOWN_WAITS).map(runName).join(', ')}${more}`
}
/** canTake's answer, with a long holder's start and who waits. See the top of this file. */
export function blockOf(lease, look) {
  const answer = canTake(lease, look)
  if (answer.ok || !heldLong(answer.holder, look)) return answer
  const since = new Date(answer.holder.since).toISOString().slice(11, 16)
  return { ...answer, text: `${answer.text} since ${since} UTC, over ${holdMinutes(look.settings)} min; waiting: ${waitersOf(answer.name, answer.holder, look.queue)}` }
}
/** The status lines of the names held long. See the top of this file. */
export function longHolds(look) {
  return look.leases.filter((lease) => heldLong(lease, look)).flatMap((lease) =>
    [...new Set(KINDS.flatMap((kind) => listOf(lease, kind)))].map((name) =>
      `long hold: ${name} held by ${runName(lease)} for ${Math.floor((look.now - lease.since) / 60_000)} min (over ${holdMinutes(look.settings)}, broker.stackHoldMinutes); waiting: ${waitersOf(name, lease, look.queue)}`))
}

/**
 * The ledger's functions and a system with all a lease read needs: run-ledger.mjs's, this file's, then the caller's.
 * run-ledger.mjs passes itself as system.ledger: when it is the main module it is still being evaluated (its top-level
 * await), so importing it here would wait for itself and never settle (exit 13, story 104.8).
 */
async function ledgerOf(system) {
  const ledger = system?.ledger ?? (await import('./run-ledger.mjs'))
  return { ledger, system: { ...ledger.SYSTEM, ...SYSTEM, ...system } }
}
/** The live leases of the state folder (none when it cannot be read). A lease is live as broker.mjs says. */
function liveLeases({ ledger, system }) {
  const state = attempt(() => ledger.openState(system))
  if (state === null) return []
  const alive = (entry, now = system.identity ? system.identity(entry.pid) : ledger.identity(entry.pid, system)) =>
    now.is === 'cannot read' || (now.is === 'running' && now.bootId === entry.bootId && now.start === entry.start)
  return attempt(() => readdirSync(join(state.path, 'leases')), []).flatMap((file) => {
    const match = LEASE_FILE.exec(file) // events.jsonl, idle/, a lock or a draft beside the leases is not one
    if (match === null) return []
    const value = attempt(() => JSON.parse(state.read(`leases/${file}`)?.toString() ?? 'null'))
    const shaped = value?.id === match[1] && Number.isSafeInteger(value?.pid) && value.pid > 0
    return shaped && attempt(() => alive(value), true) ? [value] : []
  })
}

/** The stacks [{ n, name }] of a repo's pool file (none when it cannot be read); a stack without its own name has none. */
function poolOf(repo, { ledger, system }) {
  const state = attempt(() => ledger.openState(system))
  for (const file of state === null ? [] : attempt(() => readdirSync(join(state.path, 'stacks')), []).filter((one) => POOL_FILE.test(one))) {
    const value = attempt(() => JSON.parse(state.read(`stacks/${file}`)?.toString() ?? 'null'))
    if (value?.repo === repo && Array.isArray(value.stacks)) return value.stacks.filter((one) => Number.isSafeInteger(one?.n)).map((one) => ({ n: one.n, name: one.name }))
  }
  return []
}

/** Resolves once no live lease is quiet on name. See the top of this file. */
export async function waitQuiet(name, system = SYSTEM) {
  if (typeof name !== 'string' || !NAME.test(name)) throw new Error('a name is 1 to 32 of a-z, 0-9 and -')
  const read = await ledgerOf(system)
  while (liveLeases(read).some((lease) => listOf(lease, 'quiet').includes(name))) await read.system.sleep(POLL_MS)
}

/** The first name a lease inside which a run starts does not hold, or null. See the top of this file. */
export async function outerMissing(id, names, system = SYSTEM) {
  const outer = liveLeases(await ledgerOf(system)).find((lease) => lease.id === id)
  const held = (kind, name) => listOf(outer, kind).includes(name) || (kind === 'needs' && listOf(outer, 'uses').includes(name)) // SHARED SERVICES
  for (const kind of KINDS) for (const name of names?.[kind] ?? []) if (!held(kind, name)) return `--${kind} ${name}`
  return null
}

/** broker-watch.mjs, or null when it is not there or cannot be loaded (said once). */
async function watchModule(system) {
  try {
    return (await (system.loadWatch ?? SYSTEM.loadWatch)()) ?? null
  } catch (error) {
    attempt(() => system.err(`broker: broker-watch.mjs could not be loaded (${printable(error instanceof Error ? error.message : error)})\n`))
    return null
  }
}

/** The docker watch of a quiet run. See the top of this file. */
export async function watchQuiet(lease, system = SYSTEM) {
  const none = { stop: () => {} }
  if (!listOf(lease, 'quiet').includes('docker')) return none
  const watch = await watchModule(system)
  if (typeof watch?.watchDocker !== 'function') return none
  try {
    const read = await ledgerOf(system).catch(() => null) // none: no event is skipped
    const skips = (event) => {
      const bound = read === null ? null : stackBound(liveLeases(read).find((one) => one.id === lease.id) ?? lease) // its stacks as now noted
      const n = bound === null ? null : stackOfEvent(event, poolOf(bound.repo, read))
      return n !== null && !bound.stacks.includes(n)
    }
    const watcher = watch.watchDocker(lease, system, { skips })
    return { stop: () => attempt(() => watcher?.stop?.()) }
  } catch (error) {
    attempt(() => system.err(`broker: the docker watch could not start (${printable(error instanceof Error ? error.message : error)}); the run goes on\n`))
    return none
  }
}

/** The status lines of the names. See the top of this file. */
export async function statusOf(leases, system = SYSTEM) {
  const shown = [...KINDS, 'uses'] // a shared name's users (SHARED SERVICES)
  const held = leases.flatMap((lease) => shown.flatMap((kind) => listOf(lease, kind).map((name) => ({ name, kind, lease }))))
  held.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : shown.indexOf(a.kind) - shown.indexOf(b.kind)))
  const lines = [`names: ${held.length}`, ...held.map(({ name, kind, lease }) => `  ${name}  ${kind}  ${lease.class}  '${lease.what}'  ${lease.id}`)]
  const users = held.filter((one) => one.kind === 'uses').map((one) => one.name)
  for (const name of [...new Set(users)]) lines.push(`shared: ${name} ${users.filter((one) => one === name).length} users`)
  const watch = leases.some((lease) => listOf(lease, 'quiet').includes('docker')) ? await watchModule(system) : null
  const more = typeof watch?.statusLines === 'function' ? attempt(() => watch.statusLines(leases, system), []) : []
  return [...lines, ...(Array.isArray(more) ? more.map(String) : [])]
}

/** broker.mjs's lock. See the top of this file. */
export async function withLock(dir, me, system, alive, work) {
  const path = join(dir, '.lock')
  const token = randomUUID()
  for (;;) {
    let fd
    try { fd = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600) } catch (error) { if (error.code !== 'EEXIST') throw error }
    if (fd === undefined && !takeOver(path, dir, system, alive)) await system.sleep(LOCK_POLL_MS)
    if (fd === undefined) continue
    try {
      writeSync(fd, JSON.stringify({ pid: me.pid, bootId: me.bootId, start: me.start, at: system.wall(), token }))
    } catch (error) {
      // an empty lock would hold every run for LOCK_STALE_MS: it is ours (just made, O_EXCL), so it goes now
      attempt(() => closeSync(fd))
      attempt(() => unlinkSync(path))
      throw error
    }
    closeSync(fd)
    try {
      return await work() // a promise of work holds the lock until it settles
    } finally {
      // when it was taken over as stale, it is gone or another's by now: left alone
      attempt(() => JSON.parse(readFileSync(path, 'utf8')).token === token && unlinkSync(path))
    }
  }
}
/** Moves a stale lock aside: true when the caller should try again at once. */
function takeOver(path, dir, system, alive) {
  const text = attempt(() => readFileSync(path, 'utf8'))
  if (text === null) return true // gone (or unreadable: the open says which)
  const holder = attempt(() => JSON.parse(text)) // null while it is being written, or broken: its age decides
  const at = Number.isFinite(holder?.at) ? holder.at : attempt(() => lstatSync(path).mtimeMs, 0)
  const named = Number.isSafeInteger(holder?.pid) && holder.pid > 0
  const dead = named && !alive(holder)
  if (!dead && system.wall() - at < (named ? LIVE_STALE_MS : LOCK_STALE_MS)) return false
  const steal = stealLock(dir, system)
  if (steal === null) return false // another robber is at it: wait for it
  try {
    // judged on what was read: a lock made or taken over since then is never moved
    if (attempt(() => readFileSync(path, 'utf8')) !== text) return true
    const aside = `.lock-${randomUUID()}`
    if (attempt(() => renameSync(path, join(dir, aside)), false) === false) return true
    if (named && !dead) attempt(() => system.err(`broker: the lock's holder (pid ${holder.pid}) is alive but held it for ${LIVE_STALE_MS / 1000} s; taken over\n`))
    // not what was judged after all (changed between the read and the move): given back, unless a newer one is there
    attempt(() => readFileSync(join(dir, aside), 'utf8') !== text && linkSync(join(dir, aside), path))
    attempt(() => unlinkSync(join(dir, aside)))
    return true
  } finally {
    attempt(() => readFileSync(join(dir, STEAL), 'utf8') === steal && unlinkSync(join(dir, STEAL)))
  }
}
/** Takes <dir>/.lock.steal: its token, or null while another robber holds it. A killed robber's is taken over. */
function stealLock(dir, system) {
  const path = join(dir, STEAL)
  const token = randomUUID()
  let fd
  try {
    fd = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)
  } catch (error) {
    if (error.code !== 'EEXIST') return null
    const stat = attempt(() => lstatSync(path))
    if (stat === null || system.wall() - stat.mtimeMs < LOCK_STALE_MS) return null
    // a killed robber's: moved aside, and removed only when it is still the file judged stale
    const aside = join(dir, `.lock.steal-${randomUUID()}`)
    if (attempt(() => renameSync(path, aside), false) === false) return null
    const moved = attempt(() => lstatSync(aside))
    // a robber's steal made since the look: given back (unless a newer one is there)
    if (moved?.ino !== stat.ino || moved?.mtimeMs !== stat.mtimeMs) attempt(() => linkSync(aside, path))
    attempt(() => unlinkSync(aside))
    return null // tried again after LOCK_POLL_MS
  }
  try {
    writeSync(fd, token)
  } catch {
    attempt(() => unlinkSync(path))
    return null
  } finally {
    closeSync(fd)
  }
  return token
}
