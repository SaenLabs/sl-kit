// skips-by-platform.mjs: the tests a repo skips, and the failures it knows, on one platform only (kit 1.9.8, story
// 119.16). A test that cannot run on a Mac, or a failure that only a Mac shows, is listed once for the repo, in
// `.saen/skips-by-platform.json`, instead of in every epic's skips-allowed.json or the known-failures register.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, opt-in.mjs, rules-198.mjs and run-ledger.mjs. It starts git only, from a list of arguments.
// It changes nothing, and importing it runs nothing. No function here throws.
//
// THE FILE is `.saen/skips-by-platform.json` as committed on the default refs only: every one of origin/HEAD's target,
// origin/main and origin/master that resolves; local main or master only when none resolves. The branch, the index
// and the work tree are never read, so a branch cannot allow its own skips. Each ref's file is read; the lists are
// the union over the refs; one ref's file in error is an error. Strict JSON (UTF-8, no key twice in one object):
//   { "v": 1, "darwin": [...], "linux": [...], "win32": [...], "known": { "darwin": [...], "linux": [...], "win32": [...] } }
// each key but v optional, no other key. A skip item is exactly { "check", "test", "reason" } as skips-allowed.json's
// (skipped-tests.mjs): check and test as commands.skipList prints them, matched exactly. A known item is exactly
// { "check", "line", "reason" }, `line` the exact failure line as known-failures.json's, compared as a whole string.
// reason 10 to 300 characters, no control character; no pair twice in a list; at most 500 items a list; at most
// 256 KiB; a regular file, not a link. Missing on every ref: empty lists.
//
// Exports:
//   platformAllowed(top, platform, system) -> { allowed: [{ check, test, reason }] } or { error }
//   platformKnown(top, platform, system)   -> { known: [{ check, line, reason }] } or { error }
//   skipsByPlatform({ top, commit, epic, not }, system) -> { not, lines, refused }: for skipped-tests.mjs judge. `not`
//     the skips the epic's list does not allow; those the platform list allows leave it, each with the line
//     `skipped: <check> <test> allowed (platform <name>: <reason>)`. A file in error: under the 1.9.8 rules for the
//     epic (rules-198.mjs rules198 at `commit`) `refused` is its error; under the 1.9.7 rules `refused` is null, the
//     line is the note `platform skips not read: <error>` and nothing is allowed.
//   platformKnownStep({ top, unmatched }, system) -> { unmatched, lines, refused }: the same for known-failures.mjs
//     check (no epic: the repo's adoption decides, as full-run-rule.mjs NO_EPIC); a failure line the platform's known
//     list holds for its check passes, with `known (platform <name>: <reason>)`.
//   platformRelease(top, system) -> { lines, refused }: known-failures.mjs release lists every platform's known items
//     under `platform known: <n>`.
// system: { git(top, args) -> { status, stdout } (bytes or text), platform, rules198 }, each optional; tests pass their own.
import { spawnSync } from 'node:child_process'
import { gitEnv, SAFE_GIT } from './opt-in.mjs'
import { rules198 } from './rules-198.mjs'
import { safeText } from './run-ledger.mjs'

const FILE = '.saen/skips-by-platform.json'
const PLATFORMS = Object.freeze(['darwin', 'linux', 'win32'])
const NO_EPIC = '0-no-epic' // as full-run-rule.mjs: judged by the repo's adoption of 1.9.8
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const MAX_BYTES = 256 * 1024
const MAX_ITEMS = 500
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/
// eslint-disable-next-line no-control-regex
const CONTROL_BUT_TAB = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const utf8 = (bytes) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
const text = (r) => Buffer.from(r.stdout ?? '').toString('utf8').trim()
const oneLine = (value) => safeText(String(value)).slice(0, 300)

/** git in `top`, from a list of arguments: { status, stdout } (bytes; status null when it could not run). */
const SYSTEM = Object.freeze({
  git: (top, args) => {
    const ran = spawnSync('git', ['--no-replace-objects', '--literal-pathspecs', ...SAFE_GIT, ...args], {
      cwd: top, env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }),
      maxBuffer: 4 * MAX_BYTES, stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000,
    })
    return { status: ran.error ? null : ran.status, stdout: ran.stdout ?? Buffer.alloc(0) }
  },
})
const gitOf = (system) => system?.git ?? SYSTEM.git

/** The commits of the default refs (THE FILE above). */
function defaultCommits(top, git) {
  const head = git(top, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'])
  const named = head.status === 0 && /^refs\/remotes\/origin\/\S+$/.test(text(head)) ? [text(head)] : []
  const resolved = (refs) => [...new Set(refs)].flatMap((ref) => {
    const r = git(top, ['rev-parse', '--verify', '-q', `${ref}^{commit}`])
    return r.status === 0 && COMMIT.test(text(r)) ? [text(r)] : []
  })
  const remote = resolved([...named, 'refs/remotes/origin/main', 'refs/remotes/origin/master'])
  return [...new Set(remote.length > 0 ? remote : resolved(['refs/heads/main', 'refs/heads/master']))]
}

/** The first key that is in one object twice, or null; `json` is valid JSON (as skipped-tests.mjs reads it). */
function repeatedKey(json) {
  const open = []
  for (const [token, colon] of json.matchAll(/"[^"\\]*(?:\\.[^"\\]*)*"(\s*:)?|[{}[\]]/g)) {
    if (token === '{' || token === '[') open.push(new Set())
    else if (token === '}' || token === ']') open.pop()
    else if (colon) {
      const key = JSON.parse(token.slice(0, -colon.length))
      if (open.at(-1).has(key)) return key
      open.at(-1).add(key)
    }
  }
  return null
}

/** The file's bytes at one commit: { bytes }, { missing: true } or { error }. */
function blobAt(top, commit, git) {
  const where = `at ${commit.slice(0, 12)}`
  const listed = git(top, ['ls-tree', '-z', '-l', '--full-tree', commit, '--', FILE])
  if (listed.status !== 0) return { error: `git cannot read it ${where}` }
  const line = Buffer.from(listed.stdout).toString('utf8')
  if (line === '') return { missing: true }
  const match = /^(\d{6}) (\w+) ([0-9a-f]{40,64}) +(\d+|-)\t([^\0]*)\0$/.exec(line)
  if (match === null || match[5] !== FILE) return { error: `git cannot read it ${where}` }
  if (match[1] === '120000') return { error: `it is a link ${where}` }
  if (match[2] !== 'blob' || !/^1006[0-7]{2}$/.test(match[1])) return { error: `it is not a regular file ${where}` }
  if (Number(match[4]) > MAX_BYTES) return { error: `it is over ${MAX_BYTES / 1024} KiB ${where}` }
  const blob = git(top, ['cat-file', 'blob', match[3]])
  return blob.status === 0 ? { bytes: Buffer.from(blob.stdout) } : { error: `git cannot read it ${where}` }
}

/** One list of the file: [{ check, <second>, reason }] or { error }. */
function listOf(value, where, second) {
  if (!Array.isArray(value)) return { error: `${where} is not a list` }
  if (value.length > MAX_ITEMS) return { error: `${where} has more than ${MAX_ITEMS} items` }
  const seen = new Set()
  const out = []
  for (const [at, item] of value.entries()) {
    const name = `${where} item ${at + 1}`
    const keys = ['check', second, 'reason']
    if (!isObject(item) || Object.keys(item).length !== 3 || !keys.every((key) => Object.hasOwn(item, key))) {
      return { error: `${name} is not { "check", "${second}", "reason" }` }
    }
    const { check, reason } = item
    const other = item[second]
    if (typeof check !== 'string' || check.trim() === '' || CONTROL.test(check)) return { error: `${name}: a bad check` }
    const bad = typeof other !== 'string' || other.trim() === '' || CONTROL_BUT_TAB.test(other) ||
      (second === 'line' && /^[\s*]*$/.test(other))
    if (bad) return { error: `${name}: a bad ${second}` }
    if (typeof reason !== 'string' || [...reason].length < 10 || [...reason].length > 300 || CONTROL.test(reason)) {
      return { error: `${name}: the reason must be 10 to 300 characters, with no control character` }
    }
    const pair = `${check}\t${other}`
    if (seen.has(pair)) return { error: `${name}: the pair is in the list twice` }
    seen.add(pair)
    out.push({ check, [second]: other, reason })
  }
  return out
}

/** One ref's file, checked: { skips: { platform: [...] }, known: { platform: [...] } } or { error }. */
function parse(bytes) {
  let json
  let value
  try {
    json = utf8(bytes)
    value = JSON.parse(json)
  } catch {
    return { error: 'not strict JSON' }
  }
  const repeated = repeatedKey(json)
  if (repeated !== null) return { error: `the key "${oneLine(repeated).slice(0, 60)}" is in one object twice` }
  if (!isObject(value) || value.v !== 1) return { error: 'not an object with "v": 1' }
  const extra = Object.keys(value).find((key) => key !== 'v' && key !== 'known' && !PLATFORMS.includes(key))
  if (extra !== undefined) return { error: `the key "${oneLine(extra).slice(0, 60)}" is not one of v, ${PLATFORMS.join(', ')}, known` }
  if (Object.hasOwn(value, 'known') && !isObject(value.known)) return { error: 'known is not an object' }
  const known = value.known ?? {}
  const odd = Object.keys(known).find((key) => !PLATFORMS.includes(key))
  if (odd !== undefined) return { error: `the key known."${oneLine(odd).slice(0, 60)}" is not one of ${PLATFORMS.join(', ')}` }
  const out = { skips: {}, known: {} }
  for (const platform of PLATFORMS) {
    const skips = Object.hasOwn(value, platform) ? listOf(value[platform], platform, 'test') : []
    if (skips.error !== undefined) return skips
    const lines = Object.hasOwn(known, platform) ? listOf(known[platform], `known.${platform}`, 'line') : []
    if (lines.error !== undefined) return lines
    out.skips[platform] = skips
    out.known[platform] = lines
  }
  return out
}

/** The file over the default refs: { skips, known } (each platform's union) or { error }. */
function readFile(top, system) {
  try {
    const git = gitOf(system)
    const out = { skips: {}, known: {} }
    for (const platform of PLATFORMS) [out.skips[platform], out.known[platform]] = [new Map(), new Map()]
    for (const commit of defaultCommits(top, git)) {
      const found = blobAt(top, commit, git)
      if (found.missing) continue
      const file = found.error === undefined ? parse(found.bytes) : found
      if (file.error !== undefined) return { error: `${FILE}: ${file.error}${found.error === undefined ? ` at ${commit.slice(0, 12)}` : ''}` }
      for (const platform of PLATFORMS) {
        for (const item of file.skips[platform]) out.skips[platform].set(`${item.check}\t${item.test}`, item)
        for (const item of file.known[platform]) out.known[platform].set(`${item.check}\t${item.line}`, item)
      }
    }
    return out
  } catch (error) {
    return { error: `${FILE}: ${oneLine(error instanceof Error ? error.message : error)}` }
  }
}

/** The skips the default refs allow on `platform`: { allowed } or { error }. */
export function platformAllowed(top, platform, system = SYSTEM) {
  const file = readFile(top, system)
  if (file.error !== undefined) return { error: file.error }
  return { allowed: PLATFORMS.includes(platform) ? [...file.skips[platform].values()] : [] }
}

/** The failures the default refs know on `platform`: { known } or { error }. */
export function platformKnown(top, platform, system = SYSTEM) {
  const file = readFile(top, system)
  if (file.error !== undefined) return { error: file.error }
  return { known: PLATFORMS.includes(platform) ? [...file.known[platform].values()] : [] }
}

/** A file in error: { refused } under the 1.9.8 rules, else the note and nothing allowed. */
function inError(top, epic, tip, error, system) {
  const strict = (system?.rules198 ?? rules198)(top, epic, tip)
  return strict ? { refused: oneLine(error), lines: [] } : { refused: null, lines: [`platform skips not read: ${oneLine(error)}`] }
}

/** For skipped-tests.mjs judge: see the top of this file. */
export function skipsByPlatform({ top, commit, epic, not }, system = SYSTEM) {
  if (not.length === 0) return { not, lines: [], refused: null }
  const platform = system?.platform ?? process.platform
  const found = platformAllowed(top, platform, system)
  const tip = typeof commit === 'string' && COMMIT.test(commit) ? commit : 'HEAD'
  if (found.error !== undefined) return { not, ...inError(top, typeof epic === 'string' ? epic : NO_EPIC, tip, found.error, system) }
  const allowed = new Map(found.allowed.map((item) => [`${item.check}\t${item.test}`, item]))
  const lines = []
  const left = not.filter(({ check, test }) => {
    const item = allowed.get(`${check}\t${test}`)
    if (item !== undefined) lines.push(`skipped: ${safeText(check)} ${safeText(test)} allowed (platform ${platform}: ${oneLine(item.reason)})`)
    return item === undefined
  })
  return { not: left, lines, refused: null }
}

/** For known-failures.mjs check: see the top of this file. */
export function platformKnownStep({ top, unmatched }, system = SYSTEM) {
  if (unmatched.length === 0) return { unmatched, lines: [], refused: null }
  const platform = system?.platform ?? process.platform
  const found = platformKnown(top, platform, system)
  if (found.error !== undefined) return { unmatched, ...inError(top, NO_EPIC, 'HEAD', found.error, system) }
  const known = new Map(found.known.map((item) => [`${item.check}\t${item.line}`, item]))
  const lines = []
  const left = unmatched.filter(({ check, line }) => {
    const item = known.get(`${check}\t${line}`)
    if (item !== undefined) lines.push(`${safeText(check)}: ${safeText(line)}: known (platform ${platform}: ${oneLine(item.reason)})`)
    return item === undefined
  })
  return { unmatched: left, lines, refused: null }
}

/** For known-failures.mjs release: every platform's known items, under `platform known: <n>`. */
export function platformRelease(top, system = SYSTEM) {
  const file = readFile(top, system)
  if (file.error !== undefined) return inError(top, NO_EPIC, 'HEAD', file.error, system)
  const items = PLATFORMS.flatMap((platform) => [...file.known[platform].values()].map((item) => ({ platform, ...item })))
  if (items.length === 0) return { refused: null, lines: [] }
  const lines = items.map(({ platform, check, line, reason }) =>
    `platform known: ${platform}: ${safeText(check)}: ${safeText(line)} (${oneLine(reason)})`)
  return { refused: null, lines: [`platform known: ${items.length}`, ...lines] }
}
