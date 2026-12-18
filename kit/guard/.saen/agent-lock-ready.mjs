#!/usr/bin/env node
/**
 * agent-lock-ready.mjs — after an epic's Ready record, may an agent change this check-settings file on the epic's
 * branch? (kit 1.9.4, story 115.1, rulings R1 and R4)
 *
 * Part of the process kit (guard layer): identical in every repo, not edited in a repo.
 * It uses Node built-ins, git, opt-in.mjs, the core layer's approvals.mjs and guard-records.mjs beside it.
 * agent-lock.mjs runs it, spawned and never imported (so the lock still imports opt-in.mjs only), for a write the lock
 * would refuse. Any failure prints nothing, and the lock then refuses as in 1.9.3: this file missing, approvals.mjs or
 * guard-records.mjs missing, a git or read error, a time-out.
 *
 * INPUT, one JSON object on stdin: { mode, cwd, top, rel, transcript, change }
 *   mode   pre    the lock, before a call: may the file `rel` (relative to `top`, links resolved) be written?
 *          watch  the judge-file watch, after a call: may the change to `rel` stand? (the file as it is now)
 *          end    the lock refuses a write: put it on the end list (`rel` is then the path the lock named, or '')
 *          own    the lock or the watch allowed `rel` because the worktree's story lists it in ## Files (R13): after
 *                 READY it is logged as a write `via: lock` (story 115.7), so a story-owned judge file changed after
 *                 Ready has its line like any other; nothing else is checked, and before READY nothing is written
 *   cwd    the hook payload's cwd: the worktree READY is read for
 *   transcript  the hook payload's transcript_path: the session log approvals.mjs reads the owner's words from
 *   change the call's command text, or its tool input as JSON for an edit
 * OUTPUT, one JSON object on stdout: { "write": true } the write may stand, and its record is written;
 * { "end": true } it stays refused, and it is on the end list; {} READY does not hold, or a record could not be written:
 * the lock does what 1.9.3 did. A write is never allowed unless its record was written first.
 *
 * READY holds for the worktree of `cwd` only when all of these hold:
 *   - its HEAD is a branch (not detached) whose name, letter case folded, is not main, master or the branch of a
 *     default ref;
 *   - a remote default ref exists (refs/remotes/origin/HEAD's target, origin/main, origin/master: each that resolves),
 *     HEAD has exactly one merge base with the first, and optIn.judgeFromMain is on in the committed
 *     .saen/process.json of every default ref and of that merge base (opt-in.mjs readCommitSettings);
 *   - the branch is the epic's: it fits the integrationBranch template of the default refs ({NN} the epic), or
 *     approvals.mjs storyOf() reads a story of the epic in it; HEAD holds exactly one docs/epics/<NN>-* folder;
 *   - approvals.mjs gate() for that epic and folder, with the session log, answers allowed, why `approved` and
 *     wordsChecked: every record, Ready among them, fits a real owner message of the log. gate() reads the settings
 *     from the default refs and the README from the epic's integration branch (a work tree on it, then its committed
 *     tip), so a plan that is not yet on the default branch counts, and a record an agent commits with no owner
 *     message never does. The bug lane, an exempt epic and the gate off are not `approved`: nothing changes there.
 *
 * WRITABLE after READY (R1), and nothing else: `rel` in the worktree of `cwd` (never another worktree or the main
 * checkout) that is .saen/process.json, or a path the first default ref's committed judgeFiles names as it is (no
 * glob) ending in .json. Never, whatever judgeFiles says: a path under .claude/, .github/, .git/ or .husky/ (any
 * letter case); a hooks configuration (package.json, package-lock.json, lefthook, husky, lint-staged and
 * simple-git-hooks JSON files); the kit lock; any path the kit lock of a default ref or of the work tree lists. Each
 * folder on the way must be a real folder, not a link, and the file, when there, a regular file with one name (no
 * link, no hard link). For the watch, the file must be there and be JSON, and .saen/process.json must be settings
 * opt-in.mjs reads without an error, so a change that would put every later edit in error is put back.
 *
 * THE RECORDS, in the guard's records folder (guard-records.mjs: SAEN_STATE_DIR when a full path, else ~/.saen-kit),
 * one JSON line each:
 *   guard-judge-writes.jsonl  { time (ms), repo (the worktree's top folder), branch, path, via: lock|watch, epic }
 *   guard-end-list.jsonl      { time (ms), repo, branch, path, change (clipped to 4000 characters) }
 * The release report prints both.
 *
 * WHAT IT DOES NOT COVER. The judge files of the default branch are never written here: a merge is the owner's, and
 * every gate that judges a pull request reads the default branch's copy (judge-check.mjs, local-gate.mjs's judge base,
 * batch-check.mjs, CI). The scripts that read HEAD's settings (R4: workers.mjs, broker.mjs, local-gate.mjs's
 * pre-commit and light pushes) take the branch's values, which the report's "Judge files changed" section shows.
 */
import { spawnSync } from 'node:child_process'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { findTop, gitEnv, readCommitSettings, readWorkTreeSettings, SAFE_GIT } from './opt-in.mjs'

const SETTINGS = '.saen/process.json'
const LOCK = '.saen/process-kit.lock.json'
const CHANGE_MAX = 4000
const ORIGIN = 'refs/remotes/origin/'
const NEVER = /^\.(claude|github|git|husky)\/|(^|\/)(package(-lock)?\.json|\.?lefthook\.json|\.huskyrc\.json|\.lintstagedrc\.json|\.?simple-git-hooks\.json)$/i
const fold = (text) => text.toLowerCase()

function git(top, args) {
  const r = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], {
    cwd: top, env: gitEnv({ LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' }), encoding: 'utf8', timeout: 2000, maxBuffer: 16 * 1024 * 1024,
  })
  if (r.error || r.status !== 0) throw new Error(`git ${args[0]} failed`)
  return r.stdout.replace(/\n$/, '')
}

/** The paths a lock's text lists. */
const lockPaths = (text) => Object.keys(JSON.parse(text).files)

/** The default refs that resolve: [{ branch, commit }], origin/HEAD's target first. */
function defaultRefs(top) {
  let named = ''
  try {
    named = git(top, ['symbolic-ref', '-q', `${ORIGIN}HEAD`])
  } catch {
    // no origin/HEAD: origin/main and origin/master
  }
  const refs = []
  for (const ref of new Set([named, `${ORIGIN}main`, `${ORIGIN}master`])) {
    if (!ref.startsWith(ORIGIN) || /\s/.test(ref)) continue
    try {
      refs.push({ branch: ref.slice(ORIGIN.length), commit: git(top, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]) })
    } catch {
      // a ref that does not resolve
    }
  }
  return refs
}

/** READY for the worktree of `cwd` (see the header): { top, branch, epic, judgeFiles, locked } or null. */
async function readyOf(cwd, transcript) {
  const found = findTop(cwd)
  if (!found.ok || typeof transcript !== 'string') return null
  const top = found.top
  const head = git(top, ['symbolic-ref', '-q', 'HEAD'])
  if (!head.startsWith('refs/heads/')) return null
  const branch = head.slice('refs/heads/'.length)
  const refs = defaultRefs(top)
  if (refs.length === 0 || [...refs.map((r) => r.branch), 'main', 'master'].some((b) => fold(b) === fold(branch))) return null
  const bases = git(top, ['merge-base', '--all', 'HEAD', refs[0].commit]).split('\n').filter(Boolean)
  if (bases.length !== 1) return null
  const judged = [...refs.map((r) => r.commit), bases[0]].map((commit) => readCommitSettings(commit, top))
  if (!judged.every((s) => s.ok === true && s.settings.optIn.judgeFromMain === true)) return null
  // the gate's own reader of the default refs: loaded only now, so a repo with the switch off never loads it
  const { gate, readSettings, storyOf } = await import('./approvals.mjs')
  const settings = readSettings(top)
  if (settings.error || !settings.on) return null
  const body = settings.integrationBranch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('\\{NN\\}', '([0-9]+)').replace('\\{slug\\}', '[^/]+')
  const epic = Number(new RegExp(`^${body}$`).exec(branch)?.[1] ?? storyOf(branch, top, settings)?.epic ?? NaN)
  if (!Number.isInteger(epic)) return null
  const folders = git(top, ['ls-tree', '--name-only', 'HEAD', '--', 'docs/epics/']).split('\n')
    .map((path) => path.slice('docs/epics/'.length)).filter((name) => Number(/^(\d+)-/.exec(name)?.[1]) === epic)
  if (folders.length !== 1) return null
  const verdict = gate({ repo: top, epic, folder: folders[0], transcriptPath: transcript })
  if (verdict.allowed !== true || verdict.why !== 'approved' || verdict.wordsChecked !== true) return null
  const locked = new Set([LOCK])
  for (const { commit } of refs) {
    if (git(top, ['ls-tree', '--name-only', commit, '--', LOCK]) !== '') lockPaths(git(top, ['cat-file', 'blob', `${commit}:${LOCK}`])).forEach((p) => locked.add(fold(p)))
  }
  const disk = lstatSync(join(top, LOCK), { throwIfNoEntry: false })
  if (disk) lockPaths(readFileSync(join(top, LOCK), 'utf8')).forEach((p) => locked.add(fold(p)))
  return { top, branch, epic: folders[0], judgeFiles: judged[0].settings.judgeFiles ?? [], locked }
}

/** True when `rel` is in the writable set (WRITABLE in the header), its folders and file as they must be. */
function writable(ready, rel, after) {
  if (NEVER.test(rel) || ready.locked.has(fold(rel)) || rel.split('/').some((part) => part === '' || part === '.' || part === '..')) return false
  if (rel !== SETTINGS && !(rel.endsWith('.json') && !/[*?[\]{}!]/.test(rel) && ready.judgeFiles.includes(rel))) return false
  let at = ready.top
  for (const part of rel.split('/').slice(0, -1)) {
    at = join(at, part)
    const stat = lstatSync(at, { throwIfNoEntry: false })
    if (stat && !stat.isDirectory()) return false
  }
  const stat = lstatSync(join(ready.top, rel), { throwIfNoEntry: false })
  if (!stat) return !after
  if (!stat.isFile() || stat.nlink !== 1) return false
  if (!after) return true
  JSON.parse(readFileSync(join(ready.top, rel), 'utf8'))
  return rel !== SETTINGS || readWorkTreeSettings(ready.top).ok === true
}

async function answer(ask) {
  const ready = await readyOf(ask.cwd, ask.transcript)
  if (ready === null) return {}
  const { appendRecord, FILES } = await import('./guard-records.mjs')
  const rel = typeof ask.rel === 'string' ? ask.rel : ''
  let here = false
  try {
    here = typeof ask.top === 'string' && realpathSync(ask.top) === ready.top
  } catch {
    // a folder that is not there is not this worktree
  }
  const base = { time: Date.now(), repo: ready.top, branch: ready.branch, path: here || ask.mode === 'end' ? rel : join(String(ask.top), rel) }
  let ok = false
  try {
    ok = ask.mode !== 'end' && here && writable(ready, rel, ask.mode === 'watch')
  } catch {
    // a file it cannot read is not writable
  }
  // OWN: the lock allowed it already (R13); after READY it is logged too, so the driver's push gate finds its line
  if (ask.mode === 'own') return here && appendRecord(FILES.judgeWrites, { ...base, via: 'lock', epic: ready.epic }) ? { write: true } : {}
  if (ok) return appendRecord(FILES.judgeWrites, { ...base, via: ask.mode === 'pre' ? 'lock' : 'watch', epic: ready.epic }) ? { write: true } : {}
  return appendRecord(FILES.endList, { ...base, change: String(ask.change ?? '').slice(0, CHANGE_MAX) }) ? { end: true } : {}
}

try {
  const ask = JSON.parse(readFileSync(0, 'utf8'))
  if (ask === null || typeof ask !== 'object' || !['pre', 'watch', 'end', 'own'].includes(ask.mode) || typeof ask.cwd !== 'string') throw new Error('bad input')
  process.stdout.write(JSON.stringify(await answer(ask)))
} catch {
  // nothing printed: the lock refuses as in 1.9.3
}
