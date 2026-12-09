#!/usr/bin/env node
// approvals.mjs: has the owner approved this epic for building? It reads the epic's `## Approvals` records and
// accepts each only when its words are in a real owner message of the session log (approvals-transcript.mjs).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, git and opt-in.mjs, and it changes nothing but its cache of byte offsets.
//
//   node .saen/approvals.mjs check <epic folder> [--transcript <file>]
//   node .saen/approvals.mjs brief <epic folder>
//
// `check` prints the verdict lines; exit 0 allowed, 1 not, 2 usage, 3 settings in error. Without --transcript the
// records are checked but not the words, and one line says so. `brief` prints `brief <hex>` for the work tree's
// BRIEF.md, the part the Plan record carries (exit 1 with no BRIEF.md).
//
// SETTINGS, from the committed `.saen/process.json` of every remote default ref (origin/HEAD's target, origin/main,
// origin/master; local main or master only when none resolves), never the work tree: approvals.since, else the kit
// lock's `approvalsSince` (the date the repo first synced 1.8.1), else off. On when any ref says on, from the earliest
// date (M5). No default ref while the work tree holds a date is a settings error. approvals.storyBranch, from the
// first ref, `story/{story}-*` by default; a story id may end in a letter (12.3a). With the gate on, integrationBranch
// must hold {NN} (L12). Off the pattern, a branch is a story's when its last part starts with an id (L11).
// RECORDS, under `## Approvals` of the epic's README.md only (approvals-records.mjs). With a BRIEF.md, the Plan record
// carries ` (brief <hex>)` and a BRIEF.md changed since refuses until the plan is approved again.
// EPIC COPIES. The README and stories come from the work tree of each worktree on the epic's integration branch or
// the default branch (never a story worktree), then the integration branch's committed tip: the first copy whose
// README has `## Approvals`. The epic folder is the one `docs/epics/<NN>-*` with <NN> the story's epic number; none
// or two is a refusal. An epic that started (the oldest committer day of a commit adding a file in its folder, over
// the default ref and every local branch; a commit counts from its latest time among its nearest ancestors, L2) before
// the since date is exempt. The bug lane (no BRIEF.md, one batch,
// every story a fix) needs `Plan approved`, and `UI approved` too when a story has screens.
// OTHER EPICS. The records of every other epic's README in the epic copies above, in each work tree that is not a
// story's, at the default ref and at each local integration branch: an owner message one of them quotes fits no record.
//
// Exports: SYSTEM, main, readSettings, storyOf, parseRecords, hasScreens, briefHash, gate, refusalLines. Importing runs
// nothing.
import { spawnSync } from 'node:child_process'
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { approvalSettings, gitEnv, openRepo, SAFE_GIT } from './opt-in.mjs'
import * as log from './approvals-transcript.mjs'
import { briefHash, commitReadmes, hasScreens, isBugLane, parseRecords, RECORDS } from './approvals-records.mjs'

export { briefHash, hasScreens, parseRecords }

const NAME = 'approvals'
const USAGE = 'usage: node .saen/approvals.mjs check <epic folder> [--transcript <file>] | brief <epic folder>'
const MAX_FILE = 256 * 1024
const MAX_STORIES = 200
const GIT_MS = 5000
const SETTINGS = '.saen/process.json'
const LOCK = '.saen/process-kit.lock.json'
const INTEGRATION = 'feature/epic-{NN}-{slug}'
const STORY_ID = /(?<![\d.])(\d{1,4})\.(\d{1,3}(?:[a-z](?![a-z]))?)(?![\d.])/g // L5: a lettered id (12.3a) too
const STORY_FILE = /^STORY-(\d{1,4}\.\d{1,3}[a-z]?)-[^/]*\.md$/
const NOT_STORY = /^(?:fix|hotfix|review|release)\//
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

/** The default refs: [{ ref, branch, commit }], the first the main one. Every remote one is read (origin/HEAD's
 * target, origin/main, origin/master), so moving origin/HEAD cannot turn the gate off (M5); local main or master
 * only when no remote one resolves. */
function defaultRefs(top) {
  const named = git(top, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'])
  const remote = [...(named.ok ? [named.out.trim()] : []), 'refs/remotes/origin/main', 'refs/remotes/origin/master']
  const resolved = (refs) => [...new Set(refs)].flatMap((ref) => {
    const branch = /^refs\/(?:remotes\/origin|heads)\/([^\s:]+)$/.exec(ref)?.[1]
    const id = branch ? git(top, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]) : { ok: false }
    return id.ok ? [{ ref, branch, commit: id.out.trim() }] : []
  })
  const found = resolved(remote)
  return found.length > 0 ? found : resolved(['refs/heads/main', 'refs/heads/master'])
}

/** A date in the work tree's own settings or lock (read only to tell "no default ref" from "off"). */
function workTreeDated(top) {
  const read = (path) => { try { return JSON.parse(readFileSync(join(top, path), 'utf8')) } catch { return null } }
  return Boolean(read(LOCK)?.approvalsSince || read(SETTINGS)?.approvals?.since)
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
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return refuse(`approvals: ${show(path)} cannot be read (at most ${MAX_FILE} bytes of UTF-8)`) }
}

// ── settings ─────────────────────────────────────────────────────────────────

/** The gate's settings from the default refs' committed copies: { since, storyBranch, ... } or { error }. The branch
 * names come from the main ref; the gate is on when any ref says so, from the earliest date; an error in any is one. */
export function readSettings(repo, system = SYSTEM) {
  const opened = openRepo(repo ?? system.cwd())
  if (!opened.ok) return { error: opened.error }
  const top = opened.top
  const refs = defaultRefs(top)
  const ref = refs[0] ?? null
  const settings = { since: null, sinceFrom: null, storyBranch: 'story/{story}-*', integrationBranch: INTEGRATION, ref, top }
  if (ref === null) return workTreeDated(top) ? { error: 'no default ref to read the settings from', noRef: true, ref, top } : settings
  for (const [i, at] of refs.entries()) {
    const one = settingsAt(top, at)
    if (one.error) return { error: one.error }
    if (i === 0) Object.assign(settings, { storyBranch: one.storyBranch, ...(one.integrationBranch ? { integrationBranch: one.integrationBranch } : {}) })
    if (one.since !== null && (settings.since === null || one.since < settings.since)) Object.assign(settings, { since: one.since, sinceFrom: one.sinceFrom })
  }
  // L12: with the gate on, an integration branch with no {NN} would never be gated, so it is a settings error
  const noEpic = settings.since !== null && !settings.integrationBranch.includes('{NN}')
  return noEpic ? { error: `integrationBranch: must hold {NN} while approvals are on, found ${JSON.stringify(settings.integrationBranch)}` } : settings
}

/** One ref's committed settings: { since, sinceFrom, storyBranch, integrationBranch } or { error }. */
function settingsAt(top, ref) {
  try {
    const text = treeText(top, ref.commit, SETTINGS)
    const file = text === null ? {} : JSON.parse(text)
    if (!isObject(file)) return { error: `${SETTINGS} on ${ref.branch} is not a JSON object` }
    const approvals = approvalSettings(file.approvals)
    if (approvals.errors.length > 0) return { error: approvals.errors.map(show).join('; ') }
    const integrationBranch = typeof file.integrationBranch === 'string' && file.integrationBranch !== '' ? file.integrationBranch : null
    const lock = treeText(top, ref.commit, LOCK)
    const lockSince = lock === null ? undefined : JSON.parse(lock)?.approvalsSince
    if (lockSince !== undefined && !isDate(lockSince)) return { error: `${LOCK}: approvalsSince must be a real date` }
    const dated = approvals.since !== null ? { since: approvals.since, sinceFrom: 'approvals.since' }
      : lockSince !== undefined ? { since: lockSince, sinceFrom: 'the kit lock' } : { since: null, sinceFrom: null }
    return { ...dated, storyBranch: approvals.storyBranch, integrationBranch }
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

/** The work trees on a branch that are not a story's: [{ path, branch }]. */
function workTrees(top) {
  const listed = git(top, ['worktree', 'list', '--porcelain', '-z'])
  const trees = []
  let current = null
  for (const field of listed.ok ? listed.out.split('\0') : []) {
    if (field.startsWith('worktree ')) trees.push((current = { path: field.slice(9), branch: null }))
    else if (field.startsWith('branch refs/heads/') && current) current.branch = field.slice(18)
  }
  return trees.filter((t) => t.branch !== null && [...basename(t.path).matchAll(STORY_ID)].length === 0)
}

/** The local branches that fit `fits`, sorted, with their commits: [{ branch, commit }]. */
function branchesFitting(top, fits) {
  const heads = git(top, ['for-each-ref', '--format=%(refname:strip=2) %(objectname)', 'refs/heads/'])
  return (heads.ok ? heads.out.split('\n') : []).map((row) => /^(\S+) ([0-9a-f]{40,64})$/.exec(row))
    .filter((m) => m && fits.test(m[1])).map((m) => ({ branch: m[1], commit: m[2] })).sort((a, b) => (a.branch < b.branch ? -1 : 1))
}

/** Each copy that may hold the epic's README, in order (EPIC COPIES above). */
function* copies(settings, epic) {
  const { top, integrationBranch, ref } = settings
  const fits = integrationRegex(integrationBranch, epic)
  for (const tree of workTrees(top)) if (tree.branch === ref?.branch || fits.test(tree.branch)) yield workTreeCopy(tree.path)
  for (const { commit } of branchesFitting(top, fits)) yield commitCopy(top, commit)
}

const epicOf = (name) => Number(/^(\d+)-/.exec(name)?.[1] ?? NaN)

/** The records of every other epic's README (OTHER EPICS above): [{ folder, epic, words, date, session }]. */
function otherRecords(settings, found, epic) {
  const texts = new Map()
  const add = (folder, text) => {
    if (Number.isInteger(epicOf(folder)) && epicOf(folder) !== epic && text) texts.set(`${folder}\0${text}`, { folder, text })
  }
  const fromTree = (copy) => {
    for (const e of copy.list('docs/epics') ?? []) {
      if (!e.dir || epicOf(e.name) === epic) continue
      try {
        add(e.name, copy.read(`docs/epics/${e.name}/README.md`))
      } catch {
        // a README that cannot be read quotes nothing
      }
    }
  }
  fromTree(found.copy)
  for (const tree of workTrees(settings.top)) fromTree(workTreeCopy(tree.path))
  const commits = branchesFitting(settings.top, integrationRegex(settings.integrationBranch, '\\d+')).map((b) => b.commit)
  for (const commit of new Set([...(settings.ref ? [settings.ref.commit] : []), ...commits])) {
    for (const { folder, text } of commitReadmes(settings.top, commit)) add(folder, text)
  }
  const out = []
  for (const { folder, text } of texts.values()) {
    const records = parseRecords(text)
    for (const [key] of RECORDS) if (records[key]?.words) out.push({ folder, epic: epicOf(folder), ...records[key] })
  }
  return out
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
    const pattern = escape(read.storyBranch).replace('\\{story\\}', '(\\d{1,4}\\.\\d{1,3}[a-z]?)').replaceAll('\\*', '[^/]*')
    const fit = new RegExp(`^${pattern}$`).exec(name)
    if (fit) return { story: fit[1], epic: Number(fit[1].split('.')[0]) }
    if (NOT_STORY.test(name)) return null
  }
  // L11: off the pattern, a branch's id starts its last part (`feat/12.1-x`, `story-12.1`), so `chore/node-20.11` is none
  const part = isPath ? name : /^(?:story[-_]?)?(.*)$/i.exec(name.slice(name.lastIndexOf('/') + 1))[1]
  for (const m of part.matchAll(STORY_ID)) {
    if (!isPath && m.index !== 0) continue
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

// ── the verdict ──────────────────────────────────────────────────────────────

/** The cache folder: `<git common dir>/saen-approvals`, or null. */
function cacheDirOf(top) {
  const r = git(top, ['rev-parse', '--git-common-dir'])
  return r.ok ? join(resolve(top, r.out.replace(/\n$/, '')), 'saen-approvals') : null
}

/** When an epic started (Exempt epics, in BATCHES): { day, first } with `first` the ms of its first commit or null.
 * L2: a commit counts from the latest committer time of it and its 64 nearest ancestors, so an old date given to a
 * commit cannot put it before its parents; a commit with no parent that the default ref does not hold counts from now. */
function epicStart(settings, folder, system) {
  const refs = ['--branches', ...(settings.ref ? [settings.ref.commit] : [])]
  const r = git(settings.top, ['log', '--diff-filter=A', '--format=%H %ct', ...refs, '--', `docs/epics/${folder}/`], 64 * 1024 * 1024)
  const found = (r.ok ? r.out.split('\n') : []).map((row) => /^([0-9a-f]{40,64}) (\d+)$/.exec(row)).filter(Boolean)
  let first = null
  for (const [, id, ct] of found.sort((a, b) => a[2] - b[2])) {
    if (first !== null && ct * 1000 >= first) break
    const near = git(settings.top, ['log', '-n', '64', '--format=%ct %P', id, '--']).out.split('\n').filter(Boolean)
    const root = !/ \S/.test(near[0] ?? '') && !(settings.ref && git(settings.top, ['merge-base', '--is-ancestor', id, settings.ref.commit]).ok)
    const ms = root ? system.now() : Math.max(...near.map((row) => Number(row.split(' ')[0]) * 1000), ct * 1000)
    first = first === null ? ms : Math.min(first, ms)
  }
  return { day: dayOf(first ?? system.now()), first }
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
    if (start.day < settings.since) return { allowed: true, why: `exempt ${start.day}` }
    let others = null
    const scope = { epic, start: start.first, others: () => (others ??= otherRecords(settings, found, epic)) }
    return verdict(found, settings, transcriptPath, words, system, scope)
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    return { allowed: false, epic: null, lines: [error.message] }
  }
}

/** The Plan record's state for the brief part, or null when it fits. */
function briefState(found, plan) {
  const text = found.copy.read(`docs/epics/${found.folder}/BRIEF.md`)
  const command = `node .saen/approvals.mjs brief docs/epics/${show(found.folder)}`
  if (text === null) return plan.brief ? `names brief ${plan.brief}, but the epic has no BRIEF.md` : null
  if (!plan.brief) return `no " (brief <hex>)" after the words; ${command} prints it for the plan the owner approved`
  return briefHash(text) === plan.brief ? null : `BRIEF.md changed since the plan approval (brief ${plan.brief}); show the owner the plan page again`
}

function verdict(found, settings, transcriptPath, words, system, scope) {
  const records = parseRecords(found.readme)
  const stories = storiesOf(found)
  const states = {}
  for (const [key] of RECORDS) if (records.problems[key]) states[key] = records.problems[key]
  const brief = records.plan ? briefState(found, records.plan) : null
  if (brief) states.plan = brief
  const bugLane = isBugLane(found.copy, found.folder, stories)
  const screens = stories.map((s) => ({ id: s.id, has: hasScreens(s.text) }))
  const noSection = screens.find((s) => s.has === null)
  const withScreens = screens.find((s) => s.has === true)
  const keys = bugLane ? (withScreens ? ['plan', 'ui'] : ['plan']) : RECORDS.map(([key]) => key)
  if (!bugLane && noSection) states.ui = `story ${show(noSection.id)} has no "Screens and flow" section`
  else if (records.ui?.notNeeded && withScreens) states.ui = `not needed, but story ${show(withScreens.id)} has screens`
  const r1 = Boolean(records.ui?.notNeeded) && screens.every((s) => s.has === false)
  const tsys = { uid: system.uid, cacheDir: cacheDirOf(settings.top), maxRead: system.maxRead }
  if (words) log.checkWords(records, keys, r1, transcriptPath, tsys, states, scope)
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
  if (args[0] === 'brief' && args.length === 2 && typeof args[1] === 'string' && !args[1].includes('\0')) {
    let text = null
    try {
      text = workTreeCopy(resolve(system.cwd(), args[1])).read('BRIEF.md')
    } catch {
      // over 256 KiB or not UTF-8: no brief to print
    }
    if (text !== null) system.out(`brief ${briefHash(text)}\n`)
    else system.err(`${NAME}: no BRIEF.md in ${show(args[1])}\n`)
    return text === null ? 1 : 0
  }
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
