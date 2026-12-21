#!/usr/bin/env node
// plan-page.mjs: builds the plan page, one HTML file the owner reads to approve an epic's plan: the brief, the
// mockups, the batch plan, then each story (goal, screens and flow, done when, files, model, risk, break-it list).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins and
// its sibling modules only, starts no other program, makes no request and costs no tokens.
//   node .saen/plan-page.mjs <epic folder> [--out <file>]
// THE INPUTS, in the epic folder: BRIEF.md (none for a bug-fix epic: one batch, only fix stories), BATCHES.md and
// stories/STORY-<epic>.<n>-<name>.md (1 to 200), each at most 256 KiB, a link refused, never followed. README.md is
// linked. _evidence/mockups/ files are shown by plan-page-mockups.mjs (the story's "Screens and flow" links them).
// THE PAGE is light only, with no script, font or file from the network, at most 4 MiB. Markdown is rendered from a
// fixed subset (headings, paragraphs, lists, tables, code spans, fenced code, bold, links); every other character is
// escaped, so raw HTML, italics and rules show as written. A link is kept only when it is https: or a relative path
// inside the epic folder; any other shows as written. Control and direction characters show as escapes. The footer
// lists each input with the first 12 hex digits of its SHA-256, then the build time on a line of its own: two runs
// on the same inputs differ in that line only. THE OUTPUT is <epic folder>/_evidence/plan.html, or the --out file: a
// new path ending in .html in a folder that exists, or a page this script wrote before. A link (as the file, the
// folder above it or _evidence), a folder and any other file are refused. It is written to a temporary file, renamed.
// Exit codes: 0 written (`plan-page: wrote <path> (<n> stories)`); 1 refused, one line naming the cause, nothing
// written; 2 bad arguments (the usage line is printed) or not started from its file; 3 not Linux or macOS.
// Importing this file runs nothing. It exports SYSTEM and main; a test passes its own system to main. The sibling
// modules load when main runs, so a start through stdin is refused.
import { createHash } from 'node:crypto'
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const NAME = 'plan-page'
const USAGE = `usage: node .saen/${NAME}.mjs <epic folder> [--out <file>]`
const MAX_FILE = 256 * 1024
const MAX_STORIES = 200
const MAX_PAGE = 4 * 1024 * 1024
const WINDOW = 2000
const MARK = `<!DOCTYPE html>\n<!-- ${NAME}: written by the process kit -->`
const STORY_FILE = /^STORY-(\d{1,4})\.(\d{1,3})([a-z]?)(?:-[A-Za-z0-9._-]{0,100})?\.md$/
// the sections of a story the owner reads: [start of the heading, the heading shown]
const SHOWN = [['goal', 'Goal'], ['screens and flow', 'Screens and flow'], ['done when', 'Done When'], ['files', 'Files'], ['break-it list', 'Break-it list']]

/** Everything this script asks of the system besides its files. A test passes its own to main. */
export const SYSTEM = Object.freeze({
  platform: process.platform,
  cwd: () => process.cwd(),
  now: () => new Date(),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
})

class Refusal extends Error {}
const refuse = (why) => {
  throw new Refusal(why)
}

const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }, esc = (text) => text.replace(/[&<>"']/g, (c) => ESC[c])
/** Control, zero-width and direction characters as visible escapes. */
const visible = (text) => text.replace(HIDDEN, (c) => (c.charCodeAt(0) <= 0xff ? `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}` : `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`))
/** `text` without the `ch` at its end (and start, when `both`); a loop, as /\n+$/ or / *$/ is quadratic on a long run. */
const strip = (text, ch, both = false, start = 0, end = text.length) => {
  while (end > start && text[end - 1] === ch) end--
  while (both && start < end && text[start] === ch) start++
  return text.slice(start, end)
}
/** A file's text, ready to parse: one kind of line break, no tabs, no hidden characters, no trailing line breaks. */
const clean = (text) => strip(visible(text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ')), '\n')
const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}\u2026` : text), blank = (line) => /^\s*$/.test(line)
const indentOf = (line) => line.length - line.trimStart().length, isFolder = (path) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true
/** What `path` is, a link not followed: 'link', 'folder', 'file', 'other' or null (not there). */
const kind = (path) => {
  const info = lstatSync(path, { throwIfNoEntry: false })
  return info === undefined ? null : info.isSymbolicLink() ? 'link' : info.isDirectory() ? 'folder' : info.isFile() ? 'file' : 'other'
}

// links: ctx is { epic, base (the folder of the file being rendered), pageDir }
const hrefTo = (abs, pageDir) => relative(pageDir, abs).split(sep).map(encodeURIComponent).join('/') || '.'

/** The href a link target becomes, or null when the target is not allowed (out of the folder, or through a link). */
function linkFor(target, ctx) {
  if (target.length > WINDOW || /[\x00-\x20\x7f\\]/.test(target)) return null
  if (/^https:\/\//i.test(target)) {
    try {
      const url = new URL(target)
      return url.protocol === 'https:' && url.hostname !== '' && url.username === '' && url.password === '' ? url.href : null
    } catch {
      return null
    }
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(target) || target.startsWith('/')) return null
  const [path, fragment = ''] = target.split('#', 2)
  if (!/^[A-Za-z0-9._/-]+$/.test(path) || !/^[A-Za-z0-9_-]*$/.test(fragment)) return null
  const abs = resolve(ctx.base, path)
  const inside = relative(ctx.epic, abs)
  if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) return null
  return inside.split(sep).some((_, k, steps) => kind(join(ctx.epic, ...steps.slice(0, k + 1))) === 'link') ? null : hrefTo(abs, ctx.pageDir) + (fragment === '' ? '' : `#${fragment}`)
}

const SPECIAL = /[\\`*[]/g
const PUNCT = /[!-/:-@[-`{-~]/

/** Code spans, bold and links; every other character is escaped. `links` is false inside a link's text. */
function inline(s, ctx, links = true) {
  let out = ''
  let i = 0
  while (i < s.length) {
    SPECIAL.lastIndex = i
    const found = SPECIAL.exec(s)
    if (found === null) return out + esc(s.slice(i))
    out += esc(s.slice(i, found.index))
    i = found.index
    if (s[i] === '\\') {
      const escaped = PUNCT.test(s[i + 1] ?? '')
      out += escaped ? esc(s[i + 1]) : '\\'
      i += escaped ? 2 : 1
    } else if (s[i] === '`') {
      let n = 1
      while (s[i + n] === '`') n++
      const fence = '`'.repeat(n)
      let end = s.indexOf(fence, i + n)
      while (end !== -1 && (s[end - 1] === '`' || s[end + n] === '`')) {
        for (end += n; s[end] === '`'; end++);
        end = s.indexOf(fence, end)
      }
      if (end === -1 || end - i > 4 * WINDOW) {
        out += fence
        i += n
      } else {
        const code = s.slice(i + n, end).replace(/\n/g, ' ')
        out += `<code>${esc(code.length > 2 && code[0] === ' ' && code.endsWith(' ') && /[^ ]/.test(code) ? code.slice(1, -1) : code)}</code>`
        i = end + n
      }
    } else if (s[i] === '*') {
      const double = s.startsWith('**', i)
      const end = double ? s.indexOf('**', i + 2) : -1
      const bold = end > i + 2 ? s.slice(i + 2, end) : ''
      if (bold !== '' && !/^\s|\s$/.test(bold) && bold.split('`').length % 2 === 1) {
        out += `<strong>${inline(bold, ctx, links)}</strong>`
        i = end + 2
      } else {
        out += double ? '**' : '*'
        i += double ? 2 : 1
      }
    } else {
      const win = links ? s.slice(i, i + WINDOW) : ''
      const close = win.indexOf(']')
      const end = close !== -1 && win[close + 1] === '(' ? win.indexOf(')', close + 2) : -1
      const href = end !== -1 ? linkFor(win.slice(close + 2, end), ctx) : null
      if (href !== null && !blank(win.slice(1, close))) {
        out += `<a href="${esc(href)}"${href.startsWith('https:') ? ' rel="noopener noreferrer"' : ''}>${inline(win.slice(1, close), ctx, false)}</a>`
        i += end + 1
      } else out += s[i++]
    }
  }
  return out
}

const FENCE = /^ {0,3}(`{3,}|~{3,})[^`]*$/
const ITEM = /^( *)([-*+]|\d{1,9}[.)]) +(\S.*)$/
/** A heading line as [the marks, the title], or null: `opening` matches up to the title; closing #s and spaces go. */
const headingOf = (line, opening = /^ {0,3}(#{1,6}) +(?=\S)/, m = opening.exec(line), title = m && strip(line, ' ').slice(m[0].length), bare = m && strip(title, '#')) =>
  m === null ? null : [m[1], bare.endsWith(' ') ? strip(bare, ' ') : title]
/** A table's rule row: cells of dashes, each with an optional colon at either end, split by `|`. */
const isRule = (line, row = strip(line, ' ', true)) => row.slice(row.startsWith('|') ? 1 : 0, row.length > 1 && row.endsWith('|') ? -1 : undefined).split('|').every((cell) => /^:?-+:?$/.test(strip(cell, ' ', true)))
const closes = (line, open) => {
  const t = line.trim()
  return /^ {0,3}\S/.test(line) && t.length >= open.length && t === open[0].repeat(t.length)
}

/** The cells of a table row; `\|` is a `|` in a cell, as in GitHub's tables. */
function cells(row) {
  const parts = row.trim().replace(/^\|/, '').replace(/\\\|/g, '\u0000').split('|')
  if (parts.length > 1 && blank(parts.at(-1))) parts.pop()
  return parts.map((c) => c.replace(/\u0000/g, '|').trim())
}
const isTable = (ls, i) => ls[i].includes('|') && i + 1 < ls.length && ls[i + 1].includes('-') && isRule(ls[i + 1]) && cells(ls[i]).length === cells(ls[i + 1]).length
const isItem = (line) => ITEM.test(line) && ITEM.exec(line)[1].length < 4
const startsBlock = (ls, i) => blank(ls[i]) || FENCE.test(ls[i]) || headingOf(ls[i]) || isItem(ls[i]) || isTable(ls, i)

/** The list that starts at line `start` and the index of the first line after it. Items nest by indent. */
function list(ls, start, ctx) {
  const first = ITEM.exec(ls[start])
  const base = first[1].length
  const ordered = /\d/.test(first[2])
  const items = []
  let i = start
  while (i < ls.length) {
    const m = ITEM.exec(ls[i])
    if (m === null || Math.abs(m[1].length - base) > 1 || /\d/.test(m[2]) !== ordered) break
    const parts = [m[3]]
    for (i++; i < ls.length; ) {
      let j = i
      while (j < ls.length && blank(ls[j])) j++
      if (j >= ls.length) {
        i = j
        break
      }
      const line = ls[j]
      const deep = indentOf(line) >= base + 2
      if (ITEM.test(line) && deep) {
        const [html, next] = list(ls, j, ctx)
        parts.push({ html })
        i = next
      } else if (ITEM.test(line) || headingOf(line) || FENCE.test(line) || isTable(ls, j) || (j > i && !deep)) {
        i = j
        break
      } else {
        if (j > i || typeof parts.at(-1) !== 'string') parts.push(line.trim())
        else parts[parts.length - 1] += `\n${line.trim()}`
        i = j + 1
      }
    }
    const box = /^\[[ xX]\] /.test(m[3]) ? (m[3][1] === ' ' ? '&#9744; ' : '&#9745; ') : '' // a checklist line: a box, no bullet
    items.push(`<li${box === '' ? '' : ' class="task"'}>${parts.map((p, k) => (typeof p !== 'string' ? p.html : k === 0 ? box + inline(box === '' ? p : p.slice(4), ctx) : `<p>${inline(p, ctx)}</p>`)).join('')}</li>`)
  }
  const tag = ordered ? 'ol' : 'ul'
  const number = ordered ? parseInt(first[2], 10) : 1
  return [`<${tag}${number === 1 ? '' : ` start="${number}"`}>${items.join('')}</${tag}>`, i]
}

/** The HTML of a markdown text; a heading of level n becomes level n + shift (at most 6). */
function blocks(src, shift, ctx) {
  const ls = src.split('\n')
  const out = []
  let i = 0
  while (i < ls.length) {
    const line = ls[i]
    let m
    if (blank(line)) i++
    else if ((m = FENCE.exec(line))) {
      const body = []
      for (i++; i < ls.length && !closes(ls[i], m[1]); i++) body.push(ls[i])
      i++
      out.push(`<pre><code>${esc(body.join('\n'))}</code></pre>`)
    } else if ((m = headingOf(line))) {
      const level = Math.min(6, m[0].length + shift)
      out.push(`<h${level}>${inline(m[1], ctx)}</h${level}>`)
      i++
    } else if (isTable(ls, i)) {
      const head = cells(line)
      const rows = []
      for (i += 2; i < ls.length && !blank(ls[i]) && ls[i].includes('|'); i++) rows.push(cells(ls[i]))
      const body = rows.map((r) => `<tr>${head.map((_, k) => `<td>${inline(r[k] ?? '', ctx)}</td>`).join('')}</tr>`).join('')
      out.push(`<div class="scroll"><table><thead><tr>${head.map((c) => `<th>${inline(c, ctx)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`)
    } else if (isItem(line)) {
      const [html, next] = list(ls, i, ctx)
      out.push(html)
      i = next
    } else {
      const para = [line.trim()]
      for (i++; i < ls.length && !startsBlock(ls, i); i++) para.push(ls[i].trim())
      out.push(`<p>${inline(para.join('\n'), ctx)}</p>`)
    }
  }
  return out.join('\n')
}

/** Splits a text at its `## ` headings (not inside a fence): [{ title (null before the first), body }]. */
function sections(text) {
  const out = [{ title: null, lines: [] }]
  let open = null
  for (const line of text.split('\n')) {
    let m
    if (open !== null) {
      if (closes(line, open)) open = null
    } else if ((m = FENCE.exec(line))) open = m[1]
    else if ((m = headingOf(line, /^## +(?=\S)/))) {
      out.push({ title: m[1], lines: [] })
      continue
    }
    out.at(-1).lines.push(line)
  }
  return out.map((s) => ({ title: s.title, body: strip(s.lines.join('\n'), '\n', true) }))
}

/** The text's first line as a `# ` title, when it is one: { title, rest }. */
function takeTitle(text) {
  const ls = text.split('\n')
  let i = 0
  while (i < ls.length && blank(ls[i])) i++
  const m = headingOf(ls[i] ?? '', /^# +(?=\S)/)
  return m === null ? { title: null, rest: text } : { title: m[1], rest: ls.slice(i + 1).join('\n') }
}

/** A regular file's bytes, or null when it is not there. A link, a folder or a file over 256 KiB is a refusal naming `label`. */
function readInput(path, label) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    return error.code === 'ENOENT' ? null : refuse(`${label} is ${error.code === 'ELOOP' ? 'a link, not a file' : 'not a readable file'}`)
  }
  try {
    const info = fstatSync(fd)
    if (!info.isFile()) refuse(`${label} is not a regular file`)
    if (info.size > MAX_FILE) refuse(`${label} is over 256 KiB (${info.size} bytes)`)
    return readFileSync(fd)
  } finally {
    closeSync(fd)
  }
}
const input = (epic, path) => {
  const bytes = readInput(join(epic, path), path)
  return bytes === null ? null : { path, hash: createHash('sha256').update(bytes).digest('hex').slice(0, 12), text: clean(bytes.toString('utf8')) }
}

function readStory(epic, name) {
  const file = input(epic, `stories/${name}`) ?? refuse(`stories/${name} cannot be read`)
  const [, epicNo, num, letter] = STORY_FILE.exec(name) ?? refuse(`stories/${name} is not a story file name (STORY-<epic>.<n>[a-z]-<name>.md)`), n = num + letter
  const { title: heading, rest } = takeTitle(file.text)
  const parts = sections(rest), meta = {}
  for (const line of parts[0].body.split('\n')) {
    const m = /^\*\*([^*:]{1,30})\*\*: *(.*)$/.exec(line)
    if (m !== null) meta[m[1].toLowerCase()] = m[2].trim()
  }
  const title = (heading ?? '').replace(/^(?:Story +)?\d{1,4}\.\d{1,3}[a-z]?\s*(?:[:\u2014\u2013-]\s*)?/i, '').trim() || name.replace(/^STORY-[\d.]+[a-z]?-?|\.md$/g, '').replace(/-/g, ' ') || `${epicNo}.${n}`
  const body = new Map(SHOWN.map(([key]) => [key, parts.find((p) => p.title?.toLowerCase().replace(/\s+/g, ' ').startsWith(key) && p.body !== '')?.body]))
  const batch = /^(\d{1,4})\b/.exec(meta.batch ?? '')
  return { file, id: `${epicNo}.${n}`, anchor: `s-${epicNo}-${n}`, order: [batch === null ? Infinity : Number(batch[1]), Number(epicNo), Number(num), letter, name], title, meta, batch: batch === null ? clip(meta.batch ?? '', 40) : batch[1], body }
}
const byOrder = (a, b) => {
  const k = a.order.findIndex((v, j) => v !== b.order[j])
  return k === -1 ? 0 : a.order[k] < b.order[k] ? -1 : 1
}

const CSS = `:root{color-scheme: light;--ink:#14171c;--mut:#5a6270;--line:#dde1e7;--ok:#0f7a4a;--okb:#e7f5ee;--acc:#1f4fb0;--accb:#eef1fb}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:#fff;color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:920px;margin:0 auto;padding:clamp(24px,4vw,52px) max(5vw,16px)}
h1{font-size:clamp(26px,4vw,38px);line-height:1.1;margin:0 0 10px;text-wrap:balance}
h2{font-size:22px;margin:40px 0 10px;padding-top:14px;border-top:1px solid var(--line)}
h3{font-size:18px;margin:26px 0 8px}h4{font-size:15px;margin:18px 0 6px;color:var(--mut)}h5,h6{font-size:14px}
p{max-width:75ch;margin:0 0 10px}ul,ol{margin:0 0 10px;padding-left:24px}li{margin:2px 0}a{color:var(--acc)}.mut{color:var(--mut)}
.scroll{overflow-x:auto;margin:6px 0 12px}table{border-collapse:collapse;width:100%;font-size:15px}
th,td{text-align:left;padding:7px 10px;border-bottom:1px solid var(--line);vertical-align:top}th{font-weight:600;color:var(--mut);font-size:13px}
code{font:13.5px ui-monospace,Menlo,Consolas,monospace;background:#f1f3f6;padding:1px 5px;border-radius:3px;overflow-wrap:anywhere}
pre{background:#f6f8fa;border:1px solid var(--line);border-radius:6px;padding:10px 12px;overflow-x:auto}pre code{background:none;padding:0}
.pill{display:inline-block;padding:1px 9px;border-radius:999px;font-size:13px;font-weight:500;background:#f1f3f6}.op{background:var(--accb);color:var(--acc)}.so{background:var(--okb);color:var(--ok)}
.story{border:1px solid var(--line);border-radius:10px;padding:4px 20px 14px;margin:18px 0}.sid{color:var(--acc);margin-right:6px}
dl.meta{display:grid;grid-template-columns:max-content 1fr;gap:3px 14px;margin:0 0 6px;font-size:15px}dl.meta dt{color:var(--mut)}dl.meta dd{margin:0}
details{margin:14px 0}summary{cursor:pointer;font-weight:600}li.task{list-style:none;margin-left:-20px}.mism{color:#8a4b00;font-size:13px;font-weight:600}@media(max-width:600px){table{font-size:13px}}`

// family: a model name's family, so a story whose BATCHES.md row names another family is marked
const family = (text) => /\b(opus|sonnet|haiku|fable)\b/i.exec(text ?? '')?.[1].toLowerCase() ?? null, pill = (model, n = 200) => `<span class="pill${/^opus\b/i.test(model) ? ' op' : /^sonnet\b/i.test(model) ? ' so' : ''}">${esc(clip(model, n)) || 'not stated'}</span>`

function storySection(s, ctx) {
  const rows = [['Model', pill(s.meta.model ?? '')]]
  if (s.batch !== '') rows.push(['Batch', esc(s.batch)])
  for (const [key, label] of [['depends on', 'Depends on'], ['risk', 'Risk'], ['status', 'Status']]) if (s.meta[key] !== undefined) rows.push([label, inline(clip(s.meta[key], 600), ctx)])
  const parts = SHOWN.map(([key, label]) => `<h4>${label}</h4>\n${s.body.get(key) === undefined ? '<p class="mut">Not in the story file.</p>' : blocks(s.body.get(key), 3, ctx)}`)
  return `<section class="story" id="${s.anchor}">\n<h3><span class="sid">${s.id}</span> ${inline(s.title, ctx)}</h3>\n<dl class="meta">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>\n${parts.join('\n')}\n</section>`
}

/** The page's HTML and the number of stories. Reads the inputs; writes nothing. */
function buildPage(epic, pageDir, now, lib) {
  const brief = input(epic, 'BRIEF.md')
  const batches = input(epic, 'BATCHES.md') ?? refuse(brief === null ? 'BRIEF.md is missing' : 'BATCHES.md is missing')
  const names = kind(join(epic, 'stories')) === 'folder' ? readdirSync(join(epic, 'stories')).filter((n) => /^STORY-.*\.md$/.test(n)).sort() : []
  if (names.length === 0) refuse(brief === null ? 'BRIEF.md is missing' : 'no story file in stories/ (STORY-<epic>.<n>-<name>.md)')
  if (names.length > MAX_STORIES) refuse(`${names.length} story files; the most is ${MAX_STORIES}`)
  const stories = names.map((n) => readStory(epic, n)).sort(byOrder)
  if (brief === null && !lib.isBugLane({ read: (p) => (p.endsWith('/BATCHES.md') ? batches.text : null) }, '', stories.map((s) => ({ text: s.file.text })))) refuse('BRIEF.md is missing')
  const at = { epic, base: epic, pageDir }
  const a = (path, text = path) => `<a href="${esc(hrefTo(join(epic, path), pageDir))}">${esc(visible(text))}</a>`

  const { title: heading, rest: briefBody } = takeTitle(brief?.text ?? '')
  const title = heading ?? visible(basename(epic))
  const secs = sections(takeTitle(batches.text).rest)
  const isBatch = (s) => s.title !== null && /^batch\b/i.test(s.title)
  const shown = (s) => `<h3>${inline(s.title, at)}</h3>\n${blocks(s.body, 1, at)}`
  const rest = `${blocks(secs[0].body, 1, at)}\n${secs.filter((s) => s.title !== null && !isBatch(s)).map(shown).join('\n')}`
  const plan = secs.some(isBatch) ? `${secs.filter(isBatch).map(shown).join('\n')}\n<details>\n<summary>The rest of the batches file (rulings, contracts, limits)</summary>\n${rest}\n</details>` : rest
  const planned = (id) => batches.text.split('\n').filter((l) => l.startsWith('|') && new RegExp(`^(?:STORY-)?${id.replace('.', '\\.')}(?![\\d.])`).test(cells(l)[0])).map((l) => family(cells(l).slice(1).join(' '))).find(Boolean) ?? null
  const differs = (s, p = planned(s.id), own = family(s.meta.model)) => (p !== null && own !== null && p !== own ? ` <span class="mism">BATCHES.md says ${p}</span>` : '')
  const table = stories.map((s) => `<tr><td><a href="#${s.anchor}">${s.id}</a></td><td>${inline(s.title, at)}</td><td>${esc(s.batch)}</td><td>${pill(s.meta.model ?? '', 40)}${differs(s)}</td></tr>`).join('\n')
  const mockups = kind(join(epic, '_evidence', 'mockups')) === 'folder' ? readdirSync(join(epic, '_evidence', 'mockups')).sort().slice(0, MAX_STORIES) : []
  const linked = [...(kind(join(epic, 'README.md')) === 'file' ? [a('README.md')] : []), ...mockups.filter((n) => !n.startsWith('.') && kind(join(epic, '_evidence', 'mockups', n)) === 'file').map((n) => a(`_evidence/mockups/${n}`, n))]
  const html = `<!DOCTYPE html>
<!-- ${NAME}: written by the process kit -->
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${esc(title.replace(/[\`*]/g, ''))} (plan)</title>
<style>
${CSS}
${lib.MOCKUP_CSS}
</style></head><body><main>
<p class="mut">Plan for approval &middot; ${stories.length} ${stories.length === 1 ? 'story' : 'stories'}</p>
<h1>${inline(title, at)}</h1>
<h2>Brief</h2>
${brief === null ? '<p>This epic is a bug fix, so it needs no brief.</p>' : blocks(briefBody, 1, at)}
\u0000MOCKUPS\u0000<h2>Batch plan</h2>
<h3>Stories and models</h3>
<div class="scroll"><table><thead><tr><th>#</th><th>Story</th><th>Batch</th><th>Model</th></tr></thead><tbody>
${table}
</tbody></table></div>
${plan}
<h2>Stories</h2>
${stories.map((s) => storySection(s, { ...at, base: join(epic, 'stories') })).join('\n')}
<footer>
<h2>Inputs</h2>
<table><thead><tr><th>File</th><th>SHA-256 (first 12)</th></tr></thead><tbody>
${[brief, batches, ...stories.map((s) => s.file)].filter(Boolean).map((f) => `<tr><td>${a(f.path)}</td><td><code>${f.hash}</code></td></tr>`).join('\n')}
</tbody></table>
${linked.length === 0 ? '' : `<p>Linked: ${linked.join(' &middot; ')}</p>`}
<p class="mut">Built ${now().toISOString().replace(/\.\d+Z$/, 'Z')}</p>
</footer>
</main></body></html>
`
  const section = lib.mockupsSection({ epic, pageDir, stories: stories.map((s) => ({ id: s.id, anchor: s.anchor, text: s.file.text, title: s.title })), title: (s) => inline(s.title, at), esc, visible, hrefTo, kind, room: MAX_PAGE - Buffer.byteLength(html) })
  return { html: html.replace('\u0000MOCKUPS\u0000', () => (section === '' ? '' : `${section}\n`)), count: stories.length }
}

/** Refuses an output file that is a link, sits in a link or is a file this script did not write. Writes nothing. */
function checkTarget(target, mayCreateFolder) {
  const dir = dirname(target)
  if (kind(dir) !== 'folder' && !(mayCreateFolder && kind(dir) === null)) refuse(`${visible(dir)} is not a folder, or is a link`)
  const found = kind(target)
  if (found === null) return
  if (found !== 'file') refuse(`${visible(target)} is ${found === 'link' ? 'a link' : 'not a file'}`)
  const fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const head = Buffer.alloc(MARK.length)
    if (readSync(fd, head, 0, head.length, 0) !== head.length || head.toString('utf8') !== MARK) refuse(`${visible(target)} exists and is not a page this script wrote`)
  } finally {
    closeSync(fd)
  }
}

function writePage(target, html) {
  mkdirSync(dirname(target), { recursive: true })
  const temporary = join(dirname(target), `.${NAME}-${process.pid}.tmp`)
  try {
    writeFileSync(temporary, html, { flag: 'wx', mode: 0o644 })
    renameSync(temporary, target)
  } catch (error) {
    if (existsSync(temporary)) unlinkSync(temporary)
    throw error
  }
}

function parse(args) {
  const ok = (text) => typeof text === 'string' && text !== '' && text.length <= 4096 && !text.includes('\0') && !text.startsWith('-')
  const at = args.indexOf('--out')
  const rest = at === -1 ? args : [...args.slice(0, at), ...args.slice(at + 2)]
  const out = at === -1 ? null : args[at + 1]
  return rest.length === 1 && ok(rest[0]) && (at === -1 || ok(out)) ? { folder: rest[0], out } : null
}

/** Returns the exit code. A test passes its own system; the command line cannot. */
export async function main(args, system = SYSTEM) {
  const asked = parse(args)
  if (asked === null) {
    system.err(`${NAME}: the arguments are missing, unknown or badly shaped\n${USAGE}\n`)
    return 2
  }
  if (system.platform !== 'linux' && system.platform !== 'darwin') {
    system.err(`${NAME}: this runs on Linux and macOS only\n`)
    return 3
  }
  try {
    const epic = resolve(system.cwd(), asked.folder)
    if (!isFolder(epic)) refuse(`${visible(asked.folder)} is not a folder`)
    const target = asked.out === null ? join(epic, '_evidence', 'plan.html') : resolve(system.cwd(), asked.out)
    if (extname(target) !== '.html') refuse(`${visible(asked.out)} must end in .html`)
    checkTarget(target, asked.out === null)
    const { html, count } = buildPage(epic, dirname(target), system.now, { ...(await import('./approvals-records.mjs')), ...(await import('./plan-page-mockups.mjs')) })
    if (Buffer.byteLength(html) > MAX_PAGE) refuse(`the page would be ${Buffer.byteLength(html)} bytes; the most is 4 MiB`)
    writePage(target, html)
    system.out(`${NAME}: wrote ${visible(asked.out ?? join(asked.folder, '_evidence', 'plan.html'))} (${count} stories)\n`)
    return 0
  } catch (error) {
    system.err(`${NAME}: ${error instanceof Refusal ? error.message : `an error: ${visible(String(error?.message ?? error)).split('\n')[0]}`}\n`)
    return 1
  }
}

/** How node started this script: 'file', 'text' (stdin or -e), 'search' (`node <folder>`), or null (imported), as in size-check.mjs. */
function startedFrom() {
  try {
    const own = fileURLToPath(import.meta.url)
    if (/^\[eval\d+\]$/.test(basename(own))) return 'text'
    const [, arg] = process.argv
    if (process.execArgv.some((option) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(option))) return null
    const script = realpathSync(own)
    if (existsSync(arg) && realpathSync(arg) === script) return 'file'
    if (!isAbsolute(arg)) return null
    return realpathSync(createRequire(own).resolve(arg)) === script ? 'search' : null
  } catch {
    return null
  }
}

const started = startedFrom()
if (started === 'file') {
  process.exitCode = await main(process.argv.slice(2))
} else if (started !== null) {
  process.stderr.write(`${NAME}: start this script from its file, by its full name, not from a folder, through stdin or with -e\n${USAGE}\n`)
  process.exitCode = 2
}
