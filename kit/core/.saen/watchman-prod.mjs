// watchman-prod.mjs: the watchman's rule `prod-touched` (kit 1.9.7): prod's protected items, as the machine file names
// them, and the dev runs that ran when one of them went away or restarted.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by watchman.mjs; it
// has no command line, and importing it runs nothing. It uses Node built-ins and the kit's run-ledger.mjs. It never
// signals, stops or moves anything. It reads /proc (Linux) or runs `/bin/ps` (macOS), the ports a lease's processes
// listen on (run-ledger.mjs listeners), and, only when the machine file protects containers, `docker inspect` of those
// names; each from a list of arguments, never through a shell. It writes one file: <state>/watchman/prod.json (0600,
// through the pass's own writer), not on --dry-run.
//
// THE GUARD is prod-guard.mjs beside this file (story 118.12), loaded by name when the check runs, so this file works
// before that one is there: with none, a note `prod guard not installed` and no check (the rule's old items stay).
//   machineOf(system)  { state: none|ok|missing|bad, path, reason, protected: { processes, containers, ports }, ... }
//   isProtectedProcess({ exe, unit, pid }, machine), isProtectedContainer(name, machine), isProtectedPort(port, machine)
// Its system: its own SYSTEM with the pass's state folder and home.
//
//   prod(ctx, system)  the pass's check (every pass): ctx.find('prod-touched', findings); what cannot be read is a note
//   RULE, SYSTEM (what tests replace: guard, processes, listening, containers), unitOf(cgroup text)
//
// THE RULE: findings of the machine (no repo), each one line:
//   - the machine file was seen and is now missing or bad (state missing or bad): an alarm at every pass until the
//     owner restores or clears it (subject `machine file`)
//   - a protected item gone or restarted since the last pass, while leases ran (a live lease, or one whose `grant` and
//     `end` events of the broker's log fall in that time), naming those leases (subject `process <unit or exe>` or
//     `container <name>`). An item is a protected process (its systemd unit, else its program; its oldest process
//     stands for it) or a running protected container; restarted: that process's or container's start changed. It is
//     kept 24 h in prod.json and reported until then. With no lease in that time, or a new boot, nothing is reported.
//   - a protected port that a lease's process listens on (the lease's process, its descendants, and on Linux every
//     process of this user whose SAEN_LEASE names it), naming the lease (subject `port <n>`)
// prod.json: { v: 1, time (ms), boot, items: { <subject>: <start> }, events: [{ subject, action, time }] }.
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { listeners, safeText, SYSTEM as LEDGER_SYSTEM } from './run-ledger.mjs'

export const RULE = 'prod-touched'
const FILE = 'prod.json'
const GUARD = new URL('./prod-guard.mjs', import.meta.url) // by name: see THE GUARD at the top of this file
const DAY_MS = 24 * 60 * 60_000
const MAX_PIDS = 256
const MAX_NAMED = 3
const MAC_ROW = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\w{3} \w{3} +\d{1,2} \d\d:\d\d:\d\d \d{4})\s+(.+)$/
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const read = (path) => attempt(() => readFileSync(path, 'latin1'), '')
const why = (error) => safeText(error instanceof Error ? error.message : String(error)).slice(0, 160)

/** The systemd service a process runs in: the last part of its cgroup path (cgroup v2 `0::`, else v1 `name=systemd`)
 * when it ends in `.service` (a process in a scope or slice has none), else null. */
export function unitOf(text) {
  const lines = String(text).split('\n')
  const path = (lines.find((line) => line.startsWith('0::')) ?? lines.find((line) => /^\d+:name=systemd:/.test(line)))?.replace(/^\d+:[^:]*:/, '')
  const last = path?.split('/').at(-1) ?? ''
  return /^[^\s]+\.service$/.test(last) ? last : null
}

/** Every process: [{ pid, ppid, uid, exe, unit, start, lease }], or null where they cannot be read. */
function processes(platform = process.platform) {
  if (platform === 'darwin') {
    const ran = spawnSync('/bin/ps', ['-axo', 'pid=,ppid=,uid=,lstart=,comm='], { env: { LC_ALL: 'C', TZ: 'UTC' },
      encoding: 'utf8', timeout: 10_000, maxBuffer: 16 * 1024 * 1024, shell: false, stdio: ['ignore', 'pipe', 'ignore'] })
    if (ran.error || ran.status !== 0) return null
    return ran.stdout.split('\n').map((line) => MAC_ROW.exec(line)).filter(Boolean).map(([, pid, ppid, uid, start, exe]) =>
      ({ pid: Number(pid), ppid: Number(ppid), uid: Number(uid), exe: exe.trim(), unit: null, start, lease: null }))
  }
  if (platform !== 'linux') return null
  const names = attempt(() => readdirSync('/proc'))
  if (names === null) return null
  const me = LEDGER_SYSTEM.uid
  return names.filter((name) => /^[1-9]\d*$/.test(name)).flatMap((pid) => {
    const stat = read(`/proc/${pid}/stat`)
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    const uid = attempt(() => lstatSync(`/proc/${pid}`).uid)
    if (fields.length < 20 || uid === null) return [] // gone
    const exe = attempt(() => readlinkSync(`/proc/${pid}/exe`)) ?? (read(`/proc/${pid}/cmdline`).split('\0')[0] || null)
    const unit = unitOf(read(`/proc/${pid}/cgroup`))
    const lease = uid === me ? read(`/proc/${pid}/environ`).split('\0').find((one) => one.startsWith('SAEN_LEASE='))?.slice(11) ?? null : null
    return [{ pid: Number(pid), ppid: Number(fields[1]), uid, exe, unit, start: fields[19], lease }]
  })
}

/** The running containers of `names`: [{ name, id, started }], or null when docker cannot be asked. */
function containers(names) {
  const format = '{{.Name}}\t{{.Id}}\t{{.State.StartedAt}}\t{{.State.Running}}'
  const ran = spawnSync('docker', ['inspect', '--type', 'container', '--format', format, '--', ...names], {
    encoding: 'utf8', timeout: 10_000, maxBuffer: 4 * 1024 * 1024, shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
  // a name with no container is said on stderr (exit 1); anything else there (no daemon, no right) is not an answer
  const other = String(ran.stderr ?? '').split('\n').filter((line) => line.trim() !== '' && !/no such (object|container)/i.test(line))
  if (ran.error || ran.signal || (ran.status !== 0 && other.length > 0)) return null
  return ran.stdout.split('\n').map((line) => line.split('\t')).filter((parts) => parts.length === 4 && parts[3] === 'true')
    .map(([name, id, started]) => ({ name: name.replace(/^\//, ''), id, started }))
}

/** What this file reads through; a test passes its own. */
export const SYSTEM = Object.freeze({
  /** A promise of prod-guard.mjs beside this file, or of null when it is not there. */
  guard: () => (existsSync(GUARD) ? import(GUARD.href) : Promise.resolve(null)),
  processes,
  /** The ports a process listens on, or null when they cannot be read. */
  listening: (pid) => { const got = attempt(() => listeners(pid, LEDGER_SYSTEM)); return got?.is === 'read' ? got.ports : null },
  containers,
})

/** The leases that ran at any time from t0 to t1 (ms): the live ones and those of the broker's grant and end events. */
function ranDuring(ctx, t0, t1) {
  const live = ctx.snap.leases.filter((one) => one.since <= t1)
  const ids = new Set(live.map((one) => one.id))
  const events = attempt(() => ctx.mods.log?.history?.({}, ctx.sys(ctx.mods.log)), []) ?? []
  const [grants, ends] = [new Map(), new Map()]
  for (const one of events) {
    const at = Date.parse(one?.time)
    if (typeof one?.lease !== 'string' || !Number.isFinite(at)) continue
    if (one.type === 'grant') grants.set(one.lease, { id: one.lease, class: one.class, what: one.what, at })
    if (one.type === 'end') ends.set(one.lease, at)
  }
  const past = [...grants.values()].filter((one) => !ids.has(one.id) && one.at <= t1 &&
    (ends.has(one.id) ? ends.get(one.id) >= t0 : one.at >= t0)) // no end: it died; it ran only if it started then
  return [...live, ...past]
}

const label = (lease) => `${lease.class} '${lease.what}'`
const named = (leases) => `${leases.slice(0, MAX_NAMED).map(label).join(', ')}${leases.length > MAX_NAMED ? ` and ${leases.length - MAX_NAMED} more` : ''}`

/** The protected items now: { <subject>: <start> }, and the kinds that could be read. */
function itemsNow(guard, machine, system, notes) {
  const items = {}
  const read = new Set()
  const all = machine.protected?.processes?.length > 0 || machine.protected?.ports?.length > 0 ? system.processes() : []
  if (all === null) notes.push(`${RULE}: the processes cannot be read here: protected processes are not checked`)
  else if (machine.protected?.processes?.length > 0) {
    read.add('process')
    for (const one of all.filter((p) => attempt(() => guard.isProtectedProcess({ exe: p.exe, unit: p.unit, pid: p.pid }, machine), false) === true)) {
      const subject = `process ${one.unit ?? one.exe ?? one.pid}`
      const age = /^\d+$/.test(one.start) ? Number(one.start) : Date.parse(one.start) // Linux: ticks since boot
      if (!(items[subject]?.age <= age)) items[subject] = { age, start: `${one.pid}@${one.start}` }
    }
  }
  const names = (machine.protected?.containers ?? []).filter((name) => attempt(() => guard.isProtectedContainer(name, machine), false) === true)
  if (names.length > 0) {
    const running = attempt(() => system.containers(names))
    if (running === null) notes.push(`${RULE}: docker cannot be asked: protected containers are not checked`)
    else {
      read.add('container')
      for (const one of running) items[`container ${one.name}`] = { start: `${one.id}@${one.started}` }
    }
  }
  return { items: Object.fromEntries(Object.entries(items).map(([key, one]) => [key, one.start])), read, all: all ?? [] }
}

/** The pass's check. See the top of this file. */
export async function prod(ctx, system = SYSTEM) {
  ctx.notes ??= []
  let guard
  try {
    guard = await system.guard()
  } catch (error) {
    return void ctx.notes.push(`${RULE}: prod-guard.mjs could not be loaded (${why(error)}): not checked`)
  }
  if (guard === null || typeof guard?.machineOf !== 'function') return void ctx.notes.push(`${RULE}: prod guard not installed (no prod-guard.mjs beside watchman.mjs): not checked`)
  const dir = attempt(() => ctx.io.ownDir('watchman', false))
  const before = dir === null ? null : ctx.io.readJson(join(dir, FILE), null)
  let kept = Array.isArray(before?.events) ? before.events.filter((one) => ctx.now - one?.time < DAY_MS && typeof one.subject === 'string' && typeof one.action === 'string') : []
  const machine = attempt(() => guard.machineOf({ ...ctx.sys(guard), home: ctx.system.home }), { state: 'bad', reason: 'machineOf failed' })
  const found = []
  let items = {}
  if (machine.state === 'missing' || machine.state === 'bad') {
    found.push({ rule: RULE, subject: 'machine file', action: `the machine file ${machine.path ?? ''} was seen and is now ${machine.state}${machine.reason ? ` (${machine.reason})` : ''}: every lease is refused until the owner restores it or clears it` })
  } else if (machine.state === 'ok') {
    const now = itemsNow(guard, machine, system, ctx.notes)
    items = { ...Object.fromEntries(Object.entries(before?.items ?? {}).filter(([key]) => !now.read.has(key.split(' ')[0]))), ...now.items }
    const changed = Object.entries(before?.items ?? {}).filter(([key, start]) => now.read.has(key.split(' ')[0]) && now.items[key] !== start)
    const boot = ctx.me?.bootId ?? null
    if (changed.length > 0 && before?.boot === boot && Number.isFinite(before?.time)) {
      const leases = ranDuring(ctx, before.time, ctx.now)
      const from = new Date(before.time).toISOString()
      for (const [subject] of leases.length > 0 ? changed : []) { // the newest event of a subject stands
        const how = now.items[subject] === undefined ? 'is gone' : 'restarted (its start changed)'
        kept = [...kept.filter((one) => one.subject !== subject), { subject, time: ctx.now, action: `protected ${subject} ${how} since ${from} while ${leases.length} leases ran: ${named(leases)}` }]
      }
    }
    found.push(...portsHeld(ctx, guard, machine, system, now.all))
  }
  found.push(...kept.map((one) => ({ rule: RULE, subject: one.subject, action: one.action })))
  ctx.find(RULE, found)
  if (ctx.flags?.dryRun) return
  const text = JSON.stringify({ v: 1, time: ctx.now, boot: ctx.me?.bootId ?? null, items, events: kept })
  attempt(() => ctx.io.writeOwn(ctx.io.ownDir('watchman', true), FILE, text))
}

/** A protected port a live lease's process listens on: one finding a port. */
function portsHeld(ctx, guard, machine, system, all) {
  if (!(machine.protected?.ports?.length > 0)) return []
  const found = new Map()
  let left = MAX_PIDS
  for (const lease of ctx.snap.leases) {
    const tree = new Set([lease.pid])
    for (let grew = true; grew;) {
      grew = false
      for (const one of all) if (!tree.has(one.pid) && (tree.has(one.ppid) || one.lease === lease.id)) (tree.add(one.pid), grew = true)
    }
    for (const pid of [...tree].filter(Number.isSafeInteger)) {
      if ((left -= 1) < 0) return (ctx.notes.push(`${RULE}: over ${MAX_PIDS} lease processes: the rest not checked for protected ports`), [...found.values()])
      for (const port of attempt(() => system.listening(pid)) ?? []) {
        if (found.has(port) || attempt(() => guard.isProtectedPort(port, machine), false) !== true) continue
        found.set(port, { rule: RULE, subject: `port ${port}`, action: `protected port ${port} is held by pid ${pid} of ${label(lease)} (lease ${lease.id})` })
      }
    }
  }
  return [...found.values()]
}
