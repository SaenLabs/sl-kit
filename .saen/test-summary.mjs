#!/usr/bin/env node
// test-summary.mjs: reads the output of a test run (node:test spec or TAP, Vitest, Playwright) and prints at most 40
// lines: the counts and each failure with its file and line. An agent reads this instead of the whole log.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins only and starts nothing. Importing it runs nothing.
//
//   node .saen/test-summary.mjs <log file>
//       prints, in at most 40 lines:
//         test-summary: <format>: <n> passed, <n> failed, <n> skipped
//         FAIL <file>:<line> <test name>          (a failed subtest: `<parent> > <name>`)
//         and <n> more failures in <log path>     (when the failures do not fit)
//       A log in no known format, or one with no count line, prints
//         test-summary: format not known, read <log path>
//       and the last 20 lines of the log; it never prints "0 failed" for a log it cannot read. Exit 0 when it printed
//       a summary, 2 for a bad call or an unreadable file. The summary is not the verdict: the command's own exit code
//       is (check-records.mjs keeps it and prints both).
//
// FOR THE OTHER KIT SCRIPTS:
//   summarize(text, logPath)  -> { format, counts: { pass, fail, skip } | null, failures: [{ file, line, name }],
//                             lines }   format: 'node-test', 'tap', 'vitest', 'playwright' or null; lines: at most 40
//   failuresIn(text)          -> [{ file, line, name }]: every failure in each format the log holds, also with no
//                             count line (a run that stopped); each once
//   MAX_LINES                 40
//   openLog(folder, id)       -> { path, write(chunk), close() }: writeLog's file, filled as a run goes
//   writeLog(folder, id, text) -> the path of `<folder>/<id>.log`, mode 0600 (the folder 0700, an existing log is never
//                             overwritten), the middle of a text over 64 MiB cut with a line saying so; throws when it cannot write
//   pruneLogs(folder, { now, keep }) -> the ids removed: a log is removed when it is over 7 days old and keep(id) is
//                             false (check-records.mjs logKeeper: kept are other repos' logs, and those of this repo's red
//                             records of an epic whose integration branch still exists); a link or another kind of entry is never touched
// ANSI colours are removed; control and direction characters in a name are shown as \u{...} escapes.
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, unlinkSync,
  writeFileSync } from 'node:fs'
import { basename, isAbsolute, join, relative } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const NAME = 'test-summary'
export const MAX_LINES = 40
const TAIL = 20
const MAX_READ = 64 * 1024 * 1024
const MAX_NAME = 200
const MAX_TEXT = 2048 // of one line, before it is matched or printed
const USAGE = `usage: node .saen/${NAME}.mjs <log file>`
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g
const escapeOne = (ch) => `\\u{${ch.codePointAt(0).toString(16)}}`
const clean = (text) => String(text).replace(HIDDEN, escapeOne)
const cap = (text) => (text.length > MAX_NAME ? `${text.slice(0, MAX_NAME)}...` : text)
const count = (match) => (match === null ? null : Number(match[1]))
/** The sum of the first group over every line that matches (a log may hold several runs); null when none does. */
const total = (lines, pattern) => lines.reduce((sum, line) => {
  const found = pattern.exec(line)
  return found === null ? sum : (sum ?? 0) + Number(found[1])
}, null)

/** A path as the log shows it, made relative to the working folder when it is inside it. */
function shortPath(path) {
  const plain = path.startsWith('file://') ? path.slice(7) : path
  if (!isAbsolute(plain)) return plain
  const rel = relative(process.cwd(), plain)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) ? rel : plain
}

// ── node:test, TAP ───────────────────────────────────────────────────────────
const indentOf = (line) => /^ */.exec(line)[0].length

/** node:test's TAP output, also what its default reporter prints when it is not a terminal. */
function readTap(lines) {
  const failures = []
  const open = new Map() // indent -> the name of the `# Subtest:` block open at that indent
  for (const [at, line] of lines.entries()) {
    const sub = /^( *)# Subtest: (.*)$/.exec(line)
    if (sub !== null) {
      for (const key of [...open.keys()]) if (key >= sub[1].length) open.delete(key)
      open.set(sub[1].length, sub[2])
      continue
    }
    const bad = /^( *)not ok \d+(?: -)? ?(.*)$/.exec(line)
    if (bad === null || /# (?:SKIP|TODO)\b/i.test(bad[2])) continue
    const own = bad[1].length
    let [location, kind] = [null, null]
    for (let next = at + 1; next < lines.length && indentOf(lines[next]) > own; next += 1) {
      location ??= /^\s+location: '(.*)'$/.exec(lines[next])?.[1] ?? null
      kind ??= /^\s+failureType: '(.*)'$/.exec(lines[next])?.[1] ?? null
    }
    if (kind === 'subtestsFailed') continue // it failed because a subtest did: that one is listed
    const parents = [...open.entries()].filter(([key]) => key < own).sort((a, b) => a[0] - b[0]).map(([, name]) => name)
    const place = location === null ? null : /^(.*):(\d+):\d+$/.exec(location)
    failures.push({ file: place === null ? null : shortPath(place[1]), line: place === null ? null : Number(place[2]),
      name: [...parents, bad[2].replace(/\s+#.*$/, '')].join(' > ') })
  }
  const field = (name) => total(lines, new RegExp(`^# ${name} (\\d+)$`))
  const [pass, fail, skip] = [field('pass'), field('fail'), field('skipped')]
  return { format: 'tap', counts: pass === null || fail === null ? null : { pass, fail, skip: skip ?? 0 }, failures }
}

/** node:test's spec reporter: the tree for parent names, the `failing tests` section for the location. */
function readSpec(lines) {
  const [paths, stack] = [new Map(), []]
  let section = -1
  for (const [at, line] of lines.entries()) {
    if (/^✖ failing tests:/.test(line)) { section = at; break }
    const tree = /^( *)([▶✔✖﹣]) (.*?)(?: \([\d.]+m?s\))?(?: # (?:SKIP|TODO).*)?$/.exec(line)
    if (tree === null) continue
    const depth = tree[1].length / 2
    stack.length = depth
    stack[depth] = tree[3]
    if (tree[2] === '✖') paths.set(`${tree[3]}`, stack.slice(0, depth + 1).join(' > '))
  }
  const failures = []
  if (section >= 0) {
    for (let at = section + 1; at < lines.length; at += 1) {
      const place = /^test at (.*):(\d+):\d+$/.exec(lines[at])
      const named = place === null ? null : /^✖ (.*?)(?: \([\d.]+m?s\))?$/.exec(lines[at + 1] ?? '')
      if (named === null) continue
      failures.push({ file: shortPath(place[1]), line: Number(place[2]), name: paths.get(named[1]) ?? named[1] })
    }
  } else {
    for (const path of paths.values()) failures.push({ file: null, line: null, name: path })
  }
  const field = (name) => total(lines, new RegExp(`^ℹ ${name} (\\d+)$`))
  const [pass, fail, skip] = [field('pass'), field('fail'), field('skipped')]
  return { format: 'node-test', counts: pass === null || fail === null ? null : { pass, fail, skip: skip ?? 0 }, failures }
}

// ── Vitest ───────────────────────────────────────────────────────────────────
function readVitest(lines) {
  const failures = []
  for (const [at, line] of lines.entries()) {
    const head = /^\s*FAIL\s+(?:\[[^\]]*\]\s+)?(\S+)(?: > (.*))?$/.exec(line)
    if (head === null) continue
    let place = null
    for (let next = at + 1; next < lines.length && !/^\s*FAIL\s/.test(lines[next]) && !/^⎯+/.test(lines[next]); next += 1) {
      place = /^\s*❯ (\S+?):(\d+):\d+/.exec(lines[next])
      if (place !== null) break
    }
    failures.push({ file: shortPath(head[1]), line: place === null ? null : Number(place[2]),
      name: head[2] ?? '(the file failed)' })
  }
  const rows = (label) => lines.filter((line) => new RegExp(`^\\s*${label}\\s+\\d`).test(line))
  const found = rows('Tests').length > 0 ? rows('Tests') : rows('Test Files')
  const part = (word) => total(found, new RegExp(`(\\d+) ${word}\\b`)) ?? 0
  const counts = found.length === 0 ? null : { pass: part('passed'), fail: part('failed'), skip: part('skipped') + part('todo') }
  return { format: 'vitest', counts, failures }
}

// ── Playwright ───────────────────────────────────────────────────────────────
function readPlaywright(lines) {
  const failures = []
  for (const line of lines) {
    const head = /^\s+\d+\) (?:\[[^\]]*\] › )?(\S+?):(\d+):\d+ › (.*?)(?: ─+)?$/.exec(line)
    if (head !== null) failures.push({ file: shortPath(head[1]), line: Number(head[2]), name: head[3].trim() })
  }
  const one = (word) => total(lines, new RegExp(`^\\s+(\\d+) ${word}\\b`))
  const [pass, fail, skip, flaky] = [one('passed'), one('failed'), one('skipped'), one('flaky')]
  const counts = pass === null && fail === null ? null : { pass: (pass ?? 0) + (flaky ?? 0), fail: fail ?? 0, skip: skip ?? 0 }
  return { format: 'playwright', counts, failures }
}

// ── the summary ──────────────────────────────────────────────────────────────
function detect(lines) {
  const has = (pattern) => lines.some((line) => pattern.test(line))
  if (has(/^\s*Test Files\s+\d/) || has(/^\s*Tests\s+\d.*\(\d+\)/)) return readVitest
  if (has(/^\s+\d+\) .*:\d+:\d+ › /) || (has(/^\s+\d+ passed \(/) && has(/ › .*:\d+:\d+/))) return readPlaywright
  if (has(/^ℹ tests \d+$/)) return readSpec
  if (has(/^# tests \d+$/) || has(/^(?: *)(?:not )?ok \d+/)) return readTap
  return null
}
const unknown = (lines, logPath) => ({ format: null, counts: null, failures: [],
  lines: [`${NAME}: format not known, read ${logPath}`, ...lines.slice(-TAIL).map(clean)] })

/** The summary of a log's text. See the top of this file. `logPath` is only named in the lines. */
export function summarize(text, logPath = 'the log') {
  const lines = String(text).replace(ANSI, '').split(/\r?\n/).map((line) => line.slice(0, MAX_TEXT))
  while (lines.length > 0 && lines.at(-1) === '') lines.pop()
  const reader = detect(lines)
  const read = reader === null ? null : reader(lines)
  if (read === null || read.counts === null) return unknown(lines, clean(logPath))
  const failures = read.failures.map((one) => ({ ...one, name: cap(clean(one.name)),
    file: one.file === null ? null : clean(one.file) }))
  const { pass, fail, skip } = read.counts
  const out = [`${NAME}: ${read.format}: ${pass} passed, ${fail} failed, ${skip} skipped`]
  const room = MAX_LINES - 1
  const shown = failures.length <= room ? failures : failures.slice(0, room - 1)
  for (const one of shown) out.push(`FAIL ${one.file === null ? '?' : `${one.file}${one.line === null ? '' : `:${one.line}`}`} ${one.name}`)
  if (shown.length < failures.length) out.push(`and ${failures.length - shown.length} more failures in ${clean(logPath)}`)
  return { format: read.format, counts: read.counts, failures, lines: out }
}

/** Each format's reader and the signs that a log holds output of it, a run that stopped before its counts too. */
const SIGNS = [
  [readVitest, /^\s*(?:Test Files|Tests)\s+\d|^\s*FAIL\s+(?:\[[^\]]*\]\s+)?\S/],
  [readPlaywright, /^\s+\d+\) .*:\d+:\d+ › /],
  [readSpec, /^ℹ tests \d+$|^✖ failing tests:|^ *✖ /],
  [readTap, /^ *not ok \d+/],
]
/** Every failure that a log names, in each format it holds (one log may hold the output of two runners), also when the
 * log has no count line (a run that bailed, crashed or was killed): [{ file, line, name }], each once. */
export function failuresIn(text) {
  const lines = String(text).replace(ANSI, '').split(/\r?\n/).map((line) => line.slice(0, MAX_TEXT))
  const [found, seen] = [[], new Set()]
  for (const [reader, sign] of SIGNS) {
    if (!lines.some((line) => sign.test(line))) continue
    for (const one of reader(lines).failures) {
      const failure = { file: one.file === null ? null : clean(one.file), line: one.line, name: cap(clean(one.name)) }
      const key = JSON.stringify(failure)
      if (!seen.has(key)) found.push(failure)
      seen.add(key)
    }
  }
  return found
}

/** The text of a log file: all of it up to 64 MiB, else its first and last halves. null when it cannot be read. */
export function readLog(path) {
  let fd
  try {
    fd = openSync(path, 'r')
    const { size, isFile } = { size: fstatSync(fd).size, isFile: fstatSync(fd).isFile() }
    if (!isFile) return null
    const take = (from, length) => {
      const buffer = Buffer.alloc(length)
      const got = readSync(fd, buffer, 0, length, from)
      return buffer.subarray(0, got).toString('utf8')
    }
    if (size <= MAX_READ) return take(0, size)
    const half = MAX_READ / 2
    return `${take(0, half)}\n${take(size - half, half)}`
  } catch {
    return null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

const LOG_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const KEEP_MS = 7 * 24 * 3600 * 1000
/** Starts a run's log, `<folder>/<id>.log`: a new 0600 file in this user's own 0700 folder. write(chunk) keeps up to
 * 64 MiB: the first half as it comes, and the last half (the counts and failures are at a run's end), which close()
 * adds after one line saying the log was cut. Throws when it cannot be made. */
export function openLog(folder, id) {
  if (!LOG_ID.test(id)) throw new Error('the log name is not safe')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const stat = lstatSync(folder)
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
    throw new Error('the log folder is not this user\'s own (mode 0700)')
  }
  const path = join(folder, `${id}.log`)
  const fd = openSync(path, 'wx', 0o600)
  const half = MAX_READ / 2
  let [size, ring, at] = [0, null, 0] // ring: the last `half` bytes past the first half, the oldest at `at`
  return {
    path,
    write(chunk) {
      const bytes = Buffer.from(chunk)
      const head = bytes.subarray(0, Math.max(0, half - size))
      if (head.length > 0) writeFileSync(fd, head)
      size += bytes.length
      const rest = bytes.subarray(head.length).subarray(-half)
      if (rest.length === 0) return
      ring ??= Buffer.allocUnsafe(half)
      const first = rest.copy(ring, at)
      rest.copy(ring, 0, first)
      at = (at + rest.length) % half
    },
    close() {
      try {
        if (size > MAX_READ) writeFileSync(fd, `\n${NAME}: log cut at 64 MiB, its middle is left out\n`)
        const held = Math.min(Math.max(0, size - half), half)
        if (held > 0 && held < half) writeFileSync(fd, ring.subarray(0, held))
        if (held === half) for (const part of [ring.subarray(at), ring.subarray(0, at)]) writeFileSync(fd, part)
      } finally {
        closeSync(fd)
      }
    },
  }
}
/** Writes a run's whole log at once: openLog, write, close; the path. */
export function writeLog(folder, id, text) {
  const log = openLog(folder, id)
  try {
    log.write(String(text))
  } finally {
    log.close()
  }
  return log.path
}
/** Removes the logs of green or old records: see the top of this file. */
export function pruneLogs(folder, { now, keep = () => false }) {
  const removed = []
  let names = []
  try { names = readdirSync(folder) } catch { return removed }
  for (const name of names) {
    const id = name.endsWith('.log') ? name.slice(0, -4) : null
    const stat = id === null ? null : lstatSync(join(folder, name), { throwIfNoEntry: false })
    if (stat?.isFile() && now - stat.mtimeMs > KEEP_MS && !keep(id)) {
      try { unlinkSync(join(folder, name)); removed.push(id) } catch { /* left for the next run */ }
    }
  }
  return removed
}

/** Returns the exit code. A test passes its own `out` and `err`. */
export function main(args, system = { out: (t) => process.stdout.write(t), err: (t) => process.stderr.write(t) }) {
  if (args.length !== 1 || args[0].startsWith('-')) return system.err(`${NAME}: one log file is needed\n${USAGE}\n`), 2
  const text = readLog(args[0])
  if (text === null) return system.err(`${NAME}: cannot read ${clean(args[0])}\n`), 2
  system.out(`${summarize(text, args[0]).lines.join('\n')}\n`)
  return 0
}

/** How node started this script: 'file', or null when imported (as check-records.mjs). */
function startedFrom() {
  try {
    const own = fileURLToPath(import.meta.url)
    const [, arg] = process.argv
    if (basename(own).startsWith('[eval')) return null
    return existsSync(arg) && realpathSync(arg) === realpathSync(own) ? 'file' : null
  } catch {
    return null
  }
}
if (startedFrom() === 'file') process.exitCode = main(process.argv.slice(2))
