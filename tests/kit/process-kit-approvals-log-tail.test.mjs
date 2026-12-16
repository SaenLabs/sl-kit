/**
 * process-kit-approvals-log-tail.test.mjs: kit 1.8.8, the approvals check reads the session log from the epic's start,
 * found from the end, never from byte 0 (`kit/core/.saen/approvals-transcript.mjs` THE START and THE CACHE, through
 * ownerMessages(path, { since }) and through `approvals.mjs check`).
 *
 * Every read of the log goes through `system.readSync`; the cases pass a counting one, so "reads under 16 MiB" is the
 * bytes the reader asked the file for. DW-4: a 500 MB log whose epic starts in its last 5 MB. DW-5: the cache keeps the
 * start. DW-6: the fall-backs to byte 0, each with its line. DW-7: the one line with the size and time.
 *
 * Logs are made in a temporary folder and removed after each case; the 500 MB one is written from one repeated block
 * and never committed. No case reads the real home or the real state folder.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as A from '../../kit/core/.saen/approvals.mjs'
import * as T from '../../kit/core/.saen/approvals-transcript.mjs'

const S1 = 'ddddddd1-0000-4000-8000-000000000001'
const MiB = 1024 * 1024
const SINCE = Date.parse('2026-12-05T12:00:00Z') // the epic folder's first commit
const OLD = Date.parse('2026-12-01T09:00:00Z')
const NEW = Date.parse('2026-12-08T10:00:00Z')
const NOTE = /^approvals: read \d+\.\d MB of the session log in \d+\.\d s$/
const FROM_0 = (why) => `approvals: the session log was read from its start (${why})`

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-log-tail-')))
  scratch.push(d)
  return d
}
process.env.SAEN_STATE_DIR = temp() // never the real state folder

const iso = (ms) => new Date(ms).toISOString()
const typed = (text, ms) => ({ type: 'user', origin: { kind: 'human' }, timestamp: iso(ms), message: { role: 'user', content: text } })
const jsonl = (lines) => lines.map((l) => `${JSON.stringify(l)}\n`).join('')
/** About 1 KiB of assistant text at `ms` (no time when `ms` is null), as one log line. */
const filler = (ms) => `${JSON.stringify({ type: 'assistant', ...(ms === null ? {} : { timestamp: iso(ms) }), message: { content: [{ type: 'text', text: 'x'.repeat(900) }] } })}\n`
/** A block of `bytes` (rounded up to whole lines) of filler lines at `ms`. */
const block = (ms, bytes) => filler(ms).repeat(Math.ceil(bytes / Buffer.byteLength(filler(ms))))

/** Writes `parts` (strings, or [text, times] to write one text many times) to a new log; returns its path. */
function makeLog(parts, dir = temp()) {
  const path = join(dir, `${S1}.jsonl`)
  const fd = openSync(path, 'w')
  try {
    for (const part of parts) {
      const [text, times] = Array.isArray(part) ? part : [part, 1]
      const buffer = Buffer.from(text)
      for (let i = 0; i < times; i++) writeSync(fd, buffer)
    }
  } finally {
    closeSync(fd)
  }
  return path
}
/** ownerMessages with a counting read and the notes kept: { read, bytes, notes, texts }. */
function readLog(path, system = {}) {
  const counted = { bytes: 0, notes: [] }
  const readSyncCounted = (fd, buffer, at, length, position) => {
    const got = readSync(fd, buffer, at, length, position)
    counted.bytes += got
    return got
  }
  const read = T.ownerMessages(path, { ...T.SYSTEM, since: SINCE, readSync: readSyncCounted, note: (line) => counted.notes.push(line), ...system })
  return { read, bytes: counted.bytes, notes: counted.notes, texts: read.ok ? read.messages.map((m) => m.text) : null }
}

const HEAD = typed('an old owner message', OLD)
const TAIL = [typed('approve the demo plan', NEW), typed('ready to implement it now', NEW + 60_000)]

describe('DW-4: a first uncached read finds the epic start by a search on the lines\' times', () => {
  it('a 500 MB log whose epic starts in its last 5 MB: under 16 MiB read, the new messages found, the old one not', () => {
    const dir = temp()
    try {
      const big = block(OLD, 4 * MiB)
      const path = makeLog([jsonl([HEAD]), [big, 125], block(NEW - 3_600_000, 2 * MiB), jsonl(TAIL), block(NEW + 120_000, 3 * MiB)], dir)
      const size = statSync(path).size
      expect(size).toBeGreaterThan(500 * 1000 * 1000)
      const { read, bytes, notes, texts } = readLog(path)
      expect(read.ok).toBe(true)
      expect(texts).toEqual(TAIL.map((l) => l.message.content))
      expect(bytes).toBeGreaterThan(0) // every read went through the counting readSync
      expect(bytes).toBeLessThan(16 * MiB)
      expect(notes).toHaveLength(1)
      expect(notes[0]).toMatch(NOTE)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 180_000)
  it('a 4 MiB line at the search point is skipped and the search goes on', () => {
    const long = `${JSON.stringify({ type: 'assistant', timestamp: iso(OLD), message: { content: 'y'.repeat(4 * MiB + 1024) } })}\n`
    const path = makeLog([jsonl([HEAD]), block(OLD, 5 * MiB), long, block(OLD, 5 * MiB), jsonl(TAIL)])
    const { texts, bytes, notes } = readLog(path)
    expect(texts).toEqual(TAIL.map((l) => l.message.content))
    expect(bytes).toBeLessThan(statSync(path).size)
    expect(notes.filter((n) => n.startsWith('approvals: the session log'))).toEqual([])
  })
  it('no `since` (the ask guard\'s call) reads from 0 as before', () => {
    const path = makeLog([jsonl([HEAD]), block(OLD, 3 * MiB), jsonl(TAIL)])
    const { texts, bytes } = readLog(path, { since: undefined })
    expect(texts).toEqual([HEAD, ...TAIL].map((l) => l.message.content))
    expect(bytes).toBeGreaterThanOrEqual(statSync(path).size)
  })
  it('an epic start newer than every line: none of the old messages is read', () => {
    const path = makeLog([jsonl([HEAD]), block(OLD, 3 * MiB), jsonl([typed('approve the demo plan', OLD + 60_000)])])
    const { read, texts } = readLog(path, { since: NEW })
    expect(read.ok).toBe(true)
    expect(texts).not.toContain(HEAD.message.content)
  })
})

describe('DW-5: the cache keeps the start; a later call reads only the bytes after the cached size', () => {
  it('start and since saved; the next call reads the new bytes only; a call with no since reads the part before', () => {
    const cacheDir = join(temp(), 'cache')
    const path = makeLog([jsonl([HEAD]), block(OLD, 8 * MiB), jsonl(TAIL)])
    const first = readLog(path, { cacheDir })
    expect(first.texts).toEqual(TAIL.map((l) => l.message.content))
    expect(first.bytes).toBeLessThan(4 * MiB)
    const cache = JSON.parse(readFileSync(join(cacheDir, `${S1}.json`), 'utf8'))
    expect(cache.start).toBeGreaterThan(4 * MiB)
    expect(cache.since).toBe(SINCE - 3_600_000)
    expect(cache.size).toBe(statSync(path).size)
    const more = jsonl([typed('one more', NEW + 600_000)])
    appendFileSync(path, more)
    const second = readLog(path, { cacheDir })
    expect(second.texts).toEqual([...TAIL.map((l) => l.message.content), 'one more'])
    expect(second.bytes).toBeLessThan(Buffer.byteLength(more) + 4 * 64 * 1024 + 2 * 4096 + 1024) // the new line, the cached lines, the mark
    expect(second.notes).toEqual([])
    const all = readLog(path, { cacheDir, since: undefined })
    expect(all.texts).toEqual([HEAD.message.content, ...TAIL.map((l) => l.message.content), 'one more'])
    expect(JSON.parse(readFileSync(join(cacheDir, `${S1}.json`), 'utf8'))).toMatchObject({ start: 0, since: null })
  })
})

describe('DW-6: the read falls back to byte 0 as in 1.8.7, and says so in one line', () => {
  const fallBack = (result, why) => {
    expect(result.notes.filter((n) => n.startsWith('approvals: the session log'))).toEqual([FROM_0(why)])
    expect(result.texts).toContain(HEAD.message.content) // read from 0
  }
  it('lines with no time', () => {
    const path = makeLog([block(null, 12 * MiB), jsonl([HEAD]), block(null, 1 * MiB), jsonl(TAIL)])
    fallBack(readLog(path), 'a line with no time')
  })
  it('times out of order: older times forged in the last lines', () => {
    const path = makeLog([jsonl([HEAD]), block(OLD, 3 * MiB), jsonl(TAIL), block(OLD - 10 * 86_400_000, 64 * 1024)])
    fallBack(readLog(path), 'times out of order')
  })
  const cached = () => {
    const cacheDir = join(temp(), 'cache')
    const path = makeLog([jsonl([HEAD]), block(OLD, 3 * MiB), jsonl(TAIL)])
    expect(readLog(path, { cacheDir }).texts).not.toContain(HEAD.message.content)
    return { cacheDir, path }
  }
  it('a log that shrank', () => {
    const { cacheDir, path } = cached()
    writeFileSync(path, `${jsonl([HEAD])}${block(OLD, 2 * MiB)}${jsonl(TAIL)}`) // in place: same inode
    fallBack(readLog(path, { cacheDir }), 'the log shrank')
  })
  it('a log replaced by another file (a new inode: rotated)', () => {
    const { cacheDir, path } = cached()
    const other = join(dirname(path), 'other.jsonl')
    writeFileSync(other, `${jsonl([HEAD])}${block(OLD, 3 * MiB)}${jsonl(TAIL)}${jsonl([typed('later', NEW + 600_000)])}`)
    renameSync(other, path)
    fallBack(readLog(path, { cacheDir }), 'the log changed dev or inode')
  })
  it('a log whose first bytes changed (its mark)', () => {
    const { cacheDir, path } = cached()
    const fd = openSync(path, 'r+')
    writeSync(fd, Buffer.from(JSON.stringify(typed('an old owner messagE', OLD))), 0, undefined, 0)
    closeSync(fd)
    const result = readLog(path, { cacheDir })
    expect(result.notes.filter((n) => n.startsWith('approvals: the session log'))).toEqual([FROM_0('the log changed its mark')])
    expect(result.texts).toContain('an old owner messagE')
  })
})

describe('DW-7: the first uncached read prints its size and time once', () => {
  it('ownerMessages: one line on the first read, none on the cached one; none for a log of 1 MiB or less', () => {
    const cacheDir = join(temp(), 'cache')
    const path = makeLog([jsonl([HEAD]), block(OLD, 3 * MiB), jsonl(TAIL)])
    const first = readLog(path, { cacheDir })
    expect(first.notes).toHaveLength(1)
    expect(first.notes[0]).toMatch(NOTE)
    expect(readLog(path, { cacheDir }).notes).toEqual([])
    expect(readLog(makeLog([jsonl([HEAD, ...TAIL])])).notes).toEqual([])
  })
  it('approvals.mjs check prints it to stderr, with the log read from the epic\'s first commit on', async () => {
    const base = temp()
    const [root, home] = [join(base, 'repo'), join(base, 'home')]
    mkdirSync(join(root, 'docs', 'epics', '12-demo', 'stories'), { recursive: true })
    const env = { PATH: process.env.PATH ?? '', HOME: home, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_COMMITTER_DATE: iso(SINCE), GIT_AUTHOR_DATE: iso(SINCE) }
    const git = (args) => spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, env })
    git(['init', '-q', '-b', 'main'])
    const record = (title, words) => `- **${title}**: 2026-12-08, the owner: "${words}" (session ${S1})`
    writeFileSync(join(root, 'docs/epics/12-demo/README.md'), ['# Epic 12', '', '## Approvals', '', record('Plan approved', 'approve the demo plan'),
      '- **UI approved**: not needed: no screens', record('Ready to implement', 'ready to implement it now'), ''].join('\n'))
    writeFileSync(join(root, 'docs/epics/12-demo/stories/STORY-12.1-a.md'), '# Story 12.1: a\n\n## Goal\n\nBuild it.\n\n## Screens and flow\n\nNo UI\n\n## Done When\n')
    mkdirSync(join(root, '.saen'))
    writeFileSync(join(root, '.saen/process.json'), JSON.stringify({ approvals: { since: '2026-12-01' } }))
    git(['add', '-A'])
    expect(git(['commit', '-q', '-m', 'epic']).status).toBe(0)
    const folder = join(home, '.claude', 'projects', root.replace(/[^A-Za-z0-9]/g, '-'))
    mkdirSync(folder, { recursive: true })
    const path = makeLog([jsonl([HEAD]), block(OLD, 10 * MiB), jsonl(TAIL)], folder)
    const out = []
    let bytes = 0
    const readSyncCounted = (...args) => { const got = readSync(...args); bytes += got; return got }
    const system = { ...T.SYSTEM, home: () => home, cwd: () => root, out: (t) => out.push(['out', t]), err: (t) => out.push(['err', t]), env: () => undefined, readSync: readSyncCounted }
    expect(await A.main(['check', 'docs/epics/12-demo'], system)).toBe(0)
    const err = out.filter(([kind]) => kind === 'err').map(([, t]) => t.replace(/\n$/, ''))
    expect(err).toHaveLength(1)
    expect(err[0]).toMatch(NOTE)
    expect(out.filter(([kind]) => kind === 'out').map(([, t]) => t)).toEqual([`approvals: read the log of session ${S1}: ${path}\n`, 'approvals: approved\n'])
    expect(bytes).toBeLessThan(statSync(path).size / 2)
  })
})
