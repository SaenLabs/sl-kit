#!/usr/bin/env node
// guard-records.mjs: what the per-command guards record, and the last approved verdict a slow check may use (kit 1.8.8).
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo. Node built-ins only; the core
// layer's approvals-records.mjs, approvals-transcript.mjs, approvals-exempt.mjs and require-lease.mjs, and
// approvals-git.mjs, beside it are loaded only for a stored verdict. Without this file the guards act as in 1.8.7.
// Importing it runs nothing, except in the worker it starts. A record never changes a decision: one that cannot be
// written is left out.
//
// THE RECORDS (contract C1), in the state folder (SAEN_STATE_DIR when a full path, else ~/.saen-kit), written only for
// a hook call that names its session: one JSON line per per-command guard check (command-guard.mjs's approvals check,
// pair-guard.mjs's pair check, agent-start-guard.mjs's start check) to `guard-timing.jsonl`, exactly { time, repo,
// guard, part, ms, limit, verdict } (part: the slowest; verdict: pass, refused, failed, slow, cached or override), and
// one line per refusal to `guard-refusals.jsonl`, exactly { time, repo, guard, key, ms, line, ownerOnly } (ownerOnly
// false unless the caller passes true), and `shape` (kit 1.9.2) when the caller gives one (THE SHAPE below). repo: the work tree's top folder, from its .git with no process. One write per
// line to a file opened to append, so lines written at once stay whole. Folders 0700, files 0600, this user's; a link,
// another user's file or a looser mode is not written; a file that would pass 8 MiB moves to `<name>.1` (one kept).
//
// THE PARTS. In a check's worker, watchParts() names each step as it starts: `git <verb>` (`mockups` when the git
// call names an _evidence/mockups path), `session log` (a .jsonl file open), else `records`; before the first, `start`.
// took(progress) gives the time and the slowest part: a refusal for time names it with its ms (slowLine); a check that
// passes after guard.warnAt (0.5 when not set) of its limit prints `<guard>: took <n> s of its <limit> s limit (slowest: <part> <n> s)` (warnLine).
//
// THE STORED VERDICT (the approvals check of command-guard.mjs only; never the pair rules, never an agent start).
// After a full check approves an epic (approved or bug lane), in single session mode with a transcript, the worker
// appends `{ v, time, repo, epic, folder, point, templates, key, links }` to `<state>/check-records/approvals-
// verdicts.jsonl` (the records folder the command guard keeps agents' writes out of). point: create, commit or merge,
// then story or epic. key: the SHA-256 of what the verdict reads (keyParts): repo, epic folder, gate point, kit
// version, branch templates; each default ref's commit (origin/HEAD and its target, origin/main, origin/master, local
// main and master); every local integration branch's commit; for every work tree that is not a story's (as
// approvals.mjs reads them) its branch, HEAD commit and the bytes of each docs/epics/*/README.md, and on the default
// or this epic's integration branch the names and bytes of the whole epic folder (README, BRIEF.md, stories,
// mockups); the exempt record (<state>/approvals/). links: per record the session and byte offset of the owner
// message that fits it. Nothing is stored when the epic folder is in no such work tree; a refusal is never stored.
// cachedPass(), after a check given up at 8 s where approvals-guard.mjs slowPassable says 1.8.7 would take an
// override, runs a worker with its own 1 s limit: each gate point's repo, branch and stories are read from git's files
// (no process; a switch or checkout in the text, a detached HEAD or an unreadable git folder is a miss); the newest
// line of that repo, epic and gate point must hold the key as it is now; each link must still be an owner message of
// its log (approvals-transcript.mjs ownerMessages) that passes its tests: words, date, key word, no refusal word, no
// other epic named, quoted by no other epic's record, in order. A miss refuses as in 1.8.7, where an override still
// passes. A pass is logged to guard-overrides.jsonl as `approvals cached verdict <folder>` before it passes (a log that
// fails is a miss) and prints `<guard>: slow (<n> s in <part>); used the approved verdict of <time>, nothing it reads
// has changed`. Limits: a writer with this user's rights can forge a line, but still needs a real owner message that
// fits the epic's records; the epic's and the mockups' first commit times are pinned only through the refs above.
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, renameSync, writeSync } from 'node:fs'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'

export const MAX_FILE = 8 * 1024 * 1024
export const CACHE_MS = 1000
export const FILES = Object.freeze({ timing: 'guard-timing.jsonl', refusals: 'guard-refusals.jsonl', verdicts: 'check-records/approvals-verdicts.jsonl' })
const [TAIL, MAX_LINE, MAX_FILES, MAX_BYTES] = [1024 * 1024, 2000, 5000, 512 * 1024 * 1024]
const DEFAULT_REFS = ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master']
const STORY_ID = /(?<![\d.])\d{1,4}\.\d{1,3}[a-z]?(?![\d.])/
const HEX = /^[0-9a-f]{40,64}$/
const KIT_TOP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const KEYS = ['plan', 'ui', 'ready']
const REST = 'records'
const attempt = (run, otherwise = null) => { try { return run() } catch { return otherwise } }
const uidOf = () => (typeof process.getuid === 'function' ? process.getuid() : null)
const sha = (data) => createHash('sha256').update(data).digest('hex')
const kit = (name) => import(new URL(name, import.meta.url).href)
const nowIso = () => new Date().toISOString()
let M = null // the core modules of a stored verdict, after ready()

/** Loads the modules a stored verdict needs (before keepVerdict); false when one is missing. */
export async function ready() {
  M ??= await Promise.all(['./approvals-records.mjs', './approvals-transcript.mjs', './approvals-exempt.mjs', './approvals-git.mjs'].map(kit))
    .then(([A, T, ex, G]) => ({ A, T, ex, G }), () => false)
  return M !== false
}

// ── the files ────────────────────────────────────────────────────────────────

/** The state folder: SAEN_STATE_DIR when it is a full path, else ~/.saen-kit (as run-ledger.mjs). */
export function stateDir(env = process.env) {
  const given = env.SAEN_STATE_DIR
  return typeof given === 'string' && isAbsolute(given) ? resolve(given) : join(homedir(), '.saen-kit')
}

/** Throws unless `path` is a folder of this user's alone; makes it (0700) when `create`. */
function ownFolder(path, create) {
  if (create && !lstatSync(path, { throwIfNoEntry: false })) attempt(() => mkdirSync(path, { mode: 0o700 }))
  const stat = lstatSync(path)
  if (!stat.isDirectory() || (uidOf() !== null && stat.uid !== uidOf()) || (stat.mode & 0o077) !== 0) throw new Error(`${path}: not this user's own folder`)
}

/** True when the stat is a regular file of this user's alone, with one name. */
const ownFile = (stat, uid = uidOf()) => stat.isFile() && (uid === null || stat.uid === uid) && (stat.mode & 0o077) === 0 && stat.nlink === 1

/** The path of `name` (a/b.jsonl) in the state folder, each folder checked (and made when `create`). */
function statePath(name, env, create) {
  let folder = stateDir(env)
  ownFolder(folder, create)
  const parts = name.split('/')
  for (const part of parts.slice(0, -1)) ownFolder((folder = join(folder, part)), create)
  return join(folder, parts.at(-1))
}

/** Opens a file to append (made 0600 when missing); never through a link. */
function openAppend(path) {
  const before = lstatSync(path, { throwIfNoEntry: false })
  if (before && !ownFile(before)) throw new Error(`${path}: not this user's own file`)
  const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600)
  if (ownFile(fstatSync(fd))) return fd
  closeSync(fd)
  throw new Error(`${path}: not this user's own file`)
}

/** Appends one JSON line to the state file `name`: true, or false when it cannot (never throws). */
export function appendRecord(name, value, env = process.env) {
  let fd = null
  try {
    const path = statePath(name, env, true)
    const text = Buffer.from(`${JSON.stringify(value)}\n`)
    fd = openAppend(path)
    if (fstatSync(fd).size + text.length > MAX_FILE) {
      closeSync(fd)
      fd = null
      renameSync(path, `${path}.1`)
      fd = openAppend(path)
    }
    return writeSync(fd, text) === text.length
  } catch {
    return false
  } finally {
    if (fd !== null) attempt(() => closeSync(fd))
  }
}
/** C1: one timing line of a per-command guard check. */
export const timing = ({ repo, guard, part, ms, limit, verdict }, env = process.env) =>
  appendRecord(FILES.timing, { time: nowIso(), repo: String(repo), guard, part: String(part), ms: Math.round(ms), limit, verdict }, env)

/** C1: one line of a refusal; ownerOnly is false unless the caller passes true; shape only when it is a text. */
export const refusal = ({ repo, guard, key, ms, line, ownerOnly = false, shape }, env = process.env) =>
  appendRecord(FILES.refusals, { time: nowIso(), repo: String(repo), guard, key: String(key), ms: Math.round(ms), line: String(line ?? '').slice(0, MAX_LINE), ownerOnly: ownerOnly === true, ...(typeof shape === 'string' ? { shape } : {}) }, env)

// ── the shape ────────────────────────────────────────────────────────────────
// THE SHAPE (kit 1.9.2) of a refused hook call, so that the refused shapes can be counted: never a value. A tool other
// than Bash or Monitor is its name. A command is cut into simple commands at | || & && ; and newlines, kept as they are;
// each is its program (the last part of a path, when it is 1 to 32 letters, digits or . _ + -; else its kind), for
// SHAPE_VERBS the verb (the first word after it that is not an option, and not -C's or -c's value: 1 to 32 lower-case
// letters, digits or -), then each other word as its kind: out ($(…) or backticks), var ($), flag (-), glob (* ? [ outside
// quotes), text (quoted), path (/), word; an assignment before the program is `assign`, a redirect its operator and the
// kind of its target. A heredoc (`<< …`) or a # that starts a word (`# …`) ends the shape: its text is never read. The
// verb is read only right after the program or after -C's or -c's value. At most SHAPE_MAX characters.
const SHAPE_VERBS = new Set(['git', 'gh', 'npm', 'pnpm', 'yarn', 'bun', 'docker', 'podman', 'tmux', 'systemctl', 'kubectl', 'cargo', 'go'])
const SHAPE_MAX = 300
// an operator (a redirect with its fd), else a word: quoted parts, $(…) one level deep, backticks, escapes, other text
const SHAPE_TOKEN = /\s+|(\|\||&&|[|&;\n]|\d*(?:<<<|<<|>>|&>|[<>]))|(#)|((?:'[^']*'?|"(?:\\.|[^"\\])*"?|\$\((?:[^()]|\([^()]*\))*\)?|`[^`]*`?|\\.?|[^\s|&;<>'"`\\])+)/gy
const kindOf = (w) => (/\$\(|`/.test(w) ? 'out' : /\$/.test(w.replace(/'[^']*'/g, '')) ? 'var' : /^['"]?-/.test(w) ? 'flag'
  : /[*?[]/.test(w.replace(/'[^']*'|"[^"]*"/g, '')) ? 'glob' : /['"]/.test(w) ? 'text' : w.includes('/') ? 'path' : 'word')

/** THE SHAPE of a hook input (above), or null when it names no tool. */
export function shapeOf(input) {
  const tool = input?.tool_name
  if (typeof tool !== 'string' || tool === '') return null
  const command = input?.tool_input?.command
  if ((tool !== 'Bash' && tool !== 'Monitor') || typeof command !== 'string') return tool.slice(0, 64)
  const parts = []
  let [at, skip, redirect] = ['program', false, false] // at: what the next word is (program, verb or args)
  SHAPE_TOKEN.lastIndex = 0
  for (let m; parts.join(' ').length <= SHAPE_MAX && (m = SHAPE_TOKEN.exec(command)) !== null && m[0] !== '';) {
    const [, op, hash, word] = m
    if (hash !== undefined) return [...parts, '# …'].join(' ') // a comment's text is never read
    if (op !== undefined) {
      if (/<<$/.test(op)) return [...parts, '<< …'].join(' ') // a heredoc's text is never read
      ;[at, redirect] = /[<>]/.test(op) ? [at, true] : ['program', false]
      parts.push(op === '\n' ? ';' : op)
    } else if (word === undefined) continue
    else if (redirect) parts.push(kindOf(word)), (redirect = false)
    else if (at === 'program' && /^[A-Za-z_]\w*\+?=/.test(word)) parts.push('assign')
    else if (at === 'program') {
      const name = word.slice(word.lastIndexOf('/') + 1)
      const program = /^[A-Za-z0-9._+-]{1,32}$/.test(name) ? name : kindOf(word)
      ;[at, skip] = [SHAPE_VERBS.has(program) ? 'verb' : 'args', false]
      parts.push(program)
    } else if (at === 'verb' && !skip && /^[a-z0-9][a-z0-9-]{0,31}$/.test(word)) parts.push(word), (at = 'args')
    else { // a verb only right after the program or a -C/-c value: after any other option the verb is not read
      parts.push(kindOf(word))
      if (at === 'verb') [skip, at] = /^-[Cc]$/.test(word) ? [true, 'verb'] : skip ? [false, 'verb'] : [false, 'args']
    }
  }
  const shape = parts.join(' ')
  return shape.length > SHAPE_MAX ? `${shape.slice(0, SHAPE_MAX - 2)} …` : shape
}

/** The work tree's top folder of `cwd`, from the nearest .git up (no process); cwd itself when there is none. */
export function repoOf(cwd) {
  const start = typeof cwd === 'string' && isAbsolute(cwd) ? cwd : process.cwd()
  for (let dir = start; ; dir = dirname(dir)) {
    if (lstatSync(join(dir, '.git'), { throwIfNoEntry: false })) return attempt(() => realpathSync(dir), dir)
    if (dirname(dir) === dir) return start
  }
}

// ── the parts ────────────────────────────────────────────────────────────────

/** The part a program run is: `git <verb>`, `mockups`, or the program's name. */
function partOf(file, args) {
  if (basename(String(file)) !== 'git') return basename(String(file))
  const words = Array.isArray(args) ? args.map(String) : []
  if (words.some((w) => w.includes('_evidence/mockups'))) return 'mockups'
  for (let i = 0; i < words.length; i++) {
    if (['-c', '-C', '--git-dir', '--work-tree'].includes(words[i])) i++
    else if (!words[i].startsWith('-')) return `git ${words[i]}`
  }
  return 'git'
}

/** In a check's worker: posts { guardPart, at } as each part starts (child_process and fs wrapped for timing only). */
export function watchParts(post) {
  const require = createRequire(import.meta.url)
  const [cp, fs] = [require('node:child_process'), require('node:fs')]
  const [spawn, open, close] = [cp.spawnSync, fs.openSync, fs.closeSync]
  const logs = new Set()
  const say = (part) => attempt(() => post({ guardPart: part, at: Date.now() }))
  cp.spawnSync = function spawnSync(file, args, ...rest) {
    say(partOf(file, args))
    try { return spawn.call(this, file, args, ...rest) } finally { say(REST) }
  }
  fs.openSync = function openSync(path, ...rest) {
    const fd = open.call(this, path, ...rest)
    if (/\.jsonl$/.test(String(path)) && !String(path).startsWith(stateDir())) (logs.add(fd), say('session log'))
    return fd
  }
  fs.closeSync = function closeSync(fd) {
    try { return close.call(this, fd) } finally { if (logs.delete(fd)) say(REST) }
  }
  syncBuiltinESMExports()
}

/** { ms, part, partMs } of a check's progress (runWorker's), up to now. */
export function took(progress, now = Date.now()) {
  const ms = now - (progress?.started ?? now)
  if (!progress?.seen) return { ms, part: 'start', partMs: ms }
  const parts = { ...progress.parts, [progress.part]: (progress.parts[progress.part] ?? 0) + now - progress.at }
  const [part, partMs] = Object.entries(parts).sort((a, b) => b[1] - a[1])[0]
  return { ms, part, partMs }
}

const seconds = (ms) => (ms / 1000).toFixed(1)
/** A refusal line for time, with the slowest part: `<line without its full stop> (slowest: <part> <ms> ms).` */
export const slowLine = (line, t) => `${line.replace(/\.$/, '')} (slowest: ${t.part} ${Math.round(t.partMs)} ms).`
/** guard.warnAt of the work tree's .saen/process.json (above 0, at most 1), else 0.5 (M16); warnLine: a check that
 * passed after that share of its limit, or null. */
export const warnShare = (cwd) => { const v = attempt(() => JSON.parse(textOf(join(repoOf(cwd), '.saen', 'process.json'), 1024 * 1024)))?.guard?.warnAt; return typeof v === 'number' && v > 0 && v <= 1 ? v : 0.5 }
export const warnLine = (guard, t, limit, share = warnShare()) => (t.ms > limit * share
  ? `${guard}: took ${seconds(t.ms)} s of its ${seconds(limit).replace(/\.0$/, '')} s limit (slowest: ${t.part} ${seconds(t.partMs)} s)` : null)
export const cachedLine = (guard, t, time) => // a cached pass
  `${guard}: slow (${seconds(t.partMs)} s in ${t.part}); used the approved verdict of ${time}, nothing it reads has changed`

// ── git's files, with no process ─────────────────────────────────────────────

const textOf = (path, max = 64 * 1024) => attempt(() => {
  const stat = lstatSync(path)
  return stat.isFile() && stat.size <= max ? readFileSync(path, 'utf8') : null
})

/** { top, gitDir, common } of the work tree `dir` is in, or null. */
export function gitOf(dir) {
  const top = repoOf(dir)
  const dot = join(top, '.git')
  const named = lstatSync(dot, { throwIfNoEntry: false })?.isDirectory() ? dot : /^gitdir: (.+)$/m.exec(textOf(dot) ?? '')?.[1]?.trim()
  const gitDir = named ? attempt(() => realpathSync(resolve(top, named))) : null
  if (!gitDir) return null
  const common = textOf(join(gitDir, 'commondir'))
  return { top, gitDir, common: common ? resolve(gitDir, common.trim()) : gitDir }
}

const packed = (common) => (textOf(join(common, 'packed-refs'), 64 * 1024 * 1024) ?? '').split('\n')
  .map((row) => /^([0-9a-f]{40,64}) (refs\/\S+)$/.exec(row)).filter(Boolean)

/** The commit of a ref (HEAD from gitDir, others from common), symbolic refs followed; null when none. */
function refOf(g, name, depth = 0) {
  const text = (textOf(join(name === 'HEAD' ? g.gitDir : g.common, name)) ?? '').trim()
  if (HEX.test(text)) return text
  const to = /^ref: (refs\/\S+)$/.exec(text)?.[1]
  if (to) return depth < 5 ? refOf(g, to, depth + 1) : null
  return packed(g.common).find((m) => m[2] === name)?.[1] ?? null
}

/** HEAD of a work tree: { branch, commit } (branch null when detached or unreadable). */
function headOf(g) {
  const branch = /^ref: refs\/heads\/(\S+)$/.exec((textOf(join(g.gitDir, 'HEAD')) ?? '').trim())?.[1] ?? null
  return { branch, commit: refOf(g, 'HEAD') }
}

/** Every local branch: [[name, commit]] (loose refs over packed ones), sorted. */
function branches(common) {
  const found = new Map(packed(common).filter((m) => m[2].startsWith('refs/heads/')).map((m) => [m[2].slice(11), m[1]]))
  const walk = (rel) => {
    for (const e of attempt(() => readdirSync(join(common, 'refs/heads', rel), { withFileTypes: true }), [])) {
      const name = rel ? `${rel}/${e.name}` : e.name
      const text = e.isDirectory() ? (walk(name), '') : (textOf(join(common, 'refs/heads', name)) ?? '').trim()
      if (HEX.test(text)) found.set(name, text)
    }
  }
  walk('')
  return [...found].sort()
}

/** The work trees as approvals.mjs reads them (on a branch, no story id in the folder's name): [{ path, branch, commit }]. */
function workTrees(common) {
  const all = basename(common) === '.git' ? [{ path: dirname(common), gitDir: common }] : []
  for (const name of attempt(() => readdirSync(join(common, 'worktrees')).sort(), [])) {
    const dot = (textOf(join(common, 'worktrees', name, 'gitdir')) ?? '').trim()
    if (dot) all.push({ path: dirname(dot), gitDir: join(common, 'worktrees', name) })
  }
  return all.map((t) => ({ path: t.path, ...headOf({ gitDir: t.gitDir, common }) }))
    .filter((t) => t.branch !== null && !STORY_ID.test(basename(t.path)))
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** The regex of an integration branch; with `epic` null, any epic (its number is the first group). */
const integration = (template, epic) =>
  new RegExp(`^${escape(template).replace('\\{NN\\}', epic === null ? '(\\d{1,4})' : `0*${epic}`).replace('\\{slug\\}', '[^/]+')}$`)

// ── the key ──────────────────────────────────────────────────────────────────

/** SHA-256 over the names and bytes of a folder (links by their text); null when it is missing or too big. */
function treeHash(dir) {
  const hash = createHash('sha256')
  const budget = { files: 0, bytes: 0 }
  const walk = (rel) => {
    for (const e of readdirSync(join(dir, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const name = rel ? `${rel}/${e.name}` : e.name
      if (++budget.files > MAX_FILES) throw new Error('too many files')
      if (e.isDirectory()) (hash.update(`d ${name}\0`), walk(name))
      else if (e.isSymbolicLink()) hash.update(`l ${name}\0${readlinkSync(join(dir, name))}\0`)
      else {
        const bytes = readFileSync(join(dir, name))
        if ((budget.bytes += bytes.length) > MAX_BYTES) throw new Error('too big')
        hash.update(`f ${name}\0${sha(bytes)}\0`)
      }
    }
  }
  return attempt(() => (walk(''), hash.digest('hex')))
}

const epicsIn = (path) => attempt(() => readdirSync(join(path, 'docs', 'epics')).sort(), [])
const numberOf = (name) => Number(/^(\d+)-/.exec(name)?.[1])

/** What a verdict for `epic` at gate point `point` in the repo `top` reads (THE STORED VERDICT): { key, folder,
 * copies, trees }, or null when it cannot be read with no process. */
export function keyParts({ top, epic, point, templates }, env = process.env) {
  const g = gitOf(top)
  if (!g || typeof templates?.story !== 'string' || typeof templates?.integration !== 'string') return null
  const trees = workTrees(g.common)
  const copies = trees.filter((t) => t.branch === templates.ref || integration(templates.integration, epic).test(t.branch))
  const folders = [...new Set(copies.flatMap((t) => epicsIn(t.path).filter((n) => numberOf(n) === epic)))]
  if (folders.length !== 1) return null
  const folder = folders[0]
  const epicHash = (t) => (epicsIn(t.path).includes(folder) ? treeHash(join(t.path, 'docs', 'epics', folder)) ?? false : 'none')
  const readmes = (t) => sha(epicsIn(t.path).map((n) => `${n}\0${attempt(() => sha(readFileSync(join(t.path, 'docs', 'epics', n, 'README.md'))), '-')}`).join('\n'))
  const parts = {
    v: 1, repo: attempt(() => realpathSync(top), top), epic, folder, point, templates,
    kit: attempt(() => JSON.parse(readFileSync(join(KIT_TOP, '.saen', 'process-kit.lock.json'), 'utf8')).kitVersion ?? null),
    refs: DEFAULT_REFS.map((name) => [name, refOf(g, name), (textOf(join(g.common, name)) ?? '').trim()]),
    integration: branches(g.common).filter(([name]) => integration(templates.integration, null).test(name)),
    trees: trees.map((t) => [t.path, t.branch, t.commit, readmes(t), copies.includes(t) ? epicHash(t) : null]),
    exempt: treeHash(join(stateDir(env), 'approvals')) ?? 'none',
  }
  if (parts.trees.some((t) => t[4] === false)) return null // an epic folder too big to hash
  return { key: sha(JSON.stringify(parts)), folder, copies, trees }
}

// ── the owner's messages ─────────────────────────────────────────────────────

/** The records of the epic (the first copy's README that has one) and of every other epic: { records, others } or null. */
function recordsOf(inputs, epic) {
  const read = (path, name) => attempt(() => readFileSync(join(path, 'docs', 'epics', name, 'README.md'), 'utf8'))
  const own = inputs.copies.map((t) => read(t.path, inputs.folder)).find((text) => text && M.A.hasRecord(text))
  if (!own) return null
  const others = []
  for (const t of inputs.trees) {
    for (const name of epicsIn(t.path).filter((n) => Number.isInteger(numberOf(n)) && numberOf(n) !== epic)) {
      const r = M.A.parseRecords(read(t.path, name) ?? '')
      for (const key of KEYS) if (r[key]?.words) others.push({ epic: numberOf(name), ...r[key] })
    }
  }
  return { records: M.A.parseRecords(own), others }
}

/** True when the owner message `m` of `session` fits record `key` (approvals-transcript.mjs's tests). */
function fits(m, record, key, session, epic, others) {
  const T = M.T
  if (!m || !T.wordsFit(record.words, m) || !T.dateFits(record.date, m.time) || !T.keyFits(m, key)) return false
  if (T.refusalStart(m) || T.namesOtherEpic(m, epic)) return false
  return !others.some((o) => (o.session == null || o.session === session) && T.wordsFit(o.words, m) && T.dateFits(o.date, m.time) && !T.namesOtherEpic(m, o.epic))
}

/** The owner messages that fit the records, [{ key, session, offset }]; with `links`, those same messages; null: a miss. */
function ownerLinks({ inputs, epic, transcript, g }, links = null) {
  const T = M.T
  const main = T.mainTranscript(transcript)
  const found = main && recordsOf(inputs, epic)
  if (!found) return null
  const logs = new Map()
  const out = []
  for (const key of KEYS) {
    const record = found.records[key]
    if (!record || record.notNeeded || !record.words) continue
    const session = record.session ?? T.sessionOf(main)
    const path = session === T.sessionOf(main) ? main : T.sessionPath(main, session)
    if (!path) return null
    if (!logs.has(path)) logs.set(path, T.ownerMessages(path, { ...T.SYSTEM, cacheDir: join(g.common, 'saen-approvals') }))
    const read = logs.get(path)
    const ok = (m) => fits(m, record, key, session, epic, found.others)
    const link = links?.find((l) => l.key === key)
    const m = !read.ok ? null : links ? (link?.session === session ? read.messages.find((one) => one.n === link.offset) : null) : read.messages.findLast(ok)
    if (!m || !ok(m)) return null
    out.push({ key, session, offset: m.n, time: m.time })
  }
  if (out.length === 0 || (links && links.length !== out.length)) return null
  for (let i = 1; i < out.length; i++) {
    const [a, b] = [out[i - 1], out[i]]
    if (a.session === b.session ? a.offset > b.offset : a.time >= b.time) return null // in order (R1: one message may serve two)
  }
  return out.map(({ key, session, offset }) => ({ key, session, offset }))
}

// ── the stored verdict ───────────────────────────────────────────────────────

/** The stored lines (newest last); [] for a file missing, a link, another user's, a looser mode, or lines not JSON. */
export function readVerdicts(env = process.env, uid = uidOf()) {
  let fd = null
  try {
    const path = statePath(FILES.verdicts, env, false)
    const before = lstatSync(path)
    if (!ownFile(before, uid)) return []
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    const stat = fstatSync(fd)
    if (stat.ino !== before.ino || !ownFile(stat, uid)) return []
    const from = Math.max(0, stat.size - TAIL)
    const buffer = Buffer.alloc(stat.size - from)
    readSync(fd, buffer, 0, buffer.length, from)
    const rows = buffer.toString('utf8').split('\n').slice(from > 0 ? 1 : 0)
    return rows.map((row) => attempt(() => JSON.parse(row))).filter((l) => l?.v === 1 && typeof l.key === 'string' && Array.isArray(l.links))
  } catch {
    return []
  } finally {
    if (fd !== null) attempt(() => closeSync(fd))
  }
}

/** The gate point's name: create, commit or merge, then story or epic. */
export const pointName = (point, target) =>
  `${point?.create ? 'create' : point?.branch?.verb === 'commit' ? 'commit' : 'merge'}:${target?.story ? 'story' : 'epic'}`

/** In the check's worker, after ready(): stores an approved verdict (THE STORED VERDICT). Never throws. */
export function keepVerdict({ s, target, point, transcript, why }, env = process.env) {
  try {
    if (!M || !['approved', 'bug lane'].includes(why) || typeof transcript !== 'string' || !s?.top || !s.ref?.branch) return false
    if ((s.sessions ?? []).some((one) => one.sessions?.mode !== undefined && one.sessions.mode !== 'single')) return false
    const epic = target.epic ?? Number(String(target.story).split('.')[0])
    const templates = { story: s.storyBranch, integration: s.integrationBranch, ref: s.ref.branch }
    const at = { top: s.top, epic, point: pointName(point, target), templates }
    const inputs = keyParts(at, env)
    const links = inputs && ownerLinks({ inputs, epic, transcript, g: gitOf(s.top) })
    if (!links) return false
    const line = { v: 1, time: nowIso(), repo: attempt(() => realpathSync(s.top), s.top), epic, folder: inputs.folder, point: at.point, templates, key: inputs.key, links }
    return readVerdicts(env).some((l) => l.key === line.key && JSON.stringify(l.links) === JSON.stringify(links)) || appendRecord(FILES.verdicts, line, env)
  } catch {
    return false
  }
}

/** The gate points of a slow command, [{ top, epic, point }], read from git's files with no process; null: a miss. */
function pointsOf(request, lines) {
  const out = []
  for (const g of request.gits ?? []) {
    const point = M.G.classify(g.args, g.xargs)
    if (point === null || (!point.create && !point.branch && !point.move && !point.unreadable)) continue
    if (point.move || point.unreadable || g.cwd === null) return null
    const dir = (point.dirs ?? []).reduce((at, d) => resolve(at, d), g.cwd)
    const git = gitOf(dir)
    const mine = git && lines.filter((l) => l.repo === git.top).at(-1)
    if (!mine) return null
    const ids = (name, pattern) => {
      const fit = pattern && M.ex.patternId(mine.templates.story, name)
      return fit ? [fit] : M.ex.storyIds(name).map((one) => ({ story: one.id, epic: one.epic }))
    }
    let targets
    if (point.create) targets = [...point.create.names.flatMap((n) => ids(n, true)), ...point.create.paths.flatMap((p) => ids(basename(resolve(dir, p)), false))]
    else {
      const head = headOf(git)
      if (head.branch === null) return null
      const onEpic = integration(mine.templates.integration, null).exec(head.branch)
      targets = [...ids(basename(git.top), false), ...ids(head.branch, true), ...(onEpic ? [{ epic: Number(onEpic[1]) }] : [])]
    }
    if (targets.length === 0) return null
    for (const t of targets) out.push({ top: git.top, epic: t.epic, point: pointName(point, t) })
  }
  const seen = new Set() // the folder's name and the branch name often give the same story: one point each
  const points = out.filter((p) => !seen.has(`${p.top}\0${p.epic}\0${p.point}`) && seen.add(`${p.top}\0${p.epic}\0${p.point}`))
  return points.length > 0 ? points : null
}

/** In the cached worker: { pass: [{ epic, folder, time }] } or { miss }. */
async function checkCached(request) {
  if (!(await ready())) return { miss: 'kit files' }
  const lines = readVerdicts()
  const points = pointsOf(request, lines)
  if (!points) return { miss: 'gate point' }
  const pass = []
  for (const p of points) {
    const line = lines.filter((l) => l.repo === p.top && l.epic === p.epic && l.point === p.point).at(-1)
    const inputs = line && keyParts({ top: p.top, epic: p.epic, point: p.point, templates: line.templates })
    if (!inputs || inputs.key !== line.key || inputs.folder !== line.folder) return { miss: 'key' }
    if (!ownerLinks({ inputs, epic: p.epic, transcript: request.transcriptPath, g: gitOf(p.top) }, line.links)) return { miss: 'owner message' }
    pass.push({ epic: p.epic, folder: line.folder, time: line.time })
  }
  return { pass }
}

/**
 * After a check given up: { line, folders } when every gate point has a stored approved verdict that still holds
 * (each logged first), { slow, part, ms } past `limitMs` (1 s), else null. `t`: took() of the slow check.
 */
export async function cachedPass(request, t, { guard = 'command-guard', limitMs = CACHE_MS } = {}) {
  const worker = new Worker(new URL(import.meta.url), { workerData: { cachedVerdict: request } })
  worker.unref()
  let timer
  const result = await Promise.race([
    new Promise((done) => {
      worker.once('message', done)
      worker.once('error', () => done({ miss: 'failed' }))
      worker.once('exit', () => done({ miss: 'failed' }))
    }),
    new Promise((done) => (timer = setTimeout(() => done({ slow: true }), limitMs))),
  ]).finally(() => (clearTimeout(timer), attempt(() => worker.terminate())))
  if (result.slow) return { slow: true, part: REST, ms: limitMs }
  if (!result.pass) return null
  const lease = await kit('./require-lease.mjs').catch(() => null)
  for (const one of result.pass) {
    const reason = `slow check; the approved verdict of ${one.time}, nothing it reads has changed`
    if (!lease || !(await lease.logOverride(`approvals cached verdict ${one.folder}`, reason))) return null
  }
  return { line: cachedLine(guard, t, result.pass.map((one) => one.time).sort()[0]), folders: result.pass.map((one) => one.folder) }
}

if (!isMainThread && workerData?.cachedVerdict) {
  checkCached(workerData.cachedVerdict).then((r) => parentPort.postMessage(r), () => parentPort.postMessage({ miss: 'failed' }))
}
