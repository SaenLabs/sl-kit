// watchman-sessions.mjs: the watchman's check of main sessions that went idle with work in flight (kit 1.8.2).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by watchman.mjs; it
// has no command line, and importing it runs nothing. It uses Node built-ins and run-ledger.mjs's safeText; it reads
// files and runs git only through the pass's system (system.git: rev-parse, symbolic-ref, status, worktree list;
// system.settings: a folder's HEAD settings), and for PAIR MODE through session-roles.mjs, which only reads; it acts
// on nothing: every finding is a report.
//
//   sessions(ctx, known)  for each known repo (watchman.mjs knownRepos: id -> its folders), the main session
//                         transcripts of its folders: `<home>/.claude/projects/<folder, each character outside
//                         A-Z a-z 0-9 made a ->/<session id>.jsonl`, never under a subfolder (a subagent's transcript
//                         is the `silent-agent` rule's), a plain file (not a link) written in the last 24 h. One
//                         `session-idle` finding (level owner) for each that has work in flight and no change for
//                         the session's own repo's `watchman.sessionIdleMinutes` (a whole number 5 to 240; default
//                         20), read from HEAD of the folder its transcripts are kept for (never another repo's
//                         settings; none that can be read: the default): see below.
//                         Notes (a folder that is gone, git that does not answer) go to ctx.notes, not findings.
//   idleLimit(settings)   that limit in minutes
//
// A SESSION. Only the transcript's last TAIL_BYTES are read, and only when its own time is past the limit; a line
// that is not JSON, or longer than MAX_LINE, is skipped. Its folder is the newest `cwd` of its lines (a full path),
// and its worktree that folder's `git rev-parse --show-toplevel`; a line with `isSidechain: true` makes it a
// subagent's, and it is skipped. Work in flight, the first that apply, each named in the action:
//   - `a tool call with no result`: its last assistant line has a tool call with no result after it (watchman-rules.mjs
//     silentAfterTool);
//   - `lease <what>` / `waiting <what>`: a live or waiting broker lease (the pass's snapshot) whose worktree is that
//     worktree or a folder in it;
//   - `run-ledger <story>`: an open run-ledger.jsonl entry of that repo (its git common folder) from this boot.
// No change: the newest of the transcript's time, its own subagents' transcripts (`<session id>/subagents/*.jsonl`
// beside it, at most MAX_AGENTS), the times of the files `git status --porcelain` lists in that worktree (at most
// MAX_CHANGED; a deleted file has none), the same for each worktree of the same repo that an open run-ledger entry
// names (`git worktree list`: a worktree whose folder name is the entry's story, or whose branch holds the story
// after a `-`, `_` or `/`, at most MAX_TREES), and the progress files (<state>/progress/<lease>.txt) of the leases
// found there, is older than the limit. So a lead that waits on builders in their own worktrees is not idle while
// they work (R13 H). Subject: the session id; action:
// `idle <m> min on <branch>: <in flight, joined by , >`, the branch escaped and cut to 200 (`detached` when HEAD is).
//
// PAIR MODE (kit 1.8.3), in a known repo whose session-roles.mjs pairMode is `pair`: the sessions that
// docs/epics/SESSION-ACTIVE.md names as `Lead:` and `Worker:` are also found by id (findSessionLog), so one whose
// worktree the watchman does not know yet is seen; their limit is then HEAD's of the main worktree. Their action starts
// `lead idle` or `worker idle`, and a worker whose newest stage line (stage.mjs readStages of the last STATUS_BYTES of
// the epic's STATUS.md) is `started` has work in flight `stage <stage>`. Without session-roles.mjs or stage.mjs
// beside this file (an older installed copy), in `single` mode, or when the mode or the role file is in error: as in
// 1.8.2.
import { readdirSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'
import { safeText } from './run-ledger.mjs'
import { silentAfterTool } from './watchman-rules.mjs'

const ROLES = await import('./session-roles.mjs').catch(() => null)
const STAGES = await import('./stage.mjs').catch(() => null)

const MIN = 60_000
const DAY_MS = 24 * 60 * MIN
const TAIL_BYTES = 256 * 1024
const LEDGER_BYTES = 4 * 1024 * 1024
const STATUS_BYTES = 1024 * 1024
const MAX_LINE = 64 * 1024
const MAX_CHANGED = 2000
const MAX_FILES = 1000
const MAX_AGENTS = 200
const MAX_TREES = 20
const [DEFAULT_IDLE, LOWEST, HIGHEST] = [20, 5, 240]
const SESSION = /^([A-Za-z0-9_-]{1,128})\.jsonl$/
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }

/** See the top of this file. */
export function idleLimit(settings) {
  const given = settings?.watchman?.sessionIdleMinutes
  return Number.isInteger(given) && given >= LOWEST && given <= HIGHEST ? given : DEFAULT_IDLE
}

/** The JSON objects of a transcript tail, lines that are not JSON or too long left out. */
const linesOf = (text) => text.split('\n').filter((line) => line.length <= MAX_LINE)
  .map((line) => attempt(() => JSON.parse(line))).filter((one) => one !== null && typeof one === 'object')

/** Open run-ledger entries from this boot: their repo (common git folder) and story. */
function ledgerOpen(ctx) {
  const text = ctx.system.tail(join(ctx.state, 'run-ledger.jsonl'), LEDGER_BYTES)
  const open = new Map()
  for (const one of typeof text === 'string' ? linesOf(text) : []) {
    if (typeof one.closed === 'string') open.delete(one.closed)
    else if (typeof one.id === 'string' && typeof one.repo === 'string' && one.bootId === ctx.me?.bootId) {
      open.set(one.id, one)
    }
  }
  return [...open.values()]
}

/** The newest time of a file `git status` lists in top, or null when git does not answer. */
function changedAt(ctx, top) {
  const listed = attempt(() => ctx.system.git(top, ['status', '--porcelain=v1', '-z', '--no-renames']))
  if (listed?.ok !== true) return null
  let newest = 0
  for (const entry of listed.text.split('\0').slice(0, MAX_CHANGED)) {
    const mtime = entry.length < 4 ? undefined : ctx.system.lstat(join(top, entry.slice(3)))?.mtimeMs
    if (Number.isFinite(mtime) && mtime > newest) newest = mtime
  }
  return newest
}

/** The newest time of the session's own subagent transcripts, or 0. */
function agentsAt(ctx, path, id) {
  const dir = join(dirname(path), id, 'subagents')
  let newest = 0
  for (const name of attempt(() => readdirSync(dir), []).slice(0, MAX_AGENTS)) {
    const stat = name.endsWith('.jsonl') ? ctx.system.lstat(join(dir, name)) : undefined
    if (stat?.isFile() && stat.mtimeMs > newest) newest = stat.mtimeMs
  }
  return newest
}

/** The worktrees of the repo at `tree` (not `tree` itself) that the open entries' stories name. */
function storyTrees(ctx, tree, entries) {
  const listed = attempt(() => ctx.system.git(tree, ['worktree', 'list', '--porcelain', '-z']))
  if (listed?.ok !== true || entries.length === 0) return []
  const trees = []
  let current = null
  for (const field of listed.text.split('\0')) {
    if (field.startsWith('worktree ')) trees.push((current = { path: field.slice(9), branch: '' }))
    else if (current !== null && field.startsWith('branch refs/heads/')) current.branch = field.slice(18)
  }
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const names = (story) => new RegExp(`(?:^|[-_/])${escape(story)}(?![0-9]|\\.[0-9])`)
  return trees.filter((one) => isAbsolute(one.path) && normalize(one.path) !== tree && entries.some((entry) =>
    typeof entry.story === 'string' && (basename(one.path) === entry.story || names(entry.story).test(one.branch))))
    .slice(0, MAX_TREES).map((one) => normalize(one.path))
}

/** The lead and the worker of each known repo in pair mode: id -> { id, role, stage, repo, tree, log }. */
function pairSessions(ctx, known) {
  const found = new Map()
  if (ROLES === null || STAGES === null) return found
  const system = { ...ROLES.SYSTEM, home: () => ctx.system.home() }
  const trees = new Set()
  const read = (repo, folder) => {
    const tree = ctx.system.lstat(folder)?.isDirectory() ? ROLES.mainTree(folder).path : undefined
    if (tree === undefined || trees.has(tree)) return
    trees.add(tree)
    if (ROLES.pairMode(tree) !== 'pair') return
    const { lead, worker } = ROLES.activeRoles(tree, system).active
    const add = (id, role, stage) =>
      found.set(id, { id, role, stage, repo, tree, log: ROLES.findSessionLog(id, tree, system).path })
    if (lead !== null) add(lead.id, 'lead', null)
    if (worker === null) return
    const status = join(ROLES.epicTree(tree, worker.epic) ?? tree, 'docs', 'epics', worker.epic, 'STATUS.md')
    const newest = STAGES.readStages(attempt(() => ctx.system.tail(status, STATUS_BYTES))).at(-1)
    add(worker.id, 'worker', newest?.state === 'started' ? newest.stage : null)
  }
  for (const [repo, paths] of known) for (const folder of paths) attempt(() => read(repo, folder))
  return found
}

/** One session: a finding, a note, or null. `pair` is its entry of pairSessions, when it has one. */
function one(ctx, repo, path, name, stat, limitMs, ledger, pair) {
  const { system, now } = ctx
  const text = system.tail(path, TAIL_BYTES)
  if (typeof text !== 'string') return null
  const lines = linesOf(text)
  if (lines.some((line) => line.isSidechain === true)) return null // a subagent's: the silent-agent rule's
  const cwd = lines.findLast((line) => typeof line.cwd === 'string' && isAbsolute(line.cwd))?.cwd
  if (cwd === undefined) return null
  const id = name.slice(0, -'.jsonl'.length)
  const note = (text) => ({ note: `session ${id}: ${text}` })
  if (!system.lstat(cwd)?.isDirectory()) return note(`its folder ${safeText(cwd).slice(0, 200)} is gone`)
  const top = attempt(() => system.git(cwd, ['rev-parse', '--show-toplevel']))
  if (top?.ok !== true || !isAbsolute(top.text.trim())) return note('git does not answer in its folder')
  const tree = normalize(top.text.trim())
  const within = (folder) => typeof folder === 'string' && isAbsolute(folder) &&
    (normalize(folder) === tree || normalize(folder).startsWith(`${tree}/`))
  const flight = []
  let mine = []
  if (silentAfterTool(text)) flight.push('a tool call with no result')
  const leases = ctx.snap.leases.filter((lease) => within(lease.worktree))
  flight.push(...leases.map((lease) => `lease ${lease.what}`))
  flight.push(...ctx.snap.queue.filter((wait) => within(wait.worktree)).map((wait) => `waiting ${wait.what}`))
  if (ledger.length > 0) {
    const common = attempt(() => system.git(tree, ['rev-parse', '--path-format=absolute', '--git-common-dir']))
    const shared = common?.ok === true ? normalize(common.text.trim()) : null
    mine = ledger.filter((entry) => shared !== null && normalize(entry.repo) === shared)
    flight.push(...mine.map((entry) => `run-ledger ${entry.story}`))
  }
  if (pair?.stage) flight.push(`stage ${pair.stage}`)
  if (flight.length === 0) return null
  const changed = changedAt(ctx, tree)
  if (changed === null) return note('git status does not answer in its worktree')
  const progressAt = (lease) => system.lstat(join(ctx.state, 'progress', `${lease.id}.txt`))?.mtimeMs
  const progress = leases.map(progressAt).filter(Number.isFinite)
  const others = storyTrees(ctx, tree, mine).map((other) => changedAt(ctx, other) ?? 0)
  const last = Math.max(stat.mtimeMs, agentsAt(ctx, path, id), changed, ...others, ...progress)
  if (now - last < limitMs) return null
  const branch = attempt(() => system.git(tree, ['symbolic-ref', '--short', '-q', 'HEAD']))
  const named = branch?.ok === true ? branch.text.trim() : ''
  const shown = named === '' ? 'detached' : safeText(named).slice(0, 200)
  const who = pair ? `${pair.role} ` : ''
  const action = `${who}idle ${Math.floor((now - last) / MIN)} min on ${shown}: ${flight.join(', ')}`
  return { finding: { rule: 'session-idle', subject: id, repo, action } }
}

/** See the top of this file. */
export function sessions(ctx, known) {
  const { system, now } = ctx
  const found = []
  ctx.notes ??= []
  const projects = join(system.home(), '.claude', 'projects')
  const seen = new Set()
  let ledger = null
  const pairs = attempt(() => pairSessions(ctx, known), new Map())
  const judged = new Set()
  // R13 M3: the limit of the session's own repo, at HEAD of the folder its transcripts are kept for
  const limitOf = (folder) => {
    const read = attempt(() => system.settings(folder))
    return idleLimit(read?.ok === true ? read.settings : null) * MIN
  }
  const judge = (repo, path, limitMs) => {
    judged.add(path)
    const name = basename(path)
    const stat = SESSION.test(name) ? system.lstat(path) : undefined
    if (!stat?.isFile() || now - stat.mtimeMs > DAY_MS || now - stat.mtimeMs < limitMs) return
    ledger ??= attempt(() => ledgerOpen(ctx), [])
    const named = pairs.get(name.slice(0, -'.jsonl'.length))
    const pair = named?.log === path ? named : undefined
    const got = attempt(() => one(ctx, repo, path, name, stat, limitMs, ledger, pair))
    if (got?.finding) found.push(got.finding)
    if (got?.note) ctx.notes.push(got.note)
  }
  for (const [repo, paths] of known) {
    for (const folder of paths) {
      const limitMs = limitOf(folder)
      const dir = join(projects, folder.replace(/[^A-Za-z0-9]/g, '-'))
      if (seen.has(dir)) continue
      seen.add(dir)
      for (const name of attempt(() => readdirSync(dir), []).slice(0, MAX_FILES)) judge(repo, join(dir, name), limitMs)
    }
  }
  for (const { repo, tree, log } of pairs.values()) {
    if (log !== undefined && !judged.has(log)) judge(repo, log, limitOf(tree))
  }
  ctx.find('session-idle', found)
}
