// approvals-transcript.mjs: reads the owner's own messages from a Claude Code session log, for approvals.mjs.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It reads the log in place and
// never copies its text anywhere.
//
// OWNER MESSAGES. A line of the log counts only when it parses as an object with `type: "user"`, `isSidechain` not
// true, no `agentId`, `isMeta` not true, `isCompactSummary` not true, an `origin` that is absent or of kind `human`,
// and either:
//   typed    `origin.kind === "human"`; its text is `message.content` when that is text, else its `text` parts
//            joined by line breaks;
//   answer   `toolUseResult.answers` is an object and a `tool_result` part of the line answers an `AskUserQuestion`
//            `tool_use` of an earlier `type: "assistant"` line that is not a sidechain. Each answer that is text is
//            one message, and its key is the question.
// Nothing else is the owner's: assistant text, other tool results, a peer message or a task notification
// (`origin.kind` `peer`, `task-notification`), a line with no origin that is no answer, a sidechain line. This shape
// was read from Claude Code's logs (2.1.331 and 2.1.332); it is not a documented contract.
//
// THE FILE. Only a regular file of this user (never a link), read to its last line break (L14: a line still being
// written is left for the next read), in pieces of 1 MiB, however long; a line over 4 MiB is skipped. After each
// `maxRead` bytes (256 MiB) the offsets reached are saved, so a read cut short goes on next time.
//
// THE CACHE (`system.cacheDir`, null for none): `<cacheDir>/<session>.json`, folder 0700 and file 0600, holds
// `{ dev, ino, size, mark, offsets }`: the byte offsets of the candidate lines, the size read to, and `mark`, a SHA-256
// of the first and the last 4 KiB before that size; never any text. A changed dev or ino, a smaller size, a mark the
// log no longer gives, or another shape reads the log from 0. Every line at a cached offset is tested again when used,
// so a forged offset counts for nothing.
//
// WHICH MESSAGE FITS A RECORD (R7). Its words are in the message (wordsFit) and its date is within a day of it
// (dateFits); the message or the question it answers holds the record's key (keyFits); it does not start with a refusal
// (refusalStart); it names no other epic (namesOtherEpic); it is not older than the epic folder's first commit; no
// other epic's README quotes it. With the records in order, each message comes after the one before it: later in the
// log in one session, later in time across two. Of the messages that keep it, a record takes the first, or the newest
// that is a question-box answer or whose whole text is the record's words, the last record first (kit 1.8.5): asking
// again repairs a record, and a typed message that only quotes the words moves no time. Plan and Ready share a message
// only with no screens (R1). Each answer of one question box is a message of its own, with its own key (kit 1.8.4).
//
// WHICH LOG. `sessions.mode` "single": the caller's log, or another one a record names, found as by hand (kit 1.8.5:
// session-roles.mjs findSessionLog, every folder of this repo's worktrees): found twice, in another repo's folder or
// a link is a refusal. Only when the caller's log is outside ~/.claude/projects and the named one is not found there
// is it read beside the caller's. "pair": the lead's, by the rules of approvals-sessions.mjs; a message another epic's
// README quotes then fits no record, whichever sessions the two records name (a forked log repeats the first's lines).
// When the kit lock (the work tree's or a default branch's) lists a script of the pair rules and it cannot be loaded,
// nothing is approved in either mode.
// BY HAND (kit 1.8.4: `tsys.find`, no transcript): the log a record names, else `tsys.caller`'s; unread: UNCHECKED.
//
// Exports, beside those explained where they stand: ownerMessages(path, system) -> { ok: true, messages: [{ n, time,
// text, kind, question? }] } or { ok: false, why } (n is the line's byte offset, so messages are in log order; time is
// in ms); checkWords (the records' messages, for approvals.mjs). Importing this file runs nothing.
import { spawnSync } from 'node:child_process'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { gitEnv, SAFE_GIT } from './opt-in.mjs'

/** The pair rules, or null when approvals-sessions.mjs or session-roles.mjs cannot be loaded (unloaded() below). */
const PAIR = await import('./approvals-sessions.mjs').catch(() => null)
const ROLES = await import('./session-roles.mjs').catch(() => null)
const LOADED = ['.saen/approvals-sessions.mjs', '.saen/session-roles.mjs']
const BESIDE = ['.saen/sessions.mjs', '.saen/pair-guard.mjs']
const LOCK = '.saen/process-kit.lock.json'
const LOCK_REFS = ['remotes/origin/HEAD', 'remotes/origin/main', 'remotes/origin/master', 'heads/main', 'heads/master']

export const MAX_READ = 256 * 1024 * 1024
export const MAX_LINE = 4 * 1024 * 1024
const CHUNK = 1024 * 1024
const FIRST_READ = 64 * 1024 // a candidate line is read this far first (L13)
const [MAX_CACHE, MARK, DAY] = [16 * 1024 * 1024, 4096, 86_400_000]
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const NEWLINE = 0x0a
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g // eslint-disable-line no-control-regex
/** The records' names. */
export const TITLE = Object.freeze({ plan: 'Plan approved', ui: 'UI approved', ready: 'Ready to implement' })
const PRIOR = { plan: 'before the plan approval', ui: 'before the UI approval' }
const NO_OWNER = 'no owner message found; if Claude Code changed its log format, use the override'
export const UNCHECKED = "the owner's words were not checked ("

/** A text as it may be printed: a control or direction character as \uNNNN. */
export const show = (text) => String(text).replace(HIDDEN, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)

/** Everything this file asks of the system besides the log. A test passes its own. */
export const SYSTEM = Object.freeze({
  uid: () => (typeof process.getuid === 'function' ? process.getuid() : null),
  cacheDir: null,
  maxRead: MAX_READ,
})

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key)

/** The main session's log: `<dir>/<session>/subagents/agent-<x>.jsonl` gives `<dir>/<session>.jsonl`. */
export function mainTranscript(path) {
  if (typeof path !== 'string' || path === '') return null
  const sub = /^(.*)\/([^/]+)\/subagents\/agent-[^/]+\.jsonl$/.exec(path)
  return sub ? join(sub[1], `${sub[2]}.jsonl`) : path
}

/** The session id of a log path: its name without `.jsonl`. */
export const sessionOf = (path) => basename(path).replace(/\.jsonl$/, '')

/** The log of session `id` beside the main log `main`, or null when `id` is not a UUID. */
export const sessionPath = (main, id) => (UUID.test(id) ? join(dirname(main), `${id}.jsonl`) : null)

// ── matching ─────────────────────────────────────────────────────────────────

/** NFC, curly quotes made straight, white space runs to one space, trimmed, lower case. */
export const normalise = (text) => String(text).normalize('NFC')
  .replace(/[\u2018\u2019\u201a\u201b]/g, "'").replace(/[\u201c\u201d\u201e\u201f]/g, '"')
  .replace(/\s+/g, ' ').trim().toLowerCase()

/** What a message, or the question it answers, must hold for each record (R7 a). */
const KEYS = {
  plan: /(?<![\p{L}\p{N}])plan/u,
  ui: /(?<![\p{L}\p{N}])(?:screen|mockup|ui(?![\p{L}\p{N}]))/u,
  ready: /ready to implement/u,
}
const KEY_NAMES = { plan: '"plan"', ui: '"screen", "mockup" or "ui"', ready: '"ready to implement"' }
const REFUSAL = /^(?:no|not|nope|don't|dont|do not|wait|stop|change|hold)(?![\p{L}\p{N}])/u
const EPIC_NAMED = /(?<![\p{L}\p{N}])epic #?0*(\d{1,4})(?!\d)|epics\/0*(\d{1,4})-/gu

/** The words: 3 to 500 characters; under 12 they must be a whole message. */
export const WORDS = Object.freeze({ min: 3, whole: 12, max: 500 })

/** True when the record's `words` are in `message` ("Words match"). */
export function wordsFit(words, message) {
  const [want, text] = [normalise(words), normalise(message.text)]
  const length = [...want].length
  if (length < WORDS.min || length > WORDS.max) return false
  return length < WORDS.whole ? text === want : text.includes(want)
}

/** True when the message, or the question it answers, holds the record's key (R7 a). */
export const keyFits = (message, record) => KEYS[record].test(normalise(message.text)) || KEYS[record].test(normalise(message.question ?? ''))

/** True when the message starts with a refusal (R7 b): `no`, `not`, `don't`, `wait`, `stop`, `change`, `hold`. */
export const refusalStart = (message) => REFUSAL.test(normalise(message.text).replace(/^[^\p{L}\p{N}]+/u, ''))

/** True when the message or its question names an epic (`epic 12`, `epics/12-`) and none of those is `epic`. */
export function namesOtherEpic(message, epic) {
  const text = `${normalise(message.text)} ${normalise(message.question ?? '')}`
  const named = [...text.matchAll(EPIC_NAMED)].map((m) => Number(m[1] ?? m[2]))
  return named.length > 0 && !named.includes(epic)
}

/** True when the date `YYYY-MM-DD` is within one day of the UTC day of `time` (ms). */
export function dateFits(date, time) {
  const day = Date.parse(`${date}T00:00:00Z`)
  return Number.isFinite(day) && Number.isFinite(time) && Math.abs(Math.floor(time / DAY) * DAY - day) <= DAY
}

// ── the log ──────────────────────────────────────────────────────────────────

/** Opens the log for reading: { fd, stat } or { why }. */
function openLog(path, system) {
  let before
  try {
    before = lstatSync(path)
  } catch (error) {
    return { why: error.code === 'ENOENT' || error.code === 'ENOTDIR' ? 'no such file' : 'it cannot be opened' }
  }
  if (before.isSymbolicLink()) return { why: 'a link' }
  if (!before.isFile()) return { why: 'not a regular file' }
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch {
    return { why: 'it cannot be opened' }
  }
  const stat = fstatSync(fd)
  const uid = system.uid()
  let why = null
  if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino) why = 'it changed while it was opened'
  else if (uid !== null && stat.uid !== uid) why = "another user's file"
  if (why === null) return { fd, stat }
  closeSync(fd)
  return { why }
}

/**
 * Calls `each(offset, bytes)` for every line from `from` to `to` (each ends with a line break); skips long lines.
 * Calls `saved(offset)` with the start of the next line after each `every` bytes. Returns the end of the last full line.
 */
function eachLine(fd, from, to, each, every = Infinity, saved = () => {}) {
  let next = from + every
  const buffer = Buffer.alloc(CHUNK)
  let [parts, length, start, skip] = [[], 0, from, false]
  for (let at = from; at < to; ) {
    const got = readSync(fd, buffer, 0, Math.min(CHUNK, to - at), at)
    if (got <= 0) break
    let cut = 0
    for (let i = buffer.indexOf(NEWLINE, 0); i !== -1 && i < got; i = buffer.indexOf(NEWLINE, i + 1)) {
      if (!skip && length + i - cut <= MAX_LINE) each(start, Buffer.concat([...parts, buffer.subarray(cut, i)]))
      ;[parts, length, skip] = [[], 0, false]
      cut = i + 1
      start = at + i + 1
    }
    if (!skip && got > cut) {
      length += got - cut
      if (length > MAX_LINE) {
        skip = true
        parts = []
      } else parts.push(Buffer.from(buffer.subarray(cut, got)))
    }
    at += got
    if (at >= next && start > from) {
      saved(start)
      next = at + every
    }
  }
  return start
}

/** The one line that starts at `offset` (a line start), or null: FIRST_READ bytes first, the rest only when needed. */
function lineAt(fd, offset, size) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= size) return null
  if (offset > 0) {
    const before = Buffer.alloc(1)
    if (readSync(fd, before, 0, 1, offset - 1) !== 1 || before[0] !== NEWLINE) return null
  }
  for (const length of [FIRST_READ, MAX_LINE + 1]) {
    const buffer = Buffer.allocUnsafe(Math.min(length, size - offset))
    const got = readSync(fd, buffer, 0, buffer.length, offset)
    const end = buffer.subarray(0, got).indexOf(NEWLINE)
    if (end !== -1) return buffer.subarray(0, end)
    if (got < length) return null
  }
  return null
}

function parse(bytes) {
  try {
    const value = JSON.parse(bytes.toString('utf8'))
    return isObject(value) ? value : null
  } catch {
    return null
  }
}

/** The ids of the AskUserQuestion tool uses of a main-thread assistant line; empty for any other line. */
function asksOf(line) {
  if (line.type !== 'assistant' || line.isSidechain === true || !Array.isArray(line.message?.content)) return []
  return line.message.content
    .filter((part) => isObject(part) && part.type === 'tool_use' && part.name === 'AskUserQuestion')
    .map((part) => part.id)
    .filter((id) => typeof id === 'string' && id !== '')
}

/** A user line the owner may have written: the shape both kinds share. */
function ownerShape(line) {
  if (line.type !== 'user' || line.isSidechain === true || own(line, 'agentId')) return false
  if (line.isMeta === true || line.isCompactSummary === true) return false
  return line.origin === undefined || (isObject(line.origin) && line.origin.kind === 'human')
}

/** The owner's messages in one line, given the AskUserQuestion ids seen before it. */
function messagesOf(line, n, asks) {
  if (!ownerShape(line)) return []
  const time = typeof line.timestamp === 'string' ? Date.parse(line.timestamp) : NaN
  if (!Number.isFinite(time)) return []
  const content = line.message?.content
  if (line.origin !== undefined) {
    const parts = Array.isArray(content) ? content.filter((p) => isObject(p) && p.type === 'text' && typeof p.text === 'string') : []
    const text = typeof content === 'string' ? content : parts.map((p) => p.text).join('\n')
    return text.trim() === '' ? [] : [{ n, time, text, kind: 'typed' }]
  }
  const answers = line.toolUseResult?.answers
  if (!isObject(answers) || !Array.isArray(content)) return []
  const answered = content.some((p) => isObject(p) && p.type === 'tool_result' && asks.has(p.tool_use_id))
  if (!answered) return []
  return Object.entries(answers)
    .filter(([, value]) => typeof value === 'string' && value.trim() !== '')
    .map(([question, text]) => ({ n, time, text, kind: 'answer', question }))
}

/** True when the line is worth an offset in the cache: a main-thread question, or an owner-shaped user line. */
const candidate = (line) => asksOf(line).length > 0 || (ownerShape(line) && (line.origin !== undefined || isObject(line.toolUseResult?.answers)))

// ── the cache ────────────────────────────────────────────────────────────────

function cacheFile(system, path) {
  const id = sessionOf(path)
  return typeof system.cacheDir === 'string' && UUID.test(id) ? join(system.cacheDir, `${id}.json`) : null
}

/** A SHA-256 of the first and the last MARK bytes of the log before `size`: what the cache was read from. */
function markOf(fd, size) {
  const hash = createHash('sha256')
  for (const [from, length] of [[0, Math.min(MARK, size)], [Math.max(0, size - MARK), Math.min(MARK, size)]]) {
    const buffer = Buffer.alloc(length)
    if (readSync(fd, buffer, 0, length, from) !== length) return null
    hash.update(buffer)
  }
  return hash.digest('hex')
}

/** The cached offsets and size for this file, or a read from 0. */
function loadCache(file, fd, stat) {
  const fresh = { from: 0, offsets: [] }
  if (file === null) return fresh
  try {
    const link = lstatSync(file)
    if (!link.isFile() || link.size > MAX_CACHE) return fresh
    const data = JSON.parse(readFileSync(file, 'utf8'))
    const { dev, ino, size, mark, offsets } = isObject(data) ? data : {}
    if (dev !== stat.dev || ino !== stat.ino || !Number.isSafeInteger(size) || size < 0 || size > stat.size) return fresh
    if (!Array.isArray(offsets) || !offsets.every((o) => Number.isSafeInteger(o) && o >= 0 && o < size)) return fresh
    if (typeof mark !== 'string' || mark !== markOf(fd, size)) return fresh
    return { from: size, offsets }
  } catch {
    return fresh
  }
}

/** Writes the offsets, never text. A cache that cannot be written is left out. */
function saveCache(file, fd, stat, size, offsets) {
  if (file === null) return
  try {
    const mark = markOf(fd, size)
    if (mark === null) return
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    const folder = lstatSync(dirname(file))
    if (!folder.isDirectory()) return
    const temp = `${file}.${process.pid}.tmp`
    const data = JSON.stringify({ dev: stat.dev, ino: stat.ino, size, mark, offsets })
    writeFileSync(temp, data, { mode: 0o600, flag: 'wx' })
    renameSync(temp, file)
  } catch { /* the cache only saves time */ }
}

// ── reading ──────────────────────────────────────────────────────────────────

/** The owner's messages of the log at `path` (OWNER MESSAGES above). */
export function ownerMessages(path, system = SYSTEM) {
  if (typeof path !== 'string' || path === '') return { ok: false, why: 'no transcript path' }
  const opened = openLog(path, system)
  if (opened.why) return { ok: false, why: opened.why }
  const { fd, stat } = opened
  try {
    let size = stat.size
    const file = cacheFile(system, path)
    const cached = loadCache(file, fd, stat)
    const offsets = new Set(cached.offsets)
    const each = (offset, bytes) => {
      const line = parse(bytes)
      if (line !== null && candidate(line)) offsets.add(offset)
    }
    const saved = (reached) => saveCache(file, fd, stat, reached, [...offsets].sort((a, b) => a - b))
    size = eachLine(fd, cached.from, size, each, Math.max(CHUNK, system.maxRead ?? MAX_READ), saved) // L14: to the last line break
    const sorted = [...offsets].sort((a, b) => a - b)
    const [asks, messages] = [new Set(), []]
    for (const offset of sorted) {
      const bytes = lineAt(fd, offset, size)
      const line = bytes === null ? null : parse(bytes)
      if (line === null) continue
      messages.push(...messagesOf(line, offset, asks))
      for (const id of asksOf(line)) asks.add(id)
    }
    saveCache(file, fd, stat, size, sorted)
    return { ok: true, messages }
  } catch {
    return { ok: false, why: 'a read failed' }
  } finally {
    closeSync(fd)
  }
}

// ── the records' words (approvals.mjs) ────────────────────────────────────

/** The tests a message passes to fit a record, in order, each with the state when none passes (WHICH MESSAGE FITS). */
function fitTests(record, key, session, scope, pair) {
  const start = scope.start
  const until = pair?.untilOf(session) ?? Infinity // a former lead's
  const quote = (m) => scope.others().find((o) =>
    (pair || o.session === null || o.session === session) && wordsFit(o.words, m) &&
    dateFits(o.date, m.time) && !namesOtherEpic(m, o.epic))
  return [
    [(m) => wordsFit(record.words, m) && dateFits(record.date, m.time), () => `words not found in an owner message of session ${show(session)}`],
    [(m) => m.time < until, () =>
      `the owner message is not older than the former lead's Until: (${new Date(until).toISOString()})`],
    [(m) => keyFits(m, key), () => `the owner message holds no ${KEY_NAMES[key]}, nor does the question it answers`],
    [(m) => !refusalStart(m), () => 'the owner message starts with a refusal (no, not, wait, stop, change, hold)'],
    [(m) => !namesOtherEpic(m, scope.epic), () => `the owner message names another epic, not epic ${scope.epic}`],
    [(m) => start !== null && m.time >= start, () => (start === null
      ? 'the epic folder has no commit yet; commit it, then ask the owner'
      : `the owner message is older than the epic folder's first commit (${new Date(start).toISOString()})`)],
    [(m) => !quote(m), (fits) => `the same owner message is quoted by docs/epics/${show(quote(fits[0]).folder)}/README.md; ` +
      `an answer that names the epic (epic ${scope.epic}) tells them apart`],
  ]
}

/** Why the pair rules cannot be trusted in the repo `top` (a script of theirs a kit lock lists is gone), or null. */
function unloaded(top) {
  if (typeof top !== 'string') return 'no repo is known to read sessions.mode from'
  const isFile = (path) => lstatSync(path, { throwIfNoEntry: false })?.isFile() === true
  const here = (path) => isFile(fileURLToPath(new URL(basename(path), import.meta.url)))
  const absent = LOADED.filter((path) => !here(path))
  const broken = PAIR === null && absent.length === 0 ? LOADED : absent
  const gone = [...broken, ...BESIDE.filter((path) => !here(path) && !isFile(join(top, path)))]
  if (gone.length === 0) return null
  const r = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, 'cat-file', '--batch'], {
    cwd: top, env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none' }), encoding: 'utf8', timeout: 5000,
    maxBuffer: 64 * 1024 * 1024, input: LOCK_REFS.map((ref) => `refs/${ref}:${LOCK}\n`).join(''),
  })
  if (r.status !== 0 || r.error) return `${LOCK} cannot be read from the default branch`
  let text = r.stdout
  try {
    text += readFileSync(join(top, LOCK), 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') return `${LOCK} cannot be read`
  }
  const listed = gone.find((path) => text.includes(`"${path}"`))
  return listed === undefined ? null : `the kit lock lists ${listed}, and it cannot be loaded`
}

/**
 * Sets `states[key]` for each dated record with no owner message that fits it. `scope`: { epic, start (ms of the epic
 * folder's first commit, or null), others() -> [{ folder, epic, words, date, session }] (the other epics' records) }.
 * `tsys`: SYSTEM's, with the repo `top`, `words` (false reads no log), and the epic `found` and its `screens` for a
 * pair refusal. Returns a whole verdict when the pair rules refuse (WHICH LOG), else null.
 */
export function checkWords(records, keys, r1, transcriptPath, tsys, states, scope) {
  const gone = unloaded(tsys.top)
  const pair = gone === null ? (PAIR?.pairOf(tsys, transcriptPath) ?? null) : { error: gone }
  if (pair?.error) {
    const lines = [`approvals: settings in error: ${show(pair.error)}`]
    return { allowed: false, epic: null, settingsError: true, lines }
  }
  const dated = keys.filter((key) => !states[key] && records[key] && !records[key].notNeeded)
  for (const key of pair ? dated : []) states[key] = pair.stateOf(TITLE[key], records[key])
  if (tsys.words !== false) readWords(records, dated, r1, mainTranscript(transcriptPath), tsys, states, scope, pair)
  return pair ? PAIR.pairVerdict(keys, states, TITLE, tsys) : null
}

const realOf = (path) => { try { return realpathSync(path) } catch { return null } }

/** The log of another session a record names, for a hook whose caller's log is `main`: { path } or { why }. */
function namedLog(session, main, tsys) {
  if (ROLES === null) return { why: 'session-roles.mjs cannot be loaded' }
  const system = { uid: tsys.uid ?? ROLES.SYSTEM.uid, home: tsys.home ?? ROLES.SYSTEM.home }
  const found = ROLES.findSessionLog(session, tsys.top, system)
  if (realOf(dirname(dirname(main))) === realOf(join(system.home(), '.claude', 'projects'))) return found
  const beside = sessionPath(main, session)
  if (found.why) return found.why === 'not found' ? { path: beside } : found
  return lstatSync(beside, { throwIfNoEntry: false }) === undefined ? found : { why: 'found twice' }
}

/** The owner's messages of the log a record is read from (WHICH LOG, BY HAND); by hand a failure is unchecked. */
function readLog(session, main, tsys, pair) {
  const byHand = main === null ? tsys.find(session, tsys.top) : null
  const named = () => (session === sessionOf(main) ? { path: main } : namedLog(session, main, tsys))
  const log = byHand?.why ? byHand : pair ? pair.logOf(session) : byHand ?? named()
  const read = log.why ? { ok: false, why: log.why } : ownerMessages(log.path, tsys)
  return read.ok || main !== null ? read : { ...read, unchecked: true }
}

/** checkWords' reading of the logs; `pair` is null in single mode. The messages it picks go to `scope.chosen`. */
function readWords(records, keys, r1, main, tsys, states, scope, pair) {
  const logs = new Map()
  const chosen = (scope.chosen = [])
  const moves = (m, words) => m.kind === 'answer' || normalise(m.text) === normalise(words) // may be the newer one
  const at = (one) => logs.get(one.session).messages.indexOf(one.message)
  const shared = (one, next) => r1 && one.key === 'plan' && next.key === 'ready' && one.message === next.message
  const before = (one, next) => (one.session !== next.session
    ? one.message.time < next.message.time
    : at(one) < at(next) || shared(one, next))
  for (const key of keys) {
    const record = records[key]
    if (states[key]) continue
    if (main === null && !tsys.find) { states[key] = 'session log cannot be read (no transcript path)'; continue }
    const session = record.session ?? (main === null ? tsys.caller ?? null : sessionOf(main))
    if (!logs.has(session)) logs.set(session, readLog(session, main, tsys, pair))
    const read = logs.get(session)
    const why = read.ok ? null : show(read.why)
    if (!read.ok) states[key] = read.unchecked ? (scope.unchecked ??= new Set()).add(key) && `${UNCHECKED}${why})` : `session log cannot be read (${why})`
    else if (read.messages.length === 0) states[key] = NO_OWNER
    if (states[key]) continue
    let fits = read.messages
    for (const [test, why] of fitTests(record, key, session, scope, pair)) {
      const kept = fits.filter(test)
      if (kept.length === 0) states[key] = why(fits)
      if (states[key]) break
      fits = kept
    }
    if (states[key]) continue
    const options = fits.map((message) => ({ key, session, message }))
    const prior = chosen.at(-1)
    const pick = options.find((one) => !prior || before(prior, one))
    if (!pick) {
      const earlier = chosen.find((c) => c.session === session && fits.includes(c.message))
      states[key] = earlier ? `same owner message as ${TITLE[earlier.key]}` : PRIOR[prior.key]
    } else chosen.push({ ...pick, options: options.filter((one) => one === pick || moves(one.message, record.words)) })
  }
  // The order holds. Now the newest answer that keeps it, the last record first (WHICH MESSAGE FITS).
  for (let i = chosen.length - 1, next = null; i >= 0; next = chosen[i], i--) {
    const newest = chosen[i].options.findLast((one) => next === null || before(one, next))
    if (newest) chosen[i] = newest
    else states[next.key] = PRIOR[chosen[i].key] // times that go back inside a log: no order is sure
  }
}
