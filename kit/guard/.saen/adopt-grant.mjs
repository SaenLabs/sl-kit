#!/usr/bin/env node
/**
 * adopt-grant.mjs — may an agent's sync of a released kit tarball stand, after the owner granted that adopt once?
 * (kit 1.9.7, story 118.11)
 *
 * Part of the process kit (guard layer): identical in every repo, not edited in a repo. Node built-ins and git; the
 * core layer's approvals-transcript.mjs, check-records.mjs and run-ledger.mjs (beside it in .saen/) are loaded only to
 * judge, so the CLI can import readTarball from the kit folder. Importing it runs nothing. agent-lock.mjs imports it in its judge-file watch (`watch` mode only) for two things:
 *   machinePlaces()  the machine files the watch keeps as judge files (for story 118.12): /etc/saen-kit/machine.json
 *                    and ~/.config/saen-kit/machine.json; a change made during an agent's call is put back.
 *   adopt(...)       for a call that changed the kit lock and whose command names `--tarball`: runs this file as a
 *                    script, with ADOPT_MS to answer, and gives 'integration' (every change stands, as for a sync of
 *                    the committed kit source) only when it prints `adopt`; 'refused' on a refusal, a failure or a
 *                    time-out, once it has put every changed path back (THE PUT-BACK); null for any other call
 *                    (lock-sync.mjs judges it, as before).
 *   resume(...)      in each PreToolUse of the watch, before a change is taken as good: the put-back of a refused adopt
 *                    whose hook was killed mid-way (THE PUT-BACK).
 * The CLI (`saenlabs-kit sync --tarball <file>`) reads the tarball with readTarball, so both read it alike.
 *
 * THE BYTES RULE (the safety). The change stands only when it is what a sync of that one tarball writes, judged as
 * lock-sync.mjs's matchesSource judges a sync of the committed kit source, with the tarball as the source:
 *   - the tarball is the one file the command names after `--tarball` (a plain path, relative to the call's cwd), a
 *     regular file and no link, read whole in memory; its SHA-256 is the one the owner typed (THE GRANT). That typed
 *     sha256 is the only trust anchor: never the tarball's own word, node_modules, `--kit`, or a file in the repo or the
 *     state folder;
 *   - only gzip'd tar entries under `package/` are read; a link, a device, a GNU or global header, a path that is
 *     absolute, holds `..` or lies outside `package/`, an entry given twice, or a bad checksum refuses the tarball; only
 *     files under `package/kit/` are a source, as kit.json there lists them (layer/path); nothing else is ever written;
 *   - the command holds no `--force` and no `--kit`; the kit's version is the granted one and above the old lock's;
 *   - the new lock: kitVersion the tarball's; layers the old lock's and .saen/process.json's; every other key as
 *     before; files exactly the paths of those layers less `exclude`, each with the tarball's hash;
 *   - each changed path: never .saen/process.json; under .claude/ only the kit's own (.claude/skills/sl-*,
 *     .claude/agents/sl-*); a file now holds the tarball's bytes for that path; a path gone is one the tarball's
 *     kit.json retires; what it held before was nothing or the old lock's bytes (an edit or the repo's own file is
 *     only written over with --force); no link or folder before or after;
 *   - on disk, every path of the new lock is a regular file, reached with no link, that holds the tarball's bytes.
 *
 * THE GRANT (a mistake guard, not a boundary). The owner's own answer in the session log (approvals-transcript.mjs
 * ownerMessages, on the main session's log): only a question-box answer counts, so assistant text, a sidechain or
 * subagent line, a peer or task-notification message, a driver's log and an answer with no matching question never
 * do. The answer starts `adopt kit X.Y.Z` and holds exactly one sha256 (64 hex), which the question box (its
 * questions, headers and options) does not hold: the owner typed it. It is at most 24 h old; the answer line's cwd is
 * in the same repo (git's common folder) as the worktree synced; it was not used before (THE RECORD): one repo, one
 * version, one sha, once (and the version rule above refuses that version again once the lock holds it). The log is the user's file: any program of
 * this user, an agent's shell among them, can write a line that looks like the owner's, and the bytes rule then holds
 * to that line's sha. So the grant stops mistakes, not a determined agent; branch protection and the owner's merge
 * stay the boundary (an adopt is a commit the owner reviews).
 *
 * THE RECORD: before `adopt` is printed, one line per write (the lock among them) in check-records/kit-adopt.jsonl of
 * the state folder (SAEN_STATE_DIR when a full path, else ~/.saen-kit), through check-records.mjs appendChained:
 * exactly { v: 1, time (ms), repo (git's common folder), top, path, sha256 (null: removed), version, tarball (its
 * sha256), session, answer (the answer line's byte offset) }. A record that cannot be written, or a broken chain,
 * refuses. The watch's own changes.jsonl line for these files reads as for a committed source sync. Why a judged
 * adopt was refused goes to kit-adopt-refusals.jsonl in the state folder ({ time, top, why }), for the owner.
 *
 * THE TIME. ADOPT_MS (4 s) is the most the watch waits, so it still puts files back inside the hook's 10 s; a
 * time-out refuses (one that comes after the records were written still puts the change back, and the grant is
 * spent: the owner grants again). The tarball's file hashes are kept in this process by the tarball's sha256 (readTarball), never in
 * a file: a cache file in the state folder would be a file an agent can write, so a trust anchor.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

export const ADOPT_MS = 4000
export const STORE = 'check-records/kit-adopt.jsonl'
const LOCK = '.saen/process-kit.lock.json'
const SETTINGS = '.saen/process.json'
const KIT_CLAUDE = /^\.claude\/(skills|agents)\/sl-/
const [TARBALL_MAX, UNPACKED_MAX, ENTRIES_MAX, FILE_MAX, LINE_MAX] = [64 << 20, 256 << 20, 20000, 1 << 20, 4 << 20]
const [DAY, SKEW] = [86_400_000, 300_000]
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const SHA = /(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/g
const PART = /^[A-Za-z0-9._@+-]+$/
const KEYS = ['v', 'time', 'repo', 'top', 'path', 'sha256', 'version', 'tarball', 'session', 'answer']

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const no = (why) => ({ ok: false, why })
const safeRel = (p) => typeof p === 'string' && p !== '' && !p.startsWith('/') && !/[\\\0]/.test(p) && p.split('/').every((x) => x !== '' && x !== '.' && x !== '..')
/** A path a kit may ship or retire: kit-rules.mjs's portable path, and never .git/, the settings or the lock. */
const kitPath = (p) => safeRel(p) && p.split('/').every((x) => PART.test(x)) && !/^\.git(\/|$)|^\.saen\/(process\.json|process-kit\.lock\.json)$/i.test(p)

/** The machine files the watch keeps (for 118.12), as watch places of agent-lock.mjs. */
export function machinePlaces(home = homedir(), etc = '/etc/saen-kit') {
  const place = (top) => ({ top, files: ['machine.json'], settings: () => false, owns: () => false, onBranch: () => false })
  return [place(etc), place(join(home, '.config', 'saen-kit'))]
}

// ── the tarball ─────────────────────────────────────────────────────────────

const unpacked = new Map() // the tarball's sha256 -> what readTarball gives (THE TIME)

/** The kit in a gzip'd tarball: { sha, version, raw (kit.json), layers: Map(name -> paths), retired: Set,
 * files: Map('layer/path' -> { bytes, hash: 'sha256-…' }) }. Throws Error(why) for any tarball it refuses. */
export function readTarball(bytes) {
  const sha = sha256(bytes)
  if (!unpacked.has(sha)) unpacked.set(sha, unpack(bytes, sha))
  return unpacked.get(sha)
}

const fail = (why) => {
  throw new Error(why)
}
/** A NUL-ended text field of a tar header. */
const field = (head, at, length) => {
  const end = head.subarray(at, at + length).indexOf(0)
  return head.subarray(at, end === -1 ? at + length : at + end).toString('utf8')
}
/** An octal number field; a base-256 or bad one refuses. */
function octal(head, at, length) {
  const text = field(head, at, length).replace(/^ +| +$/g, '')
  if (head[at] & 0x80 || !/^[0-7]{1,12}$/.test(text)) fail('has a header number it cannot read')
  return parseInt(text, 8)
}
const checksum = (head) => head.reduce((sum, b, i) => sum + (i >= 148 && i < 156 ? 32 : b), 0)

/** The `path` of a pax header; a `size` or `linkpath` in it refuses. */
function paxPath(data) {
  let path = null
  for (let at = 0, text = data.toString('utf8'); at < text.length; ) {
    const m = /^(\d+) ([^=]+)=/.exec(text.slice(at))
    const length = m ? Number(m[1]) : 0
    if (!m || length <= 0 || at + length > text.length || text[at + length - 1] !== '\n') fail('has a pax header it cannot read')
    const value = text.slice(at + m[0].length, at + length - 1)
    if (m[2] === 'size' || m[2] === 'linkpath') fail('has a pax header with a size or a link')
    if (m[2] === 'path') path = value
    at += length
  }
  return path
}

function unpack(bytes, sha) {
  if (bytes.length > TARBALL_MAX) fail('is over 64 MiB')
  let tar
  try {
    tar = gunzipSync(bytes, { maxOutputLength: UNPACKED_MAX })
  } catch {
    fail('is not gzip data, or is over 256 MiB unpacked')
  }
  const entries = new Map()
  let pax = null
  for (let at = 0, count = 0; ; ) {
    if (at + 512 > tar.length) fail('ends before its end block')
    const head = tar.subarray(at, at + 512)
    if (head.every((b) => b === 0)) break
    if (++count > ENTRIES_MAX) fail('has too many entries')
    if (checksum(head) !== octal(head, 148, 8)) fail('has a header with a wrong checksum')
    const [size, type] = [octal(head, 124, 12), head[156] === 0 ? '0' : String.fromCharCode(head[156])]
    const body = at + 512
    at = body + Math.ceil(size / 512) * 512
    if (at > tar.length) fail('has an entry that runs past its end')
    if (type === 'x') {
      if (pax !== null) fail('has two pax headers in a row')
      pax = paxPath(tar.subarray(body, body + size)) ?? ''
      continue
    }
    const prefix = field(head, 257, 6).startsWith('ustar') ? field(head, 345, 155) : ''
    const name = pax || (prefix ? `${prefix}/${field(head, 0, 100)}` : field(head, 0, 100))
    pax = null
    const path = type === '5' ? name.replace(/\/$/, '') : name
    if (!safeRel(path) || (path !== 'package' && !path.startsWith('package/'))) fail(`has a path outside package/: ${JSON.stringify(path.slice(0, 200))}`)
    if (type === '5') continue
    if (type !== '0') fail(`has a link or a special file: ${JSON.stringify(path.slice(0, 200))}`)
    if (entries.has(path)) fail(`holds ${JSON.stringify(path.slice(0, 200))} twice`)
    entries.set(path, tar.subarray(body, body + size))
  }
  if (pax !== null) fail('ends with a pax header')
  const json = entries.get('package/kit/kit.json')
  if (!json) fail('has no package/kit/kit.json')
  let raw
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json))
  } catch {
    fail("has a kit.json that is not JSON")
  }
  if (!isObject(raw) || raw.schemaVersion !== 1 || !VERSION.test(raw.kitVersion) || !isObject(raw.layers)) fail('has a kit.json of another shape')
  const [layers, files, seen] = [new Map(), new Map(), new Set()]
  for (const [name, layer] of Object.entries(raw.layers)) {
    if (!/^[a-z][a-z0-9-]*$/.test(name) || !Array.isArray(layer?.files)) fail('has a kit.json of another shape')
    for (const path of layer.files) {
      if (!kitPath(path) || seen.has(String(path).toLowerCase())) fail(`lists a path it refuses: ${JSON.stringify(String(path).slice(0, 200))}`)
      seen.add(path.toLowerCase())
      const data = entries.get(`package/kit/${name}/${path}`)
      if (data === undefined) fail(`lists ${name}/${path}, which it does not hold`)
      files.set(`${name}/${path}`, { bytes: Buffer.from(data), hash: `sha256-${sha256(data)}` })
    }
    layers.set(name, [...layer.files])
  }
  const retired = raw.retired ?? []
  if (!Array.isArray(retired) || !retired.every(kitPath)) fail('has a kit.json of another shape')
  return Object.freeze({ sha, version: raw.kitVersion, raw, layers, retired: new Set(retired), files })
}

// ── the grant ───────────────────────────────────────────────────────────────

/** git with no GIT_* variable of the caller (one can name another repo) and opt-in.mjs's SAFE_GIT. */
function git(cwd, args) {
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))), LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' }
  const r = spawnSync('git', ['--no-replace-objects', '-c', 'safe.bareRepository=explicit', ...args], { cwd, env, encoding: 'utf8', timeout: 2000 })
  if (r.error || r.status !== 0) throw new Error('git failed')
  return r.stdout.replace(/\n$/, '')
}
/** The repo of a folder: git's common folder, links resolved; null when there is none. */
export function repoOf(folder) {
  try {
    return realpathSync(resolve(folder, git(folder, ['rev-parse', '--path-format=absolute', '--git-common-dir'])))
  } catch {
    return null
  }
}

/** { version, sha } of an answer that grants an adopt, or null (THE GRANT). */
export function grantOf(text, normalise) {
  const said = normalise(text)
  const named = /^adopt kit (\d+\.\d+\.\d+)(?![\d.]*\d)/.exec(said)
  const shas = said.match(SHA) ?? []
  return named && shas.length === 1 ? { version: named[1], sha: shas[0] } : null
}

/** The whole line of the log that starts at byte `n`, parsed; null when it cannot be read. */
function lineAt(path, n) {
  let fd = null
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    if (!fstatSync(fd).isFile()) return null
    const before = Buffer.alloc(1)
    if (n > 0 && (readSync(fd, before, 0, 1, n - 1) !== 1 || before[0] !== 10)) return null
    const buffer = Buffer.alloc(LINE_MAX + 1)
    const got = readSync(fd, buffer, 0, buffer.length, n)
    const end = buffer.subarray(0, got).indexOf(10)
    return end === -1 ? null : JSON.parse(buffer.subarray(0, end).toString('utf8'))
  } catch {
    return null
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

/** The owner's grant of the tarball `sha` for the repo `repo`: { ok, grant: { version, sha, session, answer } } or
 * { ok: false, why } (THE GRANT). `now` in ms. */
export async function findGrant({ transcript, repo, sha, now }) {
  const T = await import('./approvals-transcript.mjs')
  const main = T.mainTranscript(transcript)
  if (main === null || !isAbsolute(main)) return no('the call has no session log')
  const got = T.ownerMessages(main, { ...T.SYSTEM, since: now - DAY })
  if (!got.ok) return no(`the owner's answers cannot be read (${got.why})`)
  const grants = got.messages
    .filter((m) => m.kind === 'answer' && m.time >= now - DAY && m.time <= now + SKEW)
    .map((m) => ({ ...grantOf(m.text, T.normalise), n: m.n }))
    .filter((g) => g.sha !== undefined)
  if (grants.length === 0) return no('no answer of the owner in the last 24 h grants an adopt')
  const grant = grants.findLast((g) => g.sha === sha)
  if (grant === undefined) return no("no answer of the owner names this tarball's sha256")
  const line = lineAt(main, grant.n)
  const box = Array.isArray(line?.toolUseResult?.questions) ? JSON.stringify(line.toolUseResult.questions).toLowerCase() : null
  if (box === null) return no('the answer has no question box to compare with')
  if (box.includes(sha)) return no('the sha256 is in the question box: the owner types it')
  if (typeof line.cwd !== 'string' || !isAbsolute(line.cwd) || repoOf(line.cwd) !== repo) return no("the answer is another repo's session")
  return { ok: true, grant: { version: grant.version, sha, session: T.sessionOf(main), answer: grant.n } }
}

// ── the result ──────────────────────────────────────────────────────────────

/** A regular file's bytes (never through a link at its last part), or null. */
function readRegular(path, max) {
  try {
    const stat = lstatSync(path)
    return stat.isFile() && stat.size <= max ? readFileSync(path) : null
  } catch {
    return null
  }
}
function newer(a, b) {
  const [x, y] = [VERSION.exec(a), VERSION.exec(b)]
  if (!x || !y) return false
  for (let i = 1; i <= 3; i++) if (Number(x[i]) !== Number(y[i])) return Number(x[i]) > Number(y[i])
  return false
}
const json = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const rest = ({ files, kitVersion, layers, ...others }) => Object.entries(others).sort(([a], [b]) => (a < b ? -1 : 1))

/** The paths the tarball's sync writes, with their hashes: Map(path -> 'sha256-…'), or null for a layer it lacks. */
function wantedOf(kit, layers, exclude) {
  const out = new Map()
  for (const layer of layers) {
    if (!kit.layers.has(layer)) return null
    for (const path of kit.layers.get(layer)) if (!exclude.has(path)) out.set(path, kit.files.get(`${layer}/${path}`).hash)
  }
  return out
}

/** The judgement: { ok: true, grant, kit, repo, writes: [{ path, sha256 }] } or { ok: false, why }. Input: { top,
 * transcript, command, cwd, oldLock, lock, changed: [{ path, before: { kind, sha }, after: { kind, sha } }] }. */
export async function judge(input, now = Date.now()) {
  const { top, transcript, command, cwd, oldLock, lock, changed } = isObject(input) ? input : {}
  if (![top, cwd].every((p) => typeof p === 'string' && isAbsolute(p)) || typeof command !== 'string' || !Array.isArray(changed)) return no('the input is not one it judges')
  if (/(?:^|[\s;&|(])--(?:force|kit)(?=[=\s;&|)]|$)/.test(command)) return no('the command holds --force or --kit')
  const named = [...command.matchAll(/(?:^|\s)--tarball(?:=|\s+)(\S+)/g)].map((m) => m[1])
  if (named.length !== 1 || !/^[A-Za-z0-9._@+/-]+$/.test(named[0])) return no('the command does not name one tarball as a plain path')
  const bytes = readRegular(resolve(cwd, named[0]), TARBALL_MAX)
  if (bytes === null) return no('the tarball is not a regular file under 64 MiB')
  const repo = repoOf(top)
  if (repo === null) return no('the worktree is in no repo')
  const found = await findGrant({ transcript, repo, sha: sha256(bytes), now })
  if (!found.ok) return found
  let kit
  try {
    kit = readTarball(bytes)
  } catch (error) {
    return no(`the tarball ${error.message}`)
  }
  const [was, is, config] = [json(oldLock), json(lock), json(readRegular(join(top, SETTINGS), FILE_MAX))]
  if (![was, is, config].every(isObject) || !isObject(was.files) || !isObject(is.files) || !Array.isArray(config.layers)) return no('a lock or the settings cannot be read')
  if (kit.version !== found.grant.version) return no(`the tarball is kit ${kit.version}, not the kit ${found.grant.version} the owner named`)
  if (!newer(kit.version, was.kitVersion)) return no(`kit ${kit.version} is not above the lock's ${was.kitVersion}`)
  if (is.kitVersion !== kit.version || !same(is.layers, was.layers) || !same(is.layers, config.layers) || !same(rest(was), rest(is))) return no('the new lock differs from the old one in more than its kit')
  const exclude = new Set((Array.isArray(config.exclude) ? config.exclude : []).map((e) => e?.path))
  const wanted = wantedOf(kit, is.layers, exclude)
  if (wanted === null || Object.keys(is.files).length !== wanted.size || [...wanted].some(([p, h]) => !Object.hasOwn(is.files, p) || is.files[p] !== h)) return no("the new lock's files are not the tarball's")
  const writes = []
  for (const { path, before, after } of changed) {
    const folded = String(path).toLowerCase()
    if (!isObject(before) || !isObject(after) || [before.kind, after.kind].includes('other')) return no(`${path} is a link or a folder`)
    if (path !== LOCK && (folded === SETTINGS || (folded.startsWith('.claude/') && !KIT_CLAUDE.test(path)))) return no(`${path} is never synced`)
    if (after.kind === 'file' && path !== LOCK && wanted.get(path) !== `sha256-${after.sha}`) return no(`${path} does not hold the tarball's bytes`)
    if (after.kind !== 'file' && (path === LOCK || wanted.has(path) || !kit.retired.has(path))) return no(`${path} is gone, and the tarball does not retire it`)
    if (before.kind === 'file' && path !== LOCK && (!Object.hasOwn(was.files, path) || was.files[path] !== `sha256-${before.sha}`)) return no(`${path} was edited or is the repo's own: only --force writes over it`)
    writes.push({ path, sha256: after.kind === 'file' ? after.sha : null })
  }
  const realTop = realpathSync(top)
  for (const [path, hash] of wanted) {
    const abs = join(realTop, path)
    const real = (() => { try { return realpathSync(abs) } catch { return null } })()
    const data = real === abs ? readRegular(abs, TARBALL_MAX) : null
    if (data === null || `sha256-${sha256(data)}` !== hash) return no(`${path} on disk is not the tarball's`)
  }
  return { ok: true, grant: found.grant, kit, repo, writes }
}

// ── the record and the run ──────────────────────────────────────────────────

const isRecord = (r) => isObject(r) && Object.keys(r).sort().join() === [...KEYS].sort().join() && r.v === 1 && Number.isFinite(r.time) &&
  ['repo', 'top', 'path', 'version', 'tarball', 'session'].every((k) => typeof r[k] === 'string') && (r.sha256 === null || typeof r.sha256 === 'string') && Number.isSafeInteger(r.answer)

/** Judges, checks the grant was not used, and writes the records: true only when the change may stand. */
export async function decide(input, now = Date.now()) {
  const verdict = await judge(input, now)
  if (!verdict.ok) return verdict
  const { appendChained, chained, SYSTEM } = await import('./check-records.mjs')
  const { openState } = await import('./run-ledger.mjs')
  const { grant, repo } = verdict
  const used = chained(openState(SYSTEM), STORE, isRecord).some(({ record: r }) => r.session === grant.session && r.answer === grant.answer)
  if (used) return no('this grant was used before')
  for (const write of verdict.writes) {
    appendChained({ v: 1, time: now, repo, top: input.top, path: write.path, sha256: write.sha256, version: grant.version, tarball: grant.sha, session: grant.session, answer: grant.answer }, SYSTEM, STORE, isRecord)
  }
  return { ok: true }
}

/** For agent-lock.mjs's watch (see the top of this file): null, 'refused' (every change was put back: THE PUT-BACK) or
 * 'integration'. */
export function adopt(store, place, files, now, changed, run, ms = ADOPT_MS) {
  if (typeof run?.command !== 'string' || !/--tarball/.test(run.command)) return null
  let ok = false
  try {
    const old = readRegular(join(store.root, 'blobs', String(files[LOCK]?.sha)), FILE_MAX * 16)
    if (old !== null && sha256(old) === files[LOCK].sha && now[LOCK]?.kind === 'file') {
      const pick = (e) => ({ kind: e?.kind ?? 'absent', sha: e?.sha ?? null })
      const input = { top: place.top, transcript: run.transcript, command: run.command, cwd: run.cwd, oldLock: old.toString('utf8'), lock: now[LOCK].bytes.toString('utf8'), changed: changed.map((path) => ({ path, before: pick(files[path]), after: pick(now[path]) })) }
      const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { input: JSON.stringify(input), encoding: 'utf8', timeout: ms })
      ok = !r.error && r.status === 0 && r.stdout === 'adopt'
    }
  } catch {
    // a failure refuses
  }
  if (ok) return 'integration'
  try {
    hold(store, place, files, now, changed)
    resume(store, place, false)
  } catch {
    // no list could be written: the watch's own put-back of each path still runs
  }
  return 'refused'
}

// ── the put-back ────────────────────────────────────────────────────────────
// THE PUT-BACK (final review #7). A refused adopt puts every path the call changed back at once, here, with no spawn
// and no per-path judging, before the watch logs anything: the hook's 10 s are not spent one path at a time. First the
// list goes to adopt-pending/<place>.json in the watch's store (hold): each path, what it held before the call (kind,
// sha, mode; its bytes are the store's blob) and what the refused call left there. Then each path is put back, and the
// list is removed (resume). A hook killed between the two leaves the list, and the next call's PreToolUse (agent-lock.mjs
// watchBefore calls resume before it takes anything as good) puts the paths back first: the tarball's bytes are never
// taken as good; there each path put back gets a changes.jsonl line. A path that no longer holds what the refused call
// left (changed since) is left as it is.

const pendingOf = (store, top) => join(store.root, 'adopt-pending', `${sha256(Buffer.from(String(top))).slice(0, 24)}.json`)
const entry = (e) => ({ kind: e?.kind ?? 'absent', sha: typeof e?.sha === 'string' ? e.sha : null, mode: Number.isInteger(e?.mode) ? e.mode & 0o777 : 0o644 })
function saveAs(path, data, mode) {
  const draft = `${path}.${process.pid}.${Date.now()}.draft`
  try {
    writeFileSync(draft, data, { mode, flag: 'wx' })
    chmodSync(draft, mode)
    renameSync(draft, path)
  } finally {
    rmSync(draft, { force: true })
  }
}

/** Writes the list of a refused call's paths (THE PUT-BACK) for `place`. files: before the call; now: after it. */
export function hold(store, place, files, now, changed) {
  const list = changed.map((path) => ({ path, before: entry(files[path]), after: entry(now[path]) }))
  mkdirSync(join(store.root, 'adopt-pending'), { recursive: true, mode: 0o700 })
  saveAs(pendingOf(store, place.top), JSON.stringify({ v: 1, top: place.top, list }), 0o600)
}

/** Puts back the paths of a held list for `place` (THE PUT-BACK) and removes the list: the paths put back. log: a
 * changes.jsonl line for each (adopt's own put-back is logged by the watch). */
export function resume(store, place, log = true) {
  const file = pendingOf(store, place.top)
  const held = json(readRegular(file, FILE_MAX * 16)?.toString('utf8') ?? 'null')
  if (!isObject(held) || held.top !== place.top || !Array.isArray(held.list)) return []
  const back = []
  for (const { path, before, after } of held.list.filter((one) => isObject(one) && safeRel(one.path) && isObject(one.before) && isObject(one.after))) {
    try {
      const abs = join(place.top, path)
      const stat = lstatSync(abs, { throwIfNoEntry: false })
      const left = stat === undefined ? 'absent' : stat.isFile() ? sha256(readFileSync(abs)) : null
      if (left === null || left !== (after.kind === 'file' ? after.sha : after.kind === 'absent' ? 'absent' : undefined)) continue
      const bytes = before.kind === 'file' ? readRegular(join(store.root, 'blobs', String(before.sha)), TARBALL_MAX) : null
      if (before.kind === 'file' ? bytes === null || sha256(bytes) !== before.sha : before.kind !== 'absent') continue
      rmSync(abs, { force: true })
      if (bytes !== null) mkdirSync(dirname(abs), { recursive: true }), saveAs(abs, bytes, before.mode)
      back.push(path)
      const line = { time: new Date().toISOString(), top: place.top, path, before: before.sha ?? before.kind, after: after.sha ?? after.kind, when: 'before a call', done: 'put back: a refused adopt the hook did not finish' }
      if (log) appendFileSync(join(store.root, 'changes.jsonl'), `${JSON.stringify(line)}\n`, { mode: 0o600 })
    } catch {
      // a path that cannot be put back: the watch reports it
    }
  }
  try {
    rmSync(file, { force: true })
  } catch {
    // the list stays; a path put back no longer holds what the refused call left, so it is not put back again
  }
  return back
}

const isMain = () => {
  try {
    return typeof process.argv[1] === 'string' && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}
if (isMain()) {
  let why = 'the judge failed'
  let top = null
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'))
    top = typeof input?.top === 'string' ? input.top : null
    const result = await decide(input)
    why = result.ok ? null : result.why
    if (result.ok) process.stdout.write('adopt')
  } catch {
    // nothing printed: the watch puts the change back
  }
  if (why !== null) {
    try {
      // why the change was put back, for the owner (THE RECORD's folder holds the writes; this file only the why)
      const { appendLine, openState, SYSTEM } = await import('./run-ledger.mjs')
      appendLine(openState(SYSTEM), 'kit-adopt-refusals.jsonl', { time: Date.now(), top, why })
    } catch {
      // the refusal stands without its line
    }
  }
}
