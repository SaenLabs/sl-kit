#!/usr/bin/env node
// story-scope.mjs: the scope check at READY. It sorts every path a story's branch changed into three groups: listed
// in the story's `## Files`, a companion (a file that always comes along with a change), or outside.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and git only, and it changes nothing.
//
//   node .saen/story-scope.mjs --story <story file> --base <ref>
//
// It prints one line per changed path, the listed ones first, then the companions, then the rest, each group in
// path order: `listed: <path>`, `companion: <path> (<why>)`, `outside: <path>`; then `result: nothing outside (L
// listed, C companion)` or `result: K outside (L listed, C companion)`.
//
// Exit codes: 0 nothing outside; 1 a path is outside; 2 bad arguments, a story file that cannot be read or has no
// `## Files` section, a base that is no commit, a repo or a diff that cannot be read, or the script was not started
// from its file but as a folder, through stdin or with -e.
//
// THE CHANGED PATHS are those of `git diff --name-status --no-renames <merge base> HEAD`, where the merge base is the
// one of HEAD and the base: a commit the base branch gained later is not the story's. Only commits count: a change that
// is not committed is not read. A rename is a deletion and an addition, so both paths are placed (a file moved into a
// companion folder never hides its deletion); a deleted file by its path.
//
// LISTED. `## Files` is read as collision-check.mjs reads it (that script reads its arguments when it is loaded, so
// its parser cannot be imported; these are its rules): the list items of the section (a line starting `- `, with
// its indented continuation lines), or each paragraph line when it has no list item; an item starting `Read only`
// or `Not` is skipped; a path is a backticked span without spaces outside every parenthesis; `{a,b}` is expanded; a
// span with no `/` and no `.` is not a path; a trailing `:N` or `:N-M` is dropped. A path is listed when it is an
// entry, starts with an entry that ends in `/` (a folder), or fits an entry that holds a `*` as a path pattern of
// opt-in.mjs (matchesPath: `**` is any number of folders, `*` any text inside one; letter case does not count). An
// entry with a `*` that is no good path pattern (it holds `?`, `[` or `{`) fits nothing, and one line says so.
//
// COMPANIONS (BATCHES.md of kit 1.7.0, "Contracts added for In scope 12"), matched with matchesPath as well, each
// pattern anchored at the top folder:
//   `tests/fixtures/**`        a test fixture
//   `**/__snapshots__/**`      a test snapshot
//   `**/size-budget.json`      a size-budget row
//   `**/*.lock.json`           a generated lock file
//   `**/kit-hashes.json`       a generated hash file
//   `package-lock.json`        a generated lock file
//   `pnpm-lock.yaml`           a generated lock file
//   `kit/kit.json`             a manifest entry for a new file, only when the file is valid JSON at the merge base
//                              and at HEAD, and the only change is at least one entry added to a `files` list (one
//                              that was not in that list); an entry removed, changed or moved, any other key or
//                              value changed, or a change of layout only, makes it outside
//   `story.companions`         the repo's own patterns, a list of 1 to 64 path patterns in `.saen/process.json`
//                              (opt-in.mjs checks them). They are read from the merge base's committed copy, so a
//                              branch cannot widen its own scope; settings in error there are named in one line, and
//                              only the patterns above count. The reason is `story.companions: <pattern>`
// A path that is listed is listed, even when it is also a companion.
//
// WHICH REPO. opt-in.mjs's openRepo chooses it from the working folder; every git command runs in its top folder
// with SAFE_GIT and gitEnv, with no replace refs, hooks or external diff. The story file is read from disk (a regular
// file of at most 1 MiB, UTF-8). Every printed value has its control characters and direction marks escaped.
//
// Importing this file runs nothing. It exports SYSTEM, main, COMPANIONS, filesEntries and onlyAddsFiles, for its
// tests; a test passes its own system to main, nothing else can swap it.
import { spawnSync } from 'node:child_process'
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, isAbsolute, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { gitEnv, matchesPath, openRepo, pathPatternProblem, readCommitSettings, SAFE_GIT } from './opt-in.mjs'
import { safeText } from './run-ledger.mjs'

const NAME = 'story-scope'
const USAGE = 'usage: node .saen/story-scope.mjs --story <story file> --base <ref>'
const MAX_STORY = 1024 * 1024
const GIT_TIMEOUT_MS = 60_000
const MAX_GIT_BYTES = 64 * 1024 * 1024
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
// a branch, tag or commit name, and ~ ^ @ for a relative one: nothing a shell or git would read as an option
const BASE = /^[A-Za-z0-9._/~^@-]{1,256}$/
const MANIFEST = 'kit/kit.json'

/** The kit's companion patterns, each with its reason (COMPANIONS at the top of this file). */
export const COMPANIONS = Object.freeze([
  ['tests/fixtures/**', 'a test fixture'],
  ['**/__snapshots__/**', 'a test snapshot'],
  ['**/size-budget.json', 'a size-budget row'],
  ['**/*.lock.json', 'a generated lock file'],
  ['**/kit-hashes.json', 'a generated hash file'],
  ['package-lock.json', 'a generated lock file'],
  ['pnpm-lock.yaml', 'a generated lock file'],
])
const MANIFEST_WHY = 'a manifest entry for a new file'

/** Everything this script asks of the system besides git and its files. A test passes its own to main. */
export const SYSTEM = Object.freeze({
  cwd: () => process.cwd(),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
})

class CannotCheck extends Error {}
const cannot = (why) => {
  throw new CannotCheck(why)
}

// ── reading the story's ## Files (collision-check.mjs's rules) ────────────────

/** `a/{x,y}.ts` → `a/x.ts`, `a/y.ts` (each brace group in turn). */
function expand(path) {
  const m = /\{([^{}]*)\}/.exec(path)
  if (!m) return [path]
  return m[1].split(',').flatMap((part) => expand(path.slice(0, m.index) + part + path.slice(m.index + m[0].length)))
}

/** The items of `## Files`, or null when the story has no such section. */
function fileItems(lines) {
  const start = lines.findIndex((l) => /^## Files\s*$/.test(l))
  if (start === -1) return null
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

/** The entries of a story's `## Files`, in order, once each; null when it has no such section. */
export function filesEntries(text) {
  const items = fileItems(text.split(/\r?\n/))
  if (items === null) return null
  const entries = []
  for (const item of items) {
    const itemText = item.text.trim()
    if (/^(Read only|Not)\b/i.test(itemText)) continue
    for (const raw of spansOutsideParentheses(itemText)) {
      if (/\s/.test(raw) || raw === '') continue
      const span = raw.replace(/:\d+(-\d+)?$/, '')
      if (!span.includes('/') && !span.includes('.')) continue
      for (const path of expand(span)) if (!entries.includes(path)) entries.push(path)
    }
  }
  return entries
}

/** True when `path` is listed by `entry` (LISTED at the top of this file). */
function lists(entry, path) {
  if (entry.includes('*')) return matchesPath(entry, path)
  if (entry.endsWith('/')) return path.startsWith(entry)
  return entry === path
}

// ── kit/kit.json ─────────────────────────────────────────────────────────────

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * The number of entries `head` adds to `files` lists of `base` when that is its only change (each base list kept in
 * order, each added entry new to its list); -1 when anything else changed.
 */
export function onlyAddsFiles(base, head) {
  const walk = (a, b, key) => {
    if (key === 'files' && Array.isArray(a) && Array.isArray(b) && a.every((x) => typeof x === 'string') && b.every((x) => typeof x === 'string')) {
      let i = 0
      let added = 0
      for (const entry of b) {
        if (i < a.length && entry === a[i]) i++
        else if (a.includes(entry) || b.indexOf(entry) !== b.lastIndexOf(entry)) return -1
        else added++
      }
      return i === a.length ? added : -1
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) return -1
      let added = 0
      for (let i = 0; i < a.length; i++) {
        const n = walk(a[i], b[i], null)
        if (n < 0) return -1
        added += n
      }
      return added
    }
    if (isObject(a) && isObject(b)) {
      const keys = Object.keys(a)
      if (keys.length !== Object.keys(b).length || !keys.every((k) => Object.hasOwn(b, k))) return -1
      let added = 0
      for (const k of keys) {
        const n = walk(a[k], b[k], k)
        if (n < 0) return -1
        added += n
      }
      return added
    }
    return Object.is(a, b) ? 0 : -1
  }
  return walk(base, head, null)
}

// ── git ──────────────────────────────────────────────────────────────────────

/** Runs git in `top` with SAFE_GIT and gitEnv: { ok, stdout }. */
function git(top, args) {
  const ran = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: top,
    env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }),
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: MAX_GIT_BYTES,
    shell: false,
  })
  return { ok: !ran.error && ran.status === 0, stdout: ran.stdout ?? Buffer.alloc(0) }
}

/** The full id of the commit `name` names, or null. */
function commitOf(top, name) {
  const ran = git(top, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`])
  const id = ran.ok ? ran.stdout.toString('latin1').trim() : ''
  return COMMIT.test(id) ? id : null
}

/** The paths changed between two commits: a rename as its two paths (--no-renames). */
function changedPaths(top, from, to) {
  const ran = git(top, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--name-status', '-z', '--no-renames', from, to, '--'])
  if (!ran.ok) cannot('git cannot list the changed paths')
  const fields = ran.stdout.toString('utf8').split('\0')
  if (fields.pop() !== '') cannot('git listed the changed paths in a form this script does not read')
  const paths = []
  for (let i = 0; i < fields.length; ) {
    const status = fields[i]
    const two = /^[RC]\d*$/.test(status)
    const path = fields[i + (two ? 2 : 1)]
    if (!/^[ACDMRTUX]\d*$/.test(status) || typeof path !== 'string' || path === '') cannot('git listed a changed path this script does not read')
    paths.push(path)
    i += two ? 3 : 2
  }
  return [...new Set(paths)].sort()
}

/** The JSON value of `path` at `commit`, or undefined when it is not there or not JSON. */
function jsonAt(top, commit, path) {
  const ran = git(top, ['cat-file', 'blob', `${commit}:${path}`])
  if (!ran.ok) return undefined
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(ran.stdout))
  } catch {
    return undefined
  }
}

/** True when kit/kit.json at `head` only adds `files` entries to its copy at `base` (and its text changed). */
function manifestOnlyAdds(top, base, head) {
  const before = jsonAt(top, base, MANIFEST)
  const after = jsonAt(top, head, MANIFEST)
  if (before === undefined || after === undefined) return false
  return onlyAddsFiles(before, after) > 0
}

// ── the story file ───────────────────────────────────────────────────────────

function readStory(path) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > MAX_STORY) cannot(`the story file is not a regular file of at most ${MAX_STORY} bytes`)
    return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(fd))
  } catch (error) {
    if (error instanceof CannotCheck) throw error
    cannot('the story file cannot be read as UTF-8 text')
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

// ── the command line ─────────────────────────────────────────────────────────

/** { story, base } from the arguments, or null when they are not exactly --story <file> --base <ref>. */
function parse(args) {
  const found = {}
  for (let i = 0; i < args.length; i += 2) {
    const key = { '--story': 'story', '--base': 'base' }[args[i]]
    if (key === undefined || Object.hasOwn(found, key) || i + 1 >= args.length) return null
    found[key] = args[i + 1]
  }
  if (typeof found.story !== 'string' || found.story === '' || typeof found.base !== 'string') return null
  if (!BASE.test(found.base) || found.base.startsWith('-')) return null
  return found
}

/** Sorts the changed paths and prints them. Returns the exit code. */
function check(system, asked) {
  const { ok, error, top } = openRepo(system.cwd())
  if (ok !== true || typeof top !== 'string') cannot(error || 'the repo cannot be read')
  const entries = filesEntries(readStory(resolve(system.cwd(), asked.story)))
  if (entries === null) cannot('the story file has no ## Files section, so its scope cannot be checked')
  for (const entry of entries) {
    if (entry.includes('*') && pathPatternProblem(entry) !== null) {
      system.err(`${NAME}: ${safeText(entry)} in ## Files is not a path pattern this script can match, so it lists nothing\n`)
    }
  }
  const base = commitOf(top, asked.base)
  if (base === null) cannot(`${asked.base} is not a commit in this repo`)
  const head = commitOf(top, 'HEAD')
  if (head === null) cannot('git cannot read HEAD')
  const merged = git(top, ['merge-base', base, head])
  const mergeBase = merged.ok ? merged.stdout.toString('latin1').trim() : ''
  if (!COMMIT.test(mergeBase)) cannot(`HEAD and ${asked.base} have no merge base`)

  const settings = readCommitSettings(mergeBase, top)
  const own = settings.ok === true ? settings.settings.story.companions : []
  if (settings.ok !== true) {
    system.err(`${NAME}: the settings at the base are in error, so story.companions is not read: ${settings.errors.join('; ')}\n`)
  }
  const groups = { listed: [], companion: [], outside: [] }
  for (const path of changedPaths(top, mergeBase, head)) {
    if (entries.some((entry) => lists(entry, path))) {
      groups.listed.push(`listed: ${safeText(path)}`)
      continue
    }
    let why = COMPANIONS.find(([pattern]) => matchesPath(pattern, path))?.[1]
    if (why === undefined && path === MANIFEST && manifestOnlyAdds(top, mergeBase, head)) why = MANIFEST_WHY
    if (why === undefined) {
      const pattern = own.find((p) => matchesPath(p, path))
      if (pattern !== undefined) why = `story.companions: ${pattern}`
    }
    if (why === undefined) groups.outside.push(`outside: ${safeText(path)}`)
    else groups.companion.push(`companion: ${safeText(path)} (${safeText(why)})`)
  }
  for (const line of [...groups.listed, ...groups.companion, ...groups.outside]) system.out(`${line}\n`)
  const counts = `(${groups.listed.length} listed, ${groups.companion.length} companion)`
  if (groups.outside.length === 0) {
    system.out(`result: nothing outside ${counts}\n`)
    return 0
  }
  system.out(`result: ${groups.outside.length} outside ${counts}\n`)
  return 1
}

/** Returns the exit code. A test passes its own system; the command line cannot. */
export async function main(args, system = SYSTEM) {
  const asked = parse(args)
  if (asked === null) {
    system.err(`${NAME}: the arguments are missing, unknown or badly shaped\n${USAGE}\n`)
    return 2
  }
  try {
    return check(system, asked)
  } catch (error) {
    if (error instanceof CannotCheck) system.err(`${NAME}: ${safeText(error.message)}\n`)
    else system.err(`${NAME}: an error: ${safeText(error instanceof Error ? error.message : String(error))}\n`)
    return 2
  }
}

/**
 * How node started this script: 'file' from its file, also through a symbolic link; 'text' when node was given
 * its text, through stdin or with -e; 'search' when node had to look for it (`node <folder>`, or `node x` for
 * x.js); null when it was not started but imported. (As in local-gate.mjs.)
 */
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
