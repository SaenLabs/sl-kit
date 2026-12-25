#!/usr/bin/env node
// collision-check.mjs: the batch plan's mechanical check (docs/WORKFLOW.md § 1, rule 1 and rule 6).
//
//   node .saen/collision-check.mjs <epic-folder> [--id <regex>] [--worktree <dir>] [--screens]
//
// It reads every story file of the epic (<epic-folder>/stories/STORY-<id>-*.md) and reports, per
// batch, any path two stories of that batch both list in `## Files`, and any story that depends on a
// story of the same or a later batch (a same-batch `(follows the tip)` dependency is the one exception,
// below). With --worktree, every `Modify` path must exist under <dir>. With --screens (kit 1.9.0), it also prints
// the SCREEN and READS lines of screen-collision.mjs (two stories of a batch on one route); without it nothing changes.
//
// What it reads:
// - The batch: the story's `**Batch**:` (or `**Batches**:`) line, its first label (`4`, `2b`). `none`,
//   a dash, or no line: the story is listed under "no batch" and is in no clash.
// - The batch order: the order of the `Batch <label>` headings in <epic-folder>/BATCHES.md (an epic
//   may run batch 4 before batch 3). A label with no heading there sorts after them, by number then
//   letter, and is named.
// - The paths: the list items of `## Files` (a line starting `- `, with its indented continuation
//   lines). A paragraph under the list is not read; when `## Files` has no list item at all, each of
//   its paragraph lines is read as an item. An item starting `Read only` or `Not` is skipped. A path
//   is a backticked span without spaces in the item's text outside every parenthesis (so
//   `- Modify: \`a.ts\` (note), \`b.ts\` (note)` gives both, and `- Modify (DW-1): \`a.ts\`` is a
//   Modify item); `{a,b}` is expanded; a span with no `/` and no `.` is not a path; a trailing `:N`
//   or `:N-M` (a line number) is dropped.
// - A folder (`src/lib/`) or a glob (`src/**/*.ts`) is compared by prefix: by the folder, or by the
//   folders before the glob's first wildcard. A glob with no folder before its wildcard (`*.md`) is
//   named NOT COMPARED.
// - A story with a batch whose `## Files` yields no path is named (NO PATHS). NO PATHS and NOT
//   COMPARED are problems when the batch holds another story: the batch could not be checked, so it
//   is never reported clean.
// - The repo: a `**Repo**:` line keys the story's paths by that repo, so stories of a cross-repo
//   batch that change the same relative path in different repos do not clash. With --worktree, only
//   stories without that line are checked.
// - The dependencies: every story id of this folder named on the `**Depends on**:` line must be in an
//   earlier batch. An id that is no story here (a version such as 1.15.0) is ignored.
// - The marker `(follows the tip)` (docs/WORKFLOW.md § 1 rule 6): a story id followed by exactly
//   ` (follows the tip)`, in lower case, on the `**Depends on**:` line (`STORY-42.1 (follows the tip)`).
//   It binds to the id right before it; any other parenthesised text is a note, and that id is an
//   ordinary dependency, as is an id with any mention on the line that has no marker. For a marked id:
//     - in an earlier batch: accepted, as an ordinary dependency (nothing extra is printed);
//     - in the same batch: accepted only when the two stories share no path (the batch's own clash
//       check, with paths keyed by `**Repo**:`, so stories of two repos never share). Printed:
//       `follows the tip: <id> follows <id> (batch <b>)`;
//     - in a later batch: `FOLLOWS <id> (batch <a>) follows <id> (batch <b>), which is a later batch`;
//     - in the same batch with a shared path: `FOLLOWS <id> follows <id> in batch <b>, and both list
//       <path>` (the clash line is printed too);
//     - two stories of one batch that follow each other, directly or through a chain: `FOLLOWS <id>
//       and <id> follow each other`, once for every pair of the loop.
//   Each FOLLOWS line is a problem (exit 1). With no marker anywhere the output is what it was before
//   the marker existed. The check reads the story files only, not the Depends on column of BATCHES.md.
// - --worktree: an absolute path, or one with a `..` part, is reported and never resolved.
//
// Known limit: it reads what `## Files` says. A path a story touches but does not list is caught by
// the coordinator's READY check (the diff stays inside the story's Files), not here. A path written
// inside parentheses is a note and is not read, and an unclosed `(` hides the rest of its item. A glob
// is compared by its folder, so it may name a clash its pattern would not match; a wildcard with no
// folder before it is not compared at all (named, and a problem in a shared batch). A marker on the
// `**Depends on**:` line of a story with no batch is ignored, as every dependency of such a story is.
// A same-batch follow is judged by the paths `## Files` lists: a file the follower touches but does
// not list is the READY check's to catch, not this check's.
//
// Exit: 0 clean; 1 a clash, NO PATHS or NOT COMPARED in a batch of two or more stories, a dependency
// that does not point backwards, a FOLLOWS problem, or a Modify path that is missing or not resolved;
// 2 a usage error (no folder, no stories/ folder, a bad --id). BUILT (1.9.8): a batch whose every story merge-check.mjs
// findMerge finds on the integration branch (merge-no-map.mjs builtIds; git, only at a clash) prints each clash as
// `BUILT <batch>: <path> (<ids>)`, and those do not count for the exit. Every printed value is escaped.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { builtIds } from './merge-no-map.mjs'
import { screenLines } from './screen-collision.mjs'

const USAGE = 'usage: node .saen/collision-check.mjs <epic-folder> [--id <regex>] [--worktree <dir>] [--screens]'

/** A value as printed: control characters, C1 controls and direction marks become \uXXXX. */
function show(value) {
  let out = ''
  for (const c of String(value)) {
    const n = c.codePointAt(0)
    const hidden =
      n < 0x20 || (n >= 0x7f && n <= 0x9f) || n === 0x061c || n === 0x200e || n === 0x200f ||
      (n >= 0x2028 && n <= 0x202e) || (n >= 0x2066 && n <= 0x2069)
    out += hidden ? '\\u' + n.toString(16).padStart(4, '0') : c
  }
  return out
}

function usage(message) {
  console.error(`collision-check: ${show(message)}`)
  console.error(USAGE)
  process.exit(2)
}

// ── arguments ────────────────────────────────────────────────────────────────

const args = process.argv.slice(2)
let folder = null
let idSource = '\\d+\\.\\d+[a-z]?'
let worktree = null
let screens = false
for (let i = 0; i < args.length; i++) {
  const a = args[i]
  if (a === '--screens') screens = true
  else if (a === '--id' || a === '--worktree') {
    if (i + 1 >= args.length) usage(`${a} needs a value`)
    if (a === '--id') idSource = args[++i]
    else worktree = args[++i]
  } else if (a.startsWith('-')) usage(`unknown option ${a}`)
  else if (folder === null) folder = a
  else usage(`one epic folder only (got a second: ${a})`)
}
if (folder === null) usage('no epic folder given')
let idPattern
try {
  idPattern = new RegExp(`^(?:${idSource})$`)
  new RegExp(`(?<![\\d.])(?:${idSource})(?!\\.?\\d)`, 'g')
} catch {
  usage(`--id is not a valid regular expression: ${idSource}`)
}
const storiesDir = join(folder, 'stories')
if (!existsSync(storiesDir) || !statSync(storiesDir).isDirectory()) usage(`${folder} has no stories/ folder`)

// ── reading a story ──────────────────────────────────────────────────────────

/** The value of the first `**<key>**:` line, or null. */
function headerValue(lines, keys) {
  for (const line of lines) {
    for (const key of keys) {
      const prefix = `**${key}**:`
      if (line.startsWith(prefix)) return line.slice(prefix.length).trim()
    }
  }
  return null
}

/** `a/{x,y}.ts` → `a/x.ts`, `a/y.ts` (each brace group in turn). */
function expand(path) {
  const m = /\{([^{}]*)\}/.exec(path)
  if (!m) return [path]
  return m[1].split(',').flatMap((part) => expand(path.slice(0, m.index) + part + path.slice(m.index + m[0].length)))
}

/**
 * The list items of `## Files`: each item's text (continuation lines joined). With no list item at
 * all, each non-blank paragraph line is an item (a paragraph-style Files section).
 */
function fileItems(lines) {
  const start = lines.findIndex((l) => /^## Files\s*$/.test(l))
  if (start === -1) return []
  const items = []
  const paragraph = []
  let current = null
  for (const line of lines.slice(start + 1)) {
    if (/^## /.test(line)) break
    if (line.startsWith('- ')) {
      current = { text: line.slice(2) }
      items.push(current)
    } else if (current && /^\s+\S/.test(line)) {
      current.text += ' ' + line.trim()
    } else {
      current = null // a blank line or a paragraph ends the item; a paragraph under a list is not read
      if (line.trim() !== '') paragraph.push({ text: line.trim() })
    }
  }
  return items.length > 0 ? items : paragraph
}

/** The backticked spans of `text` outside every parenthesis (a parenthesis inside a span does not count). */
function spansOutsideParentheses(text) {
  const spans = []
  let depth = 0
  for (const part of text.split(/(`[^`]*`)/)) {
    if (part.length >= 2 && part.startsWith('`') && part.endsWith('`')) {
      if (depth === 0) spans.push(part.slice(1, -1))
      continue
    }
    for (const c of part) {
      if (c === '(') depth++
      else if (c === ')' && depth > 0) depth--
    }
  }
  return spans
}

// `*` and `?` only: `[` is a literal in a route folder such as `app/[slug]/page.tsx`
const WILDCARD = /[*?]/

/**
 * How a path is compared: `exact`; `prefix` for a folder (`a/b/`) or a glob, whose prefix is the
 * folders before its first wildcard (`a/**\/*.ts` → `a/`); `none` for a glob with no folder there.
 */
function pathKind(path) {
  if (WILDCARD.test(path)) {
    const parts = path.split('/')
    const first = parts.findIndex((x) => WILDCARD.test(x))
    return first === 0 ? { kind: 'none' } : { kind: 'prefix', prefix: parts.slice(0, first).join('/') + '/' }
  }
  return path.endsWith('/') ? { kind: 'prefix', prefix: path } : { kind: 'exact' }
}

/** The paths of one `## Files` item, and whether it is a Modify item. */
function itemPaths(item) {
  const text = item.text.trim()
  if (/^(Read only|Not)\b/i.test(text)) return null
  const paths = []
  for (const raw of spansOutsideParentheses(text)) {
    if (/\s/.test(raw) || raw === '') continue
    const span = raw.replace(/:\d+(-\d+)?$/, '')
    if (!span.includes('/') && !span.includes('.')) continue
    paths.push(...expand(span))
  }
  return { modify: /^Modify\b/i.test(text), paths }
}

function readStory(file, id) {
  const lines = readFileSync(join(storiesDir, file), 'utf8').split(/\r?\n/)
  const batchLine = headerValue(lines, ['Batch', 'Batches'])
  const label = batchLine === null ? null : (/^([0-9]+[a-z]?)\b/.exec(batchLine) ?? [])[1] ?? null
  const repo = headerValue(lines, ['Repo'])
  const dependsLine = headerValue(lines, ['Depends on']) ?? ''
  const paths = []
  const modify = []
  for (const item of fileItems(lines)) {
    const got = itemPaths(item)
    if (!got) continue
    paths.push(...got.paths)
    if (got.modify) modify.push(...got.paths)
  }
  return { id, file, batch: label, repo, dependsLine, paths: [...new Set(paths)], modify: [...new Set(modify)] }
}

// ── the stories, the batches and their order ─────────────────────────────────

const fileRe = /^STORY-(.+?)-.*\.md$/
const stories = []
for (const file of readdirSync(storiesDir).sort()) {
  const m = fileRe.exec(file)
  if (!m) continue
  // the id is the longest prefix of the name after STORY- that matches the id pattern
  const rest = file.slice('STORY-'.length, -'.md'.length)
  let id = null
  for (let end = rest.length; end > 0; end--) {
    if ((end === rest.length || rest[end] === '-') && idPattern.test(rest.slice(0, end))) {
      id = rest.slice(0, end)
      break
    }
  }
  if (id !== null) stories.push(readStory(file, id))
}
const ids = new Set(stories.map((s) => s.id))

const headingOrder = []
const batchesFile = join(folder, 'BATCHES.md')
if (existsSync(batchesFile)) {
  for (const line of readFileSync(batchesFile, 'utf8').split(/\r?\n/)) {
    const m = /^#{1,6}\s+Batch\s+([0-9]+[a-z]?)\b/.exec(line)
    if (m && !headingOrder.includes(m[1])) headingOrder.push(m[1])
  }
}
const labels = [...new Set(stories.map((s) => s.batch).filter((b) => b !== null))]
const unlisted = labels.filter((l) => !headingOrder.includes(l))
const byNumberThenLetter = (a, b) => parseInt(a, 10) - parseInt(b, 10) || a.localeCompare(b)
const order = [...headingOrder.filter((l) => labels.includes(l)), ...unlisted.sort(byNumberThenLetter)]
const rank = (label) => order.indexOf(label)

let problems = 0
const lines = []
if (headingOrder.length === 0) lines.push('no Batch headings in BATCHES.md: batches ordered by number, then letter')

// ── clashes, per batch ───────────────────────────────────────────────────────
let merged // the ids merged into the integration branch, looked up once, at the first clash

for (const label of order) {
  const inBatch = stories.filter((s) => s.batch === label)
  const shared = inBatch.length > 1
  const alone = shared ? '' : ' (alone in its batch, so in no clash)'
  const owners = new Map()
  const wide = [] // { s, path, prefix }: a folder or a glob, compared by prefix
  const unread = [] // what this batch could not compare
  for (const s of inBatch) {
    if (s.paths.length === 0) {
      unread.push(
        shared
          ? `batch ${show(label)}: NO PATHS ${show(s.id)}: its ## Files yields no path, so the batch cannot be checked`
          : `batch ${show(label)}: ${show(s.id)} lists no path in ## Files${alone}`,
      )
    }
    for (const p of s.paths) {
      const k = pathKind(p)
      if (k.kind === 'none') unread.push(`batch ${show(label)}: NOT COMPARED ${show(p)} (${show(s.id)}): a wildcard with no folder before it${alone}`)
      else if (k.kind === 'prefix') wide.push({ s, path: p, prefix: k.prefix })
      else {
        const key = s.repo ? `${s.repo} :: ${p}` : p
        owners.set(key, [...(owners.get(key) ?? []), s.id])
      }
    }
  }
  const clashes = [...owners].filter(([, who]) => who.length > 1).map(([path, who]) => `CLASH ${show(path)} (${who.map(show).join(', ')})`)
  // a folder or a glob against every path of another story of the same repo: once per pair
  const seen = new Set()
  for (const w of wide) {
    for (const t of inBatch) {
      if (t === w.s || (t.repo ?? null) !== (w.s.repo ?? null)) continue
      for (const q of t.paths) {
        const qk = pathKind(q)
        const hit =
          qk.kind === 'exact' ? q.startsWith(w.prefix) : qk.kind === 'prefix' && (qk.prefix.startsWith(w.prefix) || w.prefix.startsWith(qk.prefix))
        const pair = [`${w.s.id}\0${w.path}`, `${t.id}\0${q}`].sort().join('\0')
        if (!hit || seen.has(pair)) continue
        seen.add(pair)
        const repo = w.s.repo ? `${w.s.repo} :: ` : ''
        clashes.push(`CLASH ${show(repo + w.path)} covers ${show(q)} (${show(w.s.id)}, ${show(t.id)})`)
      }
    }
  }
  const note =
    headingOrder.length > 0 && unlisted.includes(label) ? ' (no Batch heading in BATCHES.md; ordered after those that have one)' : ''
  lines.push(...unread)
  if (shared) problems += unread.length
  if (clashes.length === 0) {
    if (!shared || unread.length === 0) {
      lines.push(`batch ${show(label)}: ${inBatch.length} stories, ${owners.size + wide.length} paths, no path twice${note}`)
    }
  } else {
    const built = (await (merged ??= builtIds(folder, stories.map((s) => s.id)))) // 1.9.8: merged stories (findMerge)
    const done = inBatch.every((s) => built.has(s.id))
    for (const c of clashes) lines.push(done ? `BUILT ${show(label)}: ${c.slice('CLASH '.length)}` : `batch ${show(label)}: ${c}${note}`)
    if (!done) problems += clashes.length
  }
}
const noBatch = stories.filter((s) => s.batch === null)
if (noBatch.length > 0) lines.push(`no batch: ${noBatch.map((s) => show(s.id)).join(', ')} (in no clash check)`)

// ── dependencies point backwards ─────────────────────────────────────────────

const idSearch = new RegExp(`(?<![\\d.])(?:${idSource})(?!\\.?\\d)`, 'g')
const TIP = ' (follows the tip)'

/** Every story id of this folder on a Depends on line, each with whether the marker follows it directly. */
function mentions(line) {
  return [...line.matchAll(idSearch)].map((m) => ({ id: m[0], tip: line.startsWith(TIP, m.index + m[0].length) }))
}

/** The ids a story marks `(follows the tip)`: every mention of the id on the line carries the marker. */
function marked(s) {
  const all = mentions(s.dependsLine)
  return new Set(all.filter((m) => m.tip && all.every((x) => x.id !== m.id || x.tip)).map((m) => m.id))
}

/** What two stories of one repo both list: the same path, or a folder or glob over the other's path. */
function sharedPaths(a, b) {
  if ((a.repo ?? null) !== (b.repo ?? null)) return []
  const found = new Set()
  for (const p of a.paths) {
    const pk = pathKind(p)
    for (const q of b.paths) {
      const qk = pathKind(q)
      if (pk.kind === 'none' || qk.kind === 'none') continue
      if (p === q) found.add(p)
      else if (pk.kind === 'prefix' && (qk.kind === 'exact' ? q.startsWith(pk.prefix) : qk.prefix.startsWith(pk.prefix))) found.add(`${p} (covers ${q})`)
      else if (qk.kind === 'prefix' && (pk.kind === 'exact' ? p.startsWith(qk.prefix) : pk.prefix.startsWith(qk.prefix))) found.add(`${q} (covers ${p})`)
    }
  }
  return [...found]
}

// the same-batch follows (a marked id of the same batch), and which stories follow each other
const follows = new Map(stories.filter((s) => s.batch !== null).map((s) => [s.id, new Set()]))
for (const s of stories) {
  if (s.batch === null) continue
  for (const dep of marked(s)) {
    const target = stories.find((t) => t.id === dep)
    if (dep !== s.id && target && target.batch !== null && rank(target.batch) === rank(s.batch)) follows.get(s.id).add(dep)
  }
}
/** True when `from` follows `to`, directly or through other stories of its batch. */
function reaches(from, to) {
  const seen = new Set()
  const stack = [from]
  while (stack.length > 0) {
    for (const next of follows.get(stack.pop()) ?? []) {
      if (next === to) return true
      if (!seen.has(next)) {
        seen.add(next)
        stack.push(next)
      }
    }
  }
  return false
}
const inLoop = (a, b) => reaches(a, b) && reaches(b, a)

let badDeps = 0
let followsAccepted = 0
for (const s of stories) {
  if (s.batch === null) continue
  const tipOnly = marked(s)
  const done = new Set()
  for (const { id: dep } of mentions(s.dependsLine)) {
    if (dep === s.id || !ids.has(dep)) continue
    const target = stories.find((t) => t.id === dep)
    if (target.batch === null) continue
    if (tipOnly.has(dep)) {
      if (done.has(dep)) continue
      done.add(dep)
      if (rank(target.batch) < rank(s.batch)) continue // an ordinary dependency
      if (rank(target.batch) > rank(s.batch)) {
        lines.push(`FOLLOWS ${show(s.id)} (batch ${show(s.batch)}) follows ${show(dep)} (batch ${show(target.batch)}), which is a later batch`)
        badDeps++
      } else if (inLoop(s.id, dep)) {
        // named once per pair of the loop, below
      } else {
        const shares = sharedPaths(s, target)
        if (shares.length > 0) {
          for (const path of shares) {
            lines.push(`FOLLOWS ${show(s.id)} follows ${show(dep)} in batch ${show(s.batch)}, and both list ${show(path)}`)
            badDeps++
          }
        } else {
          lines.push(`follows the tip: ${show(s.id)} follows ${show(dep)} (batch ${show(s.batch)})`)
          followsAccepted++
        }
      }
    } else if (rank(target.batch) >= rank(s.batch)) {
      lines.push(
        `DEPENDENCY ${show(s.id)} (batch ${show(s.batch)}) depends on ${show(dep)} (batch ${show(target.batch)}), which is not an earlier batch`,
      )
      badDeps++
    }
  }
}
const looping = [...follows.keys()]
for (const [i, a] of looping.entries()) {
  for (const b of looping.slice(i + 1)) {
    if (!inLoop(a, b)) continue
    lines.push(`FOLLOWS ${show(a)} and ${show(b)} follow each other`)
    badDeps++
  }
}
if (badDeps === 0) {
  lines.push(
    followsAccepted === 0
      ? 'dependencies: every one points to an earlier batch'
      : 'dependencies: every one points to an earlier batch or follows the tip of a story of its batch (see above)',
  )
}
problems += badDeps

// ── --worktree: every Modify path exists ─────────────────────────────────────

/** True when `rel` exists under `root` with exactly this spelling (a disk that ignores case included). */
function existsExactCase(root, rel) {
  let dir = root
  for (const part of rel.split('/').filter(Boolean)) {
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return false
    if (!readdirSync(dir).includes(part)) return false
    dir = join(dir, part)
  }
  return true
}

if (worktree !== null) {
  if (!existsSync(worktree) || !statSync(worktree).isDirectory()) usage(`--worktree ${worktree} is not a folder`)
  let missing = 0
  for (const s of stories) {
    if (s.repo) continue
    for (const m of s.modify) {
      const k = pathKind(m)
      if (k.kind === 'none') continue // named NOT COMPARED above; nothing to look for
      const p = k.kind === 'prefix' ? k.prefix : m
      if (isAbsolute(p) || p.split('/').includes('..')) {
        lines.push(`NOT RESOLVED ${show(p)} (${show(s.id)}): an absolute path or a .. part is never resolved`)
        missing++
      } else if (!existsExactCase(worktree, p)) {
        lines.push(`MISSING ${show(p)} (${show(s.id)}): a Modify path that is not in the worktree`)
        missing++
      }
    }
  }
  if (missing === 0) lines.push('worktree: every Modify path exists')
  problems += missing
}

if (screens) {
  const seen = screenLines({ stories, storiesDir, related: (a, b) => follows.has(a) && reaches(a, b), worktree: worktree ?? process.cwd() })
  lines.push(...seen.lines)
  problems += seen.problems
}
lines.push(problems === 0 ? `result: clean (${stories.length} stories)` : `result: ${problems} problem(s) (${stories.length} stories)`)
for (const l of lines) console.log(l)
process.exit(problems === 0 ? 0 : 1)
