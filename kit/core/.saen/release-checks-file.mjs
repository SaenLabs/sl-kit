// release-checks-file.mjs: the release checklist's files (kit 1.9.8): their format and chain, the readers the gates
// use (readChecklist, appendOnly, historyLines) and the one way they are written. release-checks.mjs is the command.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's check-chain.mjs, opt-in.mjs and run-ledger.mjs beside it. It starts only git,
// through the caller's system, from a list of arguments. Importing it runs nothing; it has no command line.
//
// THE FILES (design attack H1, H2), all under docs/releases/checks/ and nowhere else:
//   next/<epic folder>.md   one per epic, written on its integration branch: its add, none and correct rows
//   next/_release.md        the release's own rows: start, tick, close
//   <version>/              a closed release: next/'s files as close moved them; next/ then holds a new _release.md
//                           whose Follows line carries the closed _release.md's last hash
// A FILE: the fixed header (headerOf: the title names the file, a `Follows:` line, the table head), then one Markdown
// table row an event, `| <op> | <id> | <time> | <data> | <hash> |`:
//   op     add, none, correct (an epic file); start, tick, close (_release.md)
//   id     an entry id `<epic number>-<n>`; for start and close the version
//   data   a JSON object: add { what, verify, paths, evidence }; none { reason }; correct { why, and any of what,
//          verify, paths, evidence }; start { commit }; tick { epic, evidence }; close { commit, run }
//   hash   the first 16 hex of the sha256 of the line before (the Follows line for the first row), a line break, and
//          the row's own text up to its hash
// A file whose header changed, whose chain breaks, that holds a control character, a row of another shape, a correct
// or tick of an entry it does not have, is refused, naming the file and the row. The chain is a mistake guard: it
// holds no secret, so a hand edit is found, not made impossible (design attack M3).
//
// THE WRITES (DW-9): docs, docs/releases, docs/releases/checks and the folder written to must be real folders (made
// 0755 when absent), each file a regular file or absent, never a link; one row is one open(O_APPEND|O_NOFOLLOW) and
// one write.
//
// Exports: ROOT, NEXT, RELEASE, EPIC, VERSION, HIDDEN, KINDS, EVIDENCE, isText, isVerify, isPaths, headerOf, rowLine,
// parseFile, diskFiles(top), readChecklist(top, commit, system) -> { entries: [{ id, epic, path, state, none, what,
// verify, paths, evidence, row }], release: { follows, rows, start, ticks } } or { error }, appendOnly(top, base, head,
// system) -> lines, sinceClose(top, ref, system), historyLines(top, system), Refusal, appendRow, createFile, removeFile,
// folders.
import { createHash } from 'node:crypto'
import { chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, unlinkSync,
  writeSync } from 'node:fs'
import { join } from 'node:path'
import { defaultRefCommits } from './check-chain.mjs'
import { pathPatternProblem } from './opt-in.mjs'
import { safeText } from './run-ledger.mjs'

export const ROOT = 'docs/releases/checks'
export const NEXT = `${ROOT}/next`
export const RELEASE = '_release.md'
export const EPIC = /^(\d{1,4})-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
export const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.]{1,40})?$/
// eslint-disable-next-line no-control-regex
export const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/
const RECORD = /^[0-9a-f]{12}$/
const ROW = /^\| ([a-z]+) \| ([^ |]+) \| ([^ |]+) \| (\{[^|]*\}) \| ([0-9a-f]{16}) \|$/
const FOLLOWS = /^Follows: (none|[0-9a-f]{16})$/
const HEADER_LINES = 9
const FOLLOWS_AT = 5
const MAX_FILE = 1024 * 1024
const MAX_FILES = 2000
const MAX_COMMITS = 2000
export const KINDS = Object.freeze(['route', 'flow', 'screen', 'device', 'manual'])
export const EVIDENCE = Object.freeze(['test', 'screenshot', 'log-line', 'live-row', 'manual'])
const OPS = { epic: ['add', 'none', 'correct'], release: ['start', 'tick', 'close'] }
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const short = (sha) => String(sha).slice(0, 12)
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** True for a text of min to max characters with no control character and no `|`. */
export const isText = (value, min, max) => typeof value === 'string' && !HIDDEN.test(value) && !value.includes('|') &&
  [...value].length >= min && [...value].length <= max && value.trim() === value
/** A --verify item: `<kind>:<value>`, the value 1 to 200 characters with no comma. */
export const isVerify = (item) => typeof item === 'string' && KINDS.includes(item.split(':')[0]) &&
  isText(item.slice(item.indexOf(':') + 1), 1, 200) && !item.includes(',')
/** A --paths item: an opt-in.mjs path pattern with no comma. */
export const isPaths = (item) => pathPatternProblem(item) === null && !item.includes(',') && !item.includes('|')
const isList = (list, fits, min) => Array.isArray(list) && list.length >= min && list.length <= 50 && list.every(fits) &&
  new Set(list).size === list.length
const keysAre = (data, keys, optional = []) => Object.keys(data).every((key) => keys.includes(key) ||
  optional.includes(key)) && keys.every((key) => Object.hasOwn(data, key))

/** True when `data` is the data of a row of `op` (the top of this file). */
function dataFits(op, data) {
  if (!isObject(data)) return false
  const fields = { what: (v) => isText(v, 1, 300), verify: (v) => isList(v, isVerify, 1),
    paths: (v) => isList(v, isPaths, 0), evidence: (v) => EVIDENCE.includes(v) }
  const some = (keys) => keys.every((key) => !Object.hasOwn(data, key) || fields[key](data[key]))
  if (op === 'add') return keysAre(data, ['what', 'verify', 'paths', 'evidence']) && some(Object.keys(fields))
  if (op === 'none') return keysAre(data, ['reason']) && isText(data.reason, 10, 300)
  if (op === 'correct') {
    return keysAre(data, ['why'], Object.keys(fields)) && isText(data.why, 10, 300) && Object.keys(data).length > 1 &&
      some(Object.keys(fields))
  }
  if (op === 'start') return keysAre(data, ['commit']) && COMMIT.test(data.commit ?? '')
  if (op === 'close') return keysAre(data, ['commit', 'run']) && COMMIT.test(data.commit ?? '') && RECORD.test(data.run ?? '')
  return keysAre(data, ['epic', 'evidence']) && EPIC.test(data.epic ?? '') &&
    isList(data.evidence, (one) => isText(one, 3, 600), 1)
}

// ── the format ───────────────────────────────────────────────────────────────
/** The header of the file `name` (an epic folder or `_release`), with its Follows value. */
export const headerOf = (name, follows = 'none') => [
  `# Release checks: ${name}`,
  '',
  'Written only by `node .saen/release-checks.mjs`. Each row ends with a hash of the row before and its own text, so a',
  'hand edit is found. Never edit, move or delete a row: `correct` supersedes an entry.',
  '',
  `Follows: ${follows}`,
  '',
  '| op | id | time | data | hash |',
  '|---|---|---|---|---|',
]
/** The row of `op` after the line `before`: its whole line. */
export function rowLine(before, op, id, time, data) {
  const text = `| ${op} | ${id} | ${time} | ${JSON.stringify(data)} |`
  return `${text} ${sha256(`${before}\n${text}`).slice(0, 16)} |`
}
/** The rows of a file as written, checked no further: [{ n, line, op, id }], for appendOnly. */
function looseRows(text) {
  return String(text).split('\n').slice(HEADER_LINES).filter((line) => line !== '').map((line, i) => {
    const found = /^\| ([^|]*?) \| ([^|]*?) \|/.exec(line)
    return { n: i + 1, line, text: line.replace(/ [0-9a-f]{16} \|$/, ''), op: found?.[1] ?? '?',
      id: safeText(found?.[2] ?? '?').slice(0, 40) }
  })
}
const followsOf = (text) => FOLLOWS.exec(String(text).split('\n')[FOLLOWS_AT] ?? '')?.[1] ?? null

/** A checklist file's text, read: { follows, rows: [{ n, line, op, id, time, data, hash }] } or { error }. */
export function parseFile(name, text) {
  const own = name === RELEASE ? '_release' : name.replace(/\.md$/, '')
  if (!(name === RELEASE || (name.endsWith('.md') && EPIC.test(own)))) return { error: 'is not a checklist file' }
  if (typeof text !== 'string' || !text.endsWith('\n')) return { error: 'does not end with a line break' }
  const lines = text.slice(0, -1).split('\n')
  const bad = lines.findIndex((line) => HIDDEN.test(line))
  const where = (i) => (i < HEADER_LINES ? 'the header' : `row ${i - HEADER_LINES + 1}`)
  if (bad >= 0) return { error: `${where(bad)} holds a control character`, row: bad - HEADER_LINES + 1 }
  const follows = FOLLOWS.exec(lines[FOLLOWS_AT] ?? '')?.[1]
  const header = headerOf(own, follows)
  if (follows === undefined || (name !== RELEASE && follows !== 'none') ||
    header.some((line, i) => lines[i] !== line)) return { error: 'its header was changed' }
  const rows = []
  let before = lines[FOLLOWS_AT]
  for (const [i, line] of lines.slice(HEADER_LINES).entries()) {
    const found = ROW.exec(line)
    const n = i + 1
    if (!found) return { error: `row ${n} is not a row of the checklist`, row: n }
    const [, op, id, time, json, hash] = found
    let data = null
    try { data = JSON.parse(json) } catch { /* not JSON: refused below */ }
    const text = line.slice(0, -' 0123456789abcdef |'.length)
    if (!OPS[name === RELEASE ? 'release' : 'epic'].includes(op) || !TIME.test(time) || !dataFits(op, data)) {
      return { error: `row ${n} (${safeText(id).slice(0, 40)}) is not of its shape`, row: n }
    }
    if (sha256(`${before}\n${text}`).slice(0, 16) !== hash) {
      return { error: `the chain breaks at row ${n} (${safeText(id).slice(0, 40)})`, row: n }
    }
    rows.push({ n, line, op, id, time, data, hash })
    before = line
  }
  return { follows, rows }
}

// ── reading ──────────────────────────────────────────────────────────────────
/** git's answer as { ok, out }. */
const gitOf = (top, system) => (...args) => {
  const r = system.git(top, args)
  return { ok: r.status === 0, status: r.status, out: r.stdout ?? '' }
}
/** The files under `folder` at `commit`: Map path -> text, or { error } (a link, a file not regular or too large). */
function commitFiles(top, commit, folder, system) {
  const git = gitOf(top, system)
  const listed = git('ls-tree', '-r', '-z', '--full-tree', commit, '--', folder)
  if (!listed.ok) return { error: `git cannot read ${folder} at ${short(commit)}` }
  const files = new Map()
  for (const entry of listed.out.split('\0').filter(Boolean).slice(0, MAX_FILES + 1)) {
    const found = /^(\d{6}) (\w+) ([0-9a-f]{40,64})\t(.*)$/s.exec(entry)
    if (!found || files.size >= MAX_FILES) return { error: `${folder} at ${short(commit)} cannot be read` }
    const [, mode, type, oid, path] = found
    if (mode === '120000') return { error: `${safeText(path)} is a link at ${short(commit)}` }
    if (type !== 'blob' || !['100644', '100755'].includes(mode)) return { error: `${safeText(path)} is not a file` }
    const blob = git('cat-file', 'blob', oid)
    if (!blob.ok || blob.out.length > MAX_FILE) return { error: `${safeText(path)} cannot be read at ${short(commit)}` }
    files.set(path, blob.out)
  }
  return { files }
}
/** next/'s files on disk: Map path -> text, or { error }. A link anywhere on the way, or a file not regular, refuses.
 * A name that starts with a dot (.DS_Store, an editor's swap file) is not a checklist file and is left out (F-L4). */
export function diskFiles(top) {
  const files = new Map()
  for (const folder of ['docs', 'docs/releases', ROOT, NEXT]) {
    const info = lstatSync(join(top, folder), { throwIfNoEntry: false })
    if (info === undefined) return { files }
    if (!info.isDirectory()) return { error: `${folder} is ${info.isSymbolicLink() ? 'a link' : 'not a folder'}` }
  }
  for (const name of readdirSync(join(top, NEXT)).filter((one) => !one.startsWith('.')).sort()) {
    const path = `${NEXT}/${name}`
    let fd
    try {
      fd = openSync(join(top, path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      const info = fstatSync(fd)
      if (!info.isFile() || info.size > MAX_FILE) return { error: `${safeText(path)} is not a regular file` }
      files.set(path, readFileSync(fd, 'utf8'))
    } catch (error) {
      return { error: `${safeText(path)} ${error.code === 'ELOOP' ? 'is a link' : 'cannot be read'}` }
    } finally {
      if (fd !== undefined) closeSync(fd)
    }
  }
  return { files }
}

/** The checklist's entries and release rows from next/'s files (see the top of this file), or { error }. */
function model(files) {
  const entries = []
  let release = { follows: 'none', rows: [], start: null, ticks: [] }
  for (const [path, text] of files) {
    const name = path.slice(NEXT.length + 1)
    if (name.includes('/')) return { error: `${safeText(path)} is not a checklist file` }
    const parsed = parseFile(name, text)
    if (parsed.error) return { error: `${safeText(path)}: ${parsed.error}`, path, row: parsed.row ?? null }
    if (name === RELEASE) {
      release = { follows: parsed.follows, rows: parsed.rows, start: null, ticks: [] }
      continue
    }
    const epic = name.slice(0, -3)
    const number = String(Number(EPIC.exec(epic)[1]))
    const own = new Map()
    for (const row of parsed.rows) {
      const fail = (why) => ({ error: `${safeText(path)}: row ${row.n} (${safeText(row.id)}) ${why}`, path, row: row.n })
      if (row.op === 'correct') {
        const entry = own.get(row.id)
        if (!entry || entry.none) return fail('corrects an entry this file does not have')
        const { why, ...fields } = row.data
        Object.assign(entry, fields, { corrected: [...entry.corrected, row] })
        continue
      }
      if (!new RegExp(`^${number}-\\d{1,4}$`).test(row.id) || own.has(row.id)) return fail('has an id of another epic or twice')
      const entry = { id: row.id, epic, path, none: row.op === 'none', state: row.op === 'none' ? 'none' : 'open',
        what: row.op === 'none' ? row.data.reason : row.data.what, verify: row.data.verify ?? [], paths: row.data.paths ?? [],
        evidence: row.data.evidence ?? null, row, corrected: [] }
      own.set(row.id, entry)
      entries.push(entry)
    }
  }
  for (const row of release.rows) {
    const fail = (why) => ({ error: `${NEXT}/${RELEASE}: row ${row.n} (${safeText(row.id)}) ${why}`, path: `${NEXT}/${RELEASE}`, row: row.n })
    if (row.op === 'start' || row.op === 'close') {
      if (!VERSION.test(row.id)) return fail('names no version')
      if (row.op === 'close' && row !== release.rows.at(-1)) return fail('is a close that is not the last row')
      if (row.op === 'start') release = { ...release, start: { version: row.id, commit: row.data.commit, row }, ticks: [] }
      continue
    }
    const entry = entries.find((one) => one.id === row.id && one.epic === row.data.epic)
    if (release.start === null) return fail('ticks before a start')
    if (!entry || entry.none) return fail('ticks an entry the checklist does not have')
    release.ticks.push(row)
  }
  for (const tick of release.ticks) entries.find((one) => one.id === tick.id && one.epic === tick.data.epic).state = 'ticked'
  return { entries, release }
}

/** The checklist at `commit` (null: on disk): { entries, release } or { error, path?, row? }. See the top of this
 * file. `system.git(top, args)` -> { status, stdout } (check-records.mjs's). */
export function readChecklist(top, commit = null, system) {
  const read = commit === null ? diskFiles(top) : commitFiles(top, commit, NEXT, system)
  if (read.error) return { error: read.error }
  return model(read.files)
}

// ── append only ──────────────────────────────────────────────────────────────
/** The line saying how the rows of `was` are not the first rows of `now` at `path`, or null. */
function rowsLine(path, was, now) {
  if (was.every((row, i) => now[i]?.line === row.line)) return null
  const texts = new Set(now.map((row) => row.text))
  const gone = was.find((row) => !texts.has(row.text))
  const old = new Set(was.map((row) => row.text))
  if (gone) {
    const edited = now.some((row) => row.op === gone.op && row.id === gone.id && !old.has(row.text))
    return `checks: ${safeText(path)}: row ${gone.id} (${safeText(gone.op)}) was ${edited ? 'edited' : 'removed'}`
  }
  const moved = was.find((row, i) => now[i]?.text !== row.text) ?? was.find((row, i) => now[i]?.line !== row.line)
  return `checks: ${safeText(path)}: row ${moved.id} (${safeText(moved.op)}) was moved`
}

/** The lines refusing a change of the checklist from `base` to `head` (none: each file at head starts with every
 * row of the same file at base, a closed folder unchanged; a file close moved counts only through the Follows chain
 * from base's _release.md). [] when it holds. */
export function appendOnly(top, base, head, system) {
  const [was, now] = [commitFiles(top, base, ROOT, system), commitFiles(top, head, ROOT, system)]
  if (was.error || now.error) return [`checks: the release checklist cannot be read: ${was.error ?? now.error}`]
  const lines = []
  for (const [path, text] of was.files) {
    if (!path.startsWith(`${NEXT}/`) && now.files.get(path) !== text) lines.push(`checks: ${safeText(path)}: a closed file was changed or removed`)
  }
  // the closes between: from base's _release.md, each closed _release.md that starts with its rows, by Follows
  const closed = []
  let rows = looseRows(was.files.get(`${NEXT}/${RELEASE}`) ?? '')
  let follows = followsOf(was.files.get(`${NEXT}/${RELEASE}`) ?? '') ?? 'none'
  for (;;) {
    const nowNext = now.files.get(`${NEXT}/${RELEASE}`)
    if (nowNext === undefined || followsOf(nowNext) === follows) break
    const next = [...now.files.keys()].find((path) => path.endsWith(`/${RELEASE}`) && !was.files.has(path) &&
      !closed.includes(path) && followsOf(now.files.get(path)) === follows &&
      rowsLine(path, rows, looseRows(now.files.get(path))) === null && looseRows(now.files.get(path)).at(-1)?.op === 'close')
    if (next === undefined) {
      lines.push(`checks: ${NEXT}/${RELEASE}: its rows were neither kept nor closed by close (Follows ${follows})`)
      break
    }
    closed.push(next)
    const last = looseRows(now.files.get(next)).at(-1).line
    follows = /([0-9a-f]{16}) \|$/.exec(last)?.[1] ?? '?'
    rows = []
  }
  const folders = closed.map((path) => path.slice(0, -RELEASE.length - 1))
  for (const [path, text] of was.files) {
    if (!path.startsWith(`${NEXT}/`)) continue
    const name = path.slice(NEXT.length + 1)
    const target = [...folders.map((folder) => `${folder}/${name}`), path].find((one) => now.files.has(one))
    if (target === undefined) {
      const gone = looseRows(text)[0]
      if (gone) lines.push(`checks: ${safeText(path)}: row ${gone.id} (${safeText(gone.op)}) was removed`)
      continue
    }
    const line = rowsLine(path, looseRows(text), looseRows(now.files.get(target)))
    if (line) lines.push(line)
  }
  for (const [path, text] of now.files) {
    if (!path.startsWith(`${NEXT}/`)) continue
    const parsed = parseFile(path.slice(NEXT.length + 1), text)
    if (parsed.error && !lines.some((one) => one.startsWith(`checks: ${safeText(path)}:`))) {
      lines.push(`checks: ${safeText(path)} at ${short(head)}: ${parsed.error}`)
    }
  }
  return lines
}

/** git's exclusions (`^<parent>` of the commit that added the last closed folder at `ref`) that leave the commits since
 * the last close, that close included; [] when nothing was ever closed. */
export function sinceClose(top, ref, system) {
  const git = gitOf(top, system)
  const release = commitFiles(top, ref, NEXT, system).files?.get(`${NEXT}/${RELEASE}`)
  const follows = release === undefined ? 'none' : followsOf(release)
  if (follows === 'none' || follows === null) return []
  const all = commitFiles(top, ref, ROOT, system).files ?? new Map()
  const closed = [...all.keys()].find((path) => path.endsWith(`/${RELEASE}`) && !path.startsWith(`${NEXT}/`) &&
    /([0-9a-f]{16}) \|$/.exec(looseRows(all.get(path)).at(-1)?.line ?? '')?.[1] === follows)
  const added = closed && git('log', '--format=%H', '--diff-filter=A', '-1', ref, '--', closed)
  const at = added?.ok ? added.out.trim() : ''
  if (!COMMIT.test(at)) return []
  return git('rev-parse', `${at}^@`).out.split('\n').filter((one) => COMMIT.test(one)).map((one) => `^${one}`)
}

/** appendOnly over every default-ref commit that touched docs/releases/checks/ since the last close (each against
 * each of its parents; design attack M3), for start and close. [] when every one holds. */
export function historyLines(top, system) {
  const git = gitOf(top, system)
  const lines = []
  for (const ref of defaultRefCommits((...args) => system.git(top, args))) {
    const listed = git('rev-list', '--full-history', `--max-count=${MAX_COMMITS}`, ref, ...sinceClose(top, ref, system), '--', ROOT)
    if (!listed.ok) {
      lines.push(`checks: git cannot list the checklist's history on ${short(ref)}`)
      continue
    }
    for (const commit of listed.out.split('\n').filter((one) => COMMIT.test(one))) {
      const parents = git('rev-parse', `${commit}^@`).out.split('\n').filter((one) => COMMIT.test(one))
      for (const parent of parents) lines.push(...appendOnly(top, parent, commit, system).map((line) => `${line} (in ${short(commit)})`))
    }
  }
  return [...new Set(lines)]
}

// ── writing ──────────────────────────────────────────────────────────────────
export class Refusal extends Error {}
const refuse = (text) => {
  throw new Refusal(text)
}
/** Each folder of `rel` from docs on: a real folder, made 0755 when absent; a link or a file refuses. */
export function folders(top, rel) {
  const parts = rel.split('/')
  for (let i = 1; i <= parts.length; i += 1) {
    const path = parts.slice(0, i).join('/')
    let info = lstatSync(join(top, path), { throwIfNoEntry: false })
    if (info === undefined) {
      mkdirSync(join(top, path), { mode: 0o755 })
      chmodSync(join(top, path), 0o755)
      info = lstatSync(join(top, path))
    }
    if (info.isSymbolicLink() || !info.isDirectory()) refuse(`${path} is ${info.isSymbolicLink() ? 'a link' : 'not a folder'}; nothing written`)
  }
}
const parentOf = (rel) => rel.slice(0, rel.lastIndexOf('/'))
/** Adds one row to the file `rel`: build(text on disk, or null when absent) gives what to add; one open and one write.
 * A link, or a file that is not regular, refuses. Returns what was added. */
export function appendRow(top, rel, build) {
  folders(top, parentOf(rel))
  const info = lstatSync(join(top, rel), { throwIfNoEntry: false })
  if (info !== undefined && !info.isFile()) refuse(`${rel} is ${info.isSymbolicLink() ? 'a link' : 'not a regular file'}; nothing written`)
  const flags = constants.O_RDWR | constants.O_APPEND | constants.O_NOFOLLOW |
    (info === undefined ? constants.O_CREAT | constants.O_EXCL : 0)
  let fd
  try {
    fd = openSync(join(top, rel), flags, 0o644)
    const opened = fstatSync(fd)
    if (!opened.isFile()) refuse(`${rel} is not a regular file; nothing written`)
    const text = build(info === undefined ? null : readFileSync(fd, 'utf8'))
    const bytes = Buffer.from(text, 'utf8')
    if (writeSync(fd, bytes, 0, bytes.length) !== bytes.length) refuse(`${rel} was written in part`)
    return text
  } catch (error) {
    if (error instanceof Refusal) throw error
    refuse(`${rel} ${error.code === 'ELOOP' ? 'is a link' : error.code === 'EEXIST' ? 'was made meanwhile' : 'cannot be written'}; nothing written`)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
/** Makes the file `rel` new (O_EXCL, never a link) with `text`, in one write. */
export function createFile(top, rel, text) {
  folders(top, parentOf(rel))
  let fd
  try {
    fd = openSync(join(top, rel), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644)
    const bytes = Buffer.from(text, 'utf8')
    if (writeSync(fd, bytes, 0, bytes.length) !== bytes.length) refuse(`${rel} was written in part`)
  } catch (error) {
    if (error instanceof Refusal) throw error
    refuse(`${rel} ${error.code === 'EEXIST' ? 'is already there' : 'cannot be made'}`)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
/** Removes the regular file `rel` (never a link's target). */
export function removeFile(top, rel) {
  const info = lstatSync(join(top, rel), { throwIfNoEntry: false })
  if (info === undefined) return
  if (!info.isFile()) refuse(`${rel} is not a regular file`)
  unlinkSync(join(top, rel))
}
