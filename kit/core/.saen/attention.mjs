// attention.mjs: what the watchman tells the lead to look at, kept in a guarded store, and the pass's status file.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by watchman.mjs; it
// has no command line, and importing it runs nothing. It uses Node built-ins, the kit's run-ledger.mjs and
// watchman-rules.mjs and watchman-status.mjs. It never stops or signals a process: it only reports.
//
// THE STORE: `<state folder>/check-records/attention/<repo id>/<epic>.jsonl` (the records guard refuses an agent's write
// there), one JSON object a line: { time, id, epic, story, reason, what, why, recommend, cleared, by }. The newest line
// of an id wins; an item is open while `cleared` is null. An open item is not written twice, except `queue-idle`, which
// appends a delta line each pass (`minutes` since the previous pass, `since`, and `name` when it waits for one). Only
// this file closes one (`by: "watchman"`), at the first pass where its reason was checked and no longer holds. Each new
// item opens a `lead` incident of rule `attention` (closed with it). A store that is a link or over 4 MiB is refused.
// Beside it `<epic>-status.md` is replaced whole each full pass (watchman-status.mjs), under 8 KB.
//
// THE LIST on that page (kit 1.9.2): first, when above 0, the repo's idle-CPU wait minutes, the queue-idle items in
// it: <state folder>/watchman/idle-wait.json `{ "<repo id>": <minutes> }`, or, with no number there, the minutes its
// waiting runs waited with CPUs idle; every epic page of the repo shows it. Then one line a problem (one process's stray servers are one), most minutes
// first, with its measure and the incident file's fixes. Past the page's size the cheapest lines are left out.
//
// THE REASONS
//   agent-idle      from the watchman's own silent-agent finding: an agent silent 15 minutes after a tool call
//   lease-overtime  a builder lease past its `ends` time; a lease with no `ends` is skipped
//   queue-idle      a run of the repo waits while 8 or more CPUs are free beside the reserve; closed when it waits no more
//   builder-heavy   one worktree's builder leases hold over 25% of the CPUs for over 60 minutes in all (after a dip,
//                   the time counts again from the pass before the one that sees it heavy, never from the lease start)
//   stray-server    a listening TCP server over 30 minutes old, in a worktree of the repo (or in the temporary folder,
//                   in a path that holds the repo id), on no standingServices port of THAT repo (read at HEAD of the
//                   worktree, or of a known folder of the repo for the temporary folder; not read: not reported), held
//                   by no live lease (pid, group, port, scope, a cwd folder named with its id; from 1.9.1 an ancestor that
//                   is its process or command leader, with its start). Never listed (kit 1.9.1): a Claude program (named `claude`, or an executable under
//                   a `claude/versions/` folder), an ancestor of a live Claude program, a port in standingServices of
//                   ANY known repo (or of the pass's settings), and a listener with a terminal of its own (one that no
//                   live Claude program holds), nor (118.12) a protected port or process of prod-guard.mjs's machine
//                   file. When the process list cannot be read, nothing is checked; when a known
//                   repo's settings cannot be read (at HEAD of each of its folders that exists), none is listed. Its
//                   story is the worktree's (watchman-status.mjs storyOf), so its item goes to the story's epic file.
//                   The item says "look at it", with port, pid, program, folder and age. It names
//                   `node .saen/stop-server.mjs <port>` (from the worktree) only when the run ledger shows that a kit
//                   run started the process: the pid or an ancestor, with its start time, this boot. The broker's
//                   event log records no process of a run, and a process under a live lease is not listed, so a
//                   broker run gives no stop command.
//                   An alert is not permission to stop a process.
// Incident ids are made from the repo's file name (as the store's folder), so an item opens and closes one incident.
//
//   attention(ctx, known)   the pass's step (watchman.mjs): ctx as contextOf makes it
//   listeners(system)       [{ pid, port, cwd, ageS, pgrp }] of the listening TCP processes, or null when neither
//                           /proc (Linux) nor lsof (macOS) answers
//   processTable(system)    Map pid -> { pid, parent, group, tty, start, name, exe } of every live process, or null.
//                           tty is 0 for none; start is run-ledger.mjs identity's start; exe null when unreadable
//   guarded(table)          { claude, ancestors, ttys }: the pids of Claude programs, of their ancestors, and their ttys
//   standingOf(folders, read, exists)  { ports, unread }: the standingServices ports of each repo (folders: repo ->
//                           paths; the first existing path whose settings `read` gives ok), and the repos none of whose
//                           existing paths could be read. A repo with no existing path is skipped
//   strayItems(ctx, known, scanned)  the stray-server items a pass would find, written nowhere and nothing signalled;
//                           null when they could not be checked
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, writeFileSync, writeSync } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { basename, join, sep } from 'node:path'
import { isProtectedProcess, machineOf } from './prod-guard.mjs'
import { identity, openState, safeText, appendLine } from './run-ledger.mjs'
import { clip, incidentId } from './watchman-rules.mjs'
import { agentsOf, epicOf, statusText, storyOf as storyAt } from './watchman-status.mjs'
const MIN = 60_000
const [IDLE_CPUS, HEAVY_SHARE, HEAVY_MS, SERVER_S, STORE_MAX, GAP_MS, PAGE_MAX] = [8, 0.25, 60 * MIN, 30 * 60, 4 * 1024 * 1024, 60 * MIN, 8 * 1024]
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const safeName = (text) => String(text ?? '').replace(/[^A-Za-z0-9_.-]/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 64) || 'unknown'
const itemId = (reason, story, subject) => `${reason}-${createHash('sha256').update(`${reason}\0${story}\0${subject}`).digest('hex').slice(0, 12)}`
const within = (path, root) => path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)

/** Linux: the listening TCP processes from /proc; null when the tables cannot be read. */
function fromProc() {
  const read = (path) => attempt(() => readFileSync(path, 'latin1'), null)
  const tables = [read('/proc/net/tcp'), read('/proc/net/tcp6')].filter((one) => one !== null)
  if (tables.length === 0) return null
  const ports = new Map() // socket inode -> port
  for (const line of tables.flatMap((text) => text.split('\n').slice(1))) {
    const field = line.trim().split(/\s+/)
    if (field[3] === '0A') ports.set(field[9], Number.parseInt(field[1].split(':')[1], 16))
  }
  const up = Number(read('/proc/uptime')?.split(' ')[0])
  const found = []
  for (const pid of attempt(() => readdirSync('/proc'), []).filter((one) => /^[1-9]\d*$/.test(one))) {
    const held = new Set()
    for (const fd of attempt(() => readdirSync(`/proc/${pid}/fd`), [])) {
      const port = ports.get(/^socket:\[(\d+)\]$/.exec(attempt(() => readlinkSync(`/proc/${pid}/fd/${fd}`), ''))?.[1])
      if (port !== undefined) held.add(port)
    }
    if (held.size === 0) continue
    const stat = read(`/proc/${pid}/stat`) ?? ''
    const field = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    const cwd = attempt(() => readlinkSync(`/proc/${pid}/cwd`))
    for (const port of held) found.push({ pid: Number(pid), port, cwd, ageS: Math.floor(up - Number(field[19]) / 100), pgrp: Number(field[2]) })
  }
  return found
}

/** macOS: the same from lsof and ps, each from a list of arguments. */
function fromLsof(run = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', timeout: 10_000, shell: false })) {
  const got = run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'])
  if (got.error || (got.status !== 0 && got.status !== 1)) return null
  const found = []
  for (const line of String(got.stdout ?? '').split('\n').slice(1)) {
    const field = line.trim().split(/\s+/)
    const port = Number(/:(\d+)$/.exec(field.at(-2) ?? '')?.[1])
    const pid = Number(field[1])
    if (!pid || !port || found.some((one) => one.pid === pid && one.port === port)) continue
    const cwd = String(run('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn']).stdout ?? '').split('\n').find((one) => one.startsWith('n'))?.slice(1) ?? null
    const ps = String(run('ps', ['-o', 'etime=,pgid=', '-p', String(pid)]).stdout ?? '').trim().split(/\s+/)
    const [clock, days] = (ps[0] ?? '').split('-').reverse()
    const ageS = String(clock).split(':').reduce((sum, one) => sum * 60 + Number(one), 0) + Number(days ?? 0) * 86_400
    found.push({ pid, port, cwd, ageS, pgrp: Number(ps[1]) })
  }
  return found
}

/** See the top of this file. */
export const listeners = (system) => (system.platform === 'linux' ? fromProc() : system.platform === 'darwin' ? fromLsof() : null)
const CLAUDE_EXE = /(?:^|\/)claude\/versions\//
const MAC_LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+([A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \d{4})\s+(.*)$/

/** See the top of this file. Linux from /proc (zombies left out); macOS from ps, as run-ledger.mjs reads a start. */
export function processTable(system = {}) {
  const platform = system.platform ?? process.platform
  const table = new Map()
  if (platform === 'linux') {
    for (const one of attempt(() => readdirSync('/proc'), []).filter((name) => /^[1-9]\d*$/.test(name))) {
      const text = attempt(() => readFileSync(`/proc/${one}/stat`, 'latin1'))
      if (text === null) continue
      const cut = text.lastIndexOf(')')
      const field = text.slice(cut + 2).split(' ')
      if (field.length < 20 || /[ZXx]/.test(field[0])) continue
      const pid = Number(one)
      table.set(pid, { pid, parent: Number(field[1]), group: Number(field[2]), tty: Number(field[4]), start: field[19],
        name: Buffer.from(text.slice(text.indexOf('(') + 1, cut), 'latin1').toString('utf8'), exe: attempt(() => readlinkSync(`/proc/${one}/exe`)) })
    }
  } else if (platform === 'darwin') {
    const got = spawnSync('/bin/ps', ['-A', '-ww', '-o', 'pid=', '-o', 'ppid=', '-o', 'pgid=', '-o', 'tty=', '-o', 'lstart=', '-o', 'comm='],
      { encoding: 'utf8', timeout: 10_000, shell: false, env: { LC_ALL: 'C', TZ: 'UTC' }, stdio: ['ignore', 'pipe', 'ignore'] })
    if (got.error || got.status !== 0) return null
    for (const line of String(got.stdout).split('\n')) {
      const m = MAC_LINE.exec(line)
      if (m === null) continue
      const pid = Number(m[1])
      table.set(pid, { pid, parent: Number(m[2]), group: Number(m[3]), tty: m[4] === '??' || m[4] === '-' ? 0 : m[4], start: m[5], name: basename(m[6]), exe: m[6] })
    }
  } else return null
  return table.size > 0 ? table : null
}

/** A Claude program: named `claude`, or an executable under a `claude/versions/` folder (named by its version). */
const isClaude = (one) => basename(String(one.name ?? '')) === 'claude' || CLAUDE_EXE.test(String(one.exe ?? ''))

/** See the top of this file. */
export function guarded(table) {
  const [claude, ancestors, ttys] = [new Set(), new Set(), new Set()]
  for (const one of table.values()) {
    if (!isClaude(one)) continue
    claude.add(one.pid)
    if (one.tty) ttys.add(one.tty)
    for (let at = one.parent, steps = 0; Number.isInteger(at) && at > 0 && !ancestors.has(at) && steps < 4096; at = table.get(at)?.parent, steps += 1) ancestors.add(at)
  }
  return { claude, ancestors, ttys }
}

/** See the top of this file. */
export function standingOf(folders, read, exists = existsSync) {
  const [ports, unread] = [new Set(), []]
  for (const [repo, paths] of folders) {
    const there = [...paths].filter((path) => typeof path === 'string' && attempt(() => exists(path), false))
    if (there.length === 0) continue
    let list = null
    for (const at of there) {
      const got = attempt(() => read(at))
      if (got?.ok === true) { list = got.settings?.standingServices ?? []; break }
    }
    if (list === null) unread.push(repo)
    else for (const service of list) if (Number.isInteger(service?.port)) ports.add(service.port)
  }
  return { ports, unread }
}

/**
 * Who started a process: a function of a pid that gives the record whose process is the pid or an ancestor of it, with
 * its start time, this boot, or null. `ledger`: the run ledger's entries (a kit run started it). Otherwise: the live
 * broker leases' own process and their command's leader (a run that still holds it).
 */
function startedBy(ctx, table, ledger) {
  const boot = ctx.me?.bootId ?? attempt(() => identity(process.pid).bootId)
  const marks = []
  if (ledger) {
    const text = attempt(() => openState(ctx.system).read('run-ledger.jsonl')?.toString() ?? '', '')
    for (const line of text.split('\n')) {
      const one = attempt(() => JSON.parse(line))
      if (Number.isSafeInteger(one?.pid) && typeof one.start === 'string' && one.bootId === boot) marks.push({ pid: one.pid, start: one.start, from: 'the run ledger' })
    }
  } else {
    for (const lease of ctx.snap.leases ?? []) {
      if (lease?.bootId !== boot) continue
      if (Number.isSafeInteger(lease.pgid) && typeof lease.pgidStart === 'string') marks.push({ pid: lease.pgid, start: lease.pgidStart, from: `broker lease ${lease.id}` })
      if (Number.isSafeInteger(lease.pid) && typeof lease.start === 'string') marks.push({ pid: lease.pid, start: lease.start, from: `broker lease ${lease.id}` })
    }
  }
  return (pid) => {
    for (let at = pid, steps = 0; Number.isInteger(at) && at > 1 && steps < 4096; at = table.get(at)?.parent, steps += 1) {
      const one = table.get(at)
      if (one === undefined) return null
      const mark = marks.find((m) => m.pid === at && m.start === one.start)
      if (mark) return mark.from
    }
    return null
  }
}

/** The lines of one store, or { refused } for a link, not a file, or over 4 MiB. */
function readStore(path) {
  const stat = attempt(() => lstatSync(path))
  if (stat === null) return { lines: [] }
  if (!stat.isFile()) return { refused: 'not a plain file' }
  if (stat.size > STORE_MAX) return { refused: 'over 4 MiB' }
  return { lines: readFileSync(path, 'utf8').split('\n').flatMap((line) => { const one = attempt(() => JSON.parse(line)); return typeof one?.id === 'string' ? [one] : [] }) }
}

/** Adds the lines in one write, never through a link. */
function add(path, list) {
  const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600)
  try {
    if (!fstatSync(fd).isFile()) throw new Error('not a plain file')
    writeSync(fd, list.map((one) => `${JSON.stringify(one)}\n`).join(''))
  } finally { closeSync(fd) }
}

/** <state>/check-records/attention/<repo>, each folder made 0700. */
function folder(state, repo, make) {
  let path = state
  for (const part of ['check-records', 'attention', safeName(repo)]) {
    path = join(path, part)
    if (make) attempt(() => mkdirSync(path, { mode: 0o700 }))
    const stat = attempt(() => lstatSync(path))
    if (stat === null) return null
    if (!stat.isDirectory()) throw new Error(`${path} is not a folder`)
  }
  return path
}

/** The listening servers that are strays of a known repo, as found items; false when they could not be checked. */
function strays(ctx, known, scanned, item) {
  const [{ snap, system }, prod] = [ctx, machineOf(ctx.system)] // PROD (118.12): a protected port or process is no stray
  const table = attempt(() => (system.processTable ?? (() => processTable(system)))())
  if (!(table instanceof Map)) return (system.out('watchman: stray servers not checked (the process list cannot be read)\n'), false)
  const all = attempt(() => standingOf(known, (at) => system.settings(at), system.exists ?? existsSync), { ports: new Set(), unread: ['all'] })
  for (const service of [...(ctx.settings?.standingServices ?? []), ...prod.protected.ports.map((port) => ({ port }))]) if (Number.isInteger(service?.port)) all.ports.add(service.port)
  if (all.unread.length > 0) return (system.out(`watchman: stray servers: the settings of ${all.unread.length} known repo(s) cannot be read, so none is listed\n`), true)
  const guard = guarded(table)
  const [started, live] = [startedBy(ctx, table, true), startedBy(ctx, table, false)]
  const given = system.tmpdir?.() ?? tmpdir()
  const temp = attempt(() => realpathSync(given), given)
  const trees = new Map()
  const read = new Map() // folder -> its standingServices, or null when the settings cannot be read
  const standing = (repo, tree) => {
    for (const at of tree === undefined ? [...(known.get(repo) ?? [])] : [tree]) {
      if (!read.has(at)) { const got = attempt(() => system.settings(at)); read.set(at, got?.ok === true ? got.settings?.standingServices ?? [] : null) }
      if (read.get(at) !== null) return read.get(at)
    }
    return null
  }
  const treesOf = (repo, paths) => {
    if (!trees.has(repo)) trees.set(repo, [...paths].flatMap((path) => String(attempt(() => system.git(path, ['worktree', 'list', '--porcelain']))?.text ?? '')
      .split('\n').filter((line) => line.startsWith('worktree ')).map((line) => line.slice(9))))
    return trees.get(repo)
  }
  for (const one of scanned) {
    if (!(one.ageS > SERVER_S) || typeof one.cwd !== 'string' || one.pid === system.pid) continue
    const proc = table.get(one.pid)
    if (proc === undefined || guard.claude.has(one.pid) || guard.ancestors.has(one.pid) || all.ports.has(one.port) || isProtectedProcess({ ...proc, pid: one.pid }, prod)) continue
    if (proc.tty && !guard.ttys.has(proc.tty)) continue // a terminal of its own: a person's server
    for (const [repo, paths] of known) {
      const tree = treesOf(repo, paths).find((path) => within(one.cwd, path))
      if (tree === undefined && !(within(one.cwd, temp) && one.cwd.slice(temp.length).includes(repo))) continue
      const kept = standing(repo, tree)
      const cg = /^0::\/(.*)$/m.exec(String(attempt(() => (system.cgroupOf ?? ((pid) => readFileSync(`/proc/${pid}/cgroup`, 'latin1')))(one.pid))))?.[1] // Linux
      const leased = snap.leases.some((l) => l.pid === one.pid || l.pgid === one.pid || l.pgid === one.pgrp || (l.ports ?? []).includes(one.port) || (typeof l.scope === 'string' && (cg === l.scope || cg?.startsWith(`${l.scope}/`))) || (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(l.id ?? '') && one.cwd.split('/').some((part) => part.includes(l.id)))) || live(one.pid) !== null // R14d: its run folder (the alerts' cause is unconfirmed: no pid, cwd or cgroup was kept)
      if (kept !== null && !leased && !kept.some((service) => service.port === one.port)) {
        const story = tree === undefined ? null : storyAt(ctx, tree)
        const [minutes, program, from] = [Math.floor(one.ageS / 60), safeText(String(proc.name)).replace(/[^A-Za-z0-9._-]/g, '?').slice(0, 64), started(one.pid)]
        const look = `look at it: port ${one.port}, pid ${one.pid}, program ${program}, folder ${one.cwd}, ${minutes} minutes old`
        // the subject is new in 1.9.1, so an item opened by 1.9.0 (with its stop command) closes at the next pass
        item(repo, epicOf(ctx, known, repo, story, tree ?? one.cwd), story, 'stray-server', `look:${one.pid}:${one.port}`, {
          what: `a server on port ${one.port} (pid ${one.pid}) in ${one.cwd}`, why: `listening for ${minutes} minutes with no lease and not a standing service`,
          recommend: from !== null && tree !== undefined ? `${look}; ${from} shows a kit run started it, so it may be stopped from ${tree} with: node .saen/stop-server.mjs ${one.port}`
            : `${look}. An alert is not permission to stop a process.` }, { cost: 0, measure: `listening ${minutes} min`, group: `pid ${one.pid}`, also: `port ${one.port}` })
      }
      break
    }
  }
}

/** The stray-server items a pass would find, written nowhere: [{ repo, epic, story, subject, what, why, recommend }], or null. */
export function strayItems(ctx, known, scanned) {
  const list = []
  const read = strays(ctx, known, scanned, (repo, epic, story, reason, subject, text) => list.push({ repo, epic, story, subject, ...text }))
  return read === false ? null : list
}

/** See the top of this file. */
export async function attention(ctx, known) {
  const { system, snap, now, flags } = ctx
  const state = openState(system).path
  const memory = attempt(() => JSON.parse(readFileSync(join(state, 'watchman', 'attention.json'), 'utf8'))) ?? {}
  const next = { at: now, queue: {}, heavy: {}, waited: {} }
  const found = new Map() // item id -> { repo, epic, line, delta? }
  const checked = new Set()
  const item = (repo, epic, story, reason, subject, text, extra = {}) => {
    const id = itemId(reason, story, subject)
    found.set(`${repo}\0${id}`, { repo, extra: { subject, ...extra }, line: { time: new Date(now).toISOString(), id, epic, story, reason, ...text, cleared: null, by: 'watchman' } })
  }
  const unread = []
  const silent = ctx.findings.filter((one) => one.rule === 'silent-agent')
  const { agents, read } = flags.quick ? { agents: [], read: false } : agentsOf(ctx, known, new Set(silent.map((one) => one.subject)))
  if (!flags.quick && !read) unread.push('agent records')
  if (read) {
    checked.add('agent-idle')
    for (const one of silent) {
      const agent = agents.find((a) => a.id === one.subject && a.repo === one.repo)
      const silentMin = Number(/\d+/.exec(one.action)?.[0] ?? 0)
      item(one.repo, agent?.epic ?? 'unknown', agent?.story ?? null, 'agent-idle', one.subject, {
        what: `agent ${one.subject}${agent?.story ? ` of story ${agent.story}` : ''} is idle`, why: one.action, recommend: 'look at the agent and tell it to go on, or stop it' },
      { cost: silentMin, measure: `silent ${silentMin} min` })
    }
  }
  const broker = typeof ctx.mods.broker?.snapshot === 'function' && attempt(() => lstatSync(join(state, 'leases')))?.isDirectory() === true
  if (!broker) unread.push('broker folder')
  const storyOf = (worktree) => storyAt(ctx, worktree)
  const epic = (one) => epicOf(ctx, known, one.repo, storyOf(one.worktree), one.worktree)
  if (broker) {
    for (const reason of ['lease-overtime', 'queue-idle', 'builder-heavy']) checked.add(reason)
    const total = system.cpus?.() ?? cpus().length
    const held = new Map()
    for (const lease of snap.leases.filter((one) => one.class === 'builder')) {
      const over = now - Date.parse(lease.ends)
      if (over > 0) item(lease.repo, epic(lease), storyOf(lease.worktree), 'lease-overtime', lease.id, {
        what: `${lease.what} (lease ${lease.id})`, why: `${Math.floor(over / MIN)} minutes past its end time`, recommend: 'ask the builder why the run is still going' }, { cost: Math.floor(over / MIN), measure: `${Math.floor(over / MIN)} minutes past its end` })
      const key = `${lease.repo}\0${lease.worktree}`
      held.set(key, [...(held.get(key) ?? []), lease])
    }
    for (const [key, leases] of held) {
      const granted = leases.reduce((sum, one) => sum + (one.cpu?.grant ?? 0), 0)
      const before = memory.heavy?.[key]
      if (!(granted > total * HEAVY_SHARE)) { if (before) next.heavy[key] = { ...before, at: null }; continue }
      const start = Math.min(...leases.map((one) => one.since))
      const from = before?.at ?? (before ? Math.max(memory.at ?? now, start) : start) // after a dip: from the pass before, at the earliest
      const ms = (before?.ms ?? 0) + Math.max(0, before ? Math.min(now - from, GAP_MS) : now - from)
      next.heavy[key] = { ms, at: now }
      const [first] = leases
      if (ms > HEAVY_MS) item(first.repo, epic(first), storyOf(first.worktree), 'builder-heavy', key, {
        what: `${first.what} (lease ${first.id}) holds ${granted} CPUs`, why: `over ${Math.round(HEAVY_SHARE * 100)}% of the ${total} CPUs for ${Math.floor(ms / MIN)} minutes`, recommend: 'ask the builder to run less at once' }, { cost: Math.floor(ms / MIN), measure: `${granted} CPUs for ${Math.floor(ms / MIN)} min` })
    }
    for (const [key, value] of Object.entries(memory.heavy ?? {})) if (!next.heavy[key] && now - (value.at ?? now) < 24 * 60 * MIN) next.heavy[key] = { ...value, at: null }
    const idle = snap.free?.cpu >= IDLE_CPUS
    for (const wait of snap.queue) {
      const since = Math.max(memory.queue?.[wait.id] ?? wait.arrival ?? now, now - GAP_MS)
      const minutes = idle ? Math.floor((now - since) / MIN) : 0
      next.queue[wait.id] = idle ? since + minutes * MIN : now // time the CPUs were not free is never counted
      const name = Array.isArray(wait.needs) ? wait.needs[0] : undefined
      const before = memory.waited?.[wait.id]; const waited = next.waited[wait.id] = (Number.isFinite(before) && before > 0 ? Math.floor(before) : 0) + minutes
      item(wait.repo, epic(wait), storyOf(wait.worktree), 'queue-idle', wait.id, {
        what: `${wait.what} (run ${wait.id})`, why: `queued while ${IDLE_CPUS} or more CPUs were free beside the reserve`, recommend: 'raise the shard count or start the run now' },
      { idle, minutes, since: new Date(since).toISOString(), ...(typeof name === 'string' ? { name } : {}), cost: waited, measure: `${waited} min waiting with CPUs idle` })
    }
  }
  const scanned = attempt(() => (system.listeners ?? (() => listeners(system)))())
  if (scanned === null) system.out('watchman: stray servers not checked\n')
  else if (strays(ctx, known, scanned, item) !== false) checked.add('stray-server')

  // the store: what is open, what is new, what no longer holds
  const writes = new Map() // path -> lines
  const incidents = []
  const open = new Map() // `repo\0id` -> the newest open line
  const refused = new Set()
  const base = join(state, 'check-records', 'attention')
  for (const repo of new Set([...(attempt(() => readdirSync(base), [])), ...[...found.values()].map((one) => safeName(one.repo))])) {
    for (const name of attempt(() => readdirSync(join(base, repo)), []).filter((one) => one.endsWith('.jsonl'))) {
      const got = readStore(join(base, repo, name))
      if (got.refused) { refused.add(join(base, repo, name)); system.out(`watchman: attention store refused (${got.refused}): ${safeText(join(repo, name))}\n`); continue }
      for (const line of new Map(got.lines.map((one) => [one.id, one])).values()) if (line.cleared === null) open.set(`${repo}\0${line.id}`, line)
    }
  }
  const write = (repo, line) => {
    const path = join(base, safeName(repo), `${safeName(line.epic)}.jsonl`)
    writes.set(path, [...(writes.get(path) ?? []), line])
  }
  const incident = (repo, id, state_, action) => incidents.push({ repo: safeName(repo), line: { id: incidentId('attention', safeName(repo), id), time: new Date(now).toISOString(), level: 'lead', rule: 'attention', subject: id, action: clip(action), state: state_ } })
  for (const [key, { repo, line, extra }] of found) {
    const at = `${safeName(repo)}\0${line.id}`
    const was = open.get(at)
    const delta = line.reason === 'queue-idle'
    // a delta of 0 is written only for an open item, once, when the CPUs stop being free
    if (delta && !(extra.minutes > 0) && !(was && !extra.idle && was.minutes !== 0)) continue
    if (was && !delta) continue
    const { time, id, epic: name, story, reason, ...text } = line
    write(repo, delta ? { time, id, epic: was?.epic ?? name, story, reason, minutes: extra.minutes, since: extra.since, ...text, ...(extra.name ? { name: extra.name } : {}) } : line)
    if (!was) incident(repo, id, 'open', `${line.reason}: ${line.what}; ${line.recommend}`)
  }
  const still = new Set([...found.values()].map((one) => `${safeName(one.repo)}\0${one.line.id}`))
  for (const [at, line] of open) {
    const [repo] = at.split('\0')
    if (still.has(at) || !checked.has(line.reason)) continue
    write(repo, { ...line, time: new Date(now).toISOString(), ...(line.reason === 'queue-idle' ? { minutes: 0, since: new Date(now).toISOString() } : {}), cleared: new Date(now).toISOString(), by: 'watchman' })
    incident(repo, line.id, 'done', `${line.reason}: no longer holds`)
  }
  if (flags.dryRun) return void incidents.forEach((one) => system.out(`watchman: would ${one.line.state === 'open' ? 'add' : 'close'} attention ${one.line.subject}\n`))
  for (const [path, list] of writes) {
    if (refused.has(path)) continue
    try { folder(state, path.split(sep).at(-2), true); add(path, list) } catch (error) { system.err(`watchman: attention store not written (${safeText(String(error.message)).slice(0, 200)})\n`) }
  }
  const ledger = openState(system)
  for (const { repo, line } of incidents) {
    attempt(() => appendLine(ledger, `incidents/${repo}.jsonl`, line))
    system.out(`watchman: ${line.state === 'open' ? 'opened' : 'closed'} lead attention ${repo} ${line.id}\n`)
  }
  attempt(() => ctx.io.writeOwn(ctx.io.ownDir('watchman', true), 'attention.json', JSON.stringify(next)))
  if (!flags.quick) writeStatus(ctx, known, { agents, unread, broker, state, base, epic, found, waited: next.waited })
}

const cell = (text, max = 100) => safeText(String(text ?? '').replace(/\s+/g, ' ').slice(0, max)).replace(/\|/g, '/')

/** What the watchman did about these subjects: the `fixed` lines (the newest of each id) of the incident file. */
const didFor = (fixes, subjects) => fixes.filter((one) => subjects.some((s) => s !== undefined && (one.subject === s || one.subject === `for ${s}`)))
  .map((one) => `${one.rule}: ${one.action}`).join('; ') || 'reported only'

/** The lines of one page's list, in order (the top of this file). */
function listOf(ctx, page, sources) {
  const repo = safeName(page.repo)
  const extras = new Map([...sources.found.values()].map((one) => [`${safeName(one.repo)}\0${one.line.id}`, one.extra]))
  const incidents = attempt(() => openState(ctx.system).read(`incidents/${repo}.jsonl`)?.toString(), '') ?? ''
  const newest = new Map(incidents.split('\n').flatMap((line) => { const one = attempt(() => JSON.parse(line)); return one?.id ? [[one.id, one]] : [] }))
  const fixes = [...newest.values()].filter((one) => one.level === 'fixed')
  const waits = ctx.snap.queue.filter((one) => safeName(one.repo) === repo)
  const written = Object.entries(sources.written).find(([key]) => safeName(key) === repo)?.[1]
  const figure = Number.isFinite(written) && written >= 0 ? Math.floor(written) : waits.reduce((sum, one) => sum + (sources.waited[one.id] ?? 0), 0)
  const rows = new Map() // problem -> row
  for (const one of page.items) {
    if (one.reason === 'queue-idle' && figure > 0) continue
    const extra = extras.get(`${repo}\0${one.id}`)
    const cost = Math.max(0, Math.floor(extra?.cost ?? (ctx.now - Date.parse(one.time)) / MIN)) || 0 // NaN: 0
    const key = extra?.group ? `group:${extra.group}` : one.id
    if (rows.has(key)) rows.get(key).also.push(extra?.also ?? one.what)
    else rows.set(key, { ...one, cost, also: [], measure: extra?.measure ?? `open ${cost} min, not checked now`, did: didFor(fixes, [extra?.subject]) })
  }
  const first = figure > 0 ? [`idle-CPU wait: ${figure} min (target 0) | waiting: ${cell(waits.map((one) => one.what).join(', ') || 'none now')} | watcher: ${cell(didFor(fixes, waits.map((one) => one.id)), 160)}`] : []
  return [...first, ...[...rows.values()].sort((a, b) => b.cost - a.cost || String(a.time).localeCompare(String(b.time)))
    .map((r) => `${r.cost} min | ${cell(r.reason)} ${cell(r.story ?? '-')} | ${cell(r.what)}${r.also.length ? ` also ${cell(r.also.join(', '))}` : ''} | ${cell(r.measure)} | watcher: ${cell(r.did)} | ${r.reason === 'stray-server' ? `${cell(String(r.recommend).split('. An alert is not')[0], 80)}. An alert is not permission to stop a process.` : cell(r.recommend, 80)}`)]
}

/** The page: the title, the list, then watchman-status.mjs's other sections; under 8 KB. */
function pageText(ctx, page, sources) {
  const list = listOf(ctx, page, sources)
  const [title, ...rest] = statusText({ ...page, items: [] }).split('\n## Open attention items')[0].split('\n')
  if (rest[0] !== '') rest.unshift('') // a `not read:` line is not part of the list
  let [shown, others] = [list.length, rest.length]
  const build = () => [title, '', `## Open attention items (${list.length})`, ...list.slice(0, shown),
    ...(shown < list.length ? [`${list.length - shown} cheaper rows not shown`] : []), ...rest.slice(0, others), ''].join('\n')
  while (Buffer.byteLength(build()) >= PAGE_MAX && (shown > 1 || others > 0)) shown > 20 || others === 0 ? shown -= 1 : others -= 1
  return build()
}

/** One status file per repo and epic that has a row, a store or an idle wait; replaced whole through a temporary name. */
function writeStatus(ctx, known, sources) {
  const { agents, unread, broker, state, base, epic } = sources
  const pages = new Map()
  const page = (repo, name) => {
    const key = `${safeName(repo)}\0${safeName(name)}`
    if (!pages.has(key)) pages.set(key, { repo, epic: safeName(name), time: ctx.now, agents: [], leases: [], waits: [], items: [], unread })
    return pages.get(key)
  }
  for (const one of agents) page(one.repo, one.epic).agents.push(one)
  if (broker) {
    for (const one of ctx.snap.leases) page(one.repo, epic(one)).leases.push(one)
    for (const one of ctx.snap.queue) page(one.repo, epic(one)).waits.push(one)
  }
  for (const repo of attempt(() => readdirSync(base), [])) {
    for (const name of attempt(() => readdirSync(join(base, repo)), [])) {
      const match = /^(.*?)(?:-status\.md|\.jsonl)$/.exec(name)
      if (!match) continue
      const one = page(repo, match[1])
      if (name.endsWith('.jsonl')) one.items.push(...[...new Map((readStore(join(base, repo, name)).lines ?? []).map((l) => [l.id, l])).values()].filter((l) => l.cleared === null))
    }
  }
  const written = attempt(() => JSON.parse(openState(ctx.system).read('watchman/idle-wait.json')?.toString())) ?? {} // never through a link
  for (const repo of known.keys()) if (written[repo] > 0 && ![...pages.values()].some((one) => safeName(one.repo) === safeName(repo))) page(repo, 'unknown')
  for (const one of pages.values()) {
    attempt(() => {
      const dir = folder(state, one.repo, true)
      const draft = join(dir, `.${process.pid}.${one.epic}.tmp`)
      writeFileSync(draft, pageText(ctx, one, { ...sources, written }),{ flag: 'wx', mode: 0o600 })
      renameSync(draft, join(dir, `${one.epic}-status.md`))
    })
  }
}
