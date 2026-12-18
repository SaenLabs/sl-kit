// judge-writes.mjs: which judge files an agent may write after an epic's Ready record (story 115.1), and the record of
// each such write the agent lock allowed (kit 1.9.5 fix round: security review M1 and L3).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins,
// check-records.mjs, opt-in.mjs and run-ledger.mjs. Importing it runs nothing; the system argument of each function is
// for tests. The guard layer's agent-lock-ready.mjs writes the record and judges a write by writable(); drive.mjs's gate
// step and push read both through lockFacts() (drive-steps.mjs lockAllowed).
//
// WRITABLE, an ALLOW-LIST: writable(rel, { judgeFiles, locked }) is true only for `rel` (relative to the work tree's
// top: no empty, `.` or `..` part, no `\`, no glob character) that is `.saen/process.json`, or a plain JSON data record:
// a path the first default ref's committed judgeFiles names as it is, ending in `.json`, with no part that starts with
// a dot (.mcp.json, .vscode/, .devcontainer/ ...) and not named as a file a tool runs commands or loads code from
// (RUNS: package.json, composer.json, deno.json, tsconfig*.json, devcontainer.json, tasks.json, launch.json,
// babel.config.json, jest.config.json, angular.json, firebase.json, rush.json, workspace.json, nx.json, turbo.json ...).
// Never, whatever judgeFiles says: NEVER (a path under .claude/, .github/, .git/ or .husky/, any letter case; a hooks
// configuration: package.json, package-lock.json, lefthook, husky, lint-staged and simple-git-hooks JSON files), the
// kit lock, a path `locked` holds (letter case folded: the kit lock's list of a default ref or of the work tree).
//
// THE RECORD: one line per allowed write in `check-records/judge-writes.jsonl` of the state folder (SAEN_STATE_DIR
// when a full path, else ~/.saen-kit): the folder the command guard keeps agents' writes out of, written through
// check-records.mjs appendChained (its lock, size limit and `prev` chain), exactly { time (ms), repo (the work tree's
// top folder), branch, path, via: lock|watch, epic }. A line of the 1.9.4 file `guard-judge-writes.jsonl` (the state
// folder's root, which no guard keeps) is never read.
//   appendWrite(record, system)  adds one; throws why it cannot
//   readWrites(state)            the records ([] when there are none or the chain is broken); state: run-ledger.mjs's
//   lockFacts(top, git, state)   what drive.mjs judges a lock write by: { records, trees (the real paths of the repo's
//                                work trees: a record of another repo never counts), writable(path) (WRITABLE with
//                                the default refs' judgeFiles and kit locks) }. git(args) -> { code, text } in `top`
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { appendChained, chained, SYSTEM as RECORDS } from './check-records.mjs'
import { readCommitSettings } from './opt-in.mjs'

export const [SETTINGS, LOCK, STORE] = ['.saen/process.json', '.saen/process-kit.lock.json', 'check-records/judge-writes.jsonl']
export const NEVER = /^\.(claude|github|git|husky)\/|(^|\/)(package(-lock)?\.json|\.?lefthook\.json|\.huskyrc\.json|\.lintstagedrc\.json|\.?simple-git-hooks\.json)$/i
const RUNS = /(^|\/)(composer|deno|tsconfig[^/]*|jsconfig|devcontainer|tasks|launch|lerna|turbo|nx|project|vercel|now|renovate|biome|bower|app|manifest|nodemon|babel\.config|jest\.config|angular|firebase|rush|workspace|cypress|nest-cli|capacitor\.config|wrangler)\.json$/i
const KEYS = ['time', 'repo', 'branch', 'path', 'via', 'epic']
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const fold = (text) => text.toLowerCase()

/** WRITABLE (see the top of this file). */
export function writable(rel, { judgeFiles = [], locked = new Set() } = {}) {
  if (typeof rel !== 'string' || rel === '' || /[\\*?[\]{}!]/.test(rel) || rel.split('/').some((part) => part === '' || part === '.' || part === '..')) return false
  if (NEVER.test(rel) || fold(rel) === LOCK || locked.has(fold(rel))) return false
  if (rel === SETTINGS) return true
  return rel.endsWith('.json') && judgeFiles.includes(rel) && !rel.split('/').some((part) => part.startsWith('.')) && !RUNS.test(rel)
}

/** True when `value` is a record line's shape (THE RECORD). */
export const isWrite = (value) => value !== null && typeof value === 'object' && Object.keys(value).sort().join() === [...KEYS].sort().join() &&
  Number.isFinite(value.time) && ['repo', 'branch', 'path', 'epic'].every((key) => typeof value[key] === 'string') && ['lock', 'watch'].includes(value.via)

/** Adds a record (THE RECORD); throws why it cannot. */
export function appendWrite(record, system = RECORDS) {
  if (!isWrite(record)) throw new Error('not a judge write record')
  return appendChained(record, system, STORE, isWrite)
}

/** The records, oldest first; [] when there are none or the chain is broken. */
export const readWrites = (state) => attempt(() => chained(state, STORE, isWrite).map((one) => one.record), [])

/** The default refs that resolve: origin/HEAD's target, origin/main, origin/master; else local main and master. */
function defaultCommits(git) {
  const head = git(['symbolic-ref', '-q', 'refs/remotes/origin/HEAD']).text?.trim() ?? ''
  const resolved = (refs) => [...new Set(refs)].map((ref) => git(['rev-parse', '--verify', '-q', `${ref}^{commit}`])).filter((r) => r.code === 0).map((r) => r.text.trim())
  const remote = resolved([...(/^refs\/remotes\/origin\/\S+$/.test(head) ? [head] : []), 'refs/remotes/origin/main', 'refs/remotes/origin/master'])
  return remote.length > 0 ? remote : resolved(['refs/heads/main', 'refs/heads/master'])
}

/** What drive.mjs judges a lock write by (see the top of this file). */
export function lockFacts(top, git, state) {
  const commits = defaultCommits(git)
  const first = commits.length > 0 ? readCommitSettings(commits[0], top) : { ok: false }
  const judgeFiles = first.ok ? first.settings.judgeFiles ?? [] : []
  const locked = new Set([LOCK])
  const add = (text) => attempt(() => Object.keys(JSON.parse(text).files).forEach((path) => locked.add(fold(path))))
  for (const commit of commits) {
    const blob = git(['cat-file', 'blob', `${commit}:${LOCK}`])
    if (blob.code === 0) add(blob.text)
  }
  add(attempt(() => readFileSync(join(top, LOCK), 'utf8'), '{}'))
  const listed = git(['worktree', 'list', '--porcelain'])
  const trees = listed.code === 0 ? listed.text.split('\n').filter((line) => line.startsWith('worktree ')).map((line) => attempt(() => realpathSync(line.slice(9)), line.slice(9))) : []
  return { records: readWrites(state), trees, writable: (path) => writable(path, { judgeFiles, locked }) }
}
