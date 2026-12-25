// rules-198.mjs: the 1.9.8 settings as the default branch commits them (readDefaultRelease), and the switch that says
// whether an epic is under the 1.9.8 rules (rules198). Kit 1.9.8, story 119.1; the keys are documented in
// docs/workflow/settings-release.md.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, git, opt-in.mjs and approvals-records.mjs (read only). It changes nothing, and importing it
// runs nothing. No function here throws.
//
// THE DEFAULT REFS: every one of refs/remotes/origin/HEAD's target, origin/main and origin/master that resolves; when
// none does, local main or master (as opt-in.mjs readDefaultChecks reads them). HEAD, the index and the work tree are
// never read, so a branch cannot loosen its own gate.
//
// readDefaultRelease(top, run) -> { routeMap, branch, mainRun, editToolOnly, fileMinutes } or { error }. Each ref's
//   committed .saen/process.json is read by opt-in.mjs readCommitSettings, each missing key given its default (a ref
//   with no settings file has every default):
//     routeMap      {} when missing; the union over the refs: each path pattern's names joined, none twice
//     branch        the release branch pattern; the default branch's name (origin/HEAD's target, else main, else
//                   master) when missing. Refs that disagree (a value on one, another or none on the other): error
//     mainRun       "off", { window, maxLoad } or { idle: { minutes, maxLoadShare } }; when missing, with
//                   optIn.nightly on, { window: nightly.window, maxLoad: nightly.maxLoad }, else "off". Refs that
//                   disagree: error
//     editToolOnly  [".saen/**"] when missing; the union over the refs
//     fileMinutes   10 when missing; the lowest over the refs
//   A ref whose settings are in error: { error } naming the key. No default ref: { error } (the gates refuse; the
//   guard, 119.5, takes the defaults above and never the work tree's values). `run(...args)` is git in `top` as
//   { status, stdout: text }; tests pass their own.
//
// rules198(top, epic, tip = 'HEAD', run) -> true when the epic is under the 1.9.8 rules. `epic` is its folder under
// docs/epics/ (`<NN>-<slug>`); `tip` a commit of the epic (HEAD by default: the caller's branch or worktree), whose
// committed docs/epics/<epic>/README.md is read (approvals-records.mjs parseRecords).
//   THE ADOPT COMMIT: the oldest commit, by committer time, over the default refs' first-parent histories, whose
//   .saen/process-kit.lock.json names kitVersion 1.9.8 or later. A lock on any other branch does not count.
//   - No adopt commit: false (no default ref has a 1.9.8 lock; every epic keeps the 1.9.7 rules).
//   - A lock that cannot be read (a default ref's own lock that is not JSON or names no version, a shallow history,
//     git that cannot answer): true, the stricter rules.
//   - Else true when both hold:
//       the Ready answer is at or after it: the README at `tip` has no Ready record yet (it will be given under 1.9.8),
//         or the record's date is after the adopt commit's committer date (its own time zone), or the first commit of
//         `tip`'s history that holds that Ready line has the adopt commit in its history, or no commit holds it (a
//         record dated back cannot leave the rules; one dated on the adopt day is judged by that commit, so an epic
//         approved that day on a branch cut before the adopt commit keeps the 1.9.7 rules after it merges the default
//         branch);
//       the merge base of `tip` and the first default ref has the adopt commit in its history (a merge base git
//         cannot find: true).
//   A bad `epic` or `tip` name: true.
//
// Exports: readDefaultRelease, rules198, FIRST_198.
import { spawnSync } from 'node:child_process'
import { gitEnv, isCommitName, readCommitSettings, SAFE_GIT } from './opt-in.mjs'
import { parseRecords } from './approvals-records.mjs'

export const FIRST_198 = Object.freeze([1, 9, 8])
const SETTINGS = '.saen/process.json'
const LOCK = '.saen/process-kit.lock.json'
const EPIC = /^\d{1,4}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const READY = '^- \\*\\*Ready to implement\\*\\*: [0-9]{4}'
const GIT_MS = 60_000
const MAX_OUT = 64 * 1024 * 1024

/** git in `top` as { status, stdout }; status null when git cannot run. */
const gitIn = (top) => (...args) => {
  try {
    const r = spawnSync('git', ['--no-replace-objects', '--literal-pathspecs', ...SAFE_GIT, ...args], {
      cwd: top,
      env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }),
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: MAX_OUT,
      timeout: GIT_MS,
    })
    return { status: r.error ? null : r.status, stdout: r.stdout ? r.stdout.toString('utf8') : '' }
  } catch {
    return { status: null, stdout: '' }
  }
}

/** The default refs: [{ name, commit }] (THE DEFAULT REFS); `name` the branch name without its remote. */
function defaultRefs(run) {
  const head = run('symbolic-ref', '-q', 'refs/remotes/origin/HEAD')
  const named = head.status === 0 && /^refs\/remotes\/origin\/\S+$/.test(head.stdout.trim()) ? [head.stdout.trim()] : []
  const resolved = (refs) => [...new Set(refs)].flatMap((ref) => {
    const r = run('rev-parse', '--verify', '-q', `${ref}^{commit}`)
    return r.status === 0 && COMMIT.test(r.stdout.trim()) ? [{ name: ref.replace(/^refs\/(?:remotes\/origin|heads)\//, ''), commit: r.stdout.trim() }] : []
  })
  const remote = resolved([...named, 'refs/remotes/origin/main', 'refs/remotes/origin/master'])
  return remote.length > 0 ? remote : resolved(['refs/heads/main', 'refs/heads/master'])
}

// ── the settings ─────────────────────────────────────────────────────────────

/** The 1.9.8 settings of the default refs' committed copies (readDefaultRelease above). */
export function readDefaultRelease(top, run = gitIn(top)) {
  try {
    const refs = defaultRefs(run)
    if (refs.length === 0) return { error: 'no default branch to read the 1.9.8 settings from' }
    const [routes, edit, minutes, branch, mainRun] = [new Map(), new Set(), [], new Set(), new Set()]
    for (const { commit } of refs) {
      const read = run('cat-file', '-e', `${commit}:${SETTINGS}`).status === 0 ? readCommitSettings(commit, top) : { ok: true, settings: null }
      if (!read.ok) return { error: read.errors.join('; ') }
      const s = read.settings ?? { guard: {}, optIn: {} }
      for (const [path, names] of Object.entries(s.releaseChecks?.routeMap ?? {})) {
        routes.set(path, [...new Set([...(routes.get(path) ?? []), ...names])])
      }
      for (const path of s.guard.editToolOnly ?? ['.saen/**']) edit.add(path)
      minutes.push(s.failBefore?.fileMinutes ?? 10)
      branch.add(s.releaseChecks?.branch ?? null)
      const fromNightly = s.optIn.nightly ? { window: s.nightly.window, maxLoad: s.nightly.maxLoad } : 'off'
      mainRun.add(JSON.stringify(s.mainRun ?? fromNightly))
    }
    const split = [['releaseChecks.branch', branch], ['mainRun', mainRun]].find(([, values]) => values.size > 1)
    if (split) return { error: `${split[0]}: the default refs disagree (${[...split[1]].map(String).join(' and ')})` }
    const main = refs.some((ref) => ref.name === 'main') ? 'main' : refs[0].name
    return {
      routeMap: Object.fromEntries(routes),
      branch: [...branch][0] ?? (/^refs\/remotes\/origin\/(\S+)$/.exec(run('symbolic-ref', '-q', 'refs/remotes/origin/HEAD').stdout.trim())?.[1] ?? main),
      mainRun: JSON.parse([...mainRun][0]),
      editToolOnly: [...edit],
      fileMinutes: Math.min(...minutes),
    }
  } catch (error) {
    return { error: `the 1.9.8 settings cannot be read: ${error?.message ?? error}` }
  }
}

// ── the rules switch ─────────────────────────────────────────────────────────

/** The kitVersion of a lock's text: [major, minor, patch], or null when it cannot be read. */
function versionOf(text) {
  let version
  try {
    version = JSON.parse(text)?.kitVersion
  } catch {
    return null
  }
  const m = typeof version === 'string' ? /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})/.exec(version) : null
  return m ? m.slice(1).map(Number) : null
}

const atLeast = ([a, b, c], [x, y, z]) => (a !== x ? a > x : b !== y ? b > y : c >= z)

/** The texts of each `<commit>:<path>` in `specs`, through one cat-file --batch: [text or null], or null. */
function blobs(top, specs) {
  if (specs.length === 0) return []
  const r = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, 'cat-file', '--batch'], {
    cwd: top,
    env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }),
    input: specs.map((s) => `${s}\n`).join(''),
    maxBuffer: 256 * 1024 * 1024,
    timeout: GIT_MS,
  })
  if (r.error || r.status !== 0) return null
  const out = []
  let at = 0
  for (let i = 0; i < specs.length; i++) {
    const end = r.stdout.indexOf(0x0a, at)
    if (end === -1) return null
    const head = /^\S+ (\w+) (\d+)$/.exec(r.stdout.subarray(at, end).toString('utf8'))
    if (!head) {
      out.push(null) // `<name> missing`
      at = end + 1
      continue
    }
    const size = Number(head[2])
    out.push(head[1] === 'blob' ? r.stdout.subarray(end + 1, end + 1 + size).toString('utf8') : null)
    at = end + 1 + size + 1
  }
  return out
}

/** The adopt commit (THE ADOPT COMMIT): { commit, day }, null for none, or 'unread'. */
function adoptCommit(top, run, refs) {
  const shallow = run('rev-parse', '--is-shallow-repository')
  if (shallow.status !== 0 || shallow.stdout.trim() !== 'false') return 'unread'
  let first = null
  for (const { commit } of refs) {
    const tip = run('cat-file', '-e', `${commit}:${LOCK}`).status === 0 ? blobs(top, [`${commit}:${LOCK}`]) : []
    if (tip === null || (tip.length === 1 && versionOf(tip[0]) === null)) return 'unread'
    const log = run('log', '--first-parent', '--reverse', '--format=%H %ct %cI', commit, '--', LOCK)
    if (log.status !== 0) return 'unread'
    const rows = log.stdout.split('\n').map((row) => /^([0-9a-f]{40,64}) (\d+) (\d{4}-\d{2}-\d{2})T/.exec(row)).filter(Boolean)
    const texts = blobs(top, rows.map((m) => `${m[1]}:${LOCK}`))
    if (texts === null) return 'unread'
    const hit = rows.find((_, i) => texts[i] !== null && versionOf(texts[i]) !== null && atLeast(versionOf(texts[i]), FIRST_198))
    if (hit && (first === null || Number(hit[2]) < first.time)) first = { commit: hit[1], time: Number(hit[2]), day: hit[3] }
  }
  return first
}

/** true, false, or null when git cannot say whether `a` is in the history of `b`. */
function inHistory(run, a, b) {
  if (a === b) return true
  const r = run('merge-base', '--is-ancestor', a, b)
  return r.status === 0 ? true : r.status === 1 ? false : null
}

/** The first commit of `tip`'s history whose README holds a Ready line that `tip`'s README holds, or null. */
function readyCommit(top, run, tip, path, readme) {
  const want = new Set(readme.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => new RegExp(READY).test(l)))
  const log = run('log', '--reverse', '--format=%H', '-G', READY, tip, '--', path)
  const commits = log.status === 0 ? (log.stdout.match(/^[0-9a-f]{40,64}$/gm) ?? []) : []
  const texts = blobs(top, commits.map((c) => `${c}:${path}`))
  const at = (texts ?? []).findIndex((text) => (text ?? '').split('\n').some((l) => want.has(l.replace(/\r$/, ''))))
  return at === -1 ? null : commits[at]
}

/** Whether epic `epic` is under the 1.9.8 rules (rules198 above). */
export function rules198(top, epic, tip = 'HEAD', run = gitIn(top)) {
  try {
    if (typeof epic !== 'string' || !EPIC.test(epic) || !isCommitName(tip)) return true
    const refs = defaultRefs(run)
    const adopt = adoptCommit(top, run, refs)
    if (adopt === null) return false
    if (adopt === 'unread') return true
    const at = run('rev-parse', '--verify', '-q', `${tip}^{commit}`)
    if (at.status !== 0 || !COMMIT.test(at.stdout.trim())) return true
    const head = at.stdout.trim()
    const path = `docs/epics/${epic}/README.md`
    const [readme] = blobs(top, [`${head}:${path}`]) ?? [null]
    const ready = readme === null ? null : parseRecords(readme).ready
    if (ready && ready.date <= adopt.day) { // F-M9: on the adopt day too, the record's first commit decides
      const recorded = readyCommit(top, run, head, path, readme)
      if (recorded !== null && inHistory(run, adopt.commit, recorded) === false) return false
    }
    const base = run('merge-base', head, refs[0].commit)
    if (base.status !== 0 || !COMMIT.test(base.stdout.trim())) return true
    return inHistory(run, adopt.commit, base.stdout.trim()) !== false
  } catch {
    return true
  }
}
