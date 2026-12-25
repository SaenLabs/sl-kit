#!/usr/bin/env node
// watchman.mjs: one pass over this machine's kit state, deciding each finding by watchman-rules.mjs's table.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. A script: it spends no tokens.
// It never starts a builder, fixer or session (the epic's lead does, on its `watch:` line; kit 1.9.2), only one
// judgement agent with no tool (watchman-checks.mjs afterSettle), and the same complete batch check or units record a
// run lost (detached, in a clean worktree, by that worktree's own batch-check.mjs or broker.mjs, which a session there
// may have changed). It never stops a `final` or `release` run, never signals a process it chose by its name, and
// never deletes data, worktrees or code: it removes only its own files and the broker's dead lease files. It runs git
// only to read (rev-parse, cat-file, ls-tree, symbolic-ref, status with no optional locks, for-each-ref, merge-base, log), its own copies of
// process-kit-check.mjs and stack-doctor.mjs (beside this file, in a repo's top folder: watchman-checks.mjs drift;
// for the drift never a repo's own script, R56 H1) with node, and through the broker modules what they start (broker-stacks.mjs
// sweep, broker-idle.mjs stop, broker-caps.mjs give-back); never through a shell from here. --dry-run runs none of them.
//
//   node .saen/watchman.mjs pass [--dry-run] [--quick] [--installed]  one pass; with watchman.enabled not true at HEAD of
//                       the repo it runs in (--installed, the timer's: in settings.json beside this file, as
//                       watchman-install.mjs installedSettings reads it; exit 3 when it refuses it, R54): exit 0 and
//                       `watchman: off in this repo (watchman.enabled)`, nothing else read. One pass a machine (<state>/watchman/pass.lock, O_EXCL, pid, boot id and start): another prints
//                       `watchman: a pass is running (pid <p>)`, exit 0; a lock whose holder is gone is taken over.
//                       Prints one line per fix made and per incident opened or closed (ids only, R23); --dry-run prints
//                       what it would do and changes nothing. --quick (the broker's) skips the daily drift, the
//                       transcripts and the browsers. At the end: watchman-install.mjs escalate(incidents, system).
//                       First (1.9.5), with neither --installed nor --dry-run: watchman-version.mjs otherCopy (another kit version installed: one line, exit 0, nothing written).
//   node .saen/watchman.mjs status       the alive line (1.9.8), then every incident file's open and acked incidents, escaped (the only place
//                       subject and action are printed), the last full pass's notes (`watchman: note: <text>`, from
//                       <state>/watchman/notes.json; 1.9.7: watchman-review.mjs olderWatcher's), then the timer from watchman-install.mjs timerState
//   node .saen/watchman.mjs ack <id>     watchman-install.mjs ack(id, system) (R16)
//   node .saen/watchman.mjs install | uninstall   watchman-install.mjs install(settings, system) | uninstall(system)
//   node .saen/watchman.mjs hooks --print   the .claude/settings.json hook entries the kit expects, as JSON (R27)
// install, uninstall, ack and the timer part of status need .saen/watchman-install.mjs beside this file; without it:
// exit 2 and `watchman: <command> needs .saen/watchman-install.mjs`. Exit 0 done; 1 a refusal; 2 usage; 3 settings in error, or a system other than Linux and macOS.
//
// THE CHECKS (each reads kit state and kit settings only): dead lease and wait files (run-ledger.mjs identity); waits
// over 10 minutes and their reason, and the ladder of watchman-rules.mjs for them; leases past 1.5 x expectedS;
// broker-idle.mjs review() (report, stop, wall); broker-stacks.mjs sweep() (or list(), when it may not act);
// broker-psi.mjs pressure(); the state folder's free disk; browsers of ended leases (report only, R15, R56 M6); the
// installed timer against its installing repo's HEAD (R56 M2); agent transcripts silent 15 minutes after a tool call
// with no result, read only under ~/.claude/projects/ for the known repos' folders (R24); once a day per known repo
// with watchman.enabled at HEAD, the drift (R20, R22, R27); the last three in watchman-checks.mjs. Kit 1.8.8: runs lost to a reboot
// (`run-lost`), and the guard record files (`guard-slow`, `refusal-repeat`, `owner-only`, watchman-checks.mjs guardRecords). Main sessions
// idle with work in flight (kit 1.8.2, rule `session-idle`, notes kept for status): watchman-sessions.mjs, when beside.
// RULE 6 AND THE FIX MODE OF A LEASE are its own repo's: broker.idle and watchman.fix read at HEAD of the lease's
// worktree (with no watchman setting there it acts on the kit-owned rows; watchman.fix off: report only; settings that
// cannot be read: the pass's, R56 M4). Kit 1.9.2: the measures, epicWork and afterSettle of watchman-checks.mjs. KNOWN REPOS: the repo and worktree of live leases and waits, the repos of events.jsonl and the pools, and
// the folders seen before (<state>/watchman/repos.json). Kit 1.9.7: `prod-touched` each pass (watchman-prod.mjs), `full-before-review` on full passes (watchman-review.mjs).
// INCIDENTS: `<state>/incidents/<repo>.jsonl` (run-ledger.mjs appendLine: 0600), as watchman-rules.mjs update() says.
// A finding of no one repo (memory, disk, a browser, a dead lease with no repo) goes to `incidents/machine.jsonl`.
//
// FOR OTHER KIT SCRIPTS. Importing this file runs nothing. main(args, system); repoId(cwd) is the repo id the broker
// and run-ledger.mjs use (R40); hookEntries() (watchman-rules.mjs) the hook entries; SYSTEM is what tests replace.
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, readFileSync, realpathSync, renameSync, statfsSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gitEnv, openRepo, readCommitSettings, SAFE_GIT } from './opt-in.mjs'
import { appendLine, identity, openState, repoPath, safeText, SYSTEM as LEDGER_SYSTEM } from './run-ledger.mjs'
import { readMemory } from './broker-caps.mjs'
import { busy, clip, decide, hookEntries, incidentId, ladder, lowerable, queueText, silentAfterTool, update } from './watchman-rules.mjs'
import { otherCopy } from './watchman-version.mjs'
import { olderWatcher, review } from './watchman-review.mjs'
import { prod } from './watchman-prod.mjs'
import { afterSettle, askJudge, browsers, drift, epicWork, findClaude, guardRecords, installStale, leftoverBrowsers, lendFits, measures, runLost, startDetached, wake } from './watchman-checks.mjs'

const [NAME, MIN, GIB, TAIL_BYTES] = ['watchman', 60_000, 1024 ** 3, 256 * 1024]
const [WAIT_LONG_MS, SILENT_MS, DAY_MS, DISK_FLOOR] = [10 * MIN, 15 * MIN, 24 * 60 * MIN, 10 * GIB]
const READ_GIT = ['rev-parse', 'cat-file', 'ls-tree', 'symbolic-ref', 'status', 'for-each-ref', 'merge-base', 'log']
// The judgement agent's whole prompt (113.5 DW-4); its input is ids and numbers only (watchman-rules.mjs judgeInput).
const JUDGE_PROMPT = 'You judge why test runs wait on a shared machine. Each input line is one finding: an id, a rule and numbers. Answer with exactly one line, `<action> <id>`, the id taken from the input, and nothing else. Actions: none (leave it), wake (the waiting run looks for room again), give-back (lower other runs towards their minimum for it), start-stack (one more test stack for it), stop-idle (stop a builder or nightly run with no progress), tell-lead (the lead looks). Choose what ends the waiting soonest without stopping work that progresses.'
const [ENTRY, REPO_FILE] = [/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(json|wait)$/, /^([A-Za-z0-9][A-Za-z0-9_.-]{0,63})\.jsonl$/]
const [ID, INSTALL, FLAGS] = [/^[a-z0-9-]{1,64}$/, 'watchman-install.mjs', { '--dry-run': 'dryRun', '--quick': 'quick', '--installed': 'installed' }]
const USAGE = 'usage: node .saen/watchman.mjs pass [--dry-run] [--quick] [--installed] | status | ack <id> | install | uninstall | hooks --print'
const [attempt, why] = [(fn, otherwise = null) => { try { return fn() } catch { return otherwise } }, (error) => (error instanceof Error ? error.message : String(error))]
const fileId = (repo) => (typeof repo === 'string' ? repo.replace(/[^A-Za-z0-9_.-]/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 64) : '') || 'machine'

/** The repo id of the repo cwd is in, as run-ledger.mjs labels it (R40); throws outside a repo. */
export function repoId(cwd) {
  const { ok, error, top } = openRepo(cwd)
  if (!ok) throw new Error(error)
  const shared = repoPath(top)
  const named = shared.is !== 'read' ? top : basename(shared.path) === '.git' ? dirname(shared.path) : shared.path
  return basename(named).replace(/[^A-Za-z0-9._-]/g, '-') || '-'
}

/** What this script asks of the system. A test passes its own; nothing else can swap it. */
export { hookEntries }
export const SYSTEM = Object.freeze({
  ...LEDGER_SYSTEM,
  wall: () => Date.now(), now: () => Date.now(), // the wall clock, never run-ledger.mjs's performance.now (R54 D3)
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  identity: (pid) => identity(pid, LEDGER_SYSTEM),
  here: () => dirname(fileURLToPath(import.meta.url)),
  exists: (path) => existsSync(path),
  lstat: (path) => lstatSync(path, { throwIfNoEntry: false }),
  unlink: (path) => unlinkSync(path),
  settings: (cwd) => readCommitSettings('HEAD', cwd),
  /** git, to read only: { ok, text }. Any other git command throws. */
  git: (top, args, timeout = 10_000) => {
    const reads = READ_GIT.includes(args[0]) || (args[0] === 'worktree' && args[1] === 'list') // the list only, never add or prune
    if (!reads) throw new Error(`git ${String(args[0])} is not a command the watchman may run`)
    const env = gitEnv({ GIT_OPTIONAL_LOCKS: '0' })
    const ran = spawnSync('git', [...SAFE_GIT, ...args], { cwd: top, env, encoding: 'utf8',
      timeout, maxBuffer: 64 * 1024 * 1024, shell: false, stdio: ['ignore', 'pipe', 'ignore'] })
    return { ok: !ran.error && ran.status === 0, text: ran.stdout ?? '' }
  },
  /** A kit script of a repo, with this node: { status }. */
  node: (script, args, cwd, ran = spawnSync(process.execPath, [script, ...args], { cwd, timeout: 5 * MIN, shell: false, stdio: 'ignore' })) => ({ status: ran.error ? null : ran.status }),
  /** A promise of a kit module beside this file, or null when it is not there. */
  module: (name, path = join(dirname(fileURLToPath(import.meta.url)), name)) => (existsSync(path) ? import(pathToFileURL(path).href) : Promise.resolve(null)),
  memory: () => readMemory(LEDGER_SYSTEM),
  disk: (path) => { const s = statfsSync(path); return { free: s.bavail * s.bsize, total: s.blocks * s.bsize } },
  processes: function () { return browsers(this) },
  start: startDetached, judge: askJudge, judgeProgram: findClaude, // a detached check or record (113.5 DW-3); the judgement agent (DW-4)
  /** When this boot began (ms), from /proc/uptime; null where there is none. */
  bootMs: () => { const up = Number(attempt(() => readFileSync('/proc/uptime', 'latin1').split(' ')[0], NaN)); return Number.isFinite(up) ? Date.now() - up * 1000 : null },
  /** The last `max` bytes of a regular file, never through a link; null otherwise. */
  tail: (path, max) => {
    const fd = attempt(() => openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK))
    if (fd === null) return null
    try {
      const stat = fstatSync(fd)
      const bytes = Buffer.alloc(stat.isFile() ? Math.min(max, stat.size) : 0)
      return stat.isFile() ? (readSync(fd, bytes, 0, bytes.length, stat.size - bytes.length), bytes.toString('utf8')) : null
    } finally { closeSync(fd) }
  },
})

// ── own files ──
/** <state>/<name>, made 0700 when `make`; null when missing; throws unless it is this user's own. */
function ownDir(system, name, make) {
  const state = openState(system)
  const path = join(state.path, name)
  if (make) for (const one of [state.path, path]) attempt(() => mkdirSync(one, { mode: 0o700 }))
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat === undefined && !make) return null
  if (!stat?.isDirectory() || stat.uid !== system.uid || (stat.mode & 0o077) !== 0) throw new Error(`${path} must be this user's own folder (mode 0700)`)
  return path
}
const readJson = (path, otherwise) => attempt(() => JSON.parse(readFileSync(path, 'utf8')), otherwise) ?? otherwise
const writeOwn = (dir, name, text, draft = join(dir, `.${randomUUID()}`)) => (writeFileSync(draft, text, { flag: 'wx', mode: 0o600 }), renameSync(draft, join(dir, name)))

/** Takes the pass lock: { release } or { holder } (a live pass's pid). */
function takeLock(system) {
  const dir = ownDir(system, 'watchman', true)
  const path = join(dir, 'pass.lock')
  const me = system.identity(system.pid)
  for (let tries = 0; tries < 2; tries += 1) {
    let fd
    try { fd = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600) } catch (error) {
      if (error.code !== 'EEXIST') throw error
      const holder = readJson(path, null)
      const now = Number.isSafeInteger(holder?.pid) ? attempt(() => system.identity(holder.pid), { is: 'cannot read' }) : { is: 'gone' }
      const live = now.is === 'cannot read' || (now.is === 'running' && now.bootId === holder.bootId && now.start === holder.start)
      if (live && holder !== null) return { holder: holder.pid }
      if (holder === null && system.wall() - (system.lstat(path)?.mtimeMs ?? 0) < MIN) return { holder: '?' } // being written
      attempt(() => system.unlink(path)) // its holder is gone: taken over
      continue
    }
    try { (closeSync(fd), writeOwn(dir, 'pass.lock', JSON.stringify({ pid: system.pid, bootId: me.bootId, start: me.start }))) } catch {}
    return { release: () => attempt(() => readJson(path, {}).pid === system.pid && system.unlink(path)) }
  }
  return { holder: '?' }
}

// ── incidents ──
function incidentLines(system, repo) {
  const text = attempt(() => openState(system).read(`incidents/${fileId(repo)}.jsonl`)?.toString() ?? '', '')
  return text.split('\n').map((line) => attempt(() => JSON.parse(line))).filter((one) => ID.test(one?.id ?? '') && typeof one.state === 'string')
}
const incidentRepos = (system) => attempt(() => readdirSync(ownDir(system, 'incidents', false) ?? ''), []).map((n) => REPO_FILE.exec(n)?.[1]).filter(Boolean)
/** The newest line of each id across every incident file, open or acked, each with its repo. */
const openIncidents = (system) => incidentRepos(system).flatMap((repo) =>
  [...new Map(incidentLines(system, repo).map((one) => [one.id, one])).values()].filter((one) => one.state === 'open' || one.state === 'acked').map((one) => ({ ...one, repo })))

// ── the pass ──
/** The pass's context: the modules, the state folder, the findings and the rules whose check ran. */
async function contextOf(system, settings, flags) {
  const mods = {}
  for (const [key, file] of [['broker', 'broker.mjs'], ['log', 'broker-log.mjs'], ['idle', 'broker-idle.mjs'], ['stacks', 'broker-stacks.mjs'],
    ['psi', 'broker-psi.mjs'], ['caps', 'broker-caps.mjs'], ['names', 'broker-names.mjs'], ['status', 'broker-status.mjs'], ['install', INSTALL],
    ['sessions', 'watchman-sessions.mjs'], ['attention', 'attention.mjs'], ['batches', 'batch-records.mjs'], ['records', 'check-records.mjs'], ['release', 'watchman-release.mjs']]) {
    mods[key] = await attempt(() => system.module(file).catch((error) => (system.err(`${NAME}: ${file} could not be loaded (${safeText(why(error))})\n`), null)))
  }
  const state = openState(system).path
  const ctx = { system, settings, flags, mods, state, now: system.wall(), findings: [], checked: new Set(), sweep: null, act: (lease) => attempt(() => mods.caps?.activity?.(lease, ctx.sys(mods.caps)) ?? null) } // act: 1.9.3 busy()
  const log = (event) => attempt(() => mods.log?.log?.(event, { ...mods.log.SYSTEM, stateDir: system.stateDir }))
  ctx.sys = (mod) => ({ ...(mod?.SYSTEM ?? {}), stateDir: system.stateDir, log })
  ctx.call = async (key, fn, ...args) => {
    if (typeof mods[key]?.[fn] !== 'function') return null
    try { return await mods[key][fn](...args, ctx.sys(mods[key])) } catch (error) { system.err(`${NAME}: ${fn} failed (${safeText(why(error))})\n`); return null }
  }
  ctx.find = (rules, list) => { for (const rule of [rules].flat()) ctx.checked.add(rule); ctx.findings.push(...list) }
  ctx.snap = (await ctx.call('broker', 'snapshot')) ?? { leases: [], queue: [], free: null, caps: { on: false } }
  ctx.me = attempt(() => system.identity(system.pid), {})
  ctx.alive = (entry) => { const now = attempt(() => system.identity(entry.pid), { is: 'cannot read' }); return now.is === 'cannot read' || (now.is === 'running' && now.bootId === entry.bootId && now.start === entry.start) }
  ctx.locked = (work) => mods.names.withLock(join(state, 'leases'), { pid: system.pid, bootId: ctx.me.bootId, start: ctx.me.start }, { ...mods.names.SYSTEM, ...system }, ctx.alive, work)
  ctx.sweepOnce = () => (ctx.sweep ??= ctx.call('stacks', 'sweep', settings).then((got) => (Array.isArray(got) ? got : [])))
  ctx.io = { readJson, writeOwn, ownDir: (name, make) => ownDir(system, name, make) }
  ctx.worktrees = new Map([...ctx.snap.leases, ...ctx.snap.queue].map((one) => [one.repo, one.worktree]))
  const repoSettings = new Map()
  ctx.repoSettings = (repo) => { // R56 M4: the settings of a lease's own repo, at HEAD of its worktree; only its watchman.fix off stops acting (113.5 DW-1b)
    if (!repoSettings.has(repo)) {
      const path = ctx.worktrees.get(repo)
      const read = typeof path === 'string' && isAbsolute(path) ? attempt(() => system.settings(path)) : null
      repoSettings.set(repo, read?.ok === true && read.settings ? read.settings : settings)
    }
    return repoSettings.get(repo)
  }
  ctx.acts = { giveBack: (head) => giveBack(ctx, head), lead: (repo, id) => { // the judgement's tell-lead: one lead incident naming the finding
    const line = { id: incidentId('judge-lead', fileId(repo), id), time: new Date(ctx.now).toISOString(), level: 'lead', rule: 'judge-lead', subject: id, action: `the judgement agent asks the lead to look at ${id}`, state: 'open' }
    return attempt(() => (appendLine(openState(system), `incidents/${fileId(repo)}.jsonl`, line), { ok: true, action: `told the lead: ${line.id}` }), { ok: false, action: 'not written' }) } }
  return ctx
}

/** Dead lease and wait files: the process they name is gone, or is another process now. */
function deadLeases(ctx) {
  const { system } = ctx
  const dir = join(ctx.state, 'leases')
  const [found, lost] = [[], []]
  for (const name of attempt(() => readdirSync(dir), [])) {
    const match = ENTRY.exec(name)
    const value = match === null ? null : readJson(join(dir, name), null)
    if (value === null || value.id !== match[1] || !Number.isSafeInteger(value.pid) || ctx.alive(value)) continue
    const fix = async () => {
      if (!ctx.mods.names?.withLock) return { ok: false, action: 'broker-names.mjs is missing' }
      const gone = await ctx.locked(() => { const now = readJson(join(dir, name), null); if (now?.pid !== value.pid || ctx.alive(now)) return false; system.unlink(join(dir, name)); return true })
      return { ok: true, action: gone ? `removed ${name}` : 'gone already' }
    }
    if (!ctx.worktrees.has(value.repo)) ctx.worktrees.set(value.repo, value.worktree)
    const again = rerun(value)
    if (again !== null && value.bootId !== ctx.me.bootId) (ctx.lost ??= []).push(value), lost.push({ rule: 'run-lost', subject: name, repo: value.repo, action: `${value.class} '${value.what}' was killed by a reboot (epic ${again.epic}); start it again: ${again.command}` })
    found.push({ rule: 'dead-lease', subject: name, repo: value.repo, action: `pid ${value.pid} is gone or another process`, fix })
  }
  ctx.find('dead-lease', found)
  ctx.find('run-lost', lost)
}

/** For a lease of a batch part, a full or release run, or a nightly run: { epic, command } to start it again; else null.
 * The epic is the worktree's docs/epics/<n>-… folder for the number its folder name starts with, else that name. */
function rerun(lease) {
  const name = /^(\d{1,4})-[A-Za-z0-9._-]*/.exec(basename(String(lease.worktree ?? '')))
  const folder = name && isAbsolute(String(lease.worktree)) ? attempt(() => readdirSync(join(lease.worktree, 'docs', 'epics')), []).find((one) => one.startsWith(`${name[1]}-`) && /^[A-Za-z0-9._-]+$/.test(one)) : undefined
  const epic = folder ?? name?.[0] ?? 'unknown'
  const part = /^batch ([a-z][a-z0-9-]*)$/.exec(String(lease.what))?.[1]
  if (part !== undefined) return { epic, command: `node .saen/batch-check.mjs --epic ${epic}` } // the complete check (R21)
  if (lease.class === 'final' || lease.class === 'release') return { epic, command: 'node .saen/full-check.mjs' }
  return lease.class === 'nightly' ? { epic, command: 'node .saen/nightly.mjs run' } : null
}

/** The rule 6 review, the expected time of each lease, and what each run that waits over 10 minutes gets. */
async function runs(ctx) {
  const { system, snap, now } = ctx
  const actions = []
  for (const repo of new Set(snap.leases.map((one) => one.repo))) { // each repo's leases with its own settings (R56 M4)
    const leases = snap.leases.filter((one) => one.repo === repo)
    const ids = new Set(leases.map((one) => one.id))
    const got = (await ctx.call('idle', 'review', { ...snap, leases }, ctx.repoSettings(repo))) ?? []
    actions.push(...got.filter((one) => ids.has(typeof one?.lease === 'object' ? one.lease?.id : one?.lease)))
  }
  const byId = new Map(snap.leases.map((one) => [one.id, one]))
  const [found, final, label] = [[], (lease) => lease?.class === 'final' || lease?.class === 'release', (lease) => `${lease?.class} '${lease?.what}'`]
  for (const one of actions) {
    const lease = byId.get(typeof one?.lease === 'object' ? one.lease?.id : one?.lease)
    if (lease === undefined) continue
    if (one.act === 'wall') { found.push({ rule: 'wall', subject: lease.id, repo: lease.repo, action: `${label(lease)} ${one.why}` }); continue }
    if (final(lease)) {
      if (one.act === 'stop') system.err(`${NAME}: refused: a ${lease.class} run is never stopped (rule 6); lease ${lease.id} goes to the owner\n`)
      found.push({ rule: 'final-stuck', subject: lease.id, repo: lease.repo, action: `${label(lease)} ${one.why}` })
    } else if (one.act === 'stop') {
      if (system.exists(join(ctx.state, 'idle', `${lease.id}.stopped`))) continue // its own run stopped it (R47)
      const fix = async () => { const got = await ctx.call('idle', 'stop', lease); return { ok: got?.stopped === true, action: got?.stopped ? `stopped ${label(lease)}` : got?.why ?? 'stop failed' } }
      found.push({ rule: 'rule6-stop', subject: lease.id, repo: lease.repo, action: one.why, fix })
    } else found.push({ rule: 'idle-holder', subject: lease.id, repo: lease.repo, action: `${label(lease)} ${one.why}` })
  }
  for (const lease of snap.leases) {
    const ranS = (now - lease.since) / 1000
    if (!Number.isFinite(lease.expectedS) || !(ranS > 1.5 * lease.expectedS)) continue
    const mtime = system.lstat(join(ctx.state, 'progress', `${lease.id}.txt`))?.mtimeMs
    const progress = (Number.isFinite(mtime) && now - mtime < SILENT_MS) || busy(ctx.act(lease), now - (mtime ?? lease.since))
    const action = `${label(lease)} ran ${Math.floor(ranS / 60)} min, expected ${Math.round(lease.expectedS / 60)} min${progress ? ', with progress' : ', no progress'}`
    found.push({ rule: final(lease) && !progress ? 'final-stuck' : 'run-overtime', subject: lease.id, repo: lease.repo, action })
  }
  ctx.find(['wall', 'final-stuck', 'rule6-stop', 'idle-holder', 'run-overtime'], found)
  await waits(ctx, actions.filter((one) => one?.act !== 'wall').map((one) => byId.get(one?.lease)).find((lease) => lease && !final(lease)) ?? null)
}

/** Each run waiting over 10 minutes: `wait-long` with its reason, and the first step of the ladder. */
async function waits(ctx, idleHolder) {
  const { system, settings, snap, now, mods } = ctx
  const pool = (await ctx.call('stacks', 'list')) ?? []
  const idleStopMin = settings.broker?.stacks?.idleStopMin ?? 20
  const roomGb = (attempt(() => system.memory())?.available ?? 0) / GIB - (settings.broker?.reserveMemGb ?? 8)
  const head = snap.queue.find((one) => attempt(() => mods.names.canTake(one, { leases: snap.leases }).ok, true)) ?? null
  const found = []
  snap.queue.forEach((wait, at) => {
    const waitedMs = now - (wait.arrival ?? now)
    if (waitedMs < WAIT_LONG_MS) return
    const look = { me: wait, free: snap.free ?? { cpu: 0, mem: 0 }, blocked: attempt(() => mods.names.canTake(wait, { leases: snap.leases })), head, hold: null }
    const reason = attempt(() => mods.status.waitReason(look, system), 'no reason known')
    const label = `${wait.class} '${wait.what}' waits ${Math.floor(waitedMs / MIN)} min`
    found.push({ rule: 'wait-long', subject: wait.id, repo: wait.repo, action: `${label}: ${reason}` })
    const step = ladder({
      stackWait: Array.isArray(wait.needs) && wait.needs.includes('stack'), stackRoom: roomGb >= 1.5, lendFits: wait === head && (wait.small !== true || at === snap.queue.length - 1) && lendFits(ctx, wait, ctx.repoSettings(wait.repo)),
      stackPool: typeof ctx.repoSettings(wait.repo).commands?.stackUp === 'string' || pool.some((one) => one?.repo === wait.repo), // none: nothing to start (113.5 DW-1)
      idleStacks: pool.filter((one) => one?.state === 'free' && one.idleMin >= idleStopMin).length, capsOn: snap.caps?.on === true && lowerable(snap.leases, head, snap.free, (o) => attempt(() => ctx.sys(mods.caps).memoryUse(o) / GIB, 0)), idleHolder,
    })
    const sweep = async () => { const done = await ctx.sweepOnce(); return { ok: true, action: `sweep: ${done.map((a) => `${a.act} stack ${a.stack}`).join(', ') || 'nothing to do'}` } }
    if (step === 'stack-start' || step === 'stack-idle') found.push({ rule: step, subject: `for ${wait.id}`, repo: wait.repo, action: label, fix: sweep })
    else if (step === 'lend-wake') found.push({ rule: step, subject: `for ${wait.id}`, repo: wait.repo, action: label, fix: () => wake(ctx) })
    else if (step === 'give-back') found.push({ rule: step, subject: `for ${wait.id}`, repo: wait.repo, action: label, fix: () => giveBack(ctx, head) })
    else if (step === 'idle-holder') found.push({ rule: step, subject: idleHolder.id, repo: idleHolder.repo, action: `idle while ${label}` })
    else {
      const left = (lease) => (Number.isFinite(lease.expectedS) ? lease.expectedS - (now - lease.since) / 1000 : null)
      const ahead = [...snap.leases.map((lease) => ({ leftS: left(lease) })),
        ...snap.queue.slice(0, at).map((one) => ({ leftS: attempt(() => mods.log.expected(one.what, one.repo, ctx.sys(mods.log))) }))]
      const nums = { waitedMin: waitedMs / MIN, freeCpu: look.free.cpu, freeMem: look.free.mem, needCpu: Number(wait.cpu?.min ?? 1), needMem: Number(wait.mem?.min ?? 1), ahead: ahead.length }
      found.push({ rule: 'wait-queue', subject: wait.id, repo: wait.repo, action: `${label}: ${queueText(ahead)}`, target: { wait: wait.id }, nums })
    }
  })
  ctx.find(['wait-long', 'wait-queue'], found)
}

/** The 1.7.0 give-back of broker-caps.mjs, under leases/.lock: { ok, action }. */
async function giveBack(ctx, head) {
  const { caps, broker, names, log } = ctx.mods
  if (!caps?.rebalance || !broker?.snapshot || !names?.withLock) return { ok: false, action: 'a broker module is missing' }
  const capsSystem = ctx.sys(caps)
  const write = (made) => (made.forEach(({ lease }) => writeOwn(join(ctx.state, 'leases'), `${lease.id}.json`, JSON.stringify(lease))), made)
  const changes = await ctx.locked(() => write(caps.rebalance({ ...broker.snapshot(), head }, capsSystem)))
  attempt(() => log?.givebacks?.(changes, ctx.sys(log))), attempt(() => caps.settle(changes, capsSystem))
  return changes.length > 0 ? { ok: true, action: `${changes.length} grants changed` } : { ok: true, action: 'nothing to give back' } // no failure (1.9.3)
}

/** The pool: sweep() when it may act, else what list() shows, as reports. */
async function stacks(ctx) {
  const rules = ['stack-idle', 'stack-orphaned', 'stack-start']
  if (!ctx.mods.stacks) return
  rules.forEach((rule) => ctx.checked.add(rule))
  const acts = decide([{ rule: 'stack-idle', subject: '-' }], ctx.settings)[0].act === 'fix' && !ctx.flags.dryRun
  if (acts) {
    const done = await ctx.sweepOnce()
    const ruleOf = (one) => (one.act === 'start' ? 'stack-start' : one.act === 'stop' && /^idle /.test(one.why ?? '') ? 'stack-idle' : 'stack-orphaned')
    return void (ctx.done = done.map((one) => ({ rule: ruleOf(one), level: 'fixed', act: 'fix', subject: `stack ${one.stack}`, repo: one.repo, ok: !/fail|exit/.test(one.why ?? ''), action: one.why })))
  }
  const pool = (await ctx.call('stacks', 'list')) ?? []
  const live = new Set(ctx.snap.leases.map((one) => one.id))
  const idleStopMin = ctx.settings.broker?.stacks?.idleStopMin ?? 20
  ctx.find(rules, pool.flatMap((one) => {
    if (one?.state === 'free' && one.idleMin >= idleStopMin) return [{ rule: 'stack-idle', subject: `stack ${one.stack}`, repo: one.repo, action: `idle ${one.idleMin} min` }]
    if (one?.state === 'busy' && !live.has(one.lease)) return [{ rule: 'stack-orphaned', subject: `stack ${one.stack}`, repo: one.repo, action: `lease ${one.lease} ended` }]
    return []
  }))
}

/** Memory pressure, the state folder's disk, and leftover browsers (report only). */
async function machine(ctx) {
  const { system, settings } = ctx
  const psi = await ctx.call('psi', 'pressure')
  const limit = settings.broker?.psi?.disturbAvg10 ?? 25
  ctx.find('memory-pressure', Number.isFinite(psi?.avg10) && psi.avg10 > limit ? [{ rule: 'memory-pressure', subject: 'memory', action: `some avg10 ${psi.avg10}% over ${limit}%` }] : [])
  const disk = attempt(() => system.disk(existsSync(ctx.state) ? ctx.state : dirname(ctx.state)))
  const low = disk && (disk.free < disk.total * 0.1 || disk.free < DISK_FLOOR)
  ctx.find('disk-low', low ? [{ rule: 'disk-low', subject: 'state folder', action: `${Math.floor(disk.free / GIB)} GB free of ${Math.floor(disk.total / GIB)} GB` }] : [])
  if (!ctx.flags.quick) leftoverBrowsers(ctx)
}

/** The known repos: id -> Set of folders. */
function knownRepos(ctx) {
  const known = new Map()
  const add = (repo, path, set = typeof repo === 'string' && repo ? known.get(repo) ?? known.set(repo, new Set()).get(repo) : null) =>
    set !== null && typeof path === 'string' && isAbsolute(path) && set.add(normalize(path))
  const seen = readJson(join(ctx.state, 'watchman', 'repos.json'), {})
  for (const [repo, paths] of Object.entries(seen && typeof seen === 'object' ? seen : {})) for (const p of [paths].flat()) add(repo, p)
  for (const one of [...ctx.snap.leases, ...ctx.snap.queue]) add(one.repo, one.worktree)
  for (const one of attempt(() => ctx.mods.log.history({}, ctx.sys(ctx.mods.log)), []) ?? []) add(one?.repo)
  for (const set of known.values()) {
    for (const path of [...set]) {
      const common = attempt(() => ctx.system.git(path, ['rev-parse', '--path-format=absolute', '--git-common-dir']))
      if (common?.ok && basename(common.text.trim()) === '.git') set.add(dirname(common.text.trim())) // the main checkout
    }
  }
  return known
}

/** Agent transcripts of the known repos only (R24), silent 15 minutes after a tool call with no result. */
function transcripts(ctx, known) {
  const { system, now } = ctx
  const found = []
  const walk = (dir, depth, repo) => {
    for (const name of attempt(() => readdirSync(dir), [])) {
      const path = join(dir, name)
      const stat = system.lstat(path)
      if (stat?.isDirectory() && depth < 3) walk(path, depth + 1, repo)
      if (!stat?.isFile() || !name.endsWith('.jsonl') || now - stat.mtimeMs < SILENT_MS || now - stat.mtimeMs > DAY_MS) continue
      const text = system.tail(path, TAIL_BYTES)
      if (typeof text === 'string' && silentAfterTool(text)) found.push({ rule: 'silent-agent', subject: name.slice(0, -6), repo, action: `silent ${Math.floor((now - stat.mtimeMs) / MIN)} min after a tool call` })
    }
  }
  const projects = join(system.home(), '.claude', 'projects')
  for (const [repo, paths] of known) for (const path of paths) walk(join(projects, path.replace(/[^A-Za-z0-9]/g, '-')), 0, repo)
  ctx.find('silent-agent', found)
}

/** Makes the fixes, writes the incidents and prints a line for each. */
async function settle(ctx, known) {
  const { system, flags } = ctx
  const decided = ctx.findings.map((one) => decide([one], ctx.repoSettings(one.repo))[0]) // each with its repo's watchman.fix (R56 M4)
  const outcomes = [...(ctx.done ?? [])]
  for (const [at, one] of decided.entries()) {
    const finding = ctx.findings[at] // every finding names a row, so decide() keeps them all, in order
    if (one.act === 'report' || flags.dryRun) { outcomes.push({ ...one, action: finding.action }); continue }
    const got = await Promise.resolve().then(() => finding.fix?.() ?? { ok: false, action: 'no fix' }).catch((error) => ({ ok: false, action: why(error) }))
    outcomes.push({ ...one, ok: got.ok === true, action: got.action })
  }
  const would = (one) => system.out(`${NAME}: would ${one.act} ${one.level} ${one.rule} ${fileId(one.repo)} ${incidentId(one.rule, one.repo ?? 'machine', one.subject)}\n`)
  if (flags.dryRun) return void outcomes.forEach(would)
  const repos = new Set([...incidentRepos(system), ...outcomes.map((one) => fileId(one.repo))])
  const [state, byId] = [openState(system), new Map(ctx.findings.map((one) => [incidentId(one.rule, fileId(one.repo), clip(one.subject)), one]))]
  ctx.current = [...byId].map(([id, one]) => ({ id, rule: one.rule, repo: fileId(one.repo), finding: one })) // what the judge may be asked about
  for (const repo of repos) {
    const mine = outcomes.filter((one) => fileId(one.repo) === repo).map((one) => ({ ...one, repo }))
    for (const line of update(incidentLines(system, repo), mine, ctx.checked, ctx.now)) {
      attempt(() => appendLine(state, `incidents/${repo}.jsonl`, line))
      if (line.state === 'open' && line.level !== 'fixed') ctx.opened.push({ id: line.id, rule: line.rule, repo, finding: byId.get(line.id) })
      const verb = line.level === 'fixed' ? (line.state === 'done' ? 'fixed' : 'fix failed') : line.state === 'done' ? 'closed' : 'opened'
      system.out(`${NAME}: ${verb} ${line.level} ${line.rule} ${repo} ${line.id}\n`)
    }
  }
  attempt(() => writeOwn(ownDir(system, 'watchman', true), 'repos.json', JSON.stringify(Object.fromEntries([...known].map(([repo, set]) => [repo, [...set]])))))
}

async function pass(flags, system) {
  const read = flags.installed ? await Promise.resolve().then(() => system.module(INSTALL)).then((m) => m.installedSettings(forInstall(m, system))).catch(() => ({ error: `pass --installed needs .saen/${INSTALL}` })) : attempt(() => system.settings(system.cwd()))
  if (flags.installed && read?.ok !== true) return say(system, 3, read?.error)
  if (read?.ok === false && read.settings?.watchman?.enabled !== true) return say(system, 3, `the settings at HEAD are in error: ${safeText(String(read.errors?.[0] ?? '')).slice(0, 200)}`)
  const settings = read?.settings ?? {}
  if (settings.watchman?.enabled !== true) return (system.out(`${NAME}: off in this repo (watchman.enabled)\n`), 0)
  const lock = flags.dryRun ? { release: () => {} } : takeLock(system)
  if (lock.holder !== undefined) return (system.out(`${NAME}: a pass is running (pid ${lock.holder})\n`), 0)
  try {
    const ctx = await contextOf(system, settings, flags)
    deadLeases(ctx), runLost(ctx), guardRecords(ctx), await runs(ctx), measures(ctx), await stacks(ctx), await machine(ctx), installStale(ctx), await prod(ctx)
    const known = knownRepos(ctx)
    if (!flags.quick) (transcripts(ctx, known), ctx.mods.sessions?.sessions?.(ctx, known), await drift(ctx, known), epicWork(ctx, known), review(ctx, known), ctx.mods.release?.release(ctx, known))
    ctx.opened = []
    await settle(ctx, known)
    await Promise.resolve().then(() => afterSettle(ctx, ctx.opened, JUDGE_PROMPT)).catch((error) => system.err(`${NAME}: judgement failed (${safeText(why(error))})\n`))
    await Promise.resolve().then(() => ctx.mods.attention?.attention(ctx, known)).catch((error) => system.err(`${NAME}: attention failed (${safeText(why(error))})\n`))
    if (flags.dryRun) return 0
    const install = ctx.mods.install
    if (typeof install?.escalate === 'function') await Promise.resolve().then(() => install.escalate(openIncidents(system), forInstall(install, system))).catch((error) => system.err(`${NAME}: escalate failed (${safeText(why(error))})\n`))
    const own = [['notes.json', JSON.stringify(ctx.notes ?? [])], ['last-pass', new Date(ctx.now).toISOString()]]
    if (!flags.quick) for (const [name, text] of own) attempt(() => writeOwn(ownDir(system, NAME, true), name, text))
    return 0
  } finally {
    lock.release()
  }
}

// ── the other commands ──
const say = (system, code, text) => (system.err(`${NAME}: ${text}\n`), code)
const forInstall = (install, system) => ({ ...install?.SYSTEM, ...system, now: () => system.wall(), out: (line) => system.out(`${line}\n`), err: (line) => system.err(`${line}\n`) }) // its SYSTEM under ours, the wall clock, its line out (R54 D1, D3)
async function withInstall(system, command, use, install = attempt(() => system.module(INSTALL).catch(() => null))) {
  if (((install = await install) ?? null) === null) return say(system, 2, `${command} needs .saen/${INSTALL}`)
  const code = await use(install, forInstall(install, system))
  return Number.isSafeInteger(code) ? code : 0
}

async function status(system) {
  const [cut, install] = [(text) => String(text ?? '').slice(0, 200), await attempt(() => system.module(INSTALL).catch(() => null))]
  const [timer, alive] = install === null ? [{}, null] : [install.timerState?.(forInstall(install, system)) ?? {}, await attempt(() => system.module('watchman-alive.mjs').catch(() => null))]
  if (typeof alive?.aliveLine === 'function') system.out(`${safeText(alive.aliveLine(timer, system.wall()))}\n`) // 119.18 DW-3
  for (const one of openIncidents(system)) system.out(`${safeText(`${one.repo}  ${one.id}  ${one.level}  ${one.rule}  ${one.state}  ${one.time}  ${cut(one.subject)}: ${cut(one.action)}`)}\n`)
  const dir = attempt(() => ownDir(system, 'watchman', false))
  const notes = dir === null ? [] : readJson(join(dir, 'notes.json'), [])
  for (const note of [...(Array.isArray(notes) ? notes.slice(0, 50) : []), ...olderWatcher(system)]) system.out(`${NAME}: note: ${cut(safeText(note))}\n`)
  return withInstall(system, 'status', () => { system.out(`${NAME}: timer ${timer.installed ? `installed, every ${timer.everyMin} min, ${timer.agent ?? `linger ${timer.linger ? 'on' : 'off'}`}, last run ${timer.lastRun ?? 'never'}` : 'not installed'}\n`) }, install)
}

/** The command line. See the top of this file. */
export async function main(args, system = SYSTEM) {
  if (system.platform !== 'linux' && system.platform !== 'darwin') return say(system, 3, 'Linux and macOS only')
  const [command, ...rest] = args
  try {
    if (command === 'pass' && rest.every((one) => Object.hasOwn(FLAGS, one))) return otherCopy(rest, system) ?? await pass(Object.fromEntries(rest.map((one) => [FLAGS[one], true])), system)
    if (command === 'status' && rest.length === 0) return await status(system)
    if (command === 'hooks' && rest.length === 1 && rest[0] === '--print') return (system.out(`${JSON.stringify(hookEntries(), null, 2)}\n`), 0)
    if (command === 'ack' && rest.length === 1 && ID.test(rest[0])) return await withInstall(system, 'ack', (install, sys) => install.ack(rest[0], sys))
    if (command === 'install' && rest.length === 0) return await withInstall(system, 'install', (install, sys) => install.install(attempt(() => system.settings(system.cwd()).settings, {}), sys))
    if (command === 'uninstall' && rest.length === 0) return await withInstall(system, 'uninstall', (install, sys) => install.uninstall(sys))
  } catch (error) {
    return say(system, 1, safeText(why(error)).slice(0, 200))
  }
  return (system.err(`${USAGE}\n`), 2)
}

if (process.argv[1] && attempt(() => realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]))) process.exitCode = await main(process.argv.slice(2)) // real paths: a link in either (R56 M1)
