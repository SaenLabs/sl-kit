// session-handoff.mjs: the session guard's handoff slot (kit 1.8.2): which paths may name the handoff, the
// session's own worktree and branch, the line when the handoff names other work, and (kit 1.8.4) which handoff is
// the session's own.
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo. session-guard.mjs loads it
// (await import) only when it is a plain file beside it; a repo without it, or one that fails to load, gets the
// 1.8.1 behaviour. Importing it runs nothing. It uses Node built-ins and opt-in.mjs, runs git only to read
// (rev-parse, symbolic-ref, status) from a list of arguments and never through a shell, and writes only the marks
// of markOnce and staleOnce, beside the guard's own in <git folder>/saen-session-guard/.
//
//   PATTERNS                the two handoff paths: docs/epics/<epic>/HANDOFF.md and docs/releases/<slug>/HANDOFF.md
//   handoffPath(rel)        true when rel fits one of PATTERNS (opt-in.mjs matchesPath), is at most 512 characters
//                           and has no empty, `.` or `..` part
//   inside(root, rel)       true when no folder on the way from root to rel is a link (the real path of rel's folder
//                           is root's real path joined with it, or that folder is missing); the file itself is
//                           checked by the guard (lstat)
//   session(root, cwd)      the worktree the session works in: { top, gitDir, branch, own }. `cwd` is the hook
//                           payload's `cwd`; it counts only when it is a full path of a folder in a worktree of the
//                           same repo as root (the same git common folder), else root's own worktree stands in.
//                           own: true when it is another worktree than root's. branch: `git symbolic-ref --short`,
//                           '' when HEAD is detached. null when nothing can be read
//   changedIn(tree, since)  true when the worktree's HEAD reflog (<gitDir>/logs/HEAD) or a file its `git status` lists
//                           (at most MAX_CHANGED) is newer than since (ms); false when none is; null when unknown
//   otherWork(rel, branch)  the line below, or null. The handoff's work: `release` for docs/releases/..., `epic <n>`
//                           for docs/epics/<n>.../ (a folder whose name has no leading number: unknown). The branch's
//                           work: `release` for release/...; `epic <n>` for a part epic-<n> (feature/epic-09-y) or
//                           story/<n>.<m>;
//                           any other branch: unknown. Both known and different:
//     session-guard: the handoff names <folder>/, but this session works on <branch>; point
//     docs/epics/SESSION-ACTIVE.md at this work's handoff
//                           (one line; <branch> escaped and cut to 200 characters)
//   markOnce(ping, line)    true the first time a session holds a Stop for this line: <ping mark>.handoff (beside
//                           the guard's .ping mark of the session) is made to hold the line; false when it holds it
//                           already, when ping is null or when the mark cannot be written (then no hold)
//   chosen(root, payload, named)  THE SESSION'S HANDOFF (kit 1.8.4), for every use of the guard (the Stop hold, the
//                           reminder, the feed after a clear or a compaction, status); pair mode's pairHandoff comes
//                           first, in the guard. `named`: the pointer's `Handoff:` path, which the guard has checked
//                           already; with it, null (the guard takes it), or for an epic that is finished:
//     session-guard: the handoff <path> is of a finished epic; point docs/epics/SESSION-ACTIVE.md at this work's
//     handoff
//                           as { problem, gone: <the line> }: no hold. Without it: the epic the session's branch names
//                           (feature/epic-<n>-..., epic-<n>/..., story/<n>.<m>), else the one the deepest part of its
//                           worktree's path that names a number names (`<n>.<m>`, or `<n>-...`); a name counts when
//                           exactly one folder docs/epics/<n>-* fits (08-a fits 8). Its HANDOFF.md as { rel, path,
//                           mtimeMs }, or { problem } when it is missing or not a plain file. Never the newest handoff
//                           of any epic. No epic, or a finished one: { problem, gone: <one line>, none: true }, which
//                           holds nothing and is said only on a Stop:
//     session-guard: no epic for this session, so no handoff is checked
//     session-guard: the epic docs/epics/<folder>/ of this session is finished, so no handoff is checked
//   finished(root, folder)  true when docs/epics/<folder>/README.md or STATUS.md (plain files, their first 64 KiB) has
//                           a first `**Status**:` line whose value is Done, Merged, Released, Complete(d) or
//                           Closed, in any case, with only dates or notes in brackets after it
//   staleOnce(ping, key)    R17 (kit 1.8.2): the stale-handoff hold, once per session per handoff state. key is the
//                           handoff's path and file time; the mark is <ping mark>.stale. true: the mark did not hold
//                           key and now does (hold); false: it holds key already (no hold); null: no mark, or one
//                           that is not a plain file of at most 4096 bytes, cannot be read or cannot be written (the
//                           guard then fails open: no hold, one notice line)
import { spawnSync } from 'node:child_process'
import {
  closeSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, sep } from 'node:path'
import { SAFE_GIT, findTop, gitEnv, matchesPath } from './opt-in.mjs'

export const PATTERNS = Object.freeze(['docs/epics/*/HANDOFF.md', 'docs/releases/*/HANDOFF.md'])
const MAX_CHANGED = 2000
const GIT_MS = 3000
const SHOWN = 200
const POINTER = 'docs/epics/SESSION-ACTIVE.md'
const MAX_STATUS = 64 * 1024
const MAX_EPICS = 1000
const STATUS = /^[ \t>-]*\*\*Status\*\*:[ \t]*(.*)$/m
// one of the words and nothing else but dates and notes in brackets: "Complete plan, building" is not finished
const NOTE = String.raw`(?:[\s,;:.]*(?:\d{4}-\d{2}-\d{2}(?:[T ][\d:]{5,8}Z?)?|\([^()]*\)|\[[^\]]*\]))*`
const DONE = new RegExp(String.raw`^(?:done|merged|released|complete|completed|closed)${NOTE}[\s.]*$`, 'i')
const NONE = 'session-guard: no epic for this session, so no handoff is checked'

const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g
const printable = (text) => String(text).replace(HIDDEN, '?')

/** See the top of this file. */
export function handoffPath(rel) {
  if (typeof rel !== 'string' || rel.length > 512) return false
  if (rel.split('/').some((part) => part === '' || part === '.' || part === '..')) return false
  return rel.endsWith('/HANDOFF.md') && PATTERNS.some((pattern) => matchesPath(pattern, rel))
}

/** See the top of this file. */
export function inside(root, rel) {
  try {
    return realpathSync(join(root, dirname(rel))) === join(realpathSync(root), dirname(rel))
  } catch (error) {
    return error?.code === 'ENOENT' // no folder there: nothing on the way is a link, and the guard finds no file
  }
}

function git(top, args) {
  const ran = spawnSync('git', [...SAFE_GIT, ...args], {
    cwd: top,
    env: gitEnv({ LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }),
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 4 * 1024 * 1024,
    timeout: GIT_MS,
    encoding: 'utf8',
    shell: false,
  })
  return ran.status === 0 && !ran.error ? ran.stdout : null
}

const common = (top) =>
  attempt(() => realpathSync(git(top, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim()))

/** See the top of this file. */
export function session(root, cwd) {
  const home = findTop(root)
  if (!home.ok) return null
  let tree = home
  const folder = typeof cwd === 'string' && isAbsolute(cwd) && cwd.length <= 4096
  if (folder && attempt(() => lstatSync(cwd).isDirectory(), false)) {
    const there = findTop(cwd)
    if (there.ok && there.top !== home.top) {
      const [mine, theirs] = [common(home.top), common(there.top)]
      if (mine !== null && mine === theirs) tree = there
    }
  }
  const branch = (git(tree.top, ['symbolic-ref', '--short', '-q', 'HEAD']) ?? '').trim()
  return { top: tree.top, gitDir: tree.gitDir, branch, own: tree.top !== home.top }
}

/** See the top of this file. */
export function changedIn(tree, since) {
  const reflog = attempt(() => lstatSync(join(tree.gitDir, 'logs', 'HEAD')))
  if (reflog?.isFile() && reflog.mtimeMs > since) return true
  const listed = git(tree.top, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'])
  if (listed === null) return null
  for (const entry of listed.split('\0').slice(0, MAX_CHANGED)) {
    if (entry.length < 4) continue
    const info = attempt(() => lstatSync(join(tree.top, entry.slice(3)))) // a deleted file has no time
    if (info !== null && info.mtimeMs > since) return true
  }
  return false
}

const handoffWork = (rel) => {
  if (rel.startsWith('docs/releases/')) return 'release'
  const number = /^docs\/epics\/(\d{1,6})(?!\d)/.exec(rel)?.[1]
  return number === undefined ? null : `epic ${Number(number)}`
}
const branchEpic = (branch) =>
  /(?:^|\/)epic-(\d{1,6})(?!\d)/.exec(branch)?.[1] ?? /^story\/(\d{1,6})\./.exec(branch)?.[1]
const branchWork = (branch) => {
  if (branch.startsWith('release/')) return 'release'
  const number = branchEpic(branch)
  return number === undefined ? null : `epic ${Number(number)}`
}

/** See the top of this file. */
export function otherWork(rel, branch) {
  if (typeof rel !== 'string' || typeof branch !== 'string' || branch === '') return null
  const [named, mine] = [handoffWork(rel), branchWork(branch)]
  if (named === null || mine === null || named === mine) return null
  const shown = printable(branch).slice(0, SHOWN)
  const work = `${printable(dirname(rel))}/`
  return `session-guard: the handoff names ${work}, but this session works on ${shown}; ` +
    `point ${POINTER} at this work's handoff`
}

/** session(root, payload.cwd) for the hook's payload (the one field of it this file reads). */
export const sessionOf = (root, payload) => session(root, payload?.cwd)

/** See the top of this file. */
export function markOnce(ping, line) {
  if (typeof ping !== 'string' || !ping.endsWith('.ping')) return false
  const mark = `${ping.slice(0, -'.ping'.length)}.handoff`
  const info = attempt(() => lstatSync(mark))
  if (info !== null && (!info.isFile() || info.size > 4096 || readFileSync(mark, 'utf8') === line)) return false
  return attempt(() => {
    mkdirSync(dirname(mark), { recursive: true, mode: 0o700 })
    writeFileSync(`${mark}.${process.pid}.tmp`, line, { mode: 0o600 })
    renameSync(`${mark}.${process.pid}.tmp`, mark)
    return true
  }, false)
}

/** See the top of this file. */
export function staleOnce(ping, key) {
  if (typeof ping !== 'string' || !ping.endsWith('.ping') || typeof key !== 'string') return null
  const mark = `${ping.slice(0, -'.ping'.length)}.stale`
  let info = null
  try {
    info = lstatSync(mark)
  } catch (error) {
    if (error?.code !== 'ENOENT') return null
  }
  if (info !== null) {
    if (!info.isFile() || info.size > 4096) return null
    const held = attempt(() => readFileSync(mark, 'utf8'))
    if (held === null) return null
    if (held === key) return false
  }
  return attempt(() => {
    mkdirSync(dirname(mark), { recursive: true, mode: 0o700 })
    writeFileSync(`${mark}.${process.pid}.tmp`, key, { mode: 0o600 })
    renameSync(`${mark}.${process.pid}.tmp`, mark)
    return true
  })
}

/** The first MAX_STATUS bytes of a plain file (never a link) as text, or null. */
function head(path) {
  let fd
  try {
    if (!lstatSync(path).isFile()) return null
    fd = openSync(path, 'r')
    const buffer = Buffer.alloc(MAX_STATUS)
    return buffer.subarray(0, readSync(fd, buffer, 0, MAX_STATUS, 0)).toString('utf8')
  } catch {
    return null
  } finally {
    if (fd !== undefined) attempt(() => closeSync(fd))
  }
}

/** See the top of this file. */
export function finished(root, folder) {
  return ['README.md', 'STATUS.md'].some((name) => {
    const value = STATUS.exec(head(join(root, 'docs', 'epics', folder, name)) ?? '')?.[1]
    return value !== undefined && DONE.test(value.replace(/^[\s*_`]+|[\s*_`]+$/g, ''))
  })
}

/** The one folder docs/epics/<n>-* for the number n, or null when none or more than one fits. */
function epicFolder(root, n) {
  const all = attempt(() => readdirSync(join(root, 'docs', 'epics'), { withFileTypes: true }), []).slice(0, MAX_EPICS)
  const fits = all.filter((entry) => entry.isDirectory() && Number(/^(\d{1,6})-/.exec(entry.name)?.[1]) === Number(n))
  return fits.length === 1 ? fits[0].name : null
}

/** The number the deepest part of a path that names one names: `<n>.<m>` or `<n>-...`. */
const pathEpic = (path) =>
  String(path).split(sep).reverse().map((part) => /^(\d{1,6})(?:\.\d{1,6}(?![^-])|-)/.exec(part)?.[1]).find(Boolean)

/** See the top of this file. */
export function chosen(root, payload, named) {
  const gone = (line, none = false) => ({ problem: line.slice('session-guard: '.length), gone: line, none })
  if (named !== undefined) {
    const folder = /^docs\/epics\/([^/]+)\/HANDOFF\.md$/.exec(named)?.[1]
    if (folder === undefined || !finished(root, folder)) return null
    const line = `session-guard: the handoff ${printable(named)} is of a finished epic; `
    return gone(`${line}point ${POINTER} at this work's handoff`)
  }
  const here = sessionOf(root, payload)
  for (const n of [branchEpic(here?.branch ?? ''), pathEpic(here?.top ?? '')]) {
    const folder = n === undefined ? null : epicFolder(root, n)
    if (folder === null) continue
    if (finished(root, folder)) {
      const line = `session-guard: the epic docs/epics/${printable(folder)}/ of this session is finished`
      return gone(`${line}, so no handoff is checked`, true)
    }
    const rel = `docs/epics/${folder}/HANDOFF.md`
    const info = handoffPath(rel) && inside(root, rel) ? attempt(() => lstatSync(join(root, rel))) : null
    if (info?.isFile() !== true) return { problem: `the handoff ${printable(rel)} is missing or not a plain file` }
    return { rel, path: join(root, rel), mtimeMs: info.mtimeMs }
  }
  return gone(NONE, true)
}
