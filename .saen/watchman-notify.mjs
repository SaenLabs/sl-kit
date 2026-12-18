// watchman-notify.mjs: what the watchman's escalate() does with an incident 30 minutes old, and its one desktop notice
// (kit 1.9.5, story 115.8). Before 1.9.5 every lead or owner incident 30 minutes old went to the owner with a notice of
// its own, so a night of waits and give-backs filled the owner's screen.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by watchman-install.mjs
// (escalate); it uses opt-in.mjs, run-ledger.mjs (appendLine), watchman-rules.mjs (END_LIST) and watchman-ready.mjs
// (DECISIONS). It starts only notify-send and git, from a list of arguments and never through a shell. Importing it
// runs nothing.
//
// THE RULE, in every repo (a repo with a Ready epic: watchman-ready.mjs afterReady comes first, as in 1.9.4):
//   - a `lead` incident never goes to the owner on age: 30 minutes old or more it is recorded once as an open decision,
//     a line { time, repo, id, rule, state: open } in <state>/watchman/decisions.jsonl (leadDecision);
//   - an `owner` incident stays the owner's; only the end list (END_LIST: owner-only, hooks-missing,
//     guard-layer-missing, session-idle) counts for the notice (ownerItem). give-back, fix-failed, record-wait,
//     wait-queue and every other rule never notify;
//   - the notice is ONE summary, `<n> items for the owner: node .saen/watchman.mjs status` (summaryText), sent at most
//     once an hour (NOTICE_MIN), and only when an item is there that no summary counted yet.
//
//   notifyMode(system, installed)   'off' when the watchman's settings say watchman.notify `off`, else 'summary'. The
//                                   settings: the installed copy's (installed(system), watchman-install.mjs
//                                   installedSettings), else the repo's at its default ref (defaultSettings; never the
//                                   branch's HEAD, so a branch cannot turn the notice off: security review L5)
//   summarize({ state, owners, all, system, mode, save })  the notice: owners, the [{ repo, id }] counted this pass;
//                                   all, every incident (a key whose incident is `done` is dropped, so one that opens again
//                                   counts again, R56 M5); save(text) writes watchman/notified.json, { sent: ['<repo>/<id>'],
//                                   at: '<ISO time of the last summary>' }. Returns true when a notice was sent
import { spawnSync } from 'node:child_process'
import { gitEnv, readCommitSettings, SAFE_GIT } from './opt-in.mjs'
import { appendLine } from './run-ledger.mjs'
import { DECISIONS } from './watchman-ready.mjs'
import { END_LIST } from './watchman-rules.mjs'

export const NOTICE_MIN = 60
const MAX_SENT = 1000
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** The text of the one notice. */
export const summaryText = (n) => `${n} items for the owner: node .saen/watchman.mjs status`

/** True for an open owner incident whose rule is on the owner's end list: the only kind a notice counts. */
export const ownerItem = (incident) => incident?.level === 'owner' && END_LIST.includes(incident.rule)

/** See the top of this file. */
export function notifyMode(system, installed) {
  const read = attempt(() => installed(system))
  const settings = read?.ok === true ? read.settings : attempt(() => (system.defaultSettings ?? defaultSettings)(system.cwd()))?.settings
  return settings?.watchman?.notify === 'off' ? 'off' : 'summary'
}

/** The settings of the repo of `cwd` at its first default ref (origin/HEAD's target, origin/main, origin/master; else
 * local main or master), never at the branch's own HEAD (security review L5): opt-in.mjs readCommitSettings. git(args)
 * -> { ok, out } but for tests. */
export function defaultSettings(cwd, git = (args) => {
  const ran = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], { cwd, env: gitEnv({ LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' }), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 })
  return { ok: !ran.error && ran.status === 0, out: String(ran.stdout ?? '').trim() }
}) {
  const head = git(['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'])
  const first = (refs) => refs.map((ref) => git(['rev-parse', '--verify', '-q', `${ref}^{commit}`])).find((r) => r.ok && /^[0-9a-f]{40,64}$/.test(r.out))?.out
  const commit = first([...(head.ok && /^refs\/remotes\/origin\/\S+$/.test(head.out) ? [head.out] : []), 'refs/remotes/origin/main', 'refs/remotes/origin/master']) ??
    first(['refs/heads/main', 'refs/heads/master'])
  return commit === undefined ? null : readCommitSettings(commit, cwd)
}

/** Records a lead incident 30 minutes old once as an open decision (the line watchman-ready.mjs afterReady writes). */
export function leadDecision(state, incident, system) {
  const text = attempt(() => state.read(DECISIONS)?.toString('utf8') ?? '', '')
  const known = new Set(text.split('\n').map((line) => attempt(() => JSON.parse(line))).filter(isObject).map((one) => `${one.repo}/${one.id}`))
  if (known.has(`${incident.repo}/${incident.id}`)) return false
  appendLine(state, DECISIONS, { time: new Date(system.now()).toISOString(), repo: incident.repo, id: incident.id, rule: incident.rule, state: 'open' })
  return true
}

/** notify-send on Linux when on PATH: true when it ran and exited 0. */
function send(text, system) {
  if (system.platform !== 'linux') return false
  const program = attempt(() => system.which('notify-send'))
  if (!program) return false
  return attempt(() => system.run(program, ['--app-name=saen-watchman', 'saen watchman', text]).code === 0, false)
}

/** See the top of this file. */
export function summarize({ state, owners, all, system, mode, save }) {
  const raw = attempt(() => JSON.parse(state.read('watchman/notified.json')?.toString('utf8') ?? '{}'), {})
  const sent = new Set(Array.isArray(raw?.sent) ? raw.sent.filter((key) => typeof key === 'string') : [])
  let at = typeof raw?.at === 'string' && Number.isFinite(Date.parse(raw.at)) ? raw.at : null
  const done = new Set(all.filter((one) => one.state === 'done').map((one) => `${one.repo}/${one.id}`))
  const closed = [...sent].filter((key) => done.has(key))
  for (const key of closed) sent.delete(key)
  const keys = owners.map(({ repo, id }) => `${repo}/${id}`)
  const now = system.now()
  const quiet = at !== null && now - Date.parse(at) < NOTICE_MIN * 60_000
  let sentNow = false
  if (mode !== 'off' && !quiet && keys.some((key) => !sent.has(key)) && send(summaryText(keys.length), system)) {
    for (const key of keys) sent.add(key)
    at = new Date(now).toISOString()
    sentNow = true
  }
  if (sentNow || closed.length > 0) save(`${JSON.stringify({ sent: [...sent].slice(-MAX_SENT), ...(at === null ? {} : { at }) })}\n`)
  return sentNow
}
