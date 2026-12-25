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
// `check` prints the verdict lines; exit 0 allowed, 1 not, 2 usage, 3 settings in error (and, on stderr, what a first
// read of a session log over 1 MiB cost: kit 1.8.8). `brief` prints `brief <hex>` for the work tree's BRIEF.md, the
// part the Plan record carries (exit 1 with no BRIEF.md).
//
// BY HAND (kit 1.8.4). `check` with --transcript reads the words from that log, as the guard does from its hook's.
// Without it, each record's words are read from the log of the session the record names, found by session-roles.mjs
// findSessionLog in the project folders of this repo's worktrees; a record that names no session is read from the
// caller's session, CLAUDE_CODE_SESSION_ID (set inside a Claude Code session). It prints one line for each log it
// read: `approvals: read the log of session <id>: <path>`. The rules after that are the guard's: the same tests of the
// words, the same order, and in pair mode the same roles. No log to read (no session named and no variable, a log not
// found, found twice or not readable): `approvals: the owner's words were not checked (<why>); whether mockups are
// needed, and their order, were not checked`, a line for each reason, then the other records' states with no word
// "approved" in them, and exit 1. Before 1.8.4 this case printed approved with the words unread. story-ready.mjs uses
// the same lookup; its "not checked" is exit 0 only when every default ref's kit lock lists the guard layer, since only
// then does the guard read the words at the build's start (approvals-mockups.mjs guardListed).
//
// SETTINGS, from the committed `.saen/process.json` and kit lock of every remote default ref (origin/HEAD's target,
// origin/main, origin/master; local main or master only when none resolves), never the work tree: on when a ref's
// lock holds `approvalsExempt` (written by the first sync at kit 1.8.1), or its approvals.since is today or earlier;
// on when any ref says on (M5). No default ref while the work tree holds either is a settings error.
// approvals.storyBranch, from the first ref, `story/{story}-*` by default; a story id may end in a letter (12.3a).
// With the gate on, integrationBranch must hold {NN} (L12). Off the pattern, a branch is a story's when its name holds
// a story id whose `STORY-<id>-*` file exists (R17, M4); which ids count, compared as numbers, and which branches never
// are a story's: approvals-exempt.mjs, STORY IDS IN A NAME (review D L1, L2).
// RECORDS, under `## Approvals` of the epic's README.md only (approvals-records.mjs). With a BRIEF.md, the Plan record
// carries ` (brief <hex>)`; a BRIEF.md changed since refuses only when a promise weakens (approvals-after-ready.mjs).
// EPIC COPIES. The README and stories come from the work tree of each worktree on the epic's integration branch or the
// default branch (never a story worktree), then the integration branch's committed tip: the first copy whose README has
// a dated record under `## Approvals`, else the first with that heading. The epic folder is the one `docs/epics/<NN>-*`
// with <NN> the story's epic number; none or two is a refusal. EXEMPT (R17, M3): an epic whose folder name is in the
// lock's `approvalsExempt` on every default ref that has one, and in the list first seen on this computer
// (approvals-exempt.mjs, review D M1); no date decides it. The owner's words must be newer than the oldest commit
// adding a file in the folder (the default ref and every local branch). The bug lane (no BRIEF.md, one batch, every
// story a fix) needs `Plan approved`, and `UI approved` too when a story has screens.
// MOCKUPS (kit 1.8.4, approvals-mockups.mjs). The start of 1.8.4 is the committer time of the first commit, on a
// default ref's first-parent history, whose kit lock has kitVersion 1.8.4 or later (the earliest over the default
// refs). Where the owner's `UI approved` message is newer than that start, every story with screens must link at
// least one mockup under `_evidence/mockups/`, and every file it links must be, in the commit the README is read from
// (HEAD of a work tree), a non-empty regular file of a type and size the plan page can show, first committed no later
// than that message. A story whose section says `No UI` needs none. An older message, or no default ref at 1.8.4 (a
// repo that synced 1.8.4 on an epic branch only): the rule before 1.8.4. A shallow history: mockups are needed.
// ONE QUESTION BOX. Each answer of one AskUserQuestion box, with its question, counts as a message of its own, in the
// order of the box, and holds its own key (approvals-transcript.mjs); two records can no longer share one box's line.
// THE REFUSAL (refusalLines): in a pair mode worker it points to escalate.mjs, never to the owner.
// OTHER EPICS. The records of every other epic's README in the epic copies above, in each work tree that is not a
// story's, at the default ref and at each local integration branch: an owner message one of them quotes fits no record.
//
// Exports: SYSTEM, EXEMPT_WHY, main, readSettings, isExemptList, storyOf, parseRecords, hasScreens, briefHash, gate,
// refusalLines, verdictLines. Importing runs nothing.
import { spawnSync } from 'node:child_process'
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { approvalSettings, gitEnv, openRepo, SAFE_GIT } from './opt-in.mjs'
import * as log from './approvals-transcript.mjs'
import { briefHash, commitReadmes, hasRecord, hasScreens, isBugLane, parseRecords, RECORDS } from './approvals-records.mjs'
import * as ex from './approvals-exempt.mjs'
import { byHand, lineOf, mockupState, refusalLines, verdictLines } from './approvals-mockups.mjs'
import * as after from './approvals-after-ready.mjs'; import { readyRecordState } from './plan-gate.mjs'; import { carriedFits } from './approvals-carried-rule.mjs' // 1.9.0: after Plan and Ready; 1.9.8: the Ready gate, a carried record (119.19)
export { briefHash, hasScreens, parseRecords, refusalLines, verdictLines }
export const { EXEMPT_WHY, isExemptList } = ex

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

/** Everything this script asks of the system besides its files and git. A test passes its own. */
export const SYSTEM = Object.freeze({
  cwd: () => process.cwd(),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  now: () => Date.now(),
  env: (name) => process.env[name], // CLAUDE_CODE_SESSION_ID, read by hand (approvals-mockups.mjs byHand)
  uid: log.SYSTEM.uid,
  maxRead: log.MAX_READ,
  exempt: ex.SYSTEM, // the state folder of the list first seen on this computer
})

class Refusal extends Error {}
const refuse = (line) => {
  throw new Refusal(line)
}
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const show = log.show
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

/** The work tree's own lock or settings turn the gate on (read only to tell "no default ref" from "off"). */
function workTreeDated(top) {
  const read = (path) => { try { return JSON.parse(readFileSync(join(top, path), 'utf8')) } catch { return null } }
  return Array.isArray(read(LOCK)?.approvalsExempt) || Boolean(read(SETTINGS)?.approvals?.since)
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

/** The gate's settings from the default refs' committed copies: { on, since, exempt, storyBranch, ... } or { error }.
 * The branch names come from the main ref; the gate is on when any ref says so; an epic is exempt only when every
 * ref whose lock has `approvalsExempt` lists it; an error in any ref is one. */
export function readSettings(repo, system = SYSTEM) {
  const opened = openRepo(repo ?? system.cwd())
  if (!opened.ok) return { error: opened.error }
  const top = opened.top
  const refs = defaultRefs(top)
  const ref = refs[0] ?? null
  const settings = { on: false, since: null, exempt: null, storyBranch: 'story/{story}-*', integrationBranch: INTEGRATION, ref, top, sessions: null }
  if (ref === null) return workTreeDated(top) ? { error: 'no default ref to read the settings from', noRef: true, ref, top } : settings
  const today = dayOf(system.now())
  for (const [i, at] of refs.entries()) {
    const one = settingsAt(top, at)
    if (one.error) return { error: one.error }
    settings.sessions = [...(settings.sessions ?? []), { branch: at.branch, sessions: one.sessions }]
    if (i === 0) Object.assign(settings, { storyBranch: one.storyBranch, ...(one.integrationBranch ? { integrationBranch: one.integrationBranch } : {}) })
    if (one.since !== null && (settings.since === null || one.since < settings.since)) settings.since = one.since
    if (one.exempt !== null) settings.exempt = settings.exempt === null ? one.exempt : settings.exempt.filter((n) => one.exempt.includes(n))
    settings.on ||= one.exempt !== null || (one.since !== null && one.since <= today)
  }
  // L12: with the gate on, an integration branch with no {NN} would never be gated, so it is a settings error
  const noEpic = settings.on && !settings.integrationBranch.includes('{NN}')
  return noEpic ? { error: `integrationBranch: must hold {NN} while approvals are on, found ${JSON.stringify(settings.integrationBranch)}` } : settings
}

/** One ref's committed settings: { since, exempt, storyBranch, integrationBranch } or { error }. */
function settingsAt(top, ref) {
  try {
    const text = treeText(top, ref.commit, SETTINGS)
    const file = text === null ? {} : JSON.parse(text)
    if (!isObject(file)) return { error: `${SETTINGS} on ${ref.branch} is not a JSON object` }
    const approvals = approvalSettings(file.approvals)
    if (approvals.errors.length > 0) return { error: approvals.errors.map(show).join('; ') }
    const integrationBranch = typeof file.integrationBranch === 'string' && file.integrationBranch !== '' ? file.integrationBranch : null
    const lock = treeText(top, ref.commit, LOCK)
    const exempt = lock === null ? undefined : JSON.parse(lock)?.approvalsExempt
    if (exempt !== undefined && !isExemptList(exempt)) return { error: `${LOCK}: approvalsExempt must be a list of epic folder names` }
    return { since: approvals.since, exempt: exempt ?? null, storyBranch: approvals.storyBranch, integrationBranch, sessions: file.sessions }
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
  return { list, read, root }
}

/** A commit as a copy. */
function commitCopy(top, commit) {
  const list = (rel) => treeList(top, commit, rel)?.filter((e) => !e.name.includes('/'))
    .map((e) => ({ name: e.name, dir: e.mode === '040000' })) ?? null
  return { list, read: (rel) => treeText(top, commit, rel), commit }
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

/** { copy, folder, readme } for epic `epic` (EPIC COPIES above); with no such heading, the first copy with the folder. */
function findEpic(settings, epic) {
  const others = [] // the copies with no record, one with the heading before one without
  for (const copy of copies(settings, epic)) {
    const folder = folderIn(copy, epic)
    if (folder === null) continue
    const readme = copy.read(`docs/epics/${folder}/README.md`) ?? ''
    others.push({ copy, folder, readme, headed: /^## Approvals[ \t]*\r?$/m.test(readme) })
    if (hasRecord(readme)) return others.at(-1)
  }
  return others.find((one) => one.headed) ?? others[0] ?? refuse(`approvals: no epic folder docs/epics/${epic}-* found`)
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
    const fit = ex.patternId(read.storyBranch, name)
    if (fit) return fit
    if (ex.notStory(name)) return null
  }
  // R17 (M4), review D L1 and L2: off the pattern, a story id in the name (ex.storyIds) whose STORY-<id>-* file
  // exists, compared as numbers (`feat/login-12.1`, `12.1/impl`, `feat/x-013.1`)
  for (const { id, epic } of ex.storyIds(name)) {
    try {
      const found = findEpic(read, epic)
      const names = found.copy.list(`docs/epics/${found.folder}/stories`) ?? []
      if (names.some((e) => ex.sameId(STORY_FILE.exec(e.name)?.[1], id))) return { story: id, epic }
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

/** The ms of the epic folder's first commit (the oldest committer time of a commit adding a file in it, over the
 * default ref and every local branch), or null; an owner message older than it fits no record. No exemption reads it. */
function epicStart(settings, folder) {
  const refs = ['--branches', ...(settings.ref ? [settings.ref.commit] : [])]
  const r = git(settings.top, ['--literal-pathspecs', 'log', '--diff-filter=A', '--format=%ct', ...refs, '--', `docs/epics/${folder}/`], 64 * 1024 * 1024)
  let first = null
  for (const row of r.ok ? r.out.split('\n') : []) if (/^\d+$/.test(row) && (first === null || row * 1000 < first)) first = row * 1000
  return first
}

/**
 * The verdict for a story's epic: `{ allowed: true, why }` (approved, off, exempt, bug lane) or
 * `{ allowed: false, epic, lines }`. `words: false` checks the records but not the words (story-ready, the CLI).
 */
export function gate({ repo, story, epic: asked, folder: named, transcriptPath, words = true } = {}, given = SYSTEM) {
  const system = { ...SYSTEM, ...given }
  const settings = readSettings(repo, system)
  if (settings.error) return { allowed: false, epic: null, settingsError: true, lines: [`approvals: settings in error: ${show(settings.error)}`] }
  if (!settings.on) return { allowed: true, why: 'off' }
  try {
    const id = typeof story === 'string' ? /^(\d{1,4})\.\d{1,3}[a-z]?$/.exec(story) : null
    const epic = id ? Number(id[1]) : asked
    if (!Number.isInteger(epic)) refuse(`approvals: no story id (<epic>.<n>) to check`)
    const found = findEpic(settings, epic)
    if (named && named !== found.folder) refuse(`approvals: the epic folder is docs/epics/${show(found.folder)}, not ${show(named)}`)
    // M1: an exempt name must also be in the list first seen on this computer
    const listed = settings.exempt?.includes(found.folder)
    const seen = listed ? ex.exemptCheck(settings.top, settings.exempt, found.folder, system.exempt) : null
    if (seen?.exempt) return { allowed: true, why: ex.EXEMPT_WHY }
    let others = null
    const scope = { epic, start: epicStart(settings, found.folder), others: () => (others ??= otherRecords(settings, found, epic)) }
    const result = verdict(found, settings, transcriptPath, words, system, scope)
    return seen && !result.allowed ? { ...result, lines: [seen.line, ...result.lines] } : result
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    return { allowed: false, epic: null, lines: [error.message] }
  }
}

/** The Plan record's state for the brief part, or null when it fits. */
function briefState(found, plan, top) {
  const text = found.copy.read(`docs/epics/${found.folder}/BRIEF.md`)
  const command = `node .saen/approvals.mjs brief docs/epics/${show(found.folder)}`
  if (text === null) return plan.brief ? `names brief ${plan.brief}, but the epic has no BRIEF.md` : null
  if (!plan.brief) return `no " (brief <hex>)" after the words; ${command} prints it for the plan the owner approved`
  return briefHash(text) === plan.brief ? null : after.briefAfterPlan(found, plan, text, top, `BRIEF.md changed since the plan approval (brief ${plan.brief}); show the owner the plan page again`)
}

function verdict(found, settings, transcriptPath, words, system, scope) {
  const records = parseRecords(found.readme)
  const stories = storiesOf(found)
  const states = {}
  for (const [key] of RECORDS) if (records.problems[key]) states[key] = records.problems[key]
  const brief = records.plan ? briefState(found, records.plan, settings.top) : null
  if (brief) states.plan = brief
  const bugLane = isBugLane(found.copy, found.folder, stories)
  const screens = stories.map((s) => ({ id: s.id, has: hasScreens(s.text) }))
  const noSection = screens.find((s) => s.has === null)
  const withScreens = screens.find((s) => s.has === true)
  const keys = bugLane ? (withScreens ? ['plan', 'ui'] : ['plan']) : RECORDS.map(([key]) => key)
  if (!bugLane && noSection) states.ui = `story ${show(noSection.id)} has no "Screens and flow" section`
  else if (records.ui?.notNeeded && withScreens) states.ui = `not needed, but story ${show(withScreens.id)} has screens`
  const r1 = Boolean(records.ui?.notNeeded) && screens.every((s) => s.has === false)
  const tsys = { ...system, carriedFits, words, found, screens, top: settings.top, sessions: settings.sessions, cacheDir: cacheDirOf(settings.top), since: scope.start }
  const stop = log.checkWords(records, keys, r1, transcriptPath, tsys, states, scope); system.picked?.(states.ui ? undefined : scope.chosen?.find((c) => c.key === 'ui')?.message.time); if (stop) return stop
  mockupState({ found, top: settings.top, ref: settings.ref, scope, stories, keys, records, states, after }); if (records.ready && !states.ready && keys.includes('ready')) states.ready = readyRecordState(found, settings.top, scope.chosen?.find((c) => c.key === 'ready')) ?? undefined // 1.9.8, under rules198; a carried Ready entry takes its carried attack (S-H1)
  const open = keys.filter((key) => states[key])
  if (open.length === 0) return { allowed: true, why: bugLane ? 'bug lane' : 'approved', wordsChecked: words }
  return {
    allowed: false,
    epic: found.folder,
    first: open[0],
    noScreens: r1 || screens.every((s) => s.has === false),
    worker: tsys.worker === true,
    lines: open.map((key) => lineOf(key, states[key])), unchecked: open.every((key) => scope.unchecked?.has(key) === true), // SR-L3: a flag
  }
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
  // kit 1.8.4: by hand, the logs the records name, or the caller's (BY HAND above)
  const lookup = transcriptPath === null ? byHand(system) : {}
  const note = system.note ?? ((line) => system.err(`${line}\n`)) // kit 1.8.8: what a first read of a big log cost
  const result = gate({ repo: system.cwd(), epic: Number(epic[1]), folder, transcriptPath }, { ...system, ...lookup, note })
  for (const read of lookup.logsRead ?? []) system.out(`approvals: read the log of session ${show(read.session)}: ${show(read.path)}\n`)
  for (const line of verdictLines(result, NAME, true)) system.out(`${line}\n`)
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
