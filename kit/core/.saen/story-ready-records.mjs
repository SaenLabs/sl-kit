// story-ready-records.mjs: the READY rules of kit 1.8.2 that story-ready.mjs runs when `checks.ready` is on: the
// story's own test run, its live call and its Done When text, read from the check records and from git.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, check-records.mjs and opt-in.mjs, starts only git (from a list of arguments, never through a
// shell) and changes nothing. Importing it runs nothing; the system argument of each function is for tests.
//
// THE SWITCH. `checks.ready` of HEAD's committed `.saen/process.json` (opt-in.mjs readCommitSettings): on by default
// when `layers` holds `guard`, else off. No settings file in HEAD (or no HEAD): off. Settings in error: exit 3. Off,
// nothing here runs and no record is read.
//
// THE RULES, for the story's tip T (HEAD of the working folder's repo) and the commit B that --base names:
//   - --base is needed; a --base that names a file or folder of the top folder is exit 2 (a name git could read as a
//     path); one that is no commit is one finding, and nothing else is checked.
//   - The story file must be inside the top folder and committed at T; its name holds the story id
//     (STORY-<epic>.<n>[a-z]-*.md). Its committed text at T is judged; when the work tree's copy differs, one line
//     says so. Its epic folder is `docs/epics/<folder>/` when the file is under one (allowPaths: that folder).
//   - OWN TESTS: an `own-tests` record of the story (and of that epic folder) with exit 0, clean, that `covers` T,
//     whose `files` hold every test file (check-records isTestFile with `checks.testFiles`) added or changed in
//     `<merge-base of B and T>..T`. None: `story-ready: no own-tests record covering <T 12> (...)`. Records that pass
//     but miss a file: for the newest, `story-ready: test file not in the own-tests run: <path>`, one a file.
//   - LIVE CALL: a header line (before the first `## `) `**Live service**: <name>`, not `none`, needs a `live-call`
//     record of the story with exit 0: `story-ready: no live-call record: <name>`. An empty name, one over 100
//     characters or one with a control character: `story-ready: the Live service line holds no service name: ...`.
//   - DONE WHEN TEXT: each `DW-n` item's requirement text at T equals its text in the story file at B: its first line
//     and the indented lines under it up to its first `- →` evidence line, without the box, whitespace runs made one
//     space. Items are matched by id; items with no id are not compared. Lines: `story-ready: Done When changed: DW-n`,
//     `... removed: DW-n`, `... added: DW-n`, `story-ready: Done When id twice: DW-n` (that id is then not compared).
//     The story file missing at B: `story-ready: the story file is not on <base>: <path>`.
//   - A store that cannot be read (a link, another user's file): `story-ready: check records cannot be read: <why>`.
// Every printed value has its control characters and direction marks escaped.
//
// Exports: SYSTEM, readySettings, readyFindings, requirementTexts.
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import { covers, isTestFile, read, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { readCommitSettings } from './opt-in.mjs'

const NAME = 'story-ready'
const MAX_STORY = 1024 * 1024
const MAX_SERVICE = 100
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const STORY_ID = /^STORY-(\d{1,4}\.\d{1,3}[a-z]?)-/
const EPIC_FOLDER = /^docs\/epics\/([^/]+)\//
const DW_ID = /^(?:\*\*(DW-\d+[a-z]?)[:.)]?\*\*|(DW-\d+[a-z]?)(?![\w-]))/
const LIVE = /^\*\*Live service\*\*:(.*)$/
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g
const HAS_HIDDEN = new RegExp(HIDDEN.source)

/** check-records.mjs's system (git, state folder, repo id) and the record reader. Tests pass their own. */
export const SYSTEM = Object.freeze({ ...RECORDS_SYSTEM, readRecords: (filter, system) => read(filter, system) })

const show = (text) =>
  String(text).replace(HIDDEN, (c) => {
    const code = c.charCodeAt(0)
    return code <= 0xff ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`
  })
const why = (error) => (error instanceof Error ? error.message : String(error))
const cut = (text, n) => [...text].slice(0, n).join('')

/**
 * HEAD's `checks` settings: { on: false } with no settings file in HEAD; { on, testFiles } when good; { error } when
 * the settings are in error (exit 3).
 */
export function readySettings(top, system = SYSTEM) {
  if (system.git(top, ['cat-file', '-e', 'HEAD:.saen/process.json']).status !== 0) return { on: false }
  const { ok, errors, settings } = readCommitSettings('HEAD', top)
  if (ok !== true) return { error: errors.join('; ') }
  return { on: settings.checks.ready === true, testFiles: settings.checks.testFiles }
}

/** The `DW-n` items of `## Done When` (DONE WHEN TEXT above): [{ id, text }], in order; items with no id left out. */
export function requirementTexts(text) {
  const items = []
  let current = null
  let inside = false
  for (const line of text.split(/\r?\n/)) {
    if (/^## /.test(line)) {
      inside = /^## Done When\s*$/.test(line)
      current = null
      continue
    }
    if (!inside) continue
    const box = /^- \[[ xX]\](?:\s+(.*))?$/.exec(line)
    if (box) {
      current = { lines: [box[1] ?? ''], open: true }
      items.push(current)
    } else if (current !== null && (line.trim() === '' || /^\s/.test(line))) {
      if (/^\s+- →/.test(line)) current.open = false
      else if (current.open) current.lines.push(line)
    } else current = null
  }
  return items.flatMap((item) => {
    const joined = item.lines.join(' ').replace(/\s+/g, ' ').trim()
    const id = DW_ID.exec(joined)
    return id === null ? [] : [{ id: id[1] ?? id[2], text: joined }]
  })
}

/** The Done When findings between the story at B (`before`) and at T (`after`). */
function textFindings(before, after) {
  const [old, now] = [requirementTexts(before), requirementTexts(after)]
  const twice = new Set()
  for (const list of [now, old]) {
    const seen = new Set()
    for (const { id } of list) (seen.has(id) ? twice : seen).add(id)
  }
  const lines = [...twice].map((id) => `${NAME}: Done When id twice: ${id}`)
  const at = new Map(now.filter(({ id }) => !twice.has(id)).map((item) => [item.id, item.text]))
  const was = new Set()
  for (const { id, text } of old.filter((item) => !twice.has(item.id))) {
    was.add(id)
    if (!at.has(id)) lines.push(`${NAME}: Done When removed: ${id}`)
    else if (at.get(id) !== text) lines.push(`${NAME}: Done When changed: ${id}`)
  }
  for (const id of at.keys()) if (!was.has(id)) lines.push(`${NAME}: Done When added: ${id}`)
  return lines
}

/** The header's `**Live service**:` name, or null (none, or no line); { bad } for a line that names nothing. */
function liveService(text) {
  for (const line of text.split(/\r?\n/)) {
    if (/^## /.test(line)) break
    const found = LIVE.exec(line)
    if (found === null) continue
    const name = found[1].trim()
    if (name === '' || [...name].length > MAX_SERVICE || HAS_HIDDEN.test(name)) return { bad: cut(found[1].trim(), 60) }
    return name.toLowerCase() === 'none' ? null : { name }
  }
  return null
}

/** A file's text at a commit, or null when the commit has no such file, or it is no UTF-8 text of at most 1 MiB. */
function textAt(git, commit, path) {
  const ran = git('cat-file', 'blob', `${commit}:${path}`)
  if (ran.status !== 0 || Buffer.byteLength(ran.stdout) > MAX_STORY || ran.stdout.includes('\uFFFD')) return null
  return ran.stdout
}

/** The commit a name resolves to, or null. */
function commitOf(git, name) {
  const ran = git('rev-parse', '--verify', '--quiet', `${name}^{commit}`)
  const commit = ran.stdout.trim()
  return ran.status === 0 && COMMIT.test(commit) ? commit : null
}

/** The own-tests and live-call findings, from the records of the story. */
function recordFindings(context, records, system) {
  const { git, top, tip, mergeBase, id, folder, text, testFiles } = context
  const lines = []
  const changed = git('diff', '--name-only', '--no-renames', '-z', '--diff-filter=ACMRT', mergeBase, tip, '--')
  if (changed.status !== 0) return [`${NAME}: git cannot list the story's changes since ${mergeBase.slice(0, 12)}`]
  const tests = changed.stdout.split('\0').filter((path) => path !== '' && isTestFile(path, testFiles))
  const allow = folder === null ? [] : [`docs/epics/${folder}/`]
  const passed = records.filter((r) => r.kind === 'own-tests' && r.exit === 0 && r.clean === true)
  const seen = new Map()
  const covering = passed.filter((r) => {
    if (!seen.has(r.commit)) seen.set(r.commit, covers(r, tip, allow, top, system))
    return seen.get(r.commit)
  })
  const missing = (r) => tests.filter((path) => !r.files.some((entry) => entry.path === path))
  if (covering.length === 0) {
    const run = `node .saen/broker.mjs run --record own-tests --story ${id} -- <the test command>`
    lines.push(`${NAME}: no own-tests record covering ${tip.slice(0, 12)} (${run})`)
  } else if (!covering.some((r) => missing(r).length === 0)) {
    const gaps = missing(covering.at(-1))
    for (const path of gaps) lines.push(`${NAME}: test file not in the own-tests run: ${show(path)}`)
  }
  const live = liveService(text)
  if (live?.bad !== undefined) lines.push(`${NAME}: the Live service line holds no service name: ${show(live.bad)}`)
  else if (live !== null && !records.some((r) => r.kind === 'live-call' && r.exit === 0)) {
    lines.push(`${NAME}: no live-call record: ${show(live.name)}`)
  }
  return lines
}

/**
 * The READY findings of kit 1.8.2 (THE RULES above), for a story file at `storyPath` in the repo at `top` (a real
 * path), --base `base` (null when not given): { lines, notes, text } (text: the story's committed text at T, or null
 * when it cannot be read), or { usage } for exit 2.
 */
export function readyFindings({ top, storyPath, base, testFiles = [] }, system = SYSTEM) {
  const git = (...args) => system.git(top, args)
  const one = (line) => ({ lines: [`${NAME}: ${line}`], notes: [], text: null })
  if (base === null) return one('--base is needed while checks.ready is on (the branch the story was cut from)')
  if (lstatSync(resolve(top, base), { throwIfNoEntry: false }) !== undefined) {
    return { usage: `--base names a file or folder of the repo as well as a ref: ${show(base)}` }
  }
  const tip = commitOf(git, 'HEAD')
  if (tip === null) return one('HEAD is not a commit')
  const from = commitOf(git, base)
  if (from === null) return one(`--base is not a commit: ${show(base)}`)
  let real = null
  try {
    real = realpathSync(storyPath)
  } catch {
    // the story file was read before this runs; it moved since
  }
  const rel = real === null ? '' : relative(top, real)
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return one('the story file is not in this repo, so its records and Done When cannot be checked')
  }
  const path = rel.split(sep).join('/')
  const id = STORY_ID.exec(basename(path))?.[1]
  if (id === undefined) return one(`the story file's name holds no story id (STORY-<epic>.<n>-*.md): ${show(path)}`)
  const text = textAt(git, tip, path)
  if (text === null) return one(`the story file is not committed at ${tip.slice(0, 12)}: ${show(path)}`)
  const notes = []
  let disk = null
  try {
    disk = readFileSync(real, 'utf8')
  } catch {
    // judged from the commit either way
  }
  const differs = `the story file in the work tree differs from ${tip.slice(0, 12)}; the committed one is judged`
  if (disk !== text) notes.push(`${NAME}: ${differs}`)
  const lines = []
  const mergeBase = git('merge-base', from, tip).stdout.trim()
  const folder = EPIC_FOLDER.exec(path)?.[1] ?? null
  let records = null
  try {
    records = system.readRecords({ story: id }, system).filter((r) => folder === null || r.epic === folder)
  } catch (error) {
    lines.push(`${NAME}: check records cannot be read: ${show(why(error))}`)
  }
  if (!COMMIT.test(mergeBase)) lines.push(`${NAME}: ${show(base)} and ${tip.slice(0, 12)} have no merge base`)
  else if (records !== null) {
    lines.push(...recordFindings({ git, top, tip, mergeBase, id, folder, text, testFiles }, records, system))
  }
  const before = textAt(git, from, path)
  if (before === null) lines.push(`${NAME}: the story file is not on ${show(base)}: ${show(path)}`)
  else lines.push(...textFindings(before, text))
  return { lines, notes, text }
}
