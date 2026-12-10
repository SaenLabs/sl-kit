// story-ready-records.mjs: the READY rules of kit 1.8.2 that story-ready.mjs runs when `checks.ready` is on: the
// story's own test run, its live call and its Done When text, read from the check records and from git.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, check-records.mjs and opt-in.mjs, starts only git (from a list of arguments, never
// through a shell) and changes nothing. Importing it runs nothing; the system argument of each function is for tests.
//
// THE SWITCH (R18). `checks.ready` of the default branch's committed `.saen/process.json`, read by opt-in.mjs's
// readDefaultChecks (every remote default ref; local main or master when none resolves), never HEAD or the work tree: a
// story branch cannot turn it off: on by default when `layers` holds `guard`, else off. No settings file there: off.
// Settings in error (or no default branch while the work tree's settings turn a check on): exit 3. Off, nothing here
// runs and no record is read.
//
// THE RULES, for the story's tip T (HEAD of the working folder's repo) and the commit B that --base names:
//   - --base is needed; a --base that names a file or folder of the top folder is exit 2 (a name git could read as a
//     path); one that is no commit is one finding, and nothing else is checked. So is (R14 M3) a --base that holds T
//     (HEAD, the story branch, or a branch after it: `story-ready: --base <base> holds the story tip <T 12>: ...`), and,
//     when the epic has an integration branch here (the local branch HEAD's integrationBranch names for the story's
//     epic folder, else each that fits it with the epic's number), a --base that is neither such a branch's tip nor
//     its merge base with T: `story-ready: --base <base> is not the epic's integration branch (<names>) or its merge
//     base with the story`. With no such branch here, only the first rule applies.
//   - The story file must be inside the top folder and committed at T; its name holds the story id
//     (STORY-<epic>.<n>[a-z]-*.md). Its committed text at T is judged; when the work tree's copy differs, one line
//     says so. Its epic folder is `docs/epics/<folder>/` when the file is under one (allowPaths: that folder).
//   - OWN TESTS: an `own-tests` record of the story (and of that epic folder) with exit 0, clean, that `covers` T,
//     whose `files` hold every test file (check-records isTestFile with `checks.testFiles`) added or changed in
//     `<merge-base of B and T>..T`. None: `story-ready: no own-tests record covering <T 12> (...)`. Records that pass
//     but miss a file: for the newest, `story-ready: test file not in the own-tests run: <path>`, one a file.
//   - LIVE CALL: a header line (before the first `## `) `**Live service**: <name>`, not `none`, needs a `live-call`
//     record of the story with exit 0: `story-ready: no live-call record: <name>`. With `none`, or no such line, a
//     story whose diff (merge base..T) adds a network call in a code file that is no test file (fetch(, an http, https,
//     http2, net, tls or WebSocket client, axios and the like, Python's requests, httpx, aiohttp or urllib; NETWORK
//     below) is a finding (R14 M4), one a file, at most 5: `story-ready: the story adds a network call but its Live
//     service is none: <path>:<line>`. An empty name, one over 100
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
import { readDefaultChecks } from './opt-in.mjs'

const NAME = 'story-ready'
const MAX_STORY = 1024 * 1024
const MAX_SERVICE = 100
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const STORY_ID = /^STORY-(\d{1,4}\.\d{1,3}[a-z]?)-/
const EPIC_FOLDER = /^docs\/epics\/([^/]+)\//
const DW_ID = /^(?:\*\*(DW-\d+[a-z]?)[:.)]?\*\*|(DW-\d+[a-z]?)(?![\w-]))/
const LIVE = /^\*\*Live service\*\*:(.*)$/
const INTEGRATION = 'feature/epic-{NN}-{slug}'
const CODE = /\.(?:[cm]?[jt]sx?|py|go|rb|java|kt|swift|php|rs|cs)$/
const CLIENTS = 'https?|http2|net|tls|dgram|axios|node-fetch|undici|got|ky|superagent|ws|socket\\.io-client|cross-fetch|isomorphic-fetch'
// a network call a line adds (R14 M4): a reading aid that errs toward naming one, never a proof that there is none
const NETWORK = [
  /\bfetch\s*\(/,
  /\bnew\s+(?:WebSocket|EventSource|XMLHttpRequest)\b/,
  new RegExp(`(?:\\brequire\\s*\\(\\s*|\\bfrom\\s+|\\bimport\\s*\\(\\s*|\\bimport\\s+)['"](?:node:)?(?:${CLIENTS})(?:/[^'"]*)?['"]`),
  /\bhttps?\.(?:request|get)\s*\(/,
  /^\s*(?:import|from)\s+(?:requests|httpx|aiohttp|urllib3?|urllib\.request|http\.client|websockets?)\b/,
]
const MAX_NETWORK = 5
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
const attemptReal = (path) => { try { return realpathSync(path) } catch { return null } }

/**
 * The `checks` settings of the default branch (opt-in.mjs readDefaultChecks, R18): { on, testFiles } when good;
 * { error } when the settings are in error (exit 3).
 */
export function readySettings(top, system = SYSTEM) {
  const read = readDefaultChecks(top, (...args) => system.git(top, args))
  if (read.error !== undefined) return { error: read.error }
  return { on: read.checks.ready === true, testFiles: read.checks.testFiles }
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

/** The added lines of code files that are no test files, from merge base to tip, that make a network call. */
function networkCalls(git, mergeBase, tip, testFiles) {
  const diff = git('diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', '--diff-filter=ACMRT', mergeBase, tip, '--')
  if (diff.status !== 0) return []
  const found = new Map()
  let [path, line] = [null, 0]
  for (const text of diff.stdout.split('\n')) {
    if (text.startsWith('+++ ')) {
      const name = text.startsWith('+++ b/') ? text.slice(6) : null
      path = name !== null && CODE.test(name) && !isTestFile(name, testFiles) && !found.has(name) ? name : null
    } else if (text.startsWith('@@')) {
      line = Number(/\+(\d+)/.exec(text)?.[1] ?? 0)
    } else if (text.startsWith('+') && path !== null) {
      if (NETWORK.some((re) => re.test(text.slice(1)))) {
        found.set(path, line)
        path = null
      }
      line += 1
    }
  }
  return [...found].slice(0, MAX_NETWORK).map(([file, at]) => `${file}:${at}`)
}

/** The integration branches of the epic folder, as { name, commit } (see THE RULES); none without a folder. */
function integrationTips(git, folder) {
  if (folder === null || !/^\d+-/.test(folder)) return []
  const shown = git('cat-file', 'blob', 'HEAD:.saen/process.json')
  let template = INTEGRATION
  try {
    const set = JSON.parse(shown.stdout).integrationBranch
    if (shown.status === 0 && typeof set === 'string' && set.includes('{NN}')) template = set
  } catch {
    // the default
  }
  const [number, slug] = [/^(\d+)-/.exec(folder)[1], folder.replace(/^\d+-/, '')]
  const exact = template.replace('{NN}', number).replace('{slug}', slug)
  const at = commitOf(git, `refs/heads/${exact}`)
  if (at !== null) return [{ name: exact, commit: at }]
  const escaped = template.replace(/[.*+?^$()|[\]\\]/g, '\\$&')
  const fits = new RegExp(`^${escaped.replace('{NN}', `0*${Number(number)}`).replace('{slug}', '[^/]+')}$`)
  const heads = git('for-each-ref', '--format=%(refname:strip=2) %(objectname)', 'refs/heads/')
  return (heads.status === 0 ? heads.stdout.split('\n') : []).map((row) => /^(\S+) ([0-9a-f]{40,64})$/.exec(row))
    .filter((m) => m !== null && fits.test(m[1])).map((m) => ({ name: m[1], commit: m[2] }))
}

/** R14 M3: the finding of a --base that is not the epic's integration branch or its merge base, or null. */
function baseFinding(git, { base, from, tip, folder }) {
  if (git('merge-base', '--is-ancestor', tip, from).status === 0) {
    const fix = "name the epic's integration branch (or its merge base), not HEAD or a branch after it"
    return `--base ${show(base)} holds the story tip ${tip.slice(0, 12)}: ${fix}`
  }
  const tips = integrationTips(git, folder)
  if (tips.length === 0) return null
  const fits = tips.some((one) => one.commit === from || git('merge-base', one.commit, tip).stdout.trim() === from)
  const names = tips.slice(0, 3).map((one) => show(one.name)).join(', ')
  return fits ? null : `--base ${show(base)} is not the epic's integration branch (${names}) or its merge base with the story`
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
  } else if (live === null) {
    for (const at of networkCalls(git, mergeBase, tip, testFiles)) {
      lines.push(`${NAME}: the story adds a network call but its Live service is none: ${show(at)}`)
    }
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
  const folderOf = EPIC_FOLDER.exec(relative(top, attemptReal(storyPath) ?? storyPath).split(sep).join('/'))?.[1] ?? null
  const wrongBase = baseFinding(git, { base, from, tip, folder: folderOf })
  if (wrongBase !== null) return one(wrongBase)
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
