// main-run.mjs: when the default branch's full run (nightly.mjs run) may start, once per commit, as a broker lease, and
// what a red run's report names (kit 1.9.8, story 119.7; design attack H6, M9). nightly.mjs calls these and keeps its
// own steps; the setting is rules-198.mjs readDefaultRelease's `mainRun` (the default refs' committed settings).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, broker.mjs (a lease, the live leases), full-run-rule.mjs (planRun) and run-ledger.mjs (the
// state folder), and starts only git, from a list of arguments. Importing it runs nothing. No function here throws but
// holdLease's release (it never rejects).
//
//   mayStart(setting, now, machine)  { start: true } or { start: false, why }. setting: mainRun ("off", { window,
//       maxLoad } or { idle: { minutes, maxLoadShare } }); now: a Date; machine: machineOf's { load, cpus, leases,
//       events } (leases or events null: they cannot be read, with `unread` saying why).
//         off     never
//         window  inside the window (local time, "HH:MM-HH:MM", may cross midnight; windowWhy) and the one-minute
//                 load per CPU under maxLoad (loadWhy); no window set: not started
//         idle    no live lease of any class; the broker's event log holds no `end` of a `builder`, `final` or
//                 `release` lease in the last `minutes` (an end dated after now counts as recent); and the load per CPU
//                 at most maxLoadShare. Leases or an event log that cannot be read: not started, and `why` says so
//   alreadyRan(reports, commit)  true when one of readReports's reports of that commit ran (RAN: passed or red; a
//       skipped, refused or cancelled report did not run), so a commit is run once
//   leaseSpec(commit)  the broker lease of the run: class `nightly`, what `main-run <commit 12>`, the broker's default
//       CPUs and memory (broker.mjs acquire)
//   redSection(top, branch, reports)  the report lines of a red run: `## Merged since the last green run`, then each
//       first-parent merge of refs/remotes/origin/<branch> after the commit of the newest `passed` report of that branch
//       (oldest first, at most MAX_MERGES): `- <merge 12> <epic folder>` when its subject names an epic folder of
//       docs/epics at the merge or that folder's integration branch (review-gate.mjs integrationName, the repo's
//       integrationBranch pattern), else `- <merge 12> <subject>`. A first-parent commit that is no merge (a squash
//       merge, F-M13) is named `- <commit 12> <epic folder>` when its subject names one as above or it changes files
//       under exactly one docs/epics/<folder>; else it is left out. No green report yet: `- no green run on record`
//   readReports(folder)  [{ name, result, commit, branch }] of saen-nightly/reports, oldest first (the name's stamp and
//       its -<n>); a file that is a link, not a file or not this shape is left out
//   machineOf(system, own)  { load, cpus, leases, events, unread? }: the one-minute load and CPUs from nightly.mjs's
//       system, the live leases (broker.mjs snapshot, without the lease `own`) and the event log
//       (<state folder>/leases/events.jsonl and its .1; missing: none; a link, another user's or a looser mode: null)
//   holdLease(commit, cancelled)  a promise of { how: 'held', lease, release } (release: a promise, never rejecting),
//       { how: 'cancelled' } (the `cancelled` promise settled while it waited) or { how: 'refused', why }
//   fullRunRule(top, commit)  full-run-rule.mjs planRun on the run's commit: { line } (a main run, a release start
//       commit S itself, or an epic not under the 1.9.8 rules: line null), { skip } (a default tip with only documents
//       after an open release's S, such as its tick rows: a quiet skip, F-M10) or { refused } (any other commit, a
//       nightly.branch set to an epic branch included, H6)
//   windowWhy(window, date), loadWhy(system, maxLoad)  null, or why not (nightly.mjs's, moved here)
//
// Exports: mayStart, alreadyRan, leaseSpec, redSection, readReports, machineOf, holdLease, fullRunRule, windowWhy,
// loadWhy, RAN, RED.
import { spawnSync } from 'node:child_process'
import { constants, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { acquire, release, snapshot } from './broker.mjs'
import { planRun } from './full-run-rule.mjs'
import { gitEnv, SAFE_GIT } from './opt-in.mjs'
import { integrationName } from './review-gate.mjs'
import { openState, safeText } from './run-ledger.mjs'

export const RED = Object.freeze(['failed', 'timed-out', 'over-memory', 'incomplete', 'changed'])
export const RAN = Object.freeze(['passed', ...RED])
const IDLE_CLASSES = ['builder', 'final', 'release']
const EVENTS = ['leases/events.jsonl.1', 'leases/events.jsonl']
const REPORT = /^(\d{4}-\d{2}-\d{2}-\d{4})(?:-(\d{1,2}))?\.md$/
const EPIC = /^\d{1,4}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const [MAX_MERGES, MAX_SCAN] = [50, 500] // lines named; first-parent commits read
const MAX_REPORT = 64 * 1024
const pad = (n) => String(n).padStart(2, '0')
const clock = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } } // prettier-ignore
const why = (error) => safeText(error instanceof Error ? error.message : String(error)).slice(0, 200)

/** null inside the window ("HH:MM-HH:MM", local time, may cross midnight), or why not. */
export function windowWhy(window, date) {
  const [, h1, m1, h2, m2] = /^(\d\d):(\d\d)-(\d\d):(\d\d)$/.exec(window).map(Number)
  const [now, from, to] = [date.getHours() * 60 + date.getMinutes(), h1 * 60 + m1, h2 * 60 + m2]
  const inside = from < to ? now >= from && now < to : now >= from || now < to
  return inside ? null : `outside nightly.window ${window} (it is ${clock(date)})`
}

/** null when the one-minute load average per CPU is under `maxLoad`, or why not. */
export function loadWhy(system, maxLoad) {
  const perCpu = system.loadavg()[0] / system.cpus()
  return perCpu >= maxLoad ? `the load is ${perCpu.toFixed(2)} per CPU, at or over nightly.maxLoad ${maxLoad}` : null
}

/** Whether the main run may start now (mayStart above). */
export function mayStart(setting, now, machine) {
  const no = (text) => ({ start: false, why: text })
  if (setting === 'off') return no('main run: off')
  if (setting !== null && typeof setting === 'object' && 'window' in setting) {
    if (typeof setting.window !== 'string') return no('no window is set (mainRun.window or nightly.window)')
    const not = attempt(() => windowWhy(setting.window, now) ?? loadWhy({ loadavg: () => machine.load, cpus: () => machine.cpus }, setting.maxLoad), 'the window or the load cannot be read')
    return not === null ? { start: true } : no(not)
  }
  const idle = setting?.idle
  if (typeof idle?.minutes !== 'number' || typeof idle?.maxLoadShare !== 'number') return no('mainRun is not "off", a window or idle')
  if (!Array.isArray(machine?.leases)) return no(`the live leases cannot be read (${machine?.unread ?? 'unknown'}), so the machine is not known to be idle`)
  const live = machine.leases[0]
  if (live !== undefined) return no(`a ${safeText(String(live.class))} lease is live ('${safeText(String(live.what))}')`)
  if (!Array.isArray(machine.events)) return no(`the broker's event log cannot be read (${machine.unread ?? 'unknown'}), so the machine is not known to be idle`)
  const since = now.getTime() - idle.minutes * 60_000
  const ended = machine.events.filter((one) => one?.type === 'end' && IDLE_CLASSES.includes(one.class) && !(Date.parse(one.time) <= since))
  if (ended.length > 0) {
    const last = ended.at(-1)
    const ago = Number.isFinite(Date.parse(last.time)) ? `${Math.max(0, Math.floor((now.getTime() - Date.parse(last.time)) / 60_000))} min ago` : 'at a time that cannot be read'
    return no(`a ${last.class} lease ended ${ago} (within mainRun.idle.minutes ${idle.minutes})`)
  }
  const share = machine.load?.[0] / machine.cpus
  if (!Number.isFinite(share)) return no('the load cannot be read')
  return share <= idle.maxLoadShare ? { start: true } : no(`the load is ${share.toFixed(2)} per CPU, over mainRun.idle.maxLoadShare ${idle.maxLoadShare}`)
}

/** True when a report of `commit` ran (RAN). */
export const alreadyRan = (reports, commit) => reports.some((one) => one.commit === commit && RAN.includes(one.result))

/** The run's broker lease (leaseSpec above). */
export const leaseSpec = (commit) => ({ class: 'nightly', what: `main-run ${String(commit).slice(0, 12)}` })

/** The reports of a reports folder, oldest first (readReports above). */
export function readReports(folder) {
  const names = attempt(() => readdirSync(folder), []).map((name) => [name, REPORT.exec(name)]).filter(([, m]) => m !== null)
  names.sort(([, a], [, b]) => (a[1] === b[1] ? Number(a[2] ?? 1) - Number(b[2] ?? 1) : a[1] < b[1] ? -1 : 1))
  return names.flatMap(([name]) => {
    const path = join(folder, name)
    if (lstatSync(path, { throwIfNoEntry: false })?.isFile() !== true) return []
    const text = attempt(() => readFileSync(path, { encoding: 'utf8', flag: constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK }).slice(0, MAX_REPORT), '')
    const result = /^- result: ([a-z-]+)/m.exec(text)?.[1]
    const at = /^- commit: ([0-9a-f]{40}(?:[0-9a-f]{24})?) \((.+?), committed /m.exec(text)
    return result && at ? [{ name, result, commit: at[1], branch: at[2] }] : []
  })
}

/** git in `top`: { ok, out }. */
function git(top, args) {
  const env = gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' })
  const ran = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], { cwd: top, env, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024 })
  return { ok: !ran.error && ran.status === 0, out: (ran.stdout ?? '').replace(/\n$/, '') }
}

/** The epic folder a merge's subject names (redSection above), or null. */
function epicOf(top, merge, subject) {
  const listed = git(top, ['ls-tree', '-d', '--name-only', `${merge}:docs/epics`])
  const folders = listed.ok ? listed.out.split('\n').filter((one) => EPIC.test(one)) : []
  const settings = git(top, ['cat-file', 'blob', `${merge}:.saen/process.json`])
  // a whole word: after a start, a quote, a space or a `/` (owner/branch, docs/epics/<folder>), and not inside a longer name
  const word = (text) => new RegExp(`(^|[^A-Za-z0-9._-])${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Za-z0-9_-]|\\.(?![A-Za-z0-9]))`).test(subject)
  return folders.find((folder) => word(integrationName(settings.ok ? settings.out : '', folder))) ?? folders.find((folder) => word(folder)) ?? null
}

/** A red run's report lines (redSection above). */
export function redSection(top, branch, reports) {
  const head = ['', '## Merged since the last green run', '']
  const green = reports.filter((one) => one.result === 'passed' && one.branch === branch).at(-1)
  if (green === undefined) return [...head, '- no green run on record']
  const listed = git(top, ['rev-list', '--first-parent', '--parents', '--reverse', `${green.commit}..refs/remotes/origin/${branch}`])
  if (!listed.ok) return [...head, `- the last green run's commit ${green.commit.slice(0, 12)} (${green.name}) cannot be read, so no merge is named`]
  const lines = listed.out.split('\n').map((one) => one.split(' ')).filter(([sha]) => /^[0-9a-f]{40,64}$/.test(sha)).slice(0, MAX_SCAN).flatMap(([sha, ...parents]) => {
    const subject = git(top, ['show', '-s', '--format=%s', sha]).out.slice(0, 200)
    if (parents.length > 1) return [`- ${sha.slice(0, 12)} ${epicOf(top, sha, subject) ?? subject}`]
    const touched = [...new Set(git(top, ['diff-tree', '--no-commit-id', '--name-only', '-r', sha, '--', 'docs/epics/']).out.split('\n').map((path) => path.split('/')[2]).filter((one) => one && EPIC.test(one)))]
    const folder = epicOf(top, sha, subject) ?? (touched.length === 1 ? touched[0] : null)
    return folder === null ? [] : [`- ${sha.slice(0, 12)} ${folder}`]
  })
  if (lines.length === 0) return [...head, `- none: no merge since the last green run (${green.commit.slice(0, 12)}, ${green.name})`]
  return [...head, ...lines.slice(0, MAX_MERGES), ...(lines.length > MAX_MERGES ? [`- and ${lines.length - MAX_MERGES} more`] : [])]
}

/** The machine as mayStart reads it (machineOf above). */
export function machineOf(system, own = null) {
  const machine = { load: attempt(() => system.loadavg()), cpus: attempt(() => system.cpus()), leases: null, events: null }
  try {
    machine.leases = snapshot().leases.filter((one) => one.id !== own)
  } catch (error) {
    return { ...machine, unread: why(error) }
  }
  try {
    const state = openState(system)
    machine.events = EVENTS.flatMap((name) => (state.read(name)?.toString('utf8') ?? '').split('\n')).flatMap((line) => {
      const value = attempt(() => JSON.parse(line))
      return value !== null && typeof value === 'object' ? [value] : []
    })
  } catch (error) {
    return { ...machine, unread: why(error) }
  }
  return machine
}

/** Waits for the run's lease (holdLease above). */
export async function holdLease(commit, cancelled) {
  const abort = new AbortController()
  let gone = false
  cancelled.then(() => ((gone = true), abort.abort()))
  try {
    const lease = await acquire({ ...leaseSpec(commit), abort: abort.signal })
    if (gone) return await release(lease.id).catch(() => false), { how: 'cancelled' }
    return { how: 'held', lease, release: () => release(lease.id).catch(() => false) }
  } catch (error) {
    return gone ? { how: 'cancelled' } : { how: 'refused', why: why(error) }
  }
}

/** planRun for the run's commit (fullRunRule above). */
export function fullRunRule(top, commit) {
  const plan = attempt(() => planRun({ top, commit }), { refused: 'full run rule: it cannot be judged' })
  if (plan.refused !== undefined) return { refused: plan.refused }
  const tip = () => ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master']
    .some((ref) => git(top, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]).out === commit)
  if (plan.kind === 'release' && plan.commit !== commit && !tip()) return { refused: `full run rule: ${commit.slice(0, 12)} is not a default ref's tip (the release start commit is ${plan.commit.slice(0, 12)})` }
  if (plan.kind === 'release' && plan.commit !== commit) return { skip: `the release of ${plan.version} is open (its start commit ${plan.commit.slice(0, 12)}; only documents since): the release run covers ${commit.slice(0, 12)}, no main run until it closes` }
  return { line: plan.line ?? null }
}
