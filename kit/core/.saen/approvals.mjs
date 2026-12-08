#!/usr/bin/env node
// approvals.mjs: has the owner approved this epic for building? It reads the epic's `## Approvals` records and
// accepts each only when its words are in a real owner message of the session log (approvals-transcript.mjs).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, git and opt-in.mjs, and it changes nothing but its cache of byte offsets.
//
//   node .saen/approvals.mjs check <epic folder> [--transcript <file>]
//
// prints the verdict lines; exit 0 allowed, 1 not, 2 usage, 3 settings in error. Without --transcript the records
// are checked but not the words, and one line says so.
//
// SETTINGS, from the default ref's committed `.saen/process.json` only (refs/remotes/origin/HEAD, else origin/main,
// else local main or master), never the work tree: approvals.since, else the kit lock's `approvalsSince` (the date
// the repo first synced 1.8.1), else the gate is off. approvals.storyBranch, `story/{story}-*` by default.
// RECORDS, under `## Approvals` of the epic's README.md only, each key once:
//   - **Plan approved**: YYYY-MM-DD, the owner: "<words>"
//   - **UI approved**: YYYY-MM-DD, the owner: "<words>"   or exactly   - **UI approved**: not needed: no screens
//   - **Ready to implement**: YYYY-MM-DD, the owner: "<words>"
// each may end ` (session <uuid>)`. The words run from the first `"` after `the owner: ` to the last `"` before the
// line's end or ` (session`.
// EPIC COPIES. The README and stories come from the work tree of each worktree on the epic's integration branch or
// the default branch (never a story worktree), then the integration branch's committed tip: the first copy whose
// README has `## Approvals`. The epic folder is the one `docs/epics/<NN>-*` with <NN> the story's epic number; none
// or two is a refusal. An epic that started (the oldest committer day of a commit adding a file in its folder, over
// the default ref and every local branch) before the since date is exempt. The bug lane (no BRIEF.md, one batch,
// every story a fix) needs `Plan approved` only.
//
// Exports: SYSTEM, main, readSettings, storyOf, parseRecords, hasScreens, gate, refusalLines. Importing runs nothing.
import { spawnSync } from 'node:child_process'
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { approvalSettings, gitEnv, openRepo, SAFE_GIT } from './opt-in.mjs'
import * as log from './approvals-transcript.mjs'

const NAME = 'approvals'
const USAGE = 'usage: node .saen/approvals.mjs check <epic folder> [--transcript <file>]'
const MAX_FILE = 256 * 1024
const MAX_STORIES = 200
const GIT_MS = 5000
const SETTINGS = '.saen/process.json'
const LOCK = '.saen/process-kit.lock.json'
const INTEGRATION = 'feature/epic-{NN}-{slug}'
const STORY_ID = /(?<![\d.])(\d{1,4})\.(\d{1,3})(?![\d.])/g
const STORY_FILE = /^STORY-(\d{1,4}\.\d{1,3}[a-z]?)-[^/]*\.md$/
const NOT_STORY = /^(?:fix|hotfix|review|release)\//
const RECORDS = [['plan', 'Plan approved'], ['ui', 'UI approved'], ['ready', 'Ready to implement']]
const TITLE = log.TITLE

/** Everything this script asks of the system besides its files and git. A test passes its own. */
export const SYSTEM = Object.freeze({
  cwd: () => process.cwd(),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  now: () => Date.now(),
  uid: log.SYSTEM.uid,
  maxRead: log.MAX_READ,
})

class Refusal extends Error {}
const refuse = (line) => {
  throw new Refusal(line)
}
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const show = log.show
const isDate = (value) => approvalSettings({ since: value }).errors.length === 0
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10)

// ── git ──────────────────────────────────────────────────────────────────────

function git(top, args, max = 8 * 1024 * 1024) {
  const r = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], {
    cwd: top,
    env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0' }),
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: max,
    timeout: GIT_MS,
  })
  return { ok: r.status === 0 && !r.error, out: r.stdout ? r.stdout.toString('utf8') : '', big: r.error?.code === 'ENOBUFS' }
}

/** The default ref: { ref, branch, commit } or null. */
function defaultRef(top) {
  const named = git(top, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'])
  const refs = [...(named.ok ? [named.out.trim()] : []), 'refs/remotes/origin/main', 'refs/heads/main', 'refs/heads/master']
  for (const ref of refs) {
    const branch = /^refs\/(?:remotes\/origin|heads)\/([^\s:]+)$/.exec(ref)?.[1]
    const id = branch ? git(top, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]) : { ok: false }
    if (id.ok) return { ref, branch, commit: id.out.trim() }
  }
  return null
}

/** The entries under `path` in a commit: [{ mode, id, name }] (names relative to `path`). */
function treeList(top, commit, path) {
  const r = git(top, ['ls-tree', '-z', commit, '--', `${path}/`])
  if (!r.ok) return null
  return r.out.split('\0').filter(Boolean).map((row) => {
    const m = /^(\d{6}) \w+ ([0-9a-f]{40,64})\t(.*)$/s.exec(row)
    return m ? { mode: m[1], id: m[2], name: m[3].slice(path.length + 1) } : null
  }).filter(Boolean)
}

/** A regular file's text in a commit: text, null when absent; refuses one over 256 KiB or not UTF-8. */
function treeText(top, commit, path) {
  const slash = path.lastIndexOf('/')
  const entry = (treeList(top, commit, path.slice(0, slash)) ?? []).find((e) => e.name === path.slice(slash + 1))
  if (!entry || (entry.mode !== '100644' && entry.mode !== '100755')) return null
  const r = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, 'cat-file', 'blob', entry.id], {
    cwd: top, env: gitEnv({ LC_ALL: 'C' }), stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: MAX_FILE, timeout: GIT_MS,
  })
  if (r.status !== 0 || r.error) refuse(`approvals: ${show(path)} cannot be read (at most ${MAX_FILE} bytes of UTF-8)`)
  return utf8(r.stdout, path)
}

function utf8(bytes, path) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return refuse(`approvals: ${show(path)} cannot be read (at most ${MAX_FILE} bytes of UTF-8)`)
  }
}

// ── settings ─────────────────────────────────────────────────────────────────

/** The gate's settings from the default ref's committed copy: { since, storyBranch, ... } or { error }. */
export function readSettings(repo, system = SYSTEM) {
  const opened = openRepo(repo ?? system.cwd())
  if (!opened.ok) return { error: opened.error }
  const top = opened.top
  const ref = defaultRef(top)
  const settings = { since: null, sinceFrom: null, storyBranch: 'story/{story}-*', integrationBranch: INTEGRATION, ref, top }
  if (ref === null) return settings
  try {
    const text = treeText(top, ref.commit, SETTINGS)
    const file = text === null ? {} : JSON.parse(text)
    if (!isObject(file)) return { error: `${SETTINGS} on ${ref.branch} is not a JSON object` }
    const approvals = approvalSettings(file.approvals)
    if (approvals.errors.length > 0) return { error: approvals.errors.map(show).join('; ') }
    if (typeof file.integrationBranch === 'string' && file.integrationBranch !== '') settings.integrationBranch = file.integrationBranch
    settings.storyBranch = approvals.storyBranch
    const lock = treeText(top, ref.commit, LOCK)
    const lockSince = lock === null ? undefined : JSON.parse(lock)?.approvalsSince
    if (lockSince !== undefined && !isDate(lockSince)) return { error: `${LOCK}: approvalsSince must be a real date` }
    if (approvals.since !== null) Object.assign(settings, { since: approvals.since, sinceFrom: 'approvals.since' })
    else if (lockSince !== undefined) Object.assign(settings, { since: lockSince, sinceFrom: 'the kit lock' })
    return settings
  } catch (error) {
    return { error: error instanceof Refusal ? error.message : `${SETTINGS} or ${LOCK} on ${ref.branch} is not valid JSON` }
  }
}

// ── the epic's copies ────────────────────────────────────────────────────────

/** A work tree as a copy: list(folder) -> [{ name, dir }] or null; read(path) -> text or null. */
function workTreeCopy(root) {
  const list = (rel) => {
    try {
      return readdirSync(join(root, rel), { withFileTypes: true }).map((d) => ({ name: d.name, dir: d.isDirectory() }))
    } catch {
      return null
    }
  }
  const read = (rel) => {
    let fd
    try {
      if (lstatSync(join(root, rel)).isSymbolicLink()) return null
      fd = openSync(join(root, rel), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      const stat = fstatSync(fd)
      if (!stat.isFile()) return null
      if (stat.size > MAX_FILE) refuse(`approvals: ${show(rel)} cannot be read (at most ${MAX_FILE} bytes of UTF-8)`)
      return utf8(readFileSync(fd), rel)
    } catch (error) {
      if (error instanceof Refusal) throw error
      return null
    } finally {
      if (fd !== undefined) closeSync(fd)
    }
  }
  return { list, read }
}

/** A commit as a copy. */
function commitCopy(top, commit) {
  const list = (rel) => treeList(top, commit, rel)?.filter((e) => !e.name.includes('/'))
    .map((e) => ({ name: e.name, dir: e.mode === '040000' })) ?? null
  return { list, read: (rel) => treeText(top, commit, rel) }
}

/** The regex of the integration branch of epic `epic`; `{slug}` is `slug` when given. */
function integrationRegex(template, epic, slug) {
  const body = escape(template).replace('\\{NN\\}', `0*${epic}`).replace('\\{slug\\}', slug ? escape(slug) : '[^/]+')
  return new RegExp(`^${body}$`)
}

/** Each copy that may hold the epic's README, in order (EPIC COPIES above). */
function* copies(settings, epic) {
  const { top, integrationBranch, ref } = settings
  const fits = integrationRegex(integrationBranch, epic)
  const listed = git(top, ['worktree', 'list', '--porcelain', '-z'])
  const trees = []
  let current = null
  for (const field of listed.ok ? listed.out.split('\0') : []) {
    if (field.startsWith('worktree ')) trees.push((current = { path: field.slice(9), branch: null }))
    else if (field.startsWith('branch refs/heads/') && current) current.branch = field.slice(18)
  }
  for (const tree of trees) {
    if (tree.branch === null || [...basename(tree.path).matchAll(STORY_ID)].length > 0) continue
    if (tree.branch === ref?.branch || fits.test(tree.branch)) yield workTreeCopy(tree.path)
  }
  const heads = git(top, ['for-each-ref', '--format=%(refname:strip=2)', 'refs/heads/'])
  for (const branch of (heads.ok ? heads.out.split('\n') : []).filter((b) => fits.test(b)).sort()) {
    const id = git(top, ['rev-parse', '--verify', '-q', `refs/heads/${branch}^{commit}`])
    if (id.ok) yield commitCopy(top, id.out.trim())
  }
}

/** The epic folder in a copy: its name, null for none; refuses two. */
function folderIn(copy, epic) {
  const found = (copy.list('docs/epics') ?? []).filter((e) => e.dir && Number(/^(\d+)-/.exec(e.name)?.[1]) === epic)
  if (found.length > 1) refuse(`approvals: two epic folders for epic ${epic}: ${found.map((e) => show(e.name)).join(', ')}`)
  return found[0]?.name ?? null
}

/** { copy, folder, readme } for epic `epic`: the first copy whose README has `## Approvals`, else the first with one. */
function findEpic(settings, epic) {
  let first = null
  for (const copy of copies(settings, epic)) {
    const folder = folderIn(copy, epic)
    if (folder === null) continue
    const readme = copy.read(`docs/epics/${folder}/README.md`) ?? ''
    const found = { copy, folder, readme }
    if (/^## Approvals[ \t]*\r?$/m.test(readme)) return found
    first ??= found
  }
  return first ?? refuse(`approvals: no epic folder docs/epics/${epic}-* found`)
}

/** The stories of the epic in its copy: [{ id, text }]. */
function storiesOf({ copy, folder }) {
  const names = (copy.list(`docs/epics/${folder}/stories`) ?? []).filter((e) => !e.dir && STORY_FILE.test(e.name))
  if (names.length > MAX_STORIES) refuse(`approvals: docs/epics/${show(folder)} has over ${MAX_STORIES} story files`)
  return names.map((e) => e.name).sort().map((name) => ({
    id: STORY_FILE.exec(name)[1],
    text: copy.read(`docs/epics/${folder}/stories/${name}`) ?? '',
  }))
}

/** `{ story, epic }` when a branch name or worktree path is a story's (Story branch, in BATCHES), else null. */
export function storyOf(nameOrPath, repo, settings, system = SYSTEM) {
  if (typeof nameOrPath !== 'string' || nameOrPath === '') return null
  const read = settings ?? readSettings(repo, system)
  if (read.error) return null
  const isPath = nameOrPath.startsWith('/')
  const name = isPath ? basename(nameOrPath) : nameOrPath
  if (!isPath) {
    const pattern = escape(read.storyBranch).replace('\\{story\\}', '(\\d{1,4}\\.\\d{1,3})').replaceAll('\\*', '[^/]*')
    const fit = new RegExp(`^${pattern}$`).exec(name)
    if (fit) return { story: fit[1], epic: Number(fit[1].split('.')[0]) }
    if (NOT_STORY.test(name)) return null
  }
  for (const m of name.matchAll(STORY_ID)) {
    const epic = Number(m[1])
    try {
      const found = findEpic(read, epic)
      const names = found.copy.list(`docs/epics/${found.folder}/stories`) ?? []
      if (names.some((e) => e.name.startsWith(`STORY-${m[1]}.${m[2]}-`) && STORY_FILE.test(e.name))) return { story: `${m[1]}.${m[2]}`, epic }
    } catch {
      // no copy holds this story
    }
  }
  return null
}

// ── records and stories ──────────────────────────────────────────────────────

/** The `## Approvals` records of a README: { plan, ui, ready, problems } (Record lines, in BATCHES). */
export function parseRecords(readme) {
  const out = { plan: null, ui: null, ready: null, problems: {} }
  const seen = new Set()
  let inside = false
  for (const raw of String(readme).split('\n')) {
    const line = raw.replace(/\r$/, '')
    if (/^#{1,2} /.test(line)) inside = /^## Approvals[ \t]*$/.test(line)
    const m = inside ? /^- \*\*(Plan approved|UI approved|Ready to implement)\*\*:(.*)$/.exec(line) : null
    if (!m) continue
    const key = RECORDS.find(([, title]) => title === m[1])[0]
    if (seen.has(key)) {
      out[key] = null
      out.problems[key] = 'twice'
      continue
    }
    seen.add(key)
    const value = recordValue(key, m[2])
    if (value === null) out.problems[key] = 'bad line'
    else out[key] = value
  }
  for (const [key] of RECORDS) if (!seen.has(key)) out.problems[key] = 'missing'
  return out
}

/** One record's value: { date, words, session }, { notNeeded: true }, or null for a bad line. */
function recordValue(key, rest) {
  if (key === 'ui' && rest === ' not needed: no screens') return { notNeeded: true }
  const head = /^ (\d{4}-\d{2}-\d{2}), the owner: (".*)$/.exec(rest)
  if (!head || !isDate(head[1])) return null
  let body = head[2]
  let session = null
  const at = body.lastIndexOf(' (session ')
  if (at !== -1) {
    const tail = /^ \(session ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)$/.exec(body.slice(at))
    if (!tail) return null
    session = tail[1]
    body = body.slice(0, at)
  }
  const last = body.lastIndexOf('"')
  if (last < 1) return null
  const words = body.slice(1, last)
  const length = [...log.normalise(words)].length
  return length < log.WORDS.min || length > log.WORDS.max ? null : { date: head[1], words, session }
}

/** true when a story has screens, false for `No UI` with no list item, null with no `## Screens and flow`. */
export function hasScreens(text) {
  const lines = String(text).split('\n').map((l) => l.replace(/\r$/, ''))
  const start = lines.findIndex((l) => /^## Screens and flow[ \t]*$/.test(l))
  if (start === -1) return null
  const end = lines.findIndex((l, i) => i > start && /^#{1,2} /.test(l))
  const body = lines.slice(start + 1, end === -1 ? undefined : end)
  if (body.some((l) => /^\s*(?:[-*+]|\d+[.)])\s/.test(l))) return true
  return !body.includes('No UI')
}

/** The bug lane: no BRIEF.md, one batch in BATCHES.md, and every story a fix. */
function isBugLane(found, stories) {
  const { copy, folder } = found
  if (copy.read(`docs/epics/${folder}/BRIEF.md`) !== null || stories.length === 0) return false
  const batches = copy.read(`docs/epics/${folder}/BATCHES.md`) ?? ''
  if ((batches.match(/^## Batch \d+\b/gm) ?? []).length !== 1) return false
  const fix = /(?<![\p{L}\p{N}])(?:fix|bug|regression)/iu
  return stories.every(({ text }) => {
    const title = /^# .*$/m.exec(text)?.[0] ?? ''
    const goal = /^## Goal[ \t]*\r?\n([\s\S]*?)(?=^#{1,2} |(?![\s\S]))/m.exec(text)?.[1] ?? ''
    return fix.test(title) || fix.test(goal)
  })
}

// ── the verdict ──────────────────────────────────────────────────────────────

/** The cache folder: `<git common dir>/saen-approvals`, or null. */
function cacheDirOf(top) {
  const r = git(top, ['rev-parse', '--git-common-dir'])
  return r.ok ? join(resolve(top, r.out.replace(/\n$/, '')), 'saen-approvals') : null
}

/** The UTC day an epic started (Exempt epics, in BATCHES). */
function epicStart(settings, folder, system) {
  const refs = ['--branches', ...(settings.ref ? [settings.ref.commit] : [])]
  const r = git(settings.top, ['log', '--diff-filter=A', '--format=%ct', ...refs, '--', `docs/epics/${folder}/`], 64 * 1024 * 1024)
  const times = r.ok ? r.out.split('\n').filter((t) => /^\d+$/.test(t)).map(Number) : []
  return dayOf(times.length > 0 ? Math.min(...times) * 1000 : system.now())
}

/**
 * The verdict for a story's epic: `{ allowed: true, why }` (approved, off, `exempt <date>`, bug lane) or
 * `{ allowed: false, epic, lines }`. `words: false` checks the records but not the words (story-ready, the CLI).
 */
export function gate({ repo, story, epic: asked, folder: named, transcriptPath, words = true } = {}, given = SYSTEM) {
  const system = { ...SYSTEM, ...given }
  const settings = readSettings(repo, system)
  if (settings.error) return { allowed: false, epic: null, settingsError: true, lines: [`approvals: settings in error: ${show(settings.error)}`] }
  if (settings.since === null) return { allowed: true, why: 'off' }
  try {
    const id = typeof story === 'string' ? /^(\d{1,4})\.\d{1,3}[a-z]?$/.exec(story) : null
    const epic = id ? Number(id[1]) : asked
    if (!Number.isInteger(epic)) refuse(`approvals: no story id (<epic>.<n>) to check`)
    const found = findEpic(settings, epic)
    if (named && named !== found.folder) refuse(`approvals: the epic folder is docs/epics/${show(found.folder)}, not ${show(named)}`)
    const start = epicStart(settings, found.folder, system)
    if (start < settings.since) return { allowed: true, why: `exempt ${start}` }
    return verdict(found, settings, transcriptPath, words, system)
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    return { allowed: false, epic: null, lines: [error.message] }
  }
}

function verdict(found, settings, transcriptPath, words, system) {
  const records = parseRecords(found.readme)
  const stories = storiesOf(found)
  const states = {}
  for (const [key] of RECORDS) if (records.problems[key]) states[key] = records.problems[key]
  const bugLane = isBugLane(found, stories)
  const keys = bugLane ? ['plan'] : RECORDS.map(([key]) => key)
  const screens = stories.map((s) => ({ id: s.id, has: hasScreens(s.text) }))
  const noSection = screens.find((s) => s.has === null)
  const withScreens = screens.find((s) => s.has === true)
  if (!bugLane && noSection) states.ui = `story ${show(noSection.id)} has no "Screens and flow" section`
  else if (!bugLane && records.ui?.notNeeded && withScreens) states.ui = `not needed, but story ${show(withScreens.id)} has screens`
  const r1 = Boolean(records.ui?.notNeeded) && screens.every((s) => s.has === false)
  const tsys = { uid: system.uid, cacheDir: cacheDirOf(settings.top), maxRead: system.maxRead }
  if (words) log.checkWords(records, keys, r1, transcriptPath, tsys, states)
  const open = keys.filter((key) => states[key])
  if (open.length === 0) return { allowed: true, why: bugLane ? 'bug lane' : 'approved', wordsChecked: words }
  return {
    allowed: false,
    epic: found.folder,
    first: open[0],
    noScreens: r1 || screens.every((s) => s.has === false),
    lines: open.map((key) => `approvals: ${TITLE[key]}: ${states[key]}`),
  }
}

/** The refusal's lines, ending with the one line `<prefix>: epic <folder> is not approved ...` (Refusal text). */
export function refusalLines(result, prefix) {
  const lines = [...(result.lines ?? [])]
  const override = 'Override: SAEN_GUARD_OVERRIDE=<reason>, logged.'
  if (!result.epic) return [...lines, `${prefix}: the approvals cannot be checked, so building is refused. ${override}`]
  const folder = show(result.epic)
  const next = {
    plan: result.noScreens
      ? 'the plan page with the one question "Approve the plan; ready to implement?"'
      : `the plan page (node .saen/plan-page.mjs docs/epics/${folder})`,
    ui: 'every new or changed screen in each state, with the flow',
    ready: 'the question "Ready to implement?"',
  }[result.first]
  return [
    ...lines,
    `${prefix}: epic ${folder} is not approved for building. Show the owner ${next}, then record the answer under ` +
      `"## Approvals" in docs/epics/${folder}/README.md (docs/workflow/plan.md, "Approvals"). ${override}`,
  ]
}

/** The verdict as printed lines: allowed ones, or the refusal; one line first when the words were not checked. */
export function verdictLines(result, prefix, words) {
  const note = words || (result.allowed && result.why === 'off') ? [] : ["approvals: the owner's words were not checked (no --transcript)"]
  if (!result.allowed) return [...note, ...refusalLines(result, prefix)]
  const why = result.why === 'off' ? 'off (approvals.since not set, and the kit lock records no date)' : result.why
  return [...note, `approvals: ${why}`]
}

// ── the command line ─────────────────────────────────────────────────────────

/** Returns the exit code. A test passes its own system. */
export async function main(args, given = SYSTEM) {
  const system = { ...SYSTEM, ...given }
  const ok = args[0] === 'check' && (args.length === 2 || (args.length === 4 && args[2] === '--transcript'))
  const folder = ok ? basename(resolve(system.cwd(), args[1])) : ''
  const epic = /^(\d{1,4})-/.exec(folder)
  if (!ok || !epic || args.some((a) => typeof a !== 'string' || a === '' || a.includes('\0'))) {
    system.err(`${NAME}: the arguments are missing, unknown or badly shaped\n${USAGE}\n`)
    return 2
  }
  const transcriptPath = args.length === 4 ? resolve(system.cwd(), args[3]) : null
  const words = transcriptPath !== null
  const result = gate({ repo: system.cwd(), epic: Number(epic[1]), folder, transcriptPath, words }, system)
  for (const line of verdictLines(result, NAME, words)) system.out(`${line}\n`)
  return result.allowed ? 0 : result.settingsError ? 3 : 1
}

function startedFromFile() {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (startedFromFile()) process.exitCode = await main(process.argv.slice(2))
