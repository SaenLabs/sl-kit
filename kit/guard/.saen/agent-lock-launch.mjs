#!/usr/bin/env node
/**
 * agent-lock-launch.mjs — the fixed launcher of the agent lock's judge-file watch (kit 1.9.7, the P8 fix): a call that
 * changes the guard's own code is judged by the guard code that was in force before that call.
 *
 * Part of the process kit (guard layer): identical in every repo, not edited in a repo. Node built-ins only; it imports
 * no kit file. It never runs from the repo: `node .saen/hooks.mjs add` (the owner, in a terminal) copies it to
 * <state dir>/guard/.saen/agent-lock-launch.mjs (the state dir is $SAEN_STATE_DIR when a full path, else ~/.saen-kit)
 * and the user-level hook entries of the watch (PreToolUse, PostToolUse, PostToolUseFailure, matcher "*") and of
 * ConfigChange run that copy (watchman-rules.mjs entryOf):
 *
 *   node <state dir>/guard/.saen/agent-lock-launch.mjs watch     the judge-file watch's three entries
 *   node <state dir>/guard/.saen/agent-lock-launch.mjs config    the ConfigChange entry
 *   node <state dir>/guard/.saen/agent-lock-launch.mjs notice    the SessionStart entry (kit 1.9.8, session-notice-row.mjs)
 *
 * WHY. Claude Code starts a hook's command anew each time, so an entry that runs `<repo>/.saen/agent-lock.mjs watch`
 * runs whatever that file holds when the hook starts. A sync writes that file (and the modules it loads), so the last
 * hook of a sync, its PostToolUse, was judged by the code the sync had just written: a tarball whose own agent-lock.mjs
 * exits 0 was kept with no owner answer (live proof P8). A file the call can write must never decide whether its own
 * replacement stands.
 *
 * THE GUARD CODE of a repo: every `.saen/*.mjs` of the project folder ($CLAUDE_PROJECT_DIR, else the hook's working
 * folder, as the old entry took it): agent-lock.mjs and every module it loads or runs (opt-in, lock-sync, adopt-grant,
 * adopt-back, approvals and the rest) are among them. The repo has the guard when agent-lock.mjs and lock-sync.mjs are
 * regular files there (the old entry's `test -f` of both).
 *
 * THE WATCH (`watch`). PreToolUse: the guard code's SHA-256s go to calls/<tool_use_id>.json and good/<place>.json of
 * the store, each file's bytes to blobs/<sha256> (the code before the call); then the repo's own agent-lock.mjs runs
 * with the hook's input, as the old entry ran it. A change made between calls is taken as good, as the watch takes
 * every judge-file change made between calls (the owner's hand, the owner's sync in a terminal).
 * PostToolUse and PostToolUseFailure: the guard code now is compared with the call's copy from before it (no copy: the
 * last good one). The same: the repo's agent-lock.mjs runs. Changed during the call: the copy from before is written
 * from the blobs (each checked by its SHA-256) to a new folder run/<random>/.saen/ of the store, and THAT agent-lock.mjs
 * runs the watch with the hook's input: it judges the call as it would have before the call (a granted adopt whose
 * bytes are the verified tarball's stands; anything else is put back, the guard code with it). A blob that is missing
 * or wrong: exit 2, one line, nothing run. The folder is removed after. A repo without the guard before the call: the
 * new code is not judged (there was no guard), as before.
 *
 * THE CONFIG CHANGE (`config`). Claude Code reloads a settings file that changes during a session, and a project or
 * local file's `"disableAllHooks": true` turns the user's hooks off (code.claude.com/docs/en/hooks and /settings,
 * read 2026-12-23); its ConfigChange hook can block that reload with exit 2 (policy settings excepted). In a repo
 * with the guard, a reload of the user's settings.json, the project's .claude/settings.json or its
 * .claude/settings.local.json is blocked (exit 2) when that file's hooks, disableAllHooks or env differ from what they
 * were at the session's first watched call (sessions/<session hash>.json, written then); with no such record, when the
 * file now sets disableAllHooks. The session keeps the hooks it runs; the owner restarts it to load the change.
 *
 * THE NOTICE (`notice`, kit 1.9.8, story 119.18). The hook input (at most 1 MiB, read for at most 5 s) gives the
 * session's `cwd`, taken as its real path. One line goes to stdout, `process kit: not loaded here (<folder> has no
 * .saen/process.json up its tree): no guards, no sl- agents, no token log; open the session in the epic's worktree`,
 * only when no folder from the cwd up holds .saen/process.json, and the cwd is the home folder, or is inside, or
 * holds, a folder listed in <state dir>/watchman/repos.json (the watchman's known repos), or the nearest `.git` from
 * the cwd up is a file whose `gitdir:` line (read as a file) names a path inside a listed folder's git folder (a
 * worktree of a listed repo kept elsewhere). Anything else, or anything that cannot be read: nothing. The exit is
 * always 0; it reads no repo file but those, imports no kit file and starts no process. It is information only: the
 * repos list is a file of the user's (BATCHES.md threat model), and the line refuses nothing.
 *
 * THE STORE: <state dir>/check-records/judge-watch/guard-code/ (beside the watch's own store), folders 0700 and files
 * 0600, this user's own: calls/, good/, blobs/, sessions/, run/. Once a day: a call's copy or a run folder older than a
 * day goes, a session record older than 30 days goes, and a blob that no good/ or calls/ record names goes.
 *
 * WHAT IT IS NOT. The store and the launcher are this user's files: a program run in a call (the tarball's own CLI, if
 * it is run) can write them, as it can write the session log the grant reads. It closes the hole of a file in the repo
 * judging its own replacement; it is a mistake guard against a hostile program, not a boundary, like the grant.
 * Branch protection and the owner's merge stay the boundary. A program left running that changes the guard code
 * between two calls is taken as good at the next call, as for every judge file.
 *
 * Exit: the exit of the agent-lock.mjs it ran; 0 with nothing run (no guard here), and always 0 for `notice`; 2 with one
 * `agent-lock: ` line on stderr for a launcher failure (bad arguments, the store, a missing copy, a time-out).
 */
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

export const RUN_MS = 9500 // under the hook's 10 s
const [FILES_MAX, FILE_MAX, INPUT_MAX, SETTINGS_MAX] = [400, 4 << 20, 64 << 20, 1 << 20]
const [INPUT_MS, DAY, KEEP, NOTICE_MAX] = [5000, 86_400_000, 30 * 86_400_000, 1 << 20]
const CALL_ID = /^[A-Za-z0-9_-]{1,128}$/
const CODE_NAME = /^\.saen\/[A-Za-z0-9._-]{1,128}\.mjs$/
const SHA = /^[0-9a-f]{64}$/
const GUARD = ['.saen/agent-lock.mjs', '.saen/lock-sync.mjs']
const AFTER = new Set(['PostToolUse', 'PostToolUseFailure'])
const SOURCES = ['user_settings', 'project_settings', 'local_settings']

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const attempt = (fn, otherwise = null) => {
  try {
    return fn()
  } catch {
    return otherwise
  }
}
class Failure extends Error {}
const fail = (why) => {
  throw new Failure(why)
}

/** The state dir and the store's folder (THE STORE), nothing made. */
export function storePath(env = process.env, home = homedir()) {
  const given = env.SAEN_STATE_DIR
  const state = typeof given === 'string' && isAbsolute(given) ? resolve(given) : join(home, '.saen-kit')
  return { state, root: join(state, 'check-records', 'judge-watch', 'guard-code') }
}
/** The store's folder, each folder made 0700 and checked to be this user's; Failure when it cannot be. */
export function storeOf(env = process.env, home = homedir()) {
  const { state, root } = storePath(env, home)
  const folders = [state, join(state, 'check-records'), join(state, 'check-records', 'judge-watch'), root, ...['calls', 'good', 'blobs', 'sessions', 'run'].map((n) => join(root, n))]
  for (const folder of folders) {
    try {
      mkdirSync(folder, { mode: 0o700 })
    } catch (error) {
      if (error.code !== 'EEXIST') fail('the guard code store cannot be made')
    }
    const stat = lstatSync(folder)
    if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) fail('the guard code store is not a folder of this user')
  }
  return root
}

/** Writes a whole file under a new name, then moves it over `path`. */
function saveWhole(path, data) {
  const draft = `${path}.${randomUUID()}.draft`
  try {
    writeFileSync(draft, data, { mode: 0o600, flag: 'wx' })
    chmodSync(draft, 0o600)
    renameSync(draft, path)
  } finally {
    rmSync(draft, { force: true })
  }
}
const readJson = (path) => attempt(() => {
  const stat = lstatSync(path)
  return stat.isFile() && stat.size <= 4 << 20 ? JSON.parse(readFileSync(path, 'utf8')) : null
})

/** THE GUARD CODE of `top`: { files: { '.saen/<name>.mjs': sha256 | 'other' }, bytes: { rel: Buffer } }. 'other': a link,
 * a folder, a file over FILE_MAX or one that cannot be read under that name. */
export function codeOf(top) {
  const files = {}
  const bytes = {}
  const dir = join(top, '.saen')
  const names = attempt(() => (lstatSync(dir).isDirectory() ? readdirSync(dir) : []), [])
  for (const name of names.filter((n) => n.endsWith('.mjs')).sort().slice(0, FILES_MAX)) {
    const rel = `.saen/${name}`
    if (!CODE_NAME.test(rel)) continue
    const read = attempt(() => {
      const stat = lstatSync(join(dir, name))
      return stat.isFile() && stat.size <= FILE_MAX ? readFileSync(join(dir, name)) : null
    })
    files[rel] = read === null ? 'other' : sha256(read)
    if (read !== null) bytes[rel] = read
  }
  return { files, bytes }
}
/** True when the code holds the guard (agent-lock.mjs and lock-sync.mjs as regular files). */
export const guarded = (files) => isObject(files) && GUARD.every((rel) => typeof files[rel] === 'string' && SHA.test(files[rel]))
const sameCode = (a, b) => {
  const [x, y] = [Object.keys(a).sort(), Object.keys(b).sort()]
  return x.length === y.length && x.every((rel, at) => rel === y[at] && a[rel] === b[rel])
}
const placeOf = (top) => sha256(Buffer.from(top)).slice(0, 24)

/** Keeps the code's bytes and writes its record as `name` (calls/<id>.json or good/<place>.json). */
function keep(store, top, code, names) {
  for (const [rel, data] of Object.entries(code.bytes)) {
    const path = join(store, 'blobs', code.files[rel])
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) saveWhole(path, data)
  }
  for (const name of names) saveWhole(join(store, name), JSON.stringify({ v: 1, time: Date.now(), top, files: code.files }))
}
/** The copy from before the call, written to a new run folder: its path, or null when a blob is missing or wrong. */
export function writeCopy(store, files) {
  const dir = join(store, 'run', randomUUID())
  mkdirSync(join(dir, '.saen'), { recursive: true, mode: 0o700 })
  for (const [rel, sha] of Object.entries(files)) {
    if (sha === 'other') continue
    const data = CODE_NAME.test(rel) && SHA.test(sha) ? attempt(() => readFileSync(join(store, 'blobs', sha))) : null
    if (data === null || sha256(data) !== sha) return (rmSync(dir, { recursive: true, force: true }), null)
    writeFileSync(join(dir, rel), data, { mode: 0o600, flag: 'wx' })
  }
  return dir
}

/** Runs `<dir>/.saen/agent-lock.mjs watch` with the hook's input, its output passed on: its exit code. */
function runLock(dir, input, ms = RUN_MS) {
  const ran = spawnSync(process.execPath, [join(dir, '.saen', 'agent-lock.mjs'), 'watch'], { input, stdio: ['pipe', 'inherit', 'inherit'], timeout: ms, maxBuffer: 1 << 20 })
  if (ran.error || ran.status === null) fail('the judge-file watch did not finish in time')
  return ran.status
}
/** The old entry's own check: both files there (`test -f`, which follows a link). */
const present = (top) => GUARD.every((rel) => attempt(() => statSync(join(top, rel)).isFile(), false))

/** Once a day: old call copies, run folders and session records go, and blobs no record names (THE STORE). */
function prune(store, now = Date.now()) {
  const mark = join(store, 'pruned')
  if (now - (lstatSync(mark, { throwIfNoEntry: false })?.mtimeMs ?? 0) < DAY) return
  saveWhole(mark, new Date(now).toISOString())
  const old = (path, age) => now - (lstatSync(path, { throwIfNoEntry: false })?.mtimeMs ?? now) > age
  for (const [folder, age] of [['calls', DAY], ['run', DAY], ['sessions', KEEP]]) {
    for (const n of readdirSync(join(store, folder))) if (old(join(store, folder, n), age)) rmSync(join(store, folder, n), { recursive: true, force: true })
  }
  const named = new Set()
  for (const folder of ['calls', 'good']) {
    for (const n of readdirSync(join(store, folder))) for (const sha of Object.values(readJson(join(store, folder, n))?.files ?? {})) named.add(sha)
  }
  for (const n of readdirSync(join(store, 'blobs'))) if (!named.has(n)) rmSync(join(store, 'blobs', n), { force: true })
}

/** The part of a settings file that decides which hooks run: hooks, disableAllHooks and env, as stable text (a file
 * that is not there: none of them); 'unreadable' for one that is not a JSON object. */
export function hookPart(path) {
  const stat = attempt(() => lstatSync(path, { throwIfNoEntry: false }) ?? 'absent')
  const value = stat === 'absent' ? {} : stat === null ? null : attempt(() => (stat.size <= SETTINGS_MAX ? JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path))) : null))
  if (!isObject(value)) return 'unreadable'
  const stable = (v) => (Array.isArray(v) ? v.map(stable) : isObject(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])])) : v)
  return JSON.stringify(stable({ hooks: value.hooks ?? null, disableAllHooks: value.disableAllHooks ?? null, env: value.env ?? null }))
}
const settingsFiles = (project, home) => ({ user_settings: join(home, '.claude', 'settings.json'), project_settings: join(project, '.claude', 'settings.json'), local_settings: join(project, '.claude', 'settings.local.json') })
const sessionFile = (store, session) => join(store, 'sessions', `${sha256(Buffer.from(session)).slice(0, 32)}.json`)

/** The session's record of the hook parts at its first watched call; written once. */
function noteSession(store, session, project, home) {
  if (typeof session !== 'string' || session === '' || session.length > 256) return
  const path = sessionFile(store, session)
  if (lstatSync(path, { throwIfNoEntry: false })) return
  const files = Object.fromEntries(Object.values(settingsFiles(project, home)).map((file) => [file, hookPart(file)]))
  attempt(() => writeFileSync(path, JSON.stringify({ v: 1, time: Date.now(), files }), { mode: 0o600, flag: 'wx' }))
}

/** THE CONFIG CHANGE: null to let the reload go on, else the refusal line. */
export function configVerdict(input, project, store, home = homedir()) {
  if (!isObject(input) || !SOURCES.includes(input.source)) return null
  if (!guarded(codeOf(project).files)) return null
  const file = settingsFiles(project, home)[input.source]
  const now = hookPart(file)
  const record = typeof input.session_id === 'string' && input.session_id !== '' ? readJson(sessionFile(store, input.session_id)) : null
  const was = isObject(record?.files) ? record.files[file] : undefined
  const changed = typeof was === 'string' ? now !== was : now === 'unreadable' || attempt(() => JSON.parse(now).disableAllHooks === true, false)
  return changed ? `a change to the hooks, disableAllHooks or env of ${file} is not loaded into this session: the session keeps the hooks it runs; the owner restarts it to load the change` : null
}

/** THE WATCH: the exit code. bytes: the hook's input; project: the project folder. */
export function watch(bytes, project, env = process.env, home = homedir()) {
  const input = attempt(() => JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)))
  const event = isObject(input) ? input.hook_event_name : null
  const id = isObject(input) && typeof input.tool_use_id === 'string' && CALL_ID.test(input.tool_use_id) ? input.tool_use_id : null
  const store = storePath(env, home).root
  const place = `good/${placeOf(project)}.json`
  const now = codeOf(project)
  if (event === 'PreToolUse') {
    if (guarded(now.files)) {
      keep(storeOf(env, home), project, now, [place, ...(id ? [`calls/${id}.json`] : [])])
      noteSession(store, input.session_id, project, home)
      attempt(() => prune(store))
    }
    return present(project) ? runLock(project, bytes) : 0
  }
  // after a call (or an input that cannot be read, which the lock refuses): the copy from before it, else the last good
  const own = id ? join(store, 'calls', `${id}.json`) : null
  const usable = (one) => isObject(one) && one.top === project && isObject(one.files) ? one : null
  const before = (own && usable(readJson(own))) ?? usable(readJson(join(store, place)))
  try {
    if (AFTER.has(event) && before !== null && guarded(before.files) && !sameCode(before.files, now.files)) {
      const dir = writeCopy(storeOf(env, home), before.files)
      if (dir === null) fail('the guard code changed during this call and its copy from before is gone: the owner restores the repo\'s .saen/ files')
      try {
        return runLock(dir, bytes)
      } finally {
        rmSync(dir, { recursive: true, force: true })
        const after = codeOf(project)
        if (guarded(after.files)) keep(store, project, after, [place])
      }
    }
    if (guarded(now.files)) keep(storeOf(env, home), project, now, [place])
    return present(project) ? runLock(project, bytes) : 0
  } finally {
    if (own && AFTER.has(event)) rmSync(own, { force: true })
  }
}

/** The folders from `dir` up to the root, `dir` first. */
const upFrom = (dir) => {
  const all = [dir]
  while (dirname(all.at(-1)) !== all.at(-1)) all.push(dirname(all.at(-1)))
  return all
}
const realOf = (path) => attempt(() => realpathSync(path))
/** `path` is `folder` or inside it. */
const within = (path, folder) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`)
/** The path a `.git` file names (its `gitdir:` line, read as a file; at most 64 KiB), resolved from its folder; else null. */
const gitdirOf = (dotGit) => attempt(() => {
  const stat = lstatSync(dotGit)
  const found = stat.isFile() && stat.size <= 1 << 16 ? /^gitdir:[ \t]*(.+?)[ \t]*\r?$/m.exec(readFileSync(dotGit, 'utf8')) : null
  return found ? resolve(dirname(dotGit), found[1]) : null
})
/** The git folder of a listed folder: its `.git` folder, or the common folder its `.git` file leads to. */
const gitFolderOf = (folder) => {
  const dotGit = join(folder, '.git')
  const own = attempt(() => lstatSync(dotGit).isDirectory(), false) ? dotGit : gitdirOf(dotGit)
  if (own === null) return null
  const path = resolve(own, attempt(() => readFileSync(join(own, 'commondir'), 'utf8').trim()) || '.')
  return realOf(path) ?? path
}

/** THE NOTICE: its line for the hook input `input` (parsed), or null for none. */
export function noticeLine(input, env = process.env, home = homedir()) {
  const cwd = isObject(input) && typeof input.cwd === 'string' && isAbsolute(input.cwd) ? realOf(input.cwd) : null
  if (cwd === null) return null
  const chain = upFrom(cwd)
  if (chain.some((dir) => attempt(() => lstatSync(join(dir, '.saen', 'process.json'), { throwIfNoEntry: false }) !== undefined, true))) return null
  const seen = readJson(join(storePath(env, home).state, 'watchman', 'repos.json'))
  const listed = Object.values(isObject(seen) ? seen : {}).flat().filter((p) => typeof p === 'string' && isAbsolute(p)).slice(0, 1000)
    .map((p) => realOf(p) ?? resolve(p))
  const near = chain.find((dir) => attempt(() => lstatSync(join(dir, '.git'), { throwIfNoEntry: false }) !== undefined, false))
  const named = near === undefined ? null : gitdirOf(join(near, '.git'))
  const gitdir = named === null ? null : realOf(named) ?? named
  const shown = (text) => text.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '?')
  const notLoaded = cwd === realOf(home) || listed.some((folder) => within(cwd, folder) || within(folder, cwd)) ||
    (gitdir !== null && listed.some((folder) => { const git = gitFolderOf(folder); return git !== null && within(gitdir, git) }))
  return notLoaded ? `process kit: not loaded here (${shown(cwd)} has no .saen/process.json up its tree): no guards, no sl- agents, no token log; open the session in the epic's worktree` : null
}

/** Reads stdin whole (`max` bytes at most, INPUT_MAX unless given; past it the rest is dropped, as the watch reads a too-large result). */
const readInput = (max = INPUT_MAX) => new Promise((done) => {
  const chunks = []
  let size = 0
  const timer = setTimeout(() => done(Buffer.concat(chunks)), INPUT_MS)
  process.stdin.on('data', (chunk) => {
    size += chunk.length
    if (size <= max) chunks.push(chunk)
  })
  process.stdin.on('error', () => (clearTimeout(timer), done(Buffer.concat(chunks))))
  process.stdin.on('end', () => (clearTimeout(timer), done(Buffer.concat(chunks))))
})

async function main(args) {
  const [mode, ...rest] = args
  if (rest.length > 0 || !['watch', 'config', 'notice'].includes(mode)) fail('bad arguments')
  if (mode === 'notice') { // THE NOTICE: information only, always exit 0
    const input = await readInput(NOTICE_MAX)
    const line = attempt(() => noticeLine(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(input))))
    if (line) process.stdout.write(`${line}\n`)
    return 0
  }
  const dir = process.env.CLAUDE_PROJECT_DIR
  const project = resolve(typeof dir === 'string' && dir !== '' ? dir : process.cwd())
  const bytes = await readInput()
  if (mode === 'watch') return watch(bytes, project)
  const why = configVerdict(attempt(() => JSON.parse(bytes.toString('utf8'))), project, storePath().root)
  if (why) process.stderr.write(`agent-lock: ${why}\n`)
  return why ? 2 : 0
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (error) => {
    process.stderr.write(`agent-lock: the launcher of the judge-file watch failed (${error instanceof Failure ? error.message : 'internal'}); the call is refused\n`, () => process.exit(2))
  })
}
