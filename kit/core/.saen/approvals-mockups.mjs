// approvals-mockups.mjs: the rules kit 1.8.4 adds to approvals.mjs: which log is read when the check runs by hand,
// the mockups behind `UI approved`, and the refusal's lines (a worker's name escalate.mjs).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, git, opt-in.mjs, approvals-transcript.mjs, approvals-records.mjs, mockup-links.mjs,
// plan-page-mockups.mjs and, when it can be loaded, session-roles.mjs. It changes nothing. Importing it runs nothing.
//
// BY HAND. `approvals.mjs check` with no --transcript, and story-ready.mjs with none, read for each record the log of
// the session it names, found by session-roles.mjs findSessionLog; a record that names no session is looked up in the
// caller's session, CLAUDE_CODE_SESSION_ID. approvals.mjs prints each log it read. No log to read (no session named
// and no variable, a log not found or not readable): `approvals: the owner's words were not checked (<why>)`, a
// refusal, and no line holds the word "approved"; whether mockups are needed, and their order, were not checked.
//
// THE START OF 1.8.4 (kitStart). The committer time of the first commit, on a default ref's first-parent history,
// whose kit lock (.saen/process-kit.lock.json) has `kitVersion` 1.8.4 or later, the earliest over the default refs
// (origin/HEAD's target, origin/main, origin/master; local main or master only when none resolves). A later 1.8.3
// sync does not move it. No such commit: today's rule for every epic, so a repo that syncs 1.8.4 on an epic branch
// only is not stuck. A shallow history, or git that cannot answer: mockups are needed. No lock field and no list.
//
// MOCKUPS (mockupState). Where the owner's `UI approved` message is newer than that start, the record counts only when
// every story with screens links (mockup-links.mjs) at least one mockup, and every file it links is, in the commit the
// epic is read from (HEAD when the epic copy is a work tree), a non-empty regular file of a type and size the plan page
// can show (plan-page-mockups.mjs cannotShow), whose first commit (the committer time of the oldest commit that added
// the path, over every local branch, the default ref and that commit, as approvals.mjs epicStart reads the folder's)
// is in a second before the message's (git keeps whole seconds: the same second is doubt). A story whose section
// says `No UI` needs none. Any doubt refuses. Since 1.8.6 the epic folder is read once (folderIndex: one ls-tree and
// one log over the folder, the same refs) instead of two git calls per mockup; a path the index does not hold (since
// 1.8.7 also one added more than once or ever deleted) is asked of git on its own, as before.
//
// AFTER READY (kit 1.9.0). With the Ready record counted, a mockup that existed at the UI answer and was committed again
// later (a rewrite, or a move to a new path) no longer refuses (approvals-after-ready.mjs keptFor); changedSince lists
// what changed. mockupState reads the override first (overrideFirst, require-lease.mjs) and walks nothing with one.
//
// Exports: UNCHECKED, byHand(system), kitStart(top), git, commitOf, textsAt, baselineOf, storiesAt, mockupBlobs, changedSince, mockupState(ctx), lineOf(key, state), guardListed(top),
// notChecked(result), onlyNotChecked(result), refusalLines(result, prefix), verdictLines(result, prefix, words).
import { spawnSync } from 'node:child_process'
import { lstatSync } from 'node:fs'
import { basename, join } from 'node:path'
import process from 'node:process'
import { gitEnv, SAFE_GIT } from './opt-in.mjs'
import { show, TITLE, UNCHECKED } from './approvals-transcript.mjs'
import { hasScreens } from './approvals-records.mjs'
import { mockupLinks } from './mockup-links.mjs'
import { cannotShow } from './plan-page-mockups.mjs'

export { UNCHECKED }

/** session-roles.mjs, or null when it cannot be loaded (then no log is found by hand: not checked). */
const ROLES = await import('./session-roles.mjs').catch(() => null)
/** require-lease.mjs (112.9's overrideFirst), or null when it cannot be loaded. */
const LEASE = await import('./require-lease.mjs').catch(() => null)

const LOCK = '.saen/process-kit.lock.json'
const GIT_MS = 5000
const LOG_MS = 60000 // kitStart's walk of a large, cold history: a timeout would ask an old epic for mockups
const FIRST = [1, 8, 4]
const NEEDED = -Infinity // kitStart: every UI message is newer, so mockups are needed
const MOCKUPS = 'whether mockups are needed, and their order, were not checked'
const OVERRIDE = 'Override: SAEN_GUARD_OVERRIDE=<reason>, logged.'
const RECORD_NAMES = [['Plan approved', 'the Plan record'], ['UI approved', 'the UI record'], ['Ready to implement', 'the Ready record']]

export function git(top, args, max = 8 * 1024 * 1024, input, ms = GIT_MS) {
  const r = spawnSync('git', ['--no-replace-objects', '--literal-pathspecs', ...SAFE_GIT, ...args], {
    cwd: top,
    env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0' }),
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    input,
    maxBuffer: max,
    timeout: ms,
  })
  return { ok: r.status === 0 && !r.error, out: r.stdout ? r.stdout.toString('utf8') : '', bytes: r.stdout }
}

// ── by hand ──────────────────────────────────────────────────────────────────

/**
 * The lookup of a check run by hand, for gate()'s system: { find(session, top) -> { path } or { why }, caller, logsRead }.
 * `system`: env(name), home(), uid() (session-roles.mjs's by default); each log found is added to `logsRead`.
 */
export function byHand(system = {}) {
  const env = typeof system.env === 'function' ? system.env : (name) => process.env[name]
  const given = env('CLAUDE_CODE_SESSION_ID')
  const logsRead = []
  const find = (session, top) => {
    let found
    if (session === null || session === undefined) found = { why: 'no session named, and no CLAUDE_CODE_SESSION_ID' }
    else if (ROLES === null) found = { why: 'session-roles.mjs cannot be loaded' }
    else {
      const sys = { uid: system.uid ?? ROLES.SYSTEM.uid, home: system.home ?? ROLES.SYSTEM.home }
      found = ROLES.findSessionLog(session, top, sys)
      if (found.why) found = { why: `session ${show(session)}: ${found.why}` }
    }
    if (!found.why) logsRead.push({ session, path: found.path })
    return found
  }
  return { find, caller: typeof given === 'string' && given !== '' ? given : null, logsRead }
}

// ── the start of 1.8.4 ───────────────────────────────────────────────────────

/** The default refs: [{ ref, commit }] (as approvals.mjs reads them). */
function defaultRefs(top) {
  const named = git(top, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'])
  const remote = [...(named.ok ? [named.out.trim()] : []), 'refs/remotes/origin/main', 'refs/remotes/origin/master']
  const resolved = (refs) => [...new Set(refs)].flatMap((ref) => {
    const ok = /^refs\/(?:remotes\/origin|heads)\/[^\s:]+$/.test(ref)
    const id = ok ? git(top, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]) : { ok: false }
    return id.ok ? [{ ref, commit: id.out.trim() }] : []
  })
  const found = resolved(remote)
  return found.length > 0 ? found : resolved(['refs/heads/main', 'refs/heads/master'])
}

/** The texts of `path` at each commit, through one `git cat-file --batch`: [text or null], or null when git fails. */
export const textsAt = (top, commits, path) => textsFor(top, commits.map((c) => `${c}:${path}`))

/** The texts of each `<commit>:<path>` in `specs`, through one `git cat-file --batch`: [text or null], or null. */
function textsFor(top, specs) {
  if (specs.length === 0) return []
  const r = git(top, ['cat-file', '--batch'], 256 * 1024 * 1024, specs.map((c) => `${c}\n`).join(''))
  if (!r.ok) return null
  const out = []
  let at = 0
  for (let i = 0; i < specs.length; i++) {
    const end = r.bytes.indexOf(0x0a, at)
    if (end === -1) return null
    const head = /^\S+ (\w+) (\d+)$/.exec(r.bytes.subarray(at, end).toString('utf8'))
    if (!head) {
      out.push(null) // `<name> missing`
      at = end + 1
      continue
    }
    const size = Number(head[2])
    out.push(head[1] === 'blob' ? r.bytes.subarray(end + 1, end + 1 + size).toString('utf8') : null)
    at = end + 1 + size + 1
  }
  return out
}

/** True when a lock's text names kitVersion 1.8.4 or later. */
function atFirst(text) {
  let version
  try {
    version = JSON.parse(text)?.kitVersion
  } catch {
    return false
  }
  const m = typeof version === 'string' ? /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})/.exec(version) : null
  if (!m) return false
  const [a, b, c] = m.slice(1).map(Number)
  return a !== FIRST[0] ? a > FIRST[0] : b !== FIRST[1] ? b > FIRST[1] : c >= FIRST[2]
}

/** The start of 1.8.4 in ms (THE START OF 1.8.4); null for none (today's rule); NEEDED for a shallow or unread history. */
export function kitStart(top) {
  const shallow = git(top, ['rev-parse', '--is-shallow-repository'])
  if (!shallow.ok || shallow.out.trim() !== 'false') return NEEDED
  let first = null
  for (const { commit } of defaultRefs(top)) {
    const r = git(top, ['log', '--first-parent', '--reverse', '--format=%H %ct', commit, '--', LOCK], 64 * 1024 * 1024, undefined, LOG_MS)
    if (!r.ok) return NEEDED
    const rows = r.out.split('\n').map((row) => /^([0-9a-f]{40,64}) (\d+)$/.exec(row)).filter(Boolean)
    const texts = textsAt(top, rows.map((m) => m[1]), LOCK)
    if (texts === null) return NEEDED
    const hit = rows.findIndex((_, i) => texts[i] !== null && atFirst(texts[i]))
    if (hit !== -1 && (first === null || rows[hit][2] * 1000 < first)) first = rows[hit][2] * 1000
  }
  return first
}

// ── the mockups ──────────────────────────────────────────────────────────────

/**
 * Why a linked mockup cannot count in `commit` (a reason after "<story>'s mockup <path> "), or null. Its ls-tree row
 * comes from `folder` (folderIndex) when the index holds it, else from its own ls-tree.
 */
function fileState(top, commit, root, full, folder) {
  let row = folder?.tree?.get(full)
  if (row === undefined) {
    const r = git(top, ['ls-tree', '-l', '-z', commit, '--', full])
    if (!r.ok) return 'cannot be read from git'
    row = r.out.split('\0')[0]
  }
  const m = /^(\d{6}) (\w+) [0-9a-f]+ +(-|\d+)\t(.*)$/s.exec(row)
  if (!m || m[4] !== full) {
    const onDisk = root ? lstatSync(join(root, full), { throwIfNoEntry: false }) !== undefined : false
    return onDisk ? 'is not committed' : 'is missing'
  }
  if (m[1] === '120000') return 'is a symbolic link'
  if (m[1] !== '100644' && m[1] !== '100755') return 'is not a regular file'
  if (m[3] === '0') return 'is empty'
  const cannot = cannotShow(basename(full), Number(m[3]))
  return cannot === null ? null : `is ${cannot}`
}

/**
 * The ms of the oldest commit that added `full`, over every local branch, the default ref and `commit`; or null. From
 * `folder` (folderIndex) when the index holds the path, else from its own log.
 */
function firstAdded(top, ref, commit, full, folder) {
  const known = folder?.added?.get(full)
  if (known !== undefined) return known
  const refs = ['--branches', ...(ref ? [ref.commit] : []), commit]
  const r = git(top, ['log', '--diff-filter=A', '--format=%ct', ...refs, '--', full], 64 * 1024 * 1024)
  let first = null
  for (const row of r.ok ? r.out.split('\n') : []) if (/^\d+$/.test(row) && (first === null || row * 1000 < first)) first = row * 1000
  return first
}

/**
 * The epic folder `dir` read once, so a large epic is not two git calls per mockup: `tree`, each file's ls-tree -l row
 * in `commit`; `added`, each file's oldest adding commit in ms, over the same refs as firstAdded. A path missing from a
 * map (or a git call that failed) is asked of git on its own, so a miss never changes a verdict. --no-renames: a file
 * renamed inside the folder counts as added at the rename, as it does under its own pathspec. --full-history (1.8.7):
 * a merge where one side holds the folder unchanged does not hide the other side's adds, so the index's time is never
 * later than the file's own log; a path added in more than one commit, or ever deleted, is left out (asked on its own),
 * so a file deleted and added again after the approval is never taken at its first, older add.
 */
function folderIndex(top, ref, commit, dir) {
  const tree = new Map()
  const t = git(top, ['ls-tree', '-r', '-l', '-z', commit, '--', dir], 64 * 1024 * 1024)
  if (t.ok) for (const row of t.out.split('\0')) {
    const tab = row.indexOf('\t')
    if (tab !== -1) tree.set(row.slice(tab + 1), row)
  }
  const [added, again] = [new Map(), new Set()]
  const refs = ['--branches', ...(ref ? [ref.commit] : []), commit]
  const args = ['log', '--full-history', '--no-renames', '--diff-filter=AD', '--name-status', '-z', '--format=%x01%ct', ...refs, '--', dir]
  const l = git(top, args, 256 * 1024 * 1024, undefined, LOG_MS)
  if (l.ok) {
    let [time, status] = [null, null]
    for (const token of l.out.split('\0')) {
      const word = token.replace(/^\n/, '')
      if (token.startsWith('\x01')) [time, status] = [/^\x01(\d+)$/.test(token) ? Number(token.slice(1)) * 1000 : null, null]
      else if (status === null) status = /^[AD]$/.test(word) ? word : null
      else {
        if (status === 'D' || time === null || added.has(word)) again.add(word)
        else added.set(word, time)
        status = null
      }
    }
  }
  for (const path of again) added.delete(path)
  return { tree, added }
}

/** The commit the epic copy is read from: its commit, or HEAD of its work tree; null when git cannot say. */
export function commitOf(copy) {
  if (typeof copy.commit === 'string') return copy.commit
  const r = typeof copy.root === 'string' ? git(copy.root, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']) : { ok: false }
  return r.ok ? r.out.trim() : null
}

// ── the mockups changed since an approval (kit 1.9.0, C3) ────────────────────

const MOCKUP_DIR = '_evidence/mockups/'
const STORY_FILE = /^STORY-(\d{1,4}\.\d{1,3}[a-z]?)-[^/]*\.md$/

/** The commit the epic is read from, and the newest first-parent commit of it that is committed before the second of
 * `time` (ms): { head, base }, base null when there is none; null when git cannot say. */
export function baselineOf(found, top, time) {
  const head = commitOf(found.copy)
  if (head === null || !Number.isFinite(time)) return null
  const r = git(top, ['log', '--first-parent', '--format=%H %ct', head], 64 * 1024 * 1024, undefined, LOG_MS)
  if (!r.ok) return null
  const second = Math.floor(time / 1000)
  for (const row of r.out.split('\n')) {
    const m = /^([0-9a-f]{40,64}) (\d+)$/.exec(row)
    if (m && Number(m[2]) < second) return { head, base: m[1] }
  }
  return { head, base: null }
}

/** The stories of the epic folder in a commit: Map(id -> text), or null when git cannot say. */
export function storiesAt(top, commit, folder) {
  const dir = `docs/epics/${folder}/stories/`
  const r = git(top, ['ls-tree', '-z', commit, '--', dir])
  if (!r.ok) return null
  const names = r.out.split('\0').map((row) => /^100(?:644|755) blob [0-9a-f]+\t(.*)$/s.exec(row)?.[1]).filter(Boolean)
    .map((path) => path.slice(dir.length)).filter((name) => STORY_FILE.test(name)).sort()
  const texts = textsFor(top, names.map((name) => `${commit}:${dir}${name}`))
  return texts === null ? null : new Map(names.map((name, i) => [STORY_FILE.exec(name)[1], texts[i] ?? '']))
}

/** The mockup files of the epic folder in a commit: Map(path under the folder -> blob id), or null. */
export function mockupBlobs(top, commit, folder) {
  const dir = `docs/epics/${folder}/`
  const r = git(top, ['ls-tree', '-r', '-z', commit, '--', `${dir}${MOCKUP_DIR}`], 64 * 1024 * 1024)
  if (!r.ok) return null
  const out = new Map()
  for (const row of r.out.split('\0')) {
    const m = /^100(?:644|755) blob ([0-9a-f]{40,64})\t(.*)$/s.exec(row)
    if (m) out.set(m[2].slice(dir.length), m[1])
  }
  return out
}

/**
 * The mockups of the epic folder that differ between the commit before `approvalTime` (ms; the same second is not
 * before it) and the epic's commit, read from git and never the work tree: [{ path, story, before, after, beforeId,
 * afterId }], sorted by path. `before` is the path at the approval and `after` the path now: before null for a new
 * mockup, after null for a removed one, both set for a changed one; a mockup moved to a new path with the same blob is
 * one row, `before` the old path. `story` is the id of the story that links it now (else then), or null. Null when git
 * cannot answer; no commit before the approval: every mockup is new.
 */
export function changedSince(found, top, approvalTime) {
  const at = baselineOf(found, top, approvalTime)
  if (at === null) return null
  const [was, now] = [at.base === null ? new Map() : mockupBlobs(top, at.base, found.folder), mockupBlobs(top, at.head, found.folder)]
  const stories = [at.head, at.base].map((commit) => (commit === null ? new Map() : storiesAt(top, commit, found.folder)))
  if (was === null || now === null || stories.includes(null)) return null
  const owner = (path) => {
    for (const map of stories) for (const [id, text] of map) if (mockupLinks(text, found.folder).some((l) => l.path === path)) return id
    return null
  }
  const rows = []
  const [gone, added] = [[...was].filter(([p]) => !now.has(p)), [...now].filter(([p]) => !was.has(p))]
  for (const [path, id] of now) if (was.has(path) && was.get(path) !== id) rows.push({ path, before: path, after: path, beforeId: was.get(path), afterId: id })
  for (const [path, id] of added) {
    const move = gone.findIndex(([, old]) => old === id)
    const [from] = move === -1 ? [null] : gone.splice(move, 1)
    rows.push({ path, before: from?.[0] ?? null, after: path, beforeId: from?.[1] ?? null, afterId: id })
  }
  for (const [path, id] of gone) rows.push({ path, before: path, after: null, beforeId: id, afterId: null })
  return rows.map((row) => ({ ...row, story: owner(row.path) })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

/**
 * Sets `states.ui` when the mockups behind the UI record do not hold (MOCKUPS above). `ctx`: { found (the epic copy:
 * copy, folder), top, ref (the main default ref), scope (its `chosen`: the messages checkWords picked), stories
 * ([{ id, text }]), keys, records, states }. A state that starts `approvals: ` is a whole line (lineOf).
 */
export function mockupState(ctx) {
  const { found, top, ref, scope, stories, keys, records, states, after } = ctx
  if ((ctx.overrideFirst ?? LEASE?.overrideFirst)?.()) return // 112.9: a valid override is read before any git call
  after?.afterReadyPlan?.(ctx) // kit 1.9.0: the plan rules after the Ready record (approvals-after-ready.mjs)
  if (!keys.includes('ui') || states.ui || !records.ui?.words) return
  const pick = scope.chosen?.find((c) => c.key === 'ui')
  if (!pick) return // the words were not read: the caller says so
  const start = kitStart(top)
  if (start === null || pick.message.time <= start) return // today's rule
  let commit = null
  let index = null
  const kept = after?.keptFor?.({ top, found, uiTime: pick.message.time, ready: scope.chosen?.some((c) => c.key === 'ready') === true })
  for (const story of stories) {
    if (hasScreens(story.text) !== true) continue
    const links = mockupLinks(story.text, found.folder)
    if (links.length === 0) {
      states.ui = `approvals: ${show(story.id)} has screens and links no mockup file (a story with no screen says "No UI")`
      return
    }
    commit ??= commitOf(found.copy)
    if (commit === null) {
      states.ui = `the commit of docs/epics/${show(found.folder)} cannot be read, so its mockups cannot be checked`
      return
    }
    index ??= folderIndex(top, ref, commit, `docs/epics/${found.folder}/`)
    for (const { path } of links) {
      const full = `docs/epics/${found.folder}/${path}`
      const why = fileState(top, commit, found.copy.root, full, index)
      const added = why === null ? firstAdded(top, ref, commit, full, index) : null
      const mockup = `${show(story.id)}'s mockup ${show(path)}`
      if (why !== null) states.ui = `${mockup} ${why}`
      else if (added === null) states.ui = `${mockup} has no commit that added it`
      else if (added >= Math.floor(pick.message.time / 1000) * 1000 && !kept?.(path, story.id)) { // the same second is doubt
        states.ui = `${mockup} was added after the approval; show it on the plan page and ask a new question that names what changed`
      }
      if (states.ui) return
    }
  }
}

/** A record's refusal line: a whole line as it is, else `approvals: <title>: <state>`. */
export const lineOf = (key, state) => (state.startsWith('approvals: ') ? state : `approvals: ${TITLE[key]}: ${state}`)

/** True when every default ref's committed kit lock lists the guard layer (story-ready.mjs: "not checked" is exit 0). */
export function guardListed(top) {
  const refs = defaultRefs(top)
  const texts = textsAt(top, refs.map((r) => r.commit), LOCK)
  if (refs.length === 0 || texts === null) return false
  return texts.every((text) => {
    try {
      const layers = JSON.parse(text)?.layers
      return Array.isArray(layers) && layers.includes('guard')
    } catch {
      return false
    }
  })
}

// ── the lines ────────────────────────────────────────────────────────────────

/** The reasons the owner's words were not read, from a verdict's lines (BY HAND), once each. */
export function notChecked(result) {
  const whys = (result.lines ?? []).filter((l) => l.includes(UNCHECKED))
    .map((l) => l.slice(l.indexOf(UNCHECKED) + UNCHECKED.length).replace(/\)$/, ''))
  return [...new Set(whys)]
}

/** True when the verdict refuses only because the owner's words were not read: the gate's flag, set where the log was
 * found unread, never the lines' text alone (an epic folder's name can hold that text). */
export const onlyNotChecked = (result) =>
  result.allowed === false && Boolean(result.epic) && result.unchecked === true && (result.lines ?? []).length > 0 &&
  result.lines.every((l) => l.includes(UNCHECKED))

/** The refusal's lines, ending with the one line `<prefix>: epic <folder> is not approved ...` (Refusal text). A
 * worker's (pair mode) points to escalate.mjs and never says to show the owner. */
export function refusalLines(result, prefix) {
  const lines = [...(result.lines ?? [])]
  if (!result.epic) return [...lines, `${prefix}: the approvals cannot be checked, so building is refused. ${OVERRIDE}`]
  const folder = show(result.epic)
  if (result.worker) {
    return [
      ...lines,
      `${prefix}: epic ${folder} is not approved for building. A worker does not ask the owner: write an escalation to ` +
        `the lead with node .saen/escalate.mjs add --epic ${folder} (its usage names the rest), send the lead the line ` +
        `it prints, and wait for the answer. ${OVERRIDE}`,
    ]
  }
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
      `"## Approvals" in docs/epics/${folder}/README.md (docs/workflow/plan.md, "Approvals"). ${OVERRIDE}`,
  ]
}

/** The verdict as printed lines: allowed ones, or the refusal; one line first when the words were not checked. Where
 * a log could not be read (BY HAND), only the not-checked lines and the other records' states, with no word "approved". */
export function verdictLines(result, prefix, words) {
  const whys = notChecked(result)
  if (whys.length > 0) {
    const plain = (line) => RECORD_NAMES.reduce((text, [title, name]) => text.replaceAll(title, name), line)
    return [
      ...whys.map((why) => `approvals: ${UNCHECKED}${why}); ${MOCKUPS}`),
      ...result.lines.filter((l) => !l.includes(UNCHECKED)).map(plain),
      `${prefix}: run this in the session that holds the owner's answers, or give --transcript <its log>`,
    ]
  }
  const note = words || (result.allowed && result.why === 'off') ? [] : [`approvals: ${UNCHECKED}no --transcript); ${MOCKUPS}`]
  if (!result.allowed) return [...note, ...refusalLines(result, prefix)]
  const why = result.why === 'off' ? 'off (the kit lock has no approvalsExempt, and approvals.since is not set or is later than today)' : result.why
  return [...note, `approvals: ${why}`]
}
