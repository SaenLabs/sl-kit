// watchman-ready.mjs: the watchman after an epic's Ready record (kit 1.9.4, story 115.4). After "Ready to implement"
// the owner is not asked: an incident the owner would get goes to the lead, and only the owner's end list stays theirs.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by watchman-checks.mjs
// (withReady, each pass before the incidents are decided) and watchman-install.mjs (afterReady, in escalate). It uses
// Node built-ins, opt-in.mjs (git's safe options), run-ledger.mjs (appendLine) and watchman-rules.mjs (END_LIST).
// Importing it runs nothing; started from its file as `node watchman-ready.mjs ready <top>` it is the Ready check.
//
// READY. A repo has a Ready epic when one of its open epics passes approvals.mjs gate() with the verdict `approved`
// (every record, Ready to implement included, with the owner's words found in the session log each record names;
// never the bug lane, an exempt epic or a gate that is off). An open epic: a local branch that fits the default refs'
// integrationBranch ({NN} the epic number) and is not merged into the main default ref. The check runs in a child
// process (this file, `ready <top>`, with the node that runs the watchman), as lock-sync.mjs is run: it prints
// `ready <epic>` for each, and it fails closed: no answer, an error, a time-out, or approvals.mjs or a module it
// imports missing beside this file is "not Ready", and the watchman acts as in 1.9.3. One answer per folder a process.
// A record's session must be named in it: CLAUDE_CODE_SESSION_ID is never read here.
//
// WHICH FOLDER. An incident's repo is a repo id (broker-log.mjs repoOf), the file id of a work tree's path (the guard
// records'), or `machine`. Its folders: <state>/watchman/repos.json (the known repos the last full pass saw) and the
// pass's live leases and waits; the first that exists is asked. `machine` (disk-low, memory-pressure and the other
// machine-wide findings): Ready when any known repo is Ready (at most MAX_REPOS asked).
//
//   withReady(ctx, check)       wraps ctx.repoSettings so each repo's settings have `ready` (a getter that is not
//                               enumerable, asked only when decide() meets an `owner` row): watchman-rules.mjs decide()
//                               then types that row `lead` unless it is in END_LIST
//   afterReady(state, incident, openMin, system)  escalate()'s branch for a repo with a Ready epic, true when taken:
//                               an open `owner` incident not in END_LIST gets a line `level: lead` (same id); a `lead`
//                               incident 30 minutes old or more is never moved to the owner and no desktop notice is
//                               sent: it is recorded once as an open decision, a line { time, repo, id, rule, state:
//                               open } in <state>/watchman/decisions.jsonl, which release-end-list.mjs prints. An END_LIST
//                               incident is never taken (false, Ready or not): it stays the owner's, escalate() counts
//                               it for the hourly summary at 30 minutes, and the report's end list prints it.
//                               system.ready(repo), when given, answers Ready (tests); else the check above
//   readyOf(repo, look, check), foldersOf(stateDir, pairs), readyFolder(top, run, cache), readyEpics(top, mods)
//                               the parts (each documented where it is)
// Nothing here waits: a check that cannot answer is "not Ready", and an end-list item is a line in the report.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, normalize } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { gitEnv, SAFE_GIT } from './opt-in.mjs'
import { appendLine } from './run-ledger.mjs'
import { END_LIST } from './watchman-rules.mjs'

export const DECISIONS = 'watchman/decisions.jsonl'
const OWN = fileURLToPath(import.meta.url)
const [READY_MS, GIT_MS, OWNER_MIN, MAX_REPOS, MAX_EPICS] = [60_000, 5000, 30, 20, 20]
const CACHE = new Map()
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
/** The incidents file id of a repo, as watchman.mjs names the file. */
export const fileId = (repo) => (typeof repo === 'string' ? repo.replace(/[^A-Za-z0-9_.-]/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 64) : '') || 'machine'

/** { byKey, repos }: byKey maps a repo id, its file id, a folder and a folder's file id to folders; repos: id -> folders.
 * From <state>/watchman/repos.json and `pairs` ([repo id, folder], the live leases and waits). */
export function foldersOf(stateDir, pairs = []) {
  const [byKey, repos] = [new Map(), new Map()]
  const put = (map, key, path) => map.set(key, [...new Set([...(map.get(key) ?? []), path])])
  const add = (id, path) => {
    if (typeof id !== 'string' || id === '' || typeof path !== 'string' || !isAbsolute(path)) return
    const folder = normalize(path)
    for (const key of new Set([id, fileId(id), folder, fileId(folder)])) put(byKey, key, folder)
    put(repos, id, folder)
  }
  const seen = attempt(() => JSON.parse(readFileSync(join(stateDir, 'watchman', 'repos.json'), 'utf8')), {})
  for (const [id, paths] of Object.entries(isObject(seen) ? seen : {})) for (const path of [paths].flat()) add(id, path)
  for (const [id, path] of Array.isArray(pairs) ? pairs : []) add(id, path)
  return { byKey, repos }
}

/** Whether `repo` has a Ready epic. look: foldersOf's; check(folder): readyFolder by default. See WHICH FOLDER. */
export function readyOf(repo, look, check = readyFolder) {
  const first = (paths) => (paths ?? []).find((path) => attempt(() => existsSync(path), false))
  if (repo === undefined || repo === null || repo === 'machine') {
    const tops = [...look.repos.values()].map(first).filter(Boolean).slice(0, MAX_REPOS)
    return tops.some((top) => attempt(() => check(top), false) === true)
  }
  const top = first(look.byKey.get(repo) ?? (typeof repo === 'string' && isAbsolute(repo) ? [normalize(repo)] : []))
  return top !== undefined && attempt(() => check(top), false) === true
}

/** The Ready check of one folder, in a child process (READY above); `run` is spawnSync but for tests; one answer per
 * folder in `cache`. */
export function readyFolder(top, run = spawnSync, cache = CACHE) {
  if (!cache.has(top)) {
    const ran = attempt(() => run(process.execPath, [OWN, 'ready', top], { cwd: top, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: READY_MS, maxBuffer: 64 * 1024 }))
    cache.set(top, Boolean(ran) && !ran.error && ran.status === 0 && /^ready \d{1,4}$/m.test(String(ran.stdout ?? '')))
  }
  return cache.get(top)
}

/** See the top of this file. */
export function withReady(ctx, check = readyFolder) {
  const base = ctx?.repoSettings
  if (typeof base !== 'function' || base.ready === true) return
  let look = null
  const answers = new Map()
  const answer = (repo) => {
    if (!answers.has(repo)) answers.set(repo, readyOf(repo, (look ??= foldersOf(ctx.state, [...(ctx.worktrees ?? [])])), check))
    return answers.get(repo)
  }
  const wrapped = (repo) => Object.defineProperty({ ...base(repo) }, 'ready', { enumerable: false, get: () => answer(repo) })
  wrapped.ready = true
  ctx.repoSettings = wrapped
}

const looks = new Map()
/** See the top of this file. */
export function afterReady(state, incident, openMin, system = {}) {
  const check = typeof system.ready === 'function' ? system.ready
    : (repo) => readyOf(repo, looks.get(state.path) ?? looks.set(state.path, foldersOf(state.path)).get(state.path))
  // an END_LIST rule is never taken here (security review M2): escalate() counts it for the owner's summary, Ready or not
  if (END_LIST.includes(incident.rule) || attempt(() => check(incident.repo), false) !== true) return false
  const { repo, ...fields } = incident
  let level = incident.level
  if (level === 'owner') {
    appendLine(state, `incidents/${repo}.jsonl`, { ...fields, level: 'lead' })
    level = 'lead'
  }
  if (level === 'lead' && openMin >= OWNER_MIN) {
    const text = attempt(() => state.read(DECISIONS)?.toString('utf8') ?? '', '')
    const known = new Set(text.split('\n').map((line) => attempt(() => JSON.parse(line))).filter(isObject).map((one) => `${one.repo}/${one.id}`))
    const now = typeof system.now === 'function' ? system.now() : Date.now()
    if (!known.has(`${repo}/${incident.id}`)) appendLine(state, DECISIONS, { time: new Date(now).toISOString(), repo, id: incident.id, rule: incident.rule, state: 'open' })
  }
  return true
}

function git(top, args) {
  const ran = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], { cwd: top, env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0' }),
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: GIT_MS, maxBuffer: 8 * 1024 * 1024 })
  return { ok: !ran.error && ran.status === 0, out: ran.stdout ?? '' }
}

/** The numbers of the open epics of the repo at `top` whose gate() verdict is `approved` (READY above). mods: {
 * gate, readSettings, byHand } (approvals.mjs and approvals-mockups.mjs beside this file, loaded here) but for tests. */
export async function readyEpics(top, mods) {
  const { gate, readSettings, byHand } = mods ?? { ...(await import('./approvals.mjs')), ...(await import('./approvals-mockups.mjs')) }
  const settings = readSettings(top)
  if (settings.error || settings.on !== true || !settings.ref?.commit || !String(settings.integrationBranch).includes('{NN}')) return []
  const escaped = settings.integrationBranch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`^${escaped.replace('\\{NN\\}', '([0-9]{1,4})').replace('\\{slug\\}', '[^/]+')}$`)
  const branches = git(top, ['for-each-ref', '--format=%(refname:strip=2)', 'refs/heads/'])
  const open = new Set()
  for (const name of branches.ok ? branches.out.split('\n') : []) {
    const epic = Number(pattern.exec(name)?.[1] ?? NaN)
    if (!Number.isInteger(epic) || git(top, ['merge-base', '--is-ancestor', `refs/heads/${name}`, settings.ref.commit]).ok) continue
    open.add(epic)
  }
  const lookup = byHand({ env: () => undefined })
  return [...open].slice(0, MAX_EPICS).filter((epic) => {
    const result = attempt(() => gate({ repo: top, epic, transcriptPath: null }, lookup))
    return result?.allowed === true && result.why === 'approved'
  })
}

if (process.argv[2] === 'ready' && attempt(() => realpathSync(process.argv[1]) === realpathSync(OWN), false)) {
  try {
    const top = process.argv[3]
    if (process.argv.length !== 4 || typeof top !== 'string' || !isAbsolute(top)) throw new Error('usage')
    for (const epic of await readyEpics(top)) process.stdout.write(`ready ${epic}\n`)
  } catch {
    process.exitCode = 1 // nothing printed: not Ready
  }
}
