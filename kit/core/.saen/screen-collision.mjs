#!/usr/bin/env node
// screen-collision.mjs: stories name their screens, and two stories of one batch never share one (kit 1.9.0).
//
//   node .saen/screen-collision.mjs screens <epic-folder> [--id <regex>]
//   node .saen/screen-collision.mjs none --epic <epic-folder> --story <id> [--base <rev>] [--head <rev>]
//                                        [--max-commits <n>] [--id <regex>]
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Node built-ins and
// change-map.mjs beside it; it starts git only for `none`, from a list of arguments and never through a shell.
// Importing it runs nothing.
//
// THE LINE: each story with a batch has a `**Screens**:` line: `none`, or a comma-separated list of routes. A route
// starts with `/`, is 1 to 120 characters of letters, digits and `/ - _ . : [ ]`; one trailing `/` is dropped
// (`/settings/` is `/settings`). Anything else (`Settings page`, a control character) is not a route. Two routes are
// related when they are equal or one lies under the other by whole segments (`/study` and `/study/[skill]`, not
// `/study` and `/studying`); a dynamic segment (`[x]`, `:x`) matches any one segment; `/` is related only to itself.
//
// THE CHECKS:
//   screens        (`stories` exit) exit 1 naming each story with a batch whose line is missing (NO SCREENS), empty
//                  (EMPTY SCREENS) or holds a value that is not a route or `none` (NOT A ROUTE).
//   collision      is `collision-check.mjs <epic> --screens`, which calls screenLines() below: SCREEN for two stories
//                  of one batch naming related routes; READS for a test file listed by one story that holds, as a
//                  whole word, a route (or a page under it) that another story of the batch names, `/` excepted; NOT READ for a listed test file that is
//                  not there yet, is a link, is outside the worktree, or is over 4 MiB. Stories of different
//                  batches, or with a `(follows the tip)` link between them, are no clash. NOT READ is not a problem.
//   screens-none   (`ready` enter) exit 1 when the story's line is `none` and the newest fitting change map
//                  (change-map.mjs findMap) holds a browser check that reads one of the story's changed files (the
//                  paths of its Create/Modify items in `## Files`). A map file is one check: its text holds the
//                  paths it reads. No map, or an unreadable one: `screens-none: no change map: not checked`, exit 3.
//
// EXPORTS: routeOf(text), parseScreens(lines), holdsRoute(text, route), checksForScreens(top, routes, checkFiles),
//   screenLines({ stories, storiesDir, related, worktree }) -> { lines, problems }, screensNone(options, system).
//   checksForScreens(top, routes, checkFiles) -> the files of `checkFiles` (paths under `top`) whose text holds one
//   of the routes, or a page under one (holdsRoute), as a whole word; a link, a path outside `top` or a file over 4 MiB is not read.
//
// Exit: 0 clean; 1 a problem; 2 a usage error; 3 not checked (screens-none with no change map). Every printed value has its control characters and direction marks
// escaped.
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findMap, SYSTEM } from './change-map.mjs'

const MAX_READ = 4 * 1024 * 1024
const ROUTE = /^\/[A-Za-z0-9/\-_.:[\]]{0,119}$/
const ROUTE_CHARS = 'A-Za-z0-9/\\-_.:\\[\\]'
const NOT_CHECKED = 'screens-none: no change map: not checked'
const USAGE = 'usage: node .saen/screen-collision.mjs screens <epic-folder> | none --epic <folder> --story <id> [--base <rev>] [--head <rev>] [--max-commits <n>]'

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

/** The route a value stands for (one trailing `/` dropped), or null when it is not a route. */
export function routeOf(text) {
  const value = String(text).trim().replace(/^`(.*)`$/, '$1')
  if (!ROUTE.test(value)) return null
  return value.length > 1 && value.endsWith('/') ? value.slice(0, -1) : value
}

/** The first `**<key>**:` value of a story's lines, or null. */
export function headerValue(lines, key) {
  const prefix = `**${key}**:`
  const line = lines.find((l) => l.startsWith(prefix))
  return line === undefined ? null : line.slice(prefix.length).trim()
}

/** { state: 'missing' | 'empty' | 'none' | 'routes' | 'bad', routes, bad } from a story's lines. */
export function parseScreens(lines) {
  const value = headerValue(lines, 'Screens')
  if (value === null) return { state: 'missing', routes: [], bad: [] }
  if (value === '') return { state: 'empty', routes: [], bad: [] }
  if (value === 'none') return { state: 'none', routes: [], bad: [] }
  const routes = []
  const bad = []
  for (const part of value.split(',')) {
    const route = routeOf(part)
    if (route === null) bad.push(part.trim())
    else if (!routes.includes(route)) routes.push(route)
  }
  return { state: bad.length > 0 || routes.length === 0 ? 'bad' : 'routes', routes, bad }
}

const DYNAMIC = /^(\[.*\]|:.+)$/
const segments = (route) => route.split('/').filter(Boolean)
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
// In a check's text: what a dynamic segment of a route may be, and how a check writes a variable segment.
const ANY_SEGMENT = '(?:\\$\\{[^}\\n]*\\}|[A-Za-z0-9\\-_.:\\[\\]%~]+)'
const VARIABLE = '\\$\\{[^}\\n]*\\}|\\[[^\\]/\\s]*\\]|:[A-Za-z0-9_]+'

/** True when the routes are equal, or one lies under the other by whole segments. */
function overlaps(a, b) {
  if (a === b) return true
  const [x, y] = [segments(a), segments(b)]
  if (x.length === 0 || y.length === 0) return false
  return x.slice(0, y.length).every((part, i) => part === y[i] || DYNAMIC.test(part) || DYNAMIC.test(y[i]))
}

// Comments, strings and escapes of a script, in the order they start, so a comment's quotes are not a string.
const TOKEN = /\\.|\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g
// A string that is the address of `/`: the slash alone, after a variable base, or with a query or a fragment.
const HOME = /^(?:\$\{[^}\n]*\})?\/(?:[?#].*)?$/
// Before such a string: the slash is a separator for a string operation, not an address.
const SEPARATOR = /\b(?:split|join|replace|replaceAll|indexOf|lastIndexOf|includes|startsWith|endsWith)\(\s*$/

/** True when a string of `text`, outside its comments, is the address of `/`. */
function opensHome(text) {
  for (const { 0: token, index } of text.matchAll(TOKEN)) {
    if (!/^['"`]/.test(token) || !HOME.test(token.slice(1, -1))) continue
    if (!SEPARATOR.test(text.slice(Math.max(0, index - 40), index))) return true
  }
  return false
}

/**
 * True when `text` holds `route`, or a page under it, as a whole word: not inside a longer route. `/` holds only
 * itself, and only as a quoted address (opensHome): not a comment, a division or a separator. A value that does not
 * start with `/` (a file path) compares exactly. A route of dynamic segments only is read literally, so `/[slug]`
 * does not stand for every path in a file.
 */
export function holdsRoute(text, route) {
  if (route === '/') return opensHome(text)
  const page = route.startsWith('/')
  let source = escapeRegExp(route)
  if (page) {
    const parts = segments(route)
    const fixed = parts.some((part) => !DYNAMIC.test(part))
    source = parts.map((part, i) => {
      if (DYNAMIC.test(part)) return '\\/' + (fixed ? ANY_SEGMENT : escapeRegExp(part))
      return '\\/' + (i === 0 ? escapeRegExp(part) : `(?:${escapeRegExp(part)}|${VARIABLE})`)
    }).join('')
  }
  const more = page ? '.:' : '/.:'
  return new RegExp(`(?<![${ROUTE_CHARS}])${source}(?![A-Za-z0-9\\-_\\[\\]])(?![${more}][${ROUTE_CHARS}])`).test(text)
}

/** True when `text` names the file `path` (with or without its extension) and nothing longer: `../src/a.ts` does. */
function holdsPath(text, path) {
  const escape = (v) => v.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
  return [path, path.replace(/\.[A-Za-z0-9]+$/, '')].some((p) => p !== '' && new RegExp(`(?<![A-Za-z0-9_-])${escape(p)}(?![A-Za-z0-9_-])`).test(text))
}

/** The text of a regular file under `top` (no link, no path outside it, at most 4 MiB), or { why }. */
function readUnder(top, path) {
  try {
    if (isAbsolute(path) || path.split(/[\\/]/).includes('..')) return { why: 'an absolute path or a .. part' }
    const full = join(top, path)
    const stat = lstatSync(full, { throwIfNoEntry: false })
    if (stat === undefined) return { why: 'not there yet' }
    if (stat.isSymbolicLink()) return { why: 'a link' }
    if (!stat.isFile()) return { why: 'not a file' }
    if (stat.size > MAX_READ) return { why: 'over 4 MiB' }
    const real = relative(realpathSync(top), realpathSync(full))
    if (real.startsWith('..') || isAbsolute(real)) return { why: 'outside the worktree' }
    return { text: readFileSync(full, 'utf8') }
  } catch {
    return { why: 'not readable' }
  }
}

/** The browser check files whose text holds one of the routes, or a page under one, as a whole word (C12). */
export function checksForScreens(top, routes, checkFiles) {
  const wanted = routes.filter((r) => typeof r === 'string' && r !== '')
  return checkFiles.filter((file) => {
    const got = readUnder(top, file)
    return got.text !== undefined && wanted.some((route) => holdsRoute(got.text, route))
  })
}

const TEST_FILE = /(^|\/)(tests?|e2e|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$/

/** The paths a story lists under `## Files` in its Create or Modify items (test files and others). */
function listedPaths(lines, { onlyTests = false } = {}) {
  const start = lines.findIndex((l) => /^## Files\s*$/.test(l))
  if (start === -1) return []
  const found = []
  let item = null
  const flush = () => {
    if (item !== null && /^(Create|Modify)\b/i.test(item)) {
      const outside = item.replace(/\([^)]*\)/g, '')
      for (const span of outside.match(/`[^`]+`/g) ?? []) {
        const raw = span.slice(1, -1).replace(/:\d+(-\d+)?$/, '')
        if (/\s/.test(raw) || /[*?]/.test(raw) || (!raw.includes('/') && !raw.includes('.'))) continue
        const brace = /\{([^{}]*)\}/.exec(raw)
        const each = brace ? brace[1].split(',').map((p) => raw.slice(0, brace.index) + p + raw.slice(brace.index + brace[0].length)) : [raw]
        found.push(...each)
      }
    }
    item = null
  }
  for (const line of lines.slice(start + 1)) {
    if (/^## /.test(line)) break
    if (line.startsWith('- ')) {
      flush()
      item = line.slice(2)
    } else if (item !== null && /^\s+\S/.test(line)) item += ' ' + line.trim()
    else flush()
  }
  flush()
  return [...new Set(found)].filter((p) => !onlyTests || TEST_FILE.test(p))
}

/**
 * The SCREEN and READS lines for collision-check.mjs --screens.
 * stories: [{ id, file, batch }]; storiesDir: where the files are; related(a, b): true when the two ids follow the tip
 * of each other; worktree: where the test files are read (default: the working folder).
 */
export function screenLines({ stories, storiesDir, related = () => false, worktree = process.cwd() }) {
  const lines = []
  let problems = 0
  const batched = stories.filter((s) => s.batch !== null).map((s) => {
    const text = readFileSync(join(storiesDir, s.file), 'utf8').split(/\r?\n/)
    return { id: s.id, batch: s.batch, routes: parseScreens(text).routes, tests: listedPaths(text, { onlyTests: true }) }
  })
  for (const a of batched) {
    for (const b of batched) {
      if (a.batch !== b.batch || a.id >= b.id || related(a.id, b.id) || related(b.id, a.id)) continue
      for (const one of a.routes) {
        for (const other of b.routes.filter((r) => overlaps(one, r))) {
          const routes = one === other ? show(one) : `${show(one)} and ${show(other)}`
          lines.push(`SCREEN ${routes}: ${show(a.id)} and ${show(b.id)} in batch ${show(a.batch)}`)
          problems++
        }
      }
    }
  }
  for (const a of batched) {
    for (const path of a.tests) {
      const got = readUnder(worktree, path)
      if (got.text === undefined) {
        lines.push(`NOT READ ${show(path)} (${show(a.id)}): ${got.why}`)
        continue
      }
      for (const b of batched) {
        if (b === a || b.batch !== a.batch || related(a.id, b.id) || related(b.id, a.id)) continue
        for (const route of b.routes.filter((r) => r !== '/' && !a.routes.some((own) => overlaps(own, r)) && holdsRoute(got.text, r))) {
          lines.push(`READS ${show(a.id)} checks ${show(route)}, a screen of ${show(b.id)} in batch ${show(a.batch)}`)
          problems++
        }
      }
    }
  }
  return { lines, problems }
}

/** The story files of an epic folder: [{ id, file, text }]. */
function storyFiles(folder, idSource) {
  const dir = join(folder, 'stories')
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`${folder} has no stories/ folder`)
  const idPattern = new RegExp(`^(?:${idSource})$`)
  const found = []
  for (const file of readdirSync(dir).sort()) {
    if (!/^STORY-.+\.md$/.test(file)) continue
    const rest = file.slice('STORY-'.length, -'.md'.length)
    for (let end = rest.length; end > 0; end--) {
      if ((end === rest.length || rest[end] === '-') && idPattern.test(rest.slice(0, end))) {
        found.push({ id: rest.slice(0, end), file, text: readFileSync(join(dir, file), 'utf8').split(/\r?\n/) })
        break
      }
    }
  }
  return found
}

const hasBatch = (lines) => {
  const value = headerValue(lines, 'Batch') ?? headerValue(lines, 'Batches')
  return value !== null && /^[0-9]+[a-z]?\b/.test(value)
}

/** The `screens` check: { lines, problems }. */
function screensCheck(folder, idSource) {
  const lines = []
  let problems = 0
  let counted = 0
  for (const s of storyFiles(folder, idSource)) {
    if (!hasBatch(s.text)) continue
    counted++
    const got = parseScreens(s.text)
    if (got.state === 'missing') lines.push(`NO SCREENS ${show(s.id)}: no **Screens**: line (routes, or none)`)
    else if (got.state === 'empty') lines.push(`EMPTY SCREENS ${show(s.id)}: the **Screens**: line is empty (routes, or none)`)
    else if (got.state === 'bad') lines.push(`NOT A ROUTE ${show(s.id)}: ${got.bad.map(show).join(', ') || 'no route'}`)
    else continue
    problems++
  }
  lines.push(problems === 0 ? `screens: every story with a batch names its screens (${counted} stories)` : `screens: ${problems} problem(s) (${counted} stories)`)
  return { lines, problems }
}

/** All files of a map folder (depth first, at most 10,000), as full paths; links are skipped. */
function mapFiles(dir) {
  const out = []
  const waiting = [dir]
  while (waiting.length > 0 && out.length < 10_000) {
    const at = waiting.pop()
    for (const name of readdirSync(at)) {
      const full = join(at, name)
      const stat = lstatSync(full)
      if (stat.isDirectory()) waiting.push(full)
      else if (stat.isFile()) out.push(full)
    }
  }
  return out
}

/** The `screens-none` check: { lines, problems }. options: { epic, story, top, base, head, maxCommits, idSource }. */
export function screensNone(options, system = SYSTEM) {
  const { epic, story, top = process.cwd(), base = 'HEAD', head = 'HEAD', maxCommits = 200, idSource = '\\d+\\.\\d+[a-z]?' } = options
  const found = storyFiles(epic, idSource).find((s) => s.id === story)
  if (found === undefined) throw new Error(`no story ${story} in ${epic}`)
  const got = parseScreens(found.text)
  if (got.state !== 'none') return { lines: [`screens-none: ${show(story)} does not say none: nothing to check`], problems: 0 }
  const git = (...args) => system.git(top, args)
  const full = (rev) => {
    const ran = git('rev-parse', '--verify', '--quiet', `${rev}^{commit}`)
    return ran.status === 0 ? ran.stdout.trim() : null
  }
  const [baseId, headId] = [full(base), full(head)]
  const map = baseId === null || headId === null ? { why: 'no such revision' } : findMap({ top, base: baseId, head: headId, maxCommits }, system)
  if (map.dir === undefined) return { lines: [NOT_CHECKED], problems: 1 }
  const changed = listedPaths(found.text)
  const lines = []
  try {
    for (const file of mapFiles(map.dir)) {
      if (statSync(file).size > MAX_READ) continue
      const text = readFileSync(file, 'utf8')
      const name = relative(map.dir, file).split(sep).join('/')
      for (const path of changed.filter((p) => holdsPath(text, p))) {
        lines.push(`SCREENS NONE ${show(story)} says none, but the check ${show(name)} reads ${show(path)}`)
      }
    }
  } catch {
    return { lines: [NOT_CHECKED], problems: 1 }
  }
  if (lines.length === 0) lines.push(`screens-none: no browser check reads a changed file of ${show(story)}`)
  return { lines, problems: lines[0].startsWith('SCREENS NONE') ? lines.length : 0 }
}

function main(argv) {
  const fail = (message) => {
    console.error(`screen-collision: ${show(message)}`)
    console.error(USAGE)
    return 2
  }
  const [command, ...rest] = argv
  const opts = {}
  const positional = []
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]
    if (['--epic', '--story', '--base', '--head', '--max-commits', '--id'].includes(a)) {
      if (i + 1 >= rest.length) return fail(`${a} needs a value`)
      opts[a.slice(2)] = rest[++i]
    } else if (a.startsWith('-')) return fail(`unknown option ${a}`)
    else positional.push(a)
  }
  const idSource = opts.id ?? '\\d+\\.\\d+[a-z]?'
  try {
    new RegExp(idSource)
  } catch {
    return fail(`--id is not a valid regular expression: ${idSource}`)
  }
  let result
  try {
    if (command === 'screens') {
      if (positional.length !== 1) return fail('screens needs one epic folder')
      result = screensCheck(positional[0], idSource)
    } else if (command === 'none') {
      if (!opts.epic || !opts.story) return fail('none needs --epic and --story')
      const maxCommits = opts['max-commits'] === undefined ? undefined : Number(opts['max-commits'])
      if (maxCommits !== undefined && !Number.isInteger(maxCommits)) return fail('--max-commits is a whole number')
      result = screensNone({ epic: opts.epic, story: opts.story, base: opts.base, head: opts.head, maxCommits, idSource })
    } else return fail('the command is screens or none')
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error))
  }
  for (const l of result.lines) console.log(l)
  if (result.lines.length === 1 && result.lines[0] === NOT_CHECKED) return 3
  return result.problems === 0 ? 0 : 1
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) process.exit(main(process.argv.slice(2)))
