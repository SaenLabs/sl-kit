// plan-spec.mjs: is every story of an epic tight enough for a builder of any model to build without design choices of
// its own? The spec check of the Ready gate (kit 1.9.8, story 119.8): plan-gate.mjs's readyLines runs it before the
// owner's "Ready to implement?" and on the Ready record, and story-ready.mjs runs it for one story at READY.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, git (from a list of arguments, never a shell), opt-in.mjs, review-record.mjs and
// rules-198.mjs (read only). It changes nothing, and importing it runs nothing.
//
// specLines(top, epic, commit, only, system) -> [line]: one line per problem, `spec: STORY-<id> <section>: <problem>`,
//   read from the commit `commit` of the repo at `top` (never the work tree); `epic` is the folder under docs/epics/;
//   `only` a story id (that story's lines alone) or undefined; `system` the review store's (review-record.mjs SYSTEM).
//   Throws when the commit or the folder cannot be read. The rules, for each `stories/STORY-*.md` (the plan page's
//   name pattern, STORY-<epic>.<n>[a-z]-<name>.md, so split stories too; a link or a file over 256 KiB is a problem):
//   - SECTIONS: `## Goal`, `## Tasks`, `## Done When` and `## Files`, each once; a `**Model**:` line, `sonnet`, or
//     `opus` and a reason in brackets of 3 or more words; a `**Risk**:` line, `none` or `risky — <text>`.
//   - DONE WHEN: at least one item. Every item at the left edge (`- [ ]`, `- [x]`) but the template's five fixed "Must
//     pass" lines (FIXED below) has a `DW-<n>` id at its start and names its evidence in brackets: `(test: <path>)`,
//     `(screenshot: <path>)`, `(log line: <text>)`, `(live row R<n>)` or `(manual: <text>)`; a path holds a `/` or a
//     `.` and no space. An item's `- →` evidence lines are not read.
//   - TASKS: each list item names `Files:` with backticked paths or `none`, and `Meets:` with DW ids; every DW id of
//     Done When is met by a task, and every `## Files` path is in a task's Files.
//   - FILES: each list item is `Create:`, `Modify:` or `Delete:` and one backticked path (a note may follow: words, or
//     a bracket that may hold code spans)
//     with no `*`, `?`, `...`, space or trailing `/`; a `Merger:` item (the merger's rows) and a `Sync:` item (the
//     template's) are the only others. A task's paths follow the same path rule.
//   - VAGUE: no word of VAGUE (whole words, case ignored) in Goal, Tasks, Done When or Files.
//   - RISKY: a story is risky when its Risk line says risky, or a Files path fits a riskyPaths pattern of the default
//     refs (opt-in.mjs readDefaultRiskyPaths); one risky by its Files whose Risk line says none is a problem naming the
//     pattern. A risky story has `## Break-it list` with at least 3 items, each `- [ ] **B-<n>** ...`, and names there
//     each finding id that a done design attack of the epic recorded against it (`<story id>-<H|M|L><n>`, H10),
//     counting only the attacks that cover the plan at `commit` (plan-gate.mjs THE ATTACK RULE: the attack's
//     commit's planHash, or its one `fixed` commit's, is the planHash at `commit`; PR fix F-M6); when none covers
//     it, the newest done attack's (its findings are being written in; the Ready gate refuses that plan anyway).
//
// planHash(top, epic, commit): plan-gate.mjs's (documented and exported there), kept here so the check reads it too.
//
// storyReadyLines(top, storyPath, text) -> [line]: story-ready.mjs's call (DW-7). Under rules198 of the story's epic
//   (its folder is the story file's grandparent): specLines at HEAD for the story, a story added after Ready too, and
//   `story-ready: break-it item <B-n>: unticked` or `... no evidence` for each break-it item not ticked with an
//   indented `- →` line under it (text: the story as story-ready.mjs judges it). Under the 1.9.7 rules: none. Never
//   throws: a failure is one line, so READY refuses.
//
// Exports: VAGUE, FIXED, STORY_FILE, MAX_STORY, epicFiles, sectionsOf, itemsOf, dropEvidence, planHash, specLines,
// storyReadyLines.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { basename, dirname } from 'node:path'
import { gitEnv, isCommitName, matchesPath, readDefaultRiskyPaths, SAFE_GIT } from './opt-in.mjs'
import { readLines, reviewsOf, SYSTEM as REVIEW_SYSTEM } from './review-store.mjs'
import { rules198 } from './rules-198.mjs'

/** The words a tight spec never holds (BATCHES.md "Limits shared across stories"): whole words, case ignored. */
export const VAGUE = Object.freeze(['TBD', 'TODO', 'decide', 'as needed', 'if useful', 'if needed', 'where sensible', 'or similar', 'and so on', 'etc'])
/** The starts of the story template's five fixed "Must pass" items, which carry no DW id. */
export const FIXED = Object.freeze(['`commands.verifyCommit` passes', 'Each Done When item has a test', 'No new console errors', '**Final gate:**', '**Test catalogue updated**'])
export const STORY_FILE = /^STORY-(\d{1,4})\.(\d{1,3})([a-z]?)(?:-[A-Za-z0-9._-]{0,100})?\.md$/ // plan-page.mjs's
export const MAX_STORY = 256 * 1024
const EPIC = /^\d{1,4}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const STORY_ID = /^\d{1,4}\.\d{1,3}[a-z]?$/
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const GIT_MS = 60_000
const MAX_STORIES = 200
const VAGUE_RE = new RegExp(`(?<![\\p{L}\\p{N}_])(${VAGUE.map((w) => w.replace(/ /g, '\\s+')).join('|')})(?![\\p{L}\\p{N}_])`, 'giu')
const EVIDENCE = [
  /\((?:test|screenshot):\s*(?:`[^`\s]*[/.][^`\s]*`|[^\s`(),;]*[/.][^\s`(),;]*)/,
  /\(log line:\s*[^)\s][^)]*\)/,
  /\(live row R\d+\b[^)]*\)/,
  /\(manual:\s*[^)\s][^)]*\)/,
]
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu
const show = (text) => String(text).replace(HIDDEN, (c) => `\\u{${c.codePointAt(0).toString(16)}}`)
const cut = (text, n = 60) => { const chars = [...text]; return chars.length > n ? `${chars.slice(0, n).join('')}…` : text }

// ── git ──────────────────────────────────────────────────────────────────────

function git(top, args, input) {
  const r = spawnSync('git', ['--no-replace-objects', '--literal-pathspecs', ...SAFE_GIT, ...args], {
    cwd: top,
    env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }),
    input,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'],
    maxBuffer: 256 * 1024 * 1024,
    timeout: GIT_MS,
  })
  return { ok: !r.error && r.status === 0, out: r.stdout ?? Buffer.alloc(0) }
}

/** The full id of `commit` in `top`; throws when it is no commit. */
export function commitOf(top, commit) {
  if (typeof commit !== 'string' || !isCommitName(commit)) throw new Error(`${show(commit)} is not a commit name`)
  const r = git(top, ['rev-parse', '--verify', '-q', '--end-of-options', `${commit}^{commit}`])
  const full = r.out.toString('utf8').trim()
  if (!r.ok || !COMMIT.test(full)) throw new Error(`${show(commit)} is not a commit of this repo`)
  return full
}

/** The blobs `ids` through one cat-file --batch, as Buffers; throws when git cannot say. */
function blobs(top, ids) {
  if (ids.length === 0) return []
  const r = git(top, ['cat-file', '--batch'], ids.map((id) => `${id}\n`).join(''))
  if (!r.ok) throw new Error('git cannot read the epic files')
  const out = []
  let at = 0
  for (const _ of ids) {
    const end = r.out.indexOf(0x0a, at)
    const head = end === -1 ? null : /^\S+ blob (\d+)$/.exec(r.out.subarray(at, end).toString('utf8'))
    if (head === null) throw new Error('git cannot read the epic files')
    const size = Number(head[1])
    out.push(r.out.subarray(end + 1, end + 1 + size))
    at = end + 1 + size + 1
  }
  return out
}

const utf8 = (bytes) => { try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return null } }

/** The tree entries under `path/` at `commit`: [{ mode, type, id, name }] (names relative to `path`). */
function entries(top, commit, path) {
  const r = git(top, ['ls-tree', '-z', commit, '--', `${path}/`])
  if (!r.ok) throw new Error(`docs/epics cannot be read at ${commit.slice(0, 12)}`)
  return r.out.toString('utf8').split('\0').filter(Boolean).flatMap((row) => {
    const m = /^(\d{6}) (\w+) ([0-9a-f]{40,64})\t(.*)$/s.exec(row)
    return m ? [{ mode: m[1], type: m[2], id: m[3], name: m[4].slice(path.length + 1) }] : []
  })
}

const idOf = (m) => `${Number(m[1])}.${Number(m[2])}${m[3]}`
const order = (a, b) => a.n[0] - b.n[0] || a.n[1] - b.n[1] || (a.n[2] < b.n[2] ? -1 : a.n[2] > b.n[2] ? 1 : 0)

/**
 * The epic's files at `commit`: { commit, stories: [{ id, name, text, problem }], batches } in story-id order; text is
 * null (and problem says why) for a story that is no regular UTF-8 file of at most 256 KiB; batches is BATCHES.md's
 * text or null. Throws when the commit, the folder or git cannot be read.
 */
export function epicFiles(top, epic, commit) {
  if (typeof epic !== 'string' || !EPIC.test(epic)) throw new Error(`${show(epic)} is not an epic folder name (<NN>-<name>)`)
  const full = commitOf(top, commit)
  const folder = `docs/epics/${epic}`
  const top1 = entries(top, full, folder)
  if (top1.length === 0) throw new Error(`${full.slice(0, 12)} has no ${folder}`)
  const files = entries(top, full, `${folder}/stories`).filter((e) => /^STORY-.*\.md$/.test(e.name))
  if (files.length > MAX_STORIES) throw new Error(`${folder} has over ${MAX_STORIES} story files`)
  const regular = (e) => e.type === 'blob' && (e.mode === '100644' || e.mode === '100755')
  const stories = files.map((e) => {
    const m = STORY_FILE.exec(e.name)
    return { e, id: m ? idOf(m) : e.name, n: m ? [Number(m[1]), Number(m[2]), m[3]] : [Infinity, 0, e.name], name: e.name }
  }).sort(order)
  const readable = stories.filter((s) => regular(s.e) && STORY_FILE.test(s.name))
  const sizes = git(top, ['cat-file', '--batch-check'], readable.map((s) => `${s.e.id}\n`).join('')).out.toString('utf8').split('\n')
  const small = readable.filter((s, i) => Number(/ (\d+)$/.exec(sizes[i] ?? '')?.[1] ?? Infinity) <= MAX_STORY)
  const texts = new Map(blobs(top, small.map((s) => s.e.id)).map((bytes, i) => [small[i], utf8(bytes)]))
  const batch = top1.find((e) => e.name === 'BATCHES.md' && regular(e))
  const batches = batch ? utf8(blobs(top, [batch.id])[0]) : null
  return {
    commit: full,
    batches,
    stories: stories.map((s) => {
      const text = texts.get(s) ?? null
      const problem = !STORY_FILE.test(s.name) ? 'not a story file name (STORY-<epic>.<n>[a-z]-<name>.md)'
        : !regular(s.e) ? 'not a regular file (a link is not read)'
          : text === null ? `not UTF-8 text of at most ${MAX_STORY} bytes` : null
      return { id: s.id, name: s.name, text, problem }
    }),
  }
}

// ── the parts of a story ─────────────────────────────────────────────────────

/** The `## ` sections of a story: Map name -> [bodies] (each body its lines, the heading left out). */
export function sectionsOf(text) {
  const found = new Map()
  let body = null
  for (const line of text.split(/\r?\n/)) {
    const head = /^## (.+?)\s*$/.exec(line)
    if (head) {
      body = []
      found.set(head[1], [...(found.get(head[1]) ?? []), body])
    } else if (body !== null) body.push(line)
  }
  return found
}

/** The first `**<name>**:` line's value, or null. */
const fieldOf = (text, name) => new RegExp(`^\\*\\*${name}\\*\\*:[ \\t]*(.*?)[ \\t]*\\r?$`, 'm').exec(text)?.[1] ?? null

/** The lines with each indented `- →` evidence block (and the lines indented deeper under it) left out. */
export function dropEvidence(lines) {
  const out = []
  let depth = null
  for (const line of lines) {
    const lead = /^\s*/.exec(line)[0].length
    if (depth !== null && (line.trim() === '' || lead > depth)) continue
    depth = null
    if (/^\s+- →/.test(line)) depth = lead
    else out.push(line)
  }
  return out
}

/**
 * The list items at the left edge of a section body: [{ box, text }] (`box`: ' ', 'x' or null for a plain `- `
 * item; `text`: the item's own lines joined by single spaces, its evidence left out). With `boxes` only box items.
 */
export function itemsOf(lines, boxes = false) {
  const items = []
  let current = null
  for (const line of dropEvidence(lines)) {
    const box = /^- \[([ xX])\](?:\s+(.*))?$/.exec(line)
    const plain = boxes ? null : /^- (?!\[[ xX]\])(.*)$/.exec(line)
    if (box || plain) items.push((current = { box: box ? box[1].toLowerCase() : null, lines: [(box ? box[2] : plain[1]) ?? ''] }))
    else if (current !== null && (line.trim() === '' || /^\s/.test(line))) current.lines.push(line)
    else current = null
  }
  return items.map((one) => ({ box: one.box, text: one.lines.join(' ').replace(/\s+/g, ' ').trim() }))
}

const pathProblem = (path) => (/[*?\s]|\.\.\./.test(path) ? 'a pattern or a folder, not one path' : path.endsWith('/') ? 'a folder, not one path' : path === '' ? 'empty' : null)

// ── the check ────────────────────────────────────────────────────────────────

// ── the plan hash (plan-gate.mjs planHash, kept here so the check can read it too: PR fix F-M6) ─────────────────

/** A part as hashed: no tick marks (with `ticks`), no evidence, no blank lines, no trailing spaces. */
const part = (lines, ticks) => dropEvidence(lines).map((line) => line.replace(/\s+$/, ''))
  .filter((line) => line !== '').map((line) => (ticks ? line.replace(/^- \[[xX]\]/, '- [ ]') : line)).join('\n')

/** The plan hash of the epic at `commit` (plan-gate.mjs planHash, documented there). */
export function planHash(top, epic, commit) {
  const files = epicFiles(top, epic, commit)
  const hash = createHash('sha256')
  const add = (name, text) => hash.update(`${name}\0${text ?? '\u0001missing'}\0`)
  for (const story of files.stories) {
    add('story', `${story.id} ${story.name}`)
    if (story.text === null) {
      add('unreadable', story.problem)
      continue
    }
    const sections = sectionsOf(story.text)
    const body = (name, ticks) => (sections.get(name) ?? []).map((lines) => part(lines, ticks)).join('\n\0\n')
    add('Goal', body('Goal'))
    add('Tasks', body('Tasks'))
    add('Done When', body('Done When', true))
    add('Files', body('Files'))
    for (const field of ['Risk', 'Model']) add(field, fieldOf(story.text, field))
    add('Break-it list', body('Break-it list', true))
  }
  add('BATCHES.md', files.batches === null ? null : files.batches.replace(/\r\n/g, '\n'))
  return hash.digest('hex')
}

/** The findings each done design attack of `epic` that covers the plan at `commit` (its commit's plan hash, or its one
 * `fixed` commit's, is the plan hash at `commit`; PR fix F-M6) recorded against each story, or, when none covers it
 * (the plan being edited to name the findings, before `fixed`), the newest done attack's: Map story id -> [ids]. */
function attackFindings(top, epic, system, commit) {
  const own = { ...REVIEW_SYSTEM, ...(system ?? {}), cwd: () => top }
  const out = new Map()
  const hashes = new Map()
  const hashAt = (one) => {
    if (!hashes.has(one)) {
      try {
        hashes.set(one, planHash(top, epic, one))
      } catch {
        hashes.set(one, null) // a commit with no such epic folder covers no plan
      }
    }
    return hashes.get(one)
  }
  const done = reviewsOf(readLines(own), own.wall()).filter((one) => one.kind === 'design-attack' && one.epic === epic && one.state === 'done')
  const want = done.length === 0 ? null : planHash(top, epic, commit)
  const covering = done.filter((one) => hashAt(one.commit) === want || (one.fixes.length > 0 && hashAt(one.fixes[0]) === want))
  for (const one of covering.length > 0 ? covering : done.slice(-1)) { // none covers yet (the findings being written in): the newest
    for (const id of one.done.findings) {
      const m = /^(\d{1,4}\.\d{1,3}[a-z]?)-[HML]\d+$/.exec(id)
      if (m) out.set(m[1], [...new Set([...(out.get(m[1]) ?? []), id])])
    }
  }
  return out
}

/** The problems of one story (the rules at the top of this file), as lines. */
function storyLines(story, risky, findings) {
  const said = []
  const at = (section, problem) => said.push(`spec: STORY-${show(story.id)} ${section}: ${problem}`)
  if (story.problem) return (at('file', `${show(story.name)}: ${story.problem}`), said)
  const text = story.text
  const sections = sectionsOf(text)
  const one = (name) => {
    const bodies = sections.get(name) ?? []
    if (bodies.length === 0) at(name, 'missing')
    else if (bodies.length > 1) at(name, `${bodies.length} sections: a story has one`)
    return bodies[0] ?? null
  }
  const [goal, tasks, done, files] = ['Goal', 'Tasks', 'Done When', 'Files'].map(one)
  const model = fieldOf(text, 'Model')
  const reason = model === null ? null : /^opus\s*\((.*)\)$/.exec(model)?.[1]
  if (model === null) at('Model', 'no **Model**: line')
  else if (model !== 'sonnet' && !(reason && reason.trim().split(/\s+/).length >= 3)) at('Model', `${show(cut(model))}: sonnet, or opus (a reason of 3 or more words)`)
  const risk = fieldOf(text, 'Risk')
  const riskyLine = risk !== null && /^risky — \S/.test(risk)
  if (risk === null) at('Risk', 'no **Risk**: line')
  else if (risk !== 'none' && !riskyLine) at('Risk', `${show(cut(risk))}: none, or risky — <why>`)

  // Done When
  const ids = []
  const items = done === null ? [] : itemsOf(done, true)
  if (done !== null && items.length === 0) at('Done When', 'no item')
  for (const item of items) {
    if (FIXED.some((start) => item.text.startsWith(start))) continue
    const id = /^(?:\*\*(DW-\d+)[:.)]?\*\*|(DW-\d+)(?![\w-]))/.exec(item.text)
    const label = id ? (id[1] ?? id[2]) : `"${show(cut(item.text))}"`
    if (id) ids.push(label)
    else at('Done When', `${label}: no DW-<n> id at its start`)
    if (!EVIDENCE.some((re) => re.test(item.text))) at('Done When', `${label}: names no evidence: (test: <path>), (screenshot: <path>), (log line: <text>), (live row R<n>) or (manual: <text>)`)
  }

  // Files
  const paths = []
  for (const item of files === null ? [] : itemsOf(files)) {
    if (/^(?:Merger|Sync):/.test(item.text)) continue
    const m = /^(Create|Modify|Delete):\s*`([^`]*)`(?:[^`]*|\s+\(.*\))$/.exec(item.text) // a note after it: words, or a bracket
    if (!m) at('Files', `"${show(cut(item.text))}": Create:, Modify: or Delete: and one backticked path, or a Merger: or Sync: line`)
    else if (pathProblem(m[2])) at('Files', `${show(m[2])}: ${pathProblem(m[2])}`)
    else paths.push(m[2])
  }

  // Tasks
  const met = new Set()
  const covered = new Set()
  const taskItems = tasks === null ? [] : itemsOf(tasks)
  if (tasks !== null && taskItems.length === 0) at('Tasks', 'no task')
  for (const task of taskItems) {
    const label = /^\*\*(T\d+)\*\*/.exec(task.text)?.[1] ?? `"${show(cut(task.text, 40))}"`
    const named = /\bFiles:\s*(.*?)(?=\bMeets:|$)/.exec(task.text)
    const spans = named ? [...named[1].matchAll(/`([^`]*)`/g)].map((m) => m[1]) : []
    if (!named || (spans.length === 0 && !/^none\b/.test(named[1]))) at('Tasks', `${label}: no Files: with backticked paths or none`)
    for (const path of spans) {
      if (pathProblem(path)) at('Tasks', `${label}: ${show(path)}: ${pathProblem(path)}`)
      covered.add(path)
    }
    const meets = /\bMeets:\s*(DW-\d+(?:\s*(?:,|and)\s*DW-\d+)*)/.exec(task.text)
    if (!meets) at('Tasks', `${label}: no Meets: with DW ids`)
    else for (const m of meets[1].matchAll(/DW-\d+/g)) met.add(m[0])
  }
  if (tasks !== null) {
    for (const id of ids.filter((one) => !met.has(one))) at('Tasks', `${id} is met by no task`)
    for (const path of paths.filter((one) => !covered.has(one))) at('Tasks', `${show(path)} is in no task's Files`)
  }

  // VAGUE
  for (const [name, body] of [['Goal', goal], ['Tasks', tasks], ['Done When', done], ['Files', files]]) {
    if (body === null) continue
    const words = [...new Set([...dropEvidence(body).join('\n').matchAll(VAGUE_RE)].map((m) => m[1].toLowerCase().replace(/\s+/g, ' ')))]
    for (const word of words) at(name, `a vague word: "${word}"`)
  }

  // RISKY
  const fits = []
  for (const path of paths) for (const [key, patterns] of Object.entries(risky)) for (const p of patterns) if (matchesPath(p, path)) fits.push({ path, key, p })
  if (risk === 'none') for (const fit of fits) at('Risk', `none, but ${show(fit.path)} fits riskyPaths.${show(fit.key)} pattern ${show(fit.p)}`)
  if (riskyLine || fits.length > 0) {
    const bodies = sections.get('Break-it list') ?? []
    const breaks = bodies.length === 1 ? itemsOf(bodies[0]) : []
    if (bodies.length !== 1) at('Break-it list', bodies.length === 0 ? 'missing (a risky story has one)' : `${bodies.length} sections: a story has one`)
    const good = breaks.filter((item) => item.box !== null && /^\*\*B-\d+\*\*/.test(item.text))
    for (const item of breaks.filter((one) => !good.includes(one))) at('Break-it list', `"${show(cut(item.text))}": not - [ ] **B-<n>** ...`)
    if (bodies.length === 1 && good.length < 3) at('Break-it list', `${good.length} items: a risky story has at least 3`)
    const all = bodies.length === 1 ? dropEvidence(bodies[0]).join('\n') : ''
    for (const id of findings.get(story.id) ?? []) {
      if (!new RegExp(`(?<![\\w.-])${id.replace(/\./g, '\\.')}(?![\\w-])`).test(all)) at('Break-it list', `the design attack's finding ${show(id)} is not named`)
    }
  }
  return said
}

/** The spec problems of the epic at `commit` (the rules at the top of this file). */
export function specLines(top, epic, commit, only, system) {
  if (only !== undefined && (typeof only !== 'string' || !STORY_ID.test(only))) throw new Error(`${show(only)} is not a story id`)
  const files = epicFiles(top, epic, commit)
  const lines = []
  const read = readDefaultRiskyPaths(top)
  if (read.error) lines.push(`spec: riskyPaths cannot be read from the default branch: ${show(read.error)}`)
  const risky = read.riskyPaths ?? {}
  let findings = new Map()
  try {
    findings = attackFindings(top, epic, system, files.commit)
  } catch (error) {
    lines.push(`spec: the review store cannot be read: ${show(error?.message ?? error)}`)
  }
  const stories = files.stories.filter((s) => only === undefined || s.id === only)
  if (only !== undefined && stories.length === 0) lines.push(`spec: STORY-${only} file: no story file at ${files.commit.slice(0, 12)}`)
  if (only === undefined && stories.length === 0) lines.push(`spec: docs/epics/${epic} has no story file at ${files.commit.slice(0, 12)}`)
  for (const story of stories) lines.push(...storyLines(story, risky, findings))
  return lines
}

// ── READY ────────────────────────────────────────────────────────────────────

/** story-ready.mjs's lines for one story (storyReadyLines at the top of this file). */
export function storyReadyLines(top, storyPath, text) {
  try {
    const id = /^STORY-(\d{1,4}\.\d{1,3}[a-z]?)-/.exec(basename(storyPath))?.[1]
    const epic = basename(dirname(dirname(storyPath)))
    if (id === undefined || !EPIC.test(epic) || basename(dirname(storyPath)) !== 'stories') return []
    if (!rules198(top, epic)) return []
    const lines = specLines(top, epic, 'HEAD', id)
    const breaks = sectionsOf(text).get('Break-it list')?.[0] ?? []
    const items = []
    let current = null
    for (const line of breaks) {
      const box = /^- \[([ xX])\]\s+\*\*(B-\d+)\*\*/.exec(line)
      if (box) items.push((current = { id: box[2], ticked: box[1] !== ' ', evidence: false }))
      else if (current !== null && /^\s+- →/.test(line)) current.evidence = true
      else if (current !== null && line.trim() !== '' && !/^\s/.test(line)) current = null
    }
    for (const item of items) {
      if (!item.ticked) lines.push(`story-ready: break-it item ${item.id}: unticked`)
      else if (!item.evidence) lines.push(`story-ready: break-it item ${item.id}: no evidence`)
    }
    return lines.map((line) => (line.startsWith('spec: ') ? `story-ready: ${line}` : line))
  } catch (error) {
    return [`story-ready: the spec check cannot run: ${show(error?.message ?? error)}`]
  }
}
