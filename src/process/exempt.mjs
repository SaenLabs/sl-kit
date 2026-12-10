import { spawnSync } from 'node:child_process'
import { lstatSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { findRepoRoot } from './config.mjs'
import { compareSemver } from './kit.mjs'
import { LOCK_PATH, isExemptList, isExemptLog, lockEntry, readLock, serializeLock } from './lock.mjs'
import { safeText } from './text.mjs'

// The approvals exemption list (`approvalsExempt` in the kit lock) as `check` reads it, and the owner's one way to
// change it, `saenlabs-kit exempt <folder>` (kit 1.8.2, review D M2 and L5).
//
// `exemptLines(root, lock)`, for `check`. The dependency-free `.saen/process-kit-check.mjs` prints the same lines:
//   - a lock at kit 1.8.1 or later (or not a version) that lists `.saen/approvals.mjs` and has no `approvalsExempt`
//     is a problem: without the list the gate is off;
//   - in a shallow clone (a CI checkout at depth 1) the history is not there to read: a `note:` line says so and how to
//     check it (`git fetch --unshallow`), and it is not a problem;
//   - a name the list holds that the first commit holding the field did not, and that `approvalsExemptLog` does not
//     hold, is a problem (`approvalsExempt grew`). The first commit is taken on HEAD's first-parent history with
//     `--no-replace-objects`, so a side branch with old dates or `git replace` does not move it;
//   - each `approvalsExemptLog` entry is a `note:` line naming the folder, who and when, so a hand-written entry shows
//     in a PR's check output.
// `exempt <folder>` (the owner, by hand): the folder must be a real folder `docs/epics/<folder>` (no link, no `..`),
// or exit 2. It adds the name to the lock's list (sorted) and an entry `{ folder, who: git user.name, when }` to
// `approvalsExemptLog`, and adds the name to this computer's record of the list (`.saen/approvals-exempt.mjs`;
// with no record yet, the lock's list is recorded with it). Exit 0 done, 1 refused (no lock, no list, no user.name,
// the record cannot be written), 2 usage.

export const EXEMPT_USAGE = 'usage: saenlabs-kit exempt <epic folder>   (a folder under docs/epics/; the owner runs it)'
const APPROVALS_SCRIPT = '.saen/approvals.mjs'
const FOLDER_NAME = /^\d{1,4}-[^/\\\0-\x1f\x7f]{1,200}$/

const git = (root, args) =>
  spawnSync('git', ['--no-replace-objects', '-c', 'core.fsmonitor=false', ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10_000,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' },
  })

/** The list in the first commit on HEAD's first-parent history whose lock holds the field, or null. */
function firstList(root) {
  const log = git(root, ['log', '--first-parent', '--topo-order', '--reverse', '--format=%H',
    '-S', '"approvalsExempt"', 'HEAD', '--', LOCK_PATH])
  const first = log.status === 0 ? /^[0-9a-f]{40,64}$/m.exec(log.stdout) : null
  if (!first) return null
  try {
    const was = JSON.parse(git(root, ['show', `${first[0]}:${LOCK_PATH}`]).stdout).approvalsExempt
    return isExemptList(was) ? was : null
  } catch {
    return null // not JSON then: nothing to compare with
  }
}

/** The problem lines and the note lines of the lock's exemption list. */
export function exemptLines(root, lock) {
  const problems = []
  const notes = []
  const list = lock.approvalsExempt
  if (list === undefined) {
    const order = compareSemver(String(lock.kitVersion), '1.8.1')
    if ((order === null || order >= 0) && lockEntry(lock, APPROVALS_SCRIPT) !== undefined) {
      problems.push(`approvalsExempt: missing from ${LOCK_PATH} (kit ${lock.kitVersion} lists ${APPROVALS_SCRIPT}, ` +
        'and without the list the approvals gate is off); restore it from git')
    }
    return { problems, notes }
  }
  const logged = lock.approvalsExemptLog ?? []
  for (const e of logged) {
    notes.push(`note: approvalsExempt: ${e.folder} added by ${e.who} on ${e.when} (saenlabs-kit exempt)`)
  }
  const shallow = git(root, ['rev-parse', '--is-shallow-repository'])
  if (shallow.status !== 0) return { problems, notes } // not a git repo: no history to compare with
  if (shallow.stdout.trim() === 'true') {
    notes.push('note: approvalsExempt: not checked (shallow history); to check it, run git fetch --unshallow')
    return { problems, notes }
  }
  const was = firstList(root)
  if (was === null) return { problems, notes }
  const added = list.filter((n) => !was.includes(n) && !logged.some((e) => e.folder === n))
  if (added.length > 0) {
    problems.push(`approvalsExempt grew: ${LOCK_PATH} lists ${added.join(', ')}, which the first sync at kit 1.8.1 ` +
      'did not record; restore it from git')
  }
  return { problems, notes }
}

/** A real folder (not a link) at each part of `docs/epics/<name>` under root. */
function realFolder(root, name) {
  let at = root
  for (const part of ['docs', 'epics', name]) {
    at = join(at, part)
    try {
      const stat = lstatSync(at)
      if (stat.isSymbolicLink() || !stat.isDirectory()) return false
    } catch {
      return false
    }
  }
  return true
}

/**
 * `saenlabs-kit exempt <folder>`. deps (tests): cwd, out, err, now (ms), stateSystem (approvals-exempt.mjs's system).
 * Returns the exit code.
 */
export async function exemptCommand(argv, deps = {}) {
  const out = (line) => (deps.out ?? ((l) => console.log(l)))(safeText(line))
  const err = (line) => (deps.err ?? ((l) => console.error(l)))(safeText(line))
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) {
    out(EXEMPT_USAGE)
    return 0
  }
  const one = argv.length === 1 && typeof argv[0] === 'string'
  const asked = one ? argv[0].replace(/^docs\/epics\//, '').replace(/\/$/, '') : ''
  const root = findRepoRoot(deps.cwd ?? process.cwd())
  if (!FOLDER_NAME.test(asked) || asked.includes('..') || !realFolder(root, asked)) {
    err(`error: exempt: no epic folder docs/epics/${asked || '<folder>'} (a real folder, not a link)`)
    err(EXEMPT_USAGE)
    return 2
  }
  const read = readLock(root)
  if (read.state !== 'ok') {
    err(`error: exempt: ${LOCK_PATH} is ${read.state === 'absent' ? 'missing' : `invalid (${read.reason})`}`)
    return 1
  }
  const lock = read.lock
  if (lock.approvalsExempt === undefined) {
    err(`error: exempt: ${LOCK_PATH} has no approvalsExempt (a kit below 1.8.1); run saenlabs-kit sync first`)
    return 1
  }
  const who = git(root, ['config', 'user.name']).stdout?.trim() ?? ''
  if (!/^[^\0-\x1f\x7f]{1,200}$/.test(who)) {
    err('error: exempt: git user.name is not set (it is written as who added the folder)')
    return 1
  }
  try {
    // loaded here only: the record's code (the kit's state folder) is not needed by check or sync
    const { addSeen } = await import('../../kit/core/.saen/approvals-exempt.mjs')
    addSeen(root, [asked], lock.approvalsExempt, deps.stateSystem)
  } catch (error) {
    err(`error: exempt: this computer's record of the list cannot be written (${error.message})`)
    return 1
  }
  if (lock.approvalsExempt.includes(asked)) {
    out(`exempt: docs/epics/${asked} is already in approvalsExempt; the record on this computer holds it`)
    return 0
  }
  const when = new Date(deps.now ?? Date.now()).toISOString()
  const next = {
    ...lock,
    approvalsExempt: [...lock.approvalsExempt, asked].sort(),
    approvalsExemptLog: [...(lock.approvalsExemptLog ?? []), { folder: asked, who, when }],
  }
  if (!isExemptList(next.approvalsExempt) || !isExemptLog(next.approvalsExemptLog)) {
    err('error: exempt: the list would not be valid')
    return 1
  }
  writeFileSync(join(root, LOCK_PATH), serializeLock(next))
  out(`exempt: docs/epics/${asked} added to approvalsExempt by ${who} at ${when}; commit ${LOCK_PATH}`)
  return 0
}
