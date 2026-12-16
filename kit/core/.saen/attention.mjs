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
// Beside it `<epic>-status.md` is replaced whole each full pass (watchman-status.mjs).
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
//                   by no live lease. Its story is the worktree's (watchman-status.mjs storyOf), so its item goes to
//                   the story's epic file. A server in a worktree is told to be stopped from that worktree
//                   (stop-server.mjs stops only listeners inside the work tree it runs in); one elsewhere, by hand.
// Incident ids are made from the repo's file name (as the store's folder), so an item opens and closes one incident.
//
//   attention(ctx, known)   the pass's step (watchman.mjs): ctx as contextOf makes it
//   listeners(system)       [{ pid, port, cwd, ageS, pgrp }] of the listening TCP processes, or null when neither
//                           /proc (Linux) nor lsof (macOS) answers
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, writeFileSync, writeSync } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { openState, safeText, appendLine } from './run-ledger.mjs'
import { clip, incidentId } from './watchman-rules.mjs'
import { agentsOf, epicOf, statusText, storyOf as storyAt } from './watchman-status.mjs'

const MIN = 60_000
const [IDLE_CPUS, HEAVY_SHARE, HEAVY_MS, SERVER_S, STORE_MAX, GAP_MS] = [8, 0.25, 60 * MIN, 30 * 60, 4 * 1024 * 1024, 60 * MIN]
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

/** The listening servers that are strays of a known repo, as found items. */
function strays(ctx, known, scanned, item) {
  const { snap, system } = ctx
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
    for (const [repo, paths] of known) {
      const tree = treesOf(repo, paths).find((path) => within(one.cwd, path))
      if (tree === undefined && !(within(one.cwd, temp) && one.cwd.slice(temp.length).includes(repo))) continue
      const kept = standing(repo, tree)
      const leased = snap.leases.some((l) => l.pid === one.pid || l.pgid === one.pid || l.pgid === one.pgrp || (l.ports ?? []).includes(one.port))
      if (kept !== null && !leased && !kept.some((service) => service.port === one.port)) {
        const story = tree === undefined ? null : storyAt(ctx, tree)
        item(repo, epicOf(ctx, known, repo, story, tree ?? one.cwd), story, 'stray-server', `${one.pid}:${one.port}`, {
          what: `a server on port ${one.port} (pid ${one.pid}) in ${one.cwd}`, why: `listening for ${Math.floor(one.ageS / 60)} minutes with no lease and not a standing service`,
          recommend: tree === undefined ? `look at pid ${one.pid} and stop it by hand if it is not needed` : `stop it from ${tree} with: node .saen/stop-server.mjs ${one.port}` })
      }
      break
    }
  }
}

/** See the top of this file. */
export async function attention(ctx, known) {
  const { system, snap, now, flags } = ctx
  const state = openState(system).path
  const memory = attempt(() => JSON.parse(readFileSync(join(state, 'watchman', 'attention.json'), 'utf8'))) ?? {}
  const next = { at: now, queue: {}, heavy: {} }
  const found = new Map() // item id -> { repo, epic, line, delta? }
  const checked = new Set()
  const item = (repo, epic, story, reason, subject, text, extra = {}) => {
    const id = itemId(reason, story, subject)
    found.set(`${repo}\0${id}`, { repo, extra, line: { time: new Date(now).toISOString(), id, epic, story, reason, ...text, cleared: null, by: 'watchman' } })
  }
  const unread = []
  const silent = ctx.findings.filter((one) => one.rule === 'silent-agent')
  const { agents, read } = flags.quick ? { agents: [], read: false } : agentsOf(ctx, known, new Set(silent.map((one) => one.subject)))
  if (!flags.quick && !read) unread.push('agent records')
  if (read) {
    checked.add('agent-idle')
    for (const one of silent) {
      const agent = agents.find((a) => a.id === one.subject && a.repo === one.repo)
      item(one.repo, agent?.epic ?? 'unknown', agent?.story ?? null, 'agent-idle', one.subject, {
        what: `agent ${one.subject}${agent?.story ? ` of story ${agent.story}` : ''} is idle`, why: one.action, recommend: 'look at the agent and tell it to go on, or stop it' })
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
        what: `${lease.what} (lease ${lease.id})`, why: `${Math.floor(over / MIN)} minutes past its end time`, recommend: 'ask the builder why the run is still going' })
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
        what: `${first.what} (lease ${first.id}) holds ${granted} CPUs`, why: `over ${Math.round(HEAVY_SHARE * 100)}% of the ${total} CPUs for ${Math.floor(ms / MIN)} minutes`, recommend: 'ask the builder to run less at once' })
    }
    for (const [key, value] of Object.entries(memory.heavy ?? {})) if (!next.heavy[key] && now - (value.at ?? now) < 24 * 60 * MIN) next.heavy[key] = { ...value, at: null }
    const idle = snap.free?.cpu >= IDLE_CPUS
    for (const wait of snap.queue) {
      const since = Math.max(memory.queue?.[wait.id] ?? wait.arrival ?? now, now - GAP_MS)
      const minutes = idle ? Math.floor((now - since) / MIN) : 0
      next.queue[wait.id] = idle ? since + minutes * MIN : now // time the CPUs were not free is never counted
      const name = Array.isArray(wait.needs) ? wait.needs[0] : undefined
      item(wait.repo, epic(wait), storyOf(wait.worktree), 'queue-idle', wait.id, {
        what: `${wait.what} (run ${wait.id})`, why: `queued while ${IDLE_CPUS} or more CPUs were free beside the reserve`, recommend: 'raise the shard count or start the run now' },
      { idle, minutes, since: new Date(since).toISOString(), ...(typeof name === 'string' ? { name } : {}) })
    }
  }
  const scanned = attempt(() => (system.listeners ?? (() => listeners(system)))())
  if (scanned === null) system.out('watchman: stray servers not checked\n')
  else { checked.add('stray-server'); strays(ctx, known, scanned, item) }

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
  if (!flags.quick) writeStatus(ctx, known, { agents, unread, broker, state, base, epic })
}

/** One status file per repo and epic that has a row or a store; replaced whole through a temporary name. */
function writeStatus(ctx, known, { agents, unread, broker, state, base, epic }) {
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
  for (const one of pages.values()) {
    attempt(() => {
      const dir = folder(state, one.repo, true)
      const draft = join(dir, `.${process.pid}.${one.epic}.tmp`)
      writeFileSync(draft, statusText(one), { flag: 'wx', mode: 0o600 })
      renameSync(draft, join(dir, `${one.epic}-status.md`))
    })
  }
}
