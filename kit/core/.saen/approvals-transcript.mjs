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
// THE FILE. Only a regular file of this user (never a link), read to its last line break (L14: a line still being written is left for the
// next read), in pieces of 1 MiB, however long, through `system.readSync` (fs's by default); a line over 4 MiB is skipped. After each
// `maxRead` bytes (256 MiB) the offsets reached are saved, so a read cut short goes on.
//
// THE START (kit 1.8.8). With `system.since` (ms, the epic folder's first commit), the first read of a log over 1 MiB starts at the first
// line newer than an hour before it, found by a search on the lines' `timestamp`s (seek, read one line, halve); a message older than
// `since` fits no record anyway. The first and last lines and each line the search reads must have a time, in order; else, or when the
// cache was reset, the read starts at 0 as in 1.8.7. Each first read of a log over 1 MiB gives `system.note` (when set) `approvals: read
// <n> MB of the session log in <n> s`, and `approvals: the session log was read from its start (<why>)` after a fall-back. An earlier
// `since`, or none, also reads the part before the cached start.
//
// THE CACHE (`system.cacheDir`, null for none): `<cacheDir>/<session>.json`, folder 0700 and file 0600, holds `{ dev, ino, size, mark,
// offsets, start, since }`: the byte offsets of the candidate lines, the size read to, `mark` (a SHA-256 of the first and the last 4 KiB
// before that size), and where the read started for which time (null: 0); never any text. A changed dev or ino, a smaller size, a mark the
// log no longer gives, or another shape reads the log from 0. Every line at a cached offset is tested again when used, so a forged offset
// counts for nothing.
//
// WHICH MESSAGE FITS A RECORD (R7). Its words are in the message (wordsFit) and its date is within a day of it (dateFits); the message or
// the question it answers holds the record's key (keyFits); it does not start with a refusal (refusalStart); it names no other epic
// (namesOtherEpic); it is not older than the epic folder's first commit; no other epic's README quotes it. With the records in order, each
// message comes after the one before it: later in the log in one session, later in time across two. Of the messages that keep it, a record
// takes the first, or the newest that is a question-box answer or a typed message that starts with the record's words (`opens`, kit 1.8.8),
// the last record first: asking again repairs a record; a message that only quotes the words moves no time. An order refusal names a newer
// Plan answer that came after the Ready message (kit 1.8.8). Plan and Ready share a message only with no screens (R1). Each answer of one
// question box is a message of its own, with its own key (kit 1.8.4).
//
// WHICH LOG. `sessions.mode` "single": the caller's log, or another one a record names, found as by hand (kit 1.8.5: session-roles.mjs
// findSessionLog, every folder of this repo's worktrees): found twice, in another repo's folder or a link is a refusal. Only when the
// caller's log is outside ~/.claude/projects and the named one is not found there is it read beside the caller's. "pair": the lead's, by
// the rules of approvals-sessions.mjs; a message another epic's README quotes then fits no record, whichever sessions the two records name
// (a forked log repeats the first's lines). When the kit lock (the work tree's or a default branch's) lists a script of the pair rules and
// it cannot be loaded, nothing is approved in either mode.
// BY HAND (kit 1.8.4: `tsys.find`, no transcript): the log a record names, else `tsys.caller`'s; unread: UNCHECKED.
// A DRIVER'S LOG (kit 1.9.2): the log of a session drive.mjs started (sessions.mjs driverOf, or SAEN_DRIVE_SESSION of this process)
// is never read: { ok: false, why: DRIVER }, so it approves nothing and passes no owner-only refusal (its prompts are typed by a script).
//
// Exports, beside those explained where they stand: ownerMessages(path, system) -> { ok: true, messages: [{ n, time, text, kind, question?
// }] } or { ok: false, why } (n is the line's byte offset, so messages are in log order; time is in ms); checkWords. Importing runs nothing.
import { spawnSync } from 'node:child_process'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { gitEnv, SAFE_GIT } from './opt-in.mjs' // 1.9.8 (119.19): tsys.carriedFits (approvals.mjs passes approvals-carried-rule.mjs's) judges a carried record

/** The pair rules, or null when approvals-sessions.mjs or session-roles.mjs cannot be loaded (unloaded() below); the driver's list. */
const [PAIR, ROLES, DRIVE] = [await import('./approvals-sessions.mjs').catch(() => null), await import('./session-roles.mjs').catch(() => null),
  await import('./sessions.mjs').catch(() => null)]
const [LOADED, BESIDE] = [['.saen/approvals-sessions.mjs', '.saen/session-roles.mjs'], ['.saen/sessions.mjs', '.saen/pair-guard.mjs']]
const [LOCK, LOCK_REFS] = ['.saen/process-kit.lock.json', ['remotes/origin/HEAD', 'remotes/origin/main', 'remotes/origin/master', 'heads/main', 'heads/master']]

export const [MAX_READ, MAX_LINE] = [256 * 1024 * 1024, 4 * 1024 * 1024]
const [CHUNK, FIRST_READ] = [1024 * 1024, 64 * 1024] // a candidate line is read FIRST_READ bytes far first (L13)
const [MAX_CACHE, MARK, DAY, EARLIER, UUID, NEWLINE] = [16 * 1024 * 1024, 4096, 86_400_000, 3_600_000, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, 0x0a]
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g // eslint-disable-line no-control-regex
export const TITLE = Object.freeze({ plan: 'Plan approved', ui: 'UI approved', ready: 'Ready to implement' }) // the records' names
const PRIOR = { plan: 'before the plan approval', ui: 'before the UI approval' }
const [NO_OWNER, DRIVER] = ['no owner message found; if Claude Code changed its log format, use the override', "a driver session's log never counts as the owner"]
export const UNCHECKED = "the owner's words were not checked ("

/** A text as it may be printed: a control or direction character as \uNNNN. */
export const show = (text) => String(text).replace(HIDDEN, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)

export const SYSTEM = Object.freeze({ uid: () => (typeof process.getuid === 'function' ? process.getuid() : null), cacheDir: null, maxRead: MAX_READ }) // a test passes its own

const [isObject, own] = [(value) => value !== null && typeof value === 'object' && !Array.isArray(value), (object, key) => Object.prototype.hasOwnProperty.call(object, key)]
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
const KEYS = { plan: /(?<![\p{L}\p{N}])plan/u, ui: /(?<![\p{L}\p{N}])(?:screen|mockup|ui(?![\p{L}\p{N}]))/u, ready: /ready to implement/u }
const KEY_NAMES = { plan: '"plan"', ui: '"screen", "mockup" or "ui"', ready: '"ready to implement"' }
const REFUSAL = /^(?:no|not|nope|don't|dont|do not|wait|stop|change|hold)(?![\p{L}\p{N}])/u
const EPIC_NAMED = /(?<![\p{L}\p{N}])epic #?0*(\d{1,4})(?!\d)|epics\/0*(\d{1,4})-/gu

/** The words: 3 to 500 characters; under 12 they must be a whole message. */
export const WORDS = Object.freeze({ min: 3, whole: 12, max: 500 })
/** True when the record's `words` are in `message` ("Words match"). */
export function wordsFit(words, message) {
  const [want, text, length] = [normalise(words), normalise(message.text), [...normalise(words)].length]
  if (length < WORDS.min || length > WORDS.max) return false
  return length < WORDS.whole ? text === want : text.includes(want)
}

/** True when the text starts with the words, then ends or goes on after `.`, `!`, `;`, `:` or a line break (kit 1.8.8). */
export function opens(text, words) {
  const [want, have] = [normalise(words), normalise(String(text).replace(/\r\n?|\n/g, ' \u0001 ')).replace(/^(?:\u0001 ?)+/, '')]
  return want !== '' && have.startsWith(want) && /^ ?(?:$|[.!;:\u0001])/.test(have.slice(want.length))
}

/** True when the message, or the question it answers, holds the record's key (R7 a). */
export const keyFits = (message, record) => KEYS[record].test(normalise(message.text)) || KEYS[record].test(normalise(message.question ?? ''))
/** True when the message starts with a refusal (R7 b): `no`, `not`, `don't`, `wait`, `stop`, `change`, `hold`. */
export const refusalStart = (message) => REFUSAL.test(normalise(message.text).replace(/^[^\p{L}\p{N}]+/u, ''))
/** True when the message or its question names an epic (`epic 12`, `epics/12-`) and none of those is `epic`. */
export function namesOtherEpic(message, epic) {
  const named = [...`${normalise(message.text)} ${normalise(message.question ?? '')}`.matchAll(EPIC_NAMED)].map((m) => Number(m[1] ?? m[2]))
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
  let [before, fd] = [null, null]
  try { before = lstatSync(path) } catch (error) { return { why: ['ENOENT', 'ENOTDIR'].includes(error.code) ? 'no such file' : 'it cannot be opened' } }
  if (before.isSymbolicLink() || !before.isFile()) return { why: before.isSymbolicLink() ? 'a link' : 'not a regular file' }
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) } catch { return { why: 'it cannot be opened' } }
  const [stat, uid] = [fstatSync(fd), system.uid()]
  const changed = !stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino
  const why = changed ? 'it changed while it was opened' : uid !== null && stat.uid !== uid ? "another user's file" : null
  if (why === null) return { fd, stat }
  closeSync(fd)
  return { why }
}

/** Calls `each(offset, bytes)` for every line from `from` to `to` (each ends with a line break); skips long lines. Calls
 * `saved(offset)` with the start of the next line after each `every` bytes. Returns the end of the last full line. */
function eachLine(read, from, to, each, every = Infinity, saved = () => {}) {
  const buffer = Buffer.alloc(CHUNK)
  let [next, parts, length, start, skip] = [from + every, [], 0, from, false]
  for (let at = from; at < to; ) {
    const got = read(buffer, 0, Math.min(CHUNK, to - at), at)
    if (got <= 0) break
    let cut = 0
    for (let i = buffer.indexOf(NEWLINE, 0); i !== -1 && i < got; i = buffer.indexOf(NEWLINE, i + 1)) {
      if (!skip && length + i - cut <= MAX_LINE) each(start, Buffer.concat([...parts, buffer.subarray(cut, i)]))
      ;[parts, length, skip, cut, start] = [[], 0, false, i + 1, at + i + 1]
    }
    if (!skip && got > cut && (length += got - cut) > MAX_LINE) [skip, parts] = [true, []]
    else if (!skip && got > cut) parts.push(Buffer.from(buffer.subarray(cut, got)))
    at += got
    if (at >= next && start > from) { saved(start); next = at + every }
  }
  return start
}

/** The one line that starts at `offset` (a line start), or null: FIRST_READ bytes first, the rest only when needed. */
function lineAt(read, offset, size) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= size) return null
  const before = Buffer.alloc(1)
  if (offset > 0 && (read(before, 0, 1, offset - 1) !== 1 || before[0] !== NEWLINE)) return null
  for (const length of [FIRST_READ, MAX_LINE + 1]) {
    const buffer = Buffer.allocUnsafe(Math.min(length, size - offset))
    const got = read(buffer, 0, buffer.length, offset)
    const end = buffer.subarray(0, got).indexOf(NEWLINE)
    if (end !== -1 || got < length) return end === -1 ? null : buffer.subarray(0, end)
  }
  return null
}

function parse(bytes) {
  try { const value = JSON.parse(bytes.toString('utf8')); return isObject(value) ? value : null } catch { return null }
}

// ── where a first read starts (THE START) ────────────────────────────────────
/** The time (ms) of a line's `timestamp`, or null. */
function timeOf(bytes) {
  const at = parse(bytes)?.timestamp
  return typeof at === 'string' && Number.isFinite(Date.parse(at)) ? Date.parse(at) : null
}

/** The line from `at` on: { end (its line break), bytes (null over MAX_LINE) }, or null with no line break near. */
function lineFrom(read, at, size) {
  const [parts, piece] = [[], Buffer.allocUnsafe(FIRST_READ)]
  for (let pos = at, got; pos < size && pos - at <= 2 * MAX_LINE; pos += got) {
    got = read(piece, 0, Math.min(FIRST_READ, size - pos), pos)
    if (got <= 0) return null
    const i = piece.subarray(0, got).indexOf(NEWLINE)
    if (pos - at <= MAX_LINE) parts.push(Buffer.from(piece.subarray(0, i === -1 ? got : i)))
    if (i !== -1) return { end: pos + i, bytes: pos + i - at <= MAX_LINE ? Buffer.concat(parts) : null }
  }
  return null
}

/** From the first line start at or after `from`: { start, time } of the first line there with a time (Infinity at the
 * log's end), or null when none is near (a line over MAX_LINE is skipped, as in eachLine). */
function timeFrom(read, from, size) {
  const first = from === 0 ? 0 : (lineFrom(read, from - 1, size)?.end ?? -2) + 1
  for (let at = first; first >= 0 && at - first <= CHUNK + 2 * MAX_LINE; ) {
    if (at >= size) return { start: first, time: Infinity }
    const line = lineFrom(read, at, size)
    const time = line?.bytes ? timeOf(line.bytes) : null
    if (line === null || time !== null) return line && { start: first, time }
    at = line.end + 1
  }
  return null
}

/** The time of the last line with one in the last CHUNK bytes, or null. */
function lastTime(read, size) {
  const [from, buffer] = [Math.max(0, size - CHUNK), Buffer.allocUnsafe(Math.min(size, CHUNK))]
  const got = read(buffer, 0, buffer.length, from)
  for (let end = buffer.subarray(0, got).lastIndexOf(NEWLINE), start; end > 0; end = start) {
    start = buffer.lastIndexOf(NEWLINE, end - 1)
    const time = start === -1 && from > 0 ? null : timeOf(buffer.subarray(start + 1, end))
    if (time !== null) return time
  }
  return null
}

/** Where a first read starts for the messages from `target` (ms) on: { start } (a line start), or { why } (THE START). */
function startOf(read, size, target) {
  if (size <= CHUNK) return { start: 0 }
  const first = timeFrom(read, 0, size)
  if (first === null || first.time === Infinity) return { why: 'a line with no time' }
  if (target <= first.time) return { start: 0 }
  let [lo, hi, low, high] = [0, size, first.time, lastTime(read, size)]
  if (high === null || high < low) return { why: high === null ? 'a line with no time' : 'times out of order' }
  while (hi - lo > CHUNK) {
    const mid = lo + Math.floor((hi - lo) / 2)
    const probe = timeFrom(read, mid, size)
    if (probe === null) return { why: 'a line with no time' }
    if (probe.time === Infinity) hi = mid
    else if (probe.time < low || probe.time > high || (probe.time < target && probe.start >= hi)) return { why: 'times out of order' }
    else if (probe.time < target) [lo, low] = [probe.start, probe.time]
    else [hi, high] = [mid, probe.time]
  }
  return { start: lo }
}

// ── the lines ────────────────────────────────────────────────────────────────
/** The ids of the AskUserQuestion tool uses of a main-thread assistant line; empty for any other line. */
function asksOf(line) {
  if (line.type !== 'assistant' || line.isSidechain === true || !Array.isArray(line.message?.content)) return []
  return line.message.content.filter((part) => isObject(part) && part.type === 'tool_use' && part.name === 'AskUserQuestion')
    .map((part) => part.id).filter((id) => typeof id === 'string' && id !== '')
}

/** A user line the owner may have written: the shape both kinds share. */
function ownerShape(line) {
  if (line.type !== 'user' || line.isSidechain === true || own(line, 'agentId') || line.isMeta === true || line.isCompactSummary === true) return false
  return line.origin === undefined || (isObject(line.origin) && line.origin.kind === 'human')
}

/** The owner's messages in one line, given the AskUserQuestion ids seen before it. */
function messagesOf(line, n, asks) {
  const time = ownerShape(line) && typeof line.timestamp === 'string' ? Date.parse(line.timestamp) : NaN
  if (!Number.isFinite(time)) return []
  const content = line.message?.content
  if (line.origin !== undefined) {
    const parts = Array.isArray(content) ? content.filter((p) => isObject(p) && p.type === 'text' && typeof p.text === 'string') : []
    const text = typeof content === 'string' ? content : parts.map((p) => p.text).join('\n')
    return text.trim() === '' ? [] : [{ n, time, text, kind: 'typed' }]
  }
  const answers = line.toolUseResult?.answers
  if (!isObject(answers) || !Array.isArray(content)) return []
  if (!content.some((p) => isObject(p) && p.type === 'tool_result' && asks.has(p.tool_use_id))) return []
  return Object.entries(answers).filter(([, value]) => typeof value === 'string' && value.trim() !== '')
    .map(([question, text]) => ({ n, time, text, kind: 'answer', question }))
}

/** True when the line is worth an offset in the cache: a main-thread question, or an owner-shaped user line. */
const candidate = (line) => asksOf(line).length > 0 || (ownerShape(line) && (line.origin !== undefined || isObject(line.toolUseResult?.answers)))

// ── the cache ────────────────────────────────────────────────────────────────
function cacheFile(system, path, id = sessionOf(path)) {
  return typeof system.cacheDir === 'string' && UUID.test(id) ? join(system.cacheDir, `${id}.json`) : null
}

/** A SHA-256 of the first and the last MARK bytes of the log before `size`: what the cache was read from. */
function markOf(read, size) {
  const [hash, length] = [createHash('sha256'), Math.min(MARK, size)]
  for (const [from, buffer] of [[0, Buffer.alloc(length)], [Math.max(0, size - MARK), Buffer.alloc(length)]]) {
    if (read(buffer, 0, length, from) !== length) return null
    hash.update(buffer)
  }
  return hash.digest('hex')
}

/** The cache for this file ({ from, offsets, start, since }), or a first read ({ fresh, why: null or the reset's }). */
function loadCache(file, read, stat) {
  const fresh = (why = null) => ({ fresh: true, why, from: 0, offsets: [], start: 0, since: null })
  try {
    const link = file === null ? undefined : lstatSync(file, { throwIfNoEntry: false })
    if (link === undefined) return fresh()
    if (!link.isFile() || link.size > MAX_CACHE) return fresh('the cache has another shape')
    const data = JSON.parse(readFileSync(file, 'utf8'))
    const { dev, ino, size, mark, offsets, start = 0, since = null } = isObject(data) ? data : {}
    if (dev !== stat.dev || ino !== stat.ino) return fresh('the log changed dev or inode')
    if (Number.isSafeInteger(size) && size > stat.size) return fresh('the log shrank')
    const shape = Number.isSafeInteger(size) && size >= 0 && Array.isArray(offsets) && offsets.every((o) => Number.isSafeInteger(o) && o >= 0 && o < size)
    if (!shape || !Number.isSafeInteger(start) || start < 0 || start > size || !(since === null || Number.isFinite(since))) return fresh('the cache has another shape')
    return typeof mark === 'string' && mark === markOf(read, size) ? { fresh: false, from: size, offsets, start, since } : fresh('the log changed its mark')
  } catch { return fresh('the cache cannot be read') }
}

/** Writes the offsets and where the read started, never text. A cache that cannot be written is left out. */
function saveCache(file, read, stat, size, offsets, start, since) {
  try {
    const mark = file === null ? null : markOf(read, size)
    if (mark === null) return
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    if (!lstatSync(dirname(file)).isDirectory()) return
    const temp = `${file}.${process.pid}.tmp`
    writeFileSync(temp, JSON.stringify({ dev: stat.dev, ino: stat.ino, size, mark, offsets, start, since }), { mode: 0o600, flag: 'wx' })
    renameSync(temp, file)
  } catch { /* the cache only saves time */ }
}

// ── reading ──────────────────────────────────────────────────────────────────
/** The owner's messages of the log at `path` (OWNER MESSAGES, THE START above). */
export function ownerMessages(path, system = SYSTEM) {
  const id = typeof path !== 'string' || path === '' ? null : sessionOf(mainTranscript(path)) // A DRIVER'S LOG
  const driven = id !== null && (process.env.SAEN_DRIVE_SESSION === id ? {} : DRIVE?.driverOf(id) ?? null)
  const opened = driven ? { why: driven.why ?? DRIVER } : id === null ? { why: 'no transcript path' } : openLog(path, system)
  if (opened.why) return { ok: false, why: opened.why }
  const { fd, stat } = opened
  const [began, counted, notes] = [performance.now(), { bytes: 0 }, []]
  const read = (...args) => { const got = (system.readSync ?? readSync)(fd, ...args); counted.bytes += got; return got } // (buffer, at, length, position)
  try {
    const [file, target] = [cacheFile(system, path), Number.isFinite(system.since) ? system.since - EARLIER : null]
    const cached = loadCache(file, read, stat)
    const offsets = new Set(cached.offsets)
    const each = (offset, bytes) => { const line = parse(bytes); if (line !== null && candidate(line)) offsets.add(offset) }
    let { start, since } = cached
    if (cached.fresh || (since !== null && (target === null || target < since))) {
      const found = cached.why ? { why: cached.why } : target === null ? { start: 0 } : startOf(read, stat.size, target)
      if (found.why) notes.push(`approvals: the session log was read from its start (${found.why})`)
      const from = found.start ?? 0
      if (!cached.fresh && from < start) eachLine(read, from, start, each) // an earlier start than the cache's
      start = cached.fresh ? from : Math.min(from, start)
      since = start === 0 ? null : target
    }
    const sorted = () => [...offsets].sort((a, b) => a - b)
    const saved = (reached) => saveCache(file, read, stat, reached, sorted(), start, since)
    const every = Math.max(CHUNK, system.maxRead ?? MAX_READ)
    const size = eachLine(read, cached.fresh ? start : cached.from, stat.size, each, every, saved) // L14: to the last line break
    const [asks, messages] = [new Set(), []]
    for (const offset of sorted()) {
      const bytes = lineAt(read, offset, size)
      const line = bytes === null ? null : parse(bytes)
      if (line === null) continue
      messages.push(...messagesOf(line, offset, asks))
      for (const id of asksOf(line)) asks.add(id)
    }
    saveCache(file, read, stat, size, sorted(), start, since)
    const [mb, s] = [(counted.bytes / CHUNK).toFixed(1), ((performance.now() - began) / 1000).toFixed(1)]
    if (cached.fresh) notes.push(`approvals: read ${mb} MB of the session log in ${s} s`)
    if (stat.size > CHUNK) for (const line of notes) system.note?.(line)
    return { ok: true, messages }
  } catch { return { ok: false, why: 'a read failed' } } finally { closeSync(fd) }
}

// ── the records' words (approvals.mjs) ────────────────────────────────────
/** The tests a message passes to fit a record, in order, each with the state when none passes (WHICH MESSAGE FITS). */
function fitTests(record, key, session, scope, pair) {
  const [start, until] = [scope.start, pair?.untilOf(session) ?? Infinity] // until: a former lead's
  const quote = (m) => scope.others().find((o) =>
    (pair || o.session === null || o.session === session) && wordsFit(o.words, m) && dateFits(o.date, m.time) && !namesOtherEpic(m, o.epic))
  return [
    [(m) => wordsFit(record.words, m) && dateFits(record.date, m.time), () => `words not found in an owner message of session ${show(session)}`],
    [(m) => m.time < until, () => `the owner message is not older than the former lead's Until: (${new Date(until).toISOString()})`],
    [(m) => keyFits(m, key), () => `the owner message holds no ${KEY_NAMES[key]}, nor does the question it answers; ${TITLE[key]} takes ${KEY_NAMES[key]} in the owner's own message or in the question the owner answered (an answer in the question box counts)`],
    [(m) => !refusalStart(m), () => 'the owner message starts with a refusal (no, not, wait, stop, change, hold)'],
    [(m) => !namesOtherEpic(m, scope.epic), () => `the owner message names another epic, not epic ${scope.epic}`],
    [(m) => start !== null && m.time >= start, () => (start === null ? 'the epic folder has no commit yet; commit it, then ask the owner'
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
  const r = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, 'cat-file', '--batch'], { cwd: top, env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none' }),
    encoding: 'utf8', timeout: 5000, maxBuffer: 64 * 1024 * 1024, input: LOCK_REFS.map((ref) => `refs/${ref}:${LOCK}\n`).join('') })
  if (r.status !== 0 || r.error) return `${LOCK} cannot be read from the default branch`
  let text = r.stdout
  try { text += readFileSync(join(top, LOCK), 'utf8') } catch (error) { if (error.code !== 'ENOENT') return `${LOCK} cannot be read` }
  const listed = gone.find((path) => text.includes(`"${path}"`))
  return listed === undefined ? null : `the kit lock lists ${listed}, and it cannot be loaded`
}

/** Sets `states[key]` for each dated record with no owner message that fits it. `scope`: { epic, start (ms of the epic
 * folder's first commit, or null), others() -> [{ folder, epic, words, date, session }] (the other epics' records) }.
 * `tsys`: SYSTEM's, with the repo `top`, `words` (false reads no log), the epic `found` and its `screens` for a pair
 * refusal, and `since` and `note` (THE START). Returns a whole verdict when the pair rules refuse (WHICH LOG), else null. */
export function checkWords(records, keys, r1, transcriptPath, tsys, states, scope) {
  const gone = unloaded(tsys.top)
  const pair = gone === null ? (PAIR?.pairOf(tsys, transcriptPath) ?? null) : { error: gone }
  if (pair?.error) return { allowed: false, epic: null, settingsError: true, lines: [`approvals: settings in error: ${show(pair.error)}`] }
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
  const [logs, chosen, latest] = [new Map(), (scope.chosen = tsys.chosen?.([]) ?? []), {}] // tsys.chosen: approvals-carry.mjs write reads the picks
  const moves = (m, words) => m.kind === 'answer' || opens(m.text, words) // may be the newer one
  const at = (one) => logs.get(one.session).messages.indexOf(one.message)
  const shared = (one, next) => r1 && one.key === 'plan' && next.key === 'ready' && one.message === next.message
  const before = (one, next) => (one.session !== next.session ? one.message.time < next.message.time : at(one) < at(next) || shared(one, next))
  for (const key of keys) {
    const record = records[key]
    if (states[key]) continue
    if (main === null && !tsys.find) { states[key] = 'session log cannot be read (no transcript path)'; continue }
    const session = record.session ?? (main === null ? tsys.caller ?? null : sessionOf(main))
    if (!logs.has(session)) logs.set(session, readLog(session, main, tsys, pair))
    const read = logs.get(session)
    const [why, carried] = read.ok ? [null, null] : [show(read.why), tsys.carriedFits?.({ key, record, session, read, tsys, scope, chosen, before }) ?? null]; if (carried === true) continue; else if (carried) { states[key] = carried; continue }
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
    const [options, prior] = [fits.map((message) => ({ key, session, message })), chosen.at(-1)]
    const pick = options.find((one) => !prior || before(prior, one))
    const earlier = pick ? null : chosen.find((c) => c.session === session && fits.includes(c.message))
    if (!pick) states[key] = earlier ? `same owner message as ${TITLE[earlier.key]}` : PRIOR[prior.key]
    else chosen.push({ ...pick, options: options.filter((one) => one === pick || moves(one.message, record.words)) })
    latest[key] = options.at(-1)
  }
  // The order holds. Now the newest answer that keeps it, the last record first (WHICH MESSAGE FITS).
  for (let i = chosen.length - 1, next = null; i >= 0; next = chosen[i], i--) {
    const newest = chosen[i].options.findLast((one) => next === null || before(one, next))
    if (newest) chosen[i] = { ...newest, options: chosen[i].options }
    else states[next.key] = PRIOR[chosen[i].key] // times that go back inside a log: no order is sure
  }
  // An order refusal names a newer Plan answer that came after the Ready message (kit 1.8.8).
  const plan = chosen.find((one) => one.key === 'plan')
  const [ready, late] = [chosen.find((one) => one.key === 'ready') ?? latest.ready, plan?.options.length > 1 ? plan.options.at(-1) : null]
  if (!late || !ready || !before(ready, late)) return
  const [when, order] = [(one) => new Date(one.message.time).toISOString(), (k) => states[k] === PRIOR.plan || states[k] === PRIOR.ui]
  const named = `; the newest Plan approved answer (${when(late)}) comes after the Ready to implement message (${when(ready)}): ask again in order`
  for (const key of keys.filter(order)) states[key] += named
}
