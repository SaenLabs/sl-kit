#!/usr/bin/env node
// size-check.mjs: the file-size limit as a check. Every tracked source and test file may have at most
// `sizeLimit.lines` lines; the files that are over it today sit on a baseline that can only shrink.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and git only. It changes nothing, except `baseline --write`, which writes the one baseline file.
//
//   node .saen/size-check.mjs check [--base <ref>]     lists what is over the limit (see THE CHECK)
//   node .saen/size-check.mjs baseline --write         writes today's oversized files to the baseline (see THE BASELINE)
//
// Exit codes: 0 nothing over the limit (or the check is off); 1 at least one finding; 2 bad arguments, a base that is
// no commit, a repo, a file or a baseline that cannot be read, or the script was not started from its file but as a
// folder, through stdin or with -e; 3 the settings are in error, or the system is not Linux or macOS.
//
// THE SETTINGS (opt-in.mjs), read from the work tree's `.saen/process.json`; local-gate.mjs hands over HEAD's copy:
//   sizeLimit.lines     the most lines a checked file may have; null (the default): the check is off, and the one line
//                       `size-check: off` is printed
//   sizeLimit.warnAt    the share of `lines` at which a file is warned about (default 0.9)
//   sizeLimit.include   path patterns of the files checked (opt-in.mjs's path patterns); a `{a,b}` group of 2 or more
//                       names stands for each of them, so `**/*.{js,py}` is `**/*.js` and `**/*.py` (default: source
//                       files of the usual web stacks, which no lock file, data file or Markdown file fits)
//   sizeLimit.baseline  the baseline file (default `.saen/size-baseline.json`)
//
// THE CHECK. The files are the tracked ones (`git ls-files`) that fit an include pattern, read from the work tree; a
// tracked file that is gone from it, and anything that is not a regular file (a link is never followed), is skipped.
// The lines of a file are its line breaks, and a last line with no break counts too. It prints, findings first, then
// notes and warnings, each group in path order; the findings are the exit code:
//   size-check: <path> has <n> lines (limit <v>)      over the limit and not on the baseline: finding
//   size-check: baseline grew: <path>                 finding: the file is listed and has more lines than its entry,
//                                                     or, with --base, the entry is new or its number is higher
//                                                     than in the base's baseline
//   size-check: baseline can shrink: <path> has <n> lines, write <n>
//                                                     a listed file that shrank (or, `, under the limit; remove it`)
//   size-check: note: <path> is in the baseline but is not a checked file; it is dropped
//                                                     a listed path that is gone, not tracked or no longer fits
//                                                     include: it is ignored, not a failure
//   size-check: warning: <path> has <n> lines         at warnAt x lines or more, up to the limit; the exit code is unchanged
//   size-check: ok (<k> files checked, limit <v>)     the last line when there is no finding
// A file on the baseline passes while it has no more lines than its entry. --base <ref> compares the baseline file with
// the copy at the merge base of <ref> and HEAD (a base that has no baseline file: the baseline is new, a repo turning
// the check on, and nothing is compared). Without --base, `baseline grew` means only that a listed file has more lines
// than its entry. The limit and the include patterns are in `.saen/process.json`, a rule file whose change is seen in
// the diff and by review-tier.mjs.
//
// THE BASELINE is a JSON object `{"<path>": <lines>}`, each value a whole number from 1; a file that is not that
// (or a base copy that is not) is exit 2. A missing file is an empty baseline. `baseline --write` replaces it with
// today's files over the limit, sorted by path, written to a temporary file in the same folder and renamed (a link
// at the baseline's path, or a baseline folder that leaves the repo, is refused). Run it once, to turn the check on,
// or after files shrank; a number it would raise shows as `baseline grew` against the base.
//
// WHICH REPO. opt-in.mjs's openRepo chooses it from the working folder; every git command runs in its top folder with
// SAFE_GIT and gitEnv, with no replace refs, hooks or external diff. Every printed path has its control characters and
// direction marks escaped.
//
// THE PUSH. local-gate.mjs runs sizeCheck once for each commit a push sends, with `commit` set: the files and the
// baseline are then that commit's blobs (regular files only), never the work tree, so an edit that is not committed
// cannot pass a push, and a pushed ref that is not HEAD is the one measured.
//
// Importing this file runs nothing. It exports SYSTEM, main, expandGroups and sizeCheck (which local-gate.mjs runs on
// a push, with HEAD's settings), for its tests; a test passes its own system to main, nothing else can swap it.
import { spawnSync } from 'node:child_process'
import { chmodSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { gitEnv, matchesPath, openRepo, readWorkTreeSettings, SAFE_GIT } from './opt-in.mjs'
import { safeText } from './run-ledger.mjs'

const NAME = 'size-check'
const USAGE = ['usage: node .saen/size-check.mjs check [--base <ref>]', '       node .saen/size-check.mjs baseline --write'].join('\n')
const GIT_TIMEOUT_MS = 60_000
const MAX_GIT_BYTES = 64 * 1024 * 1024
const MAX_BASELINE = 1024 * 1024
const MAX_FORMS = 64
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
// a branch, tag or commit name, and ~ ^ @ for a relative one: nothing a shell or git would read as an option
const BASE = /^[A-Za-z0-9._/~^@-]{1,256}$/

/** Everything this script asks of the system besides git and its files. A test passes its own to main. */
export const SYSTEM = Object.freeze({
  platform: process.platform,
  cwd: () => process.cwd(),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
})

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isBase = (base) => typeof base === 'string' && BASE.test(base) && !base.startsWith('-')
const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)

class CannotCheck extends Error {
  constructor(code, why) {
    super(why)
    this.code = code
  }
}
const cannot = (why, code = 2) => {
  throw new CannotCheck(code, why)
}

// ── patterns and lines ───────────────────────────────────────────────────────

/** The patterns a pattern with `{a,b}` groups stands for (opt-in.mjs checks the groups; a pattern it would refuse stays as it is). */
export function expandGroups(pattern) {
  let forms = ['']
  for (const [i, part] of pattern.split(/(\{[^{}]*\})/).entries()) {
    const names = i % 2 === 0 ? [part] : part.slice(1, -1).split(',')
    forms = forms.flatMap((form) => names.map((name) => form + name))
    if (forms.length > MAX_FORMS) return [pattern]
  }
  return forms
}

/** The lines of a file's bytes: its line breaks, and a last line with no break. */
function countLines(bytes) {
  let lines = 0
  for (let i = bytes.indexOf(10); i !== -1; i = bytes.indexOf(10, i + 1)) lines += 1
  return bytes.length > 0 && bytes[bytes.length - 1] !== 10 ? lines + 1 : lines
}

// ── git ──────────────────────────────────────────────────────────────────────

/** Runs git in `top` with SAFE_GIT and gitEnv: { ok, stdout }. `input` is its stdin; `maxBuffer` its output's cap. */
function git(top, args, { input, maxBuffer = MAX_GIT_BYTES } = {}) {
  const ran = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: top,
    env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }),
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    input,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer,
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

/** The merge base of `base` and `tip` (HEAD), as a commit id. */
function mergeBaseOf(top, base, tip = 'HEAD') {
  const baseId = commitOf(top, base)
  if (baseId === null) cannot(`${base} is not a commit in this repo`)
  const head = commitOf(top, tip)
  if (head === null) cannot(`git cannot read ${tip}`)
  const merged = git(top, ['merge-base', baseId, head])
  const id = merged.ok ? merged.stdout.toString('latin1').trim() : ''
  if (!COMMIT.test(id)) cannot(`HEAD and ${base} have no merge base`)
  return id
}

// ── the files and the baseline ───────────────────────────────────────────────

/** The tracked files that fit sizeLimit.include, with their lines, in path order: a Map. */
function measured(top, sizeLimit) {
  const listed = git(top, ['ls-files', '-z'])
  if (!listed.ok) cannot('git cannot list the tracked files')
  const forms = sizeLimit.include.flatMap(expandGroups)
  const found = []
  for (const path of listed.stdout.toString('utf8').split('\0')) {
    if (path === '' || !forms.some((form) => matchesPath(form, path))) continue
    try {
      const full = join(top, path)
      if (!lstatSync(full).isFile()) continue // a link is not followed; a gone file is skipped
      found.push({ path, lines: countLines(readFileSync(full)) })
    } catch {
      // gone from the work tree, or not readable: not counted
    }
  }
  return new Map(found.sort(byPath).map(({ path, lines }) => [path, lines]))
}

/**
 * The files of `commit` that fit sizeLimit.include, with their lines, in path order: a Map. Only regular files
 * (modes 100644 and 100755) count; a link or a submodule is skipped. The blobs are read with `cat-file --batch`, in
 * parts of at most MAX_GIT_BYTES (a larger blob is read alone).
 */
function measuredAt(top, sizeLimit, commit) {
  const listed = git(top, ['ls-tree', '-r', '-l', '-z', '--full-tree', commit])
  if (!listed.ok) cannot(`git cannot list the files of ${commit}`)
  const forms = sizeLimit.include.flatMap(expandGroups)
  const blobs = []
  for (const entry of listed.stdout.toString('utf8').split('\0')) {
    const match = entry.match(/^(100644|100755) blob ([0-9a-f]{40}|[0-9a-f]{64}) +(\d+)\t(.+)$/s)
    if (match === null || !forms.some((form) => matchesPath(form, match[4]))) continue
    blobs.push({ path: match[4], oid: match[2], size: Number(match[3]) })
  }
  const parts = []
  for (const blob of blobs) {
    const last = parts.at(-1)
    if (last !== undefined && last.size + blob.size <= MAX_GIT_BYTES) {
      last.blobs.push(blob)
      last.size += blob.size
    } else parts.push({ blobs: [blob], size: blob.size })
  }
  const found = []
  for (const part of parts) {
    const input = part.blobs.map((blob) => `${blob.oid}\n`).join('')
    const ran = git(top, ['cat-file', '--batch'], { input, maxBuffer: part.size + part.blobs.length * 160 + 1024 })
    if (!ran.ok) cannot(`git cannot read the files of ${commit}`)
    let at = 0
    for (const blob of part.blobs) {
      const header = ran.stdout.indexOf(10, at)
      if (header === -1) cannot(`git cannot read the files of ${commit}`)
      const start = header + 1
      found.push({ path: blob.path, lines: countLines(ran.stdout.subarray(start, start + blob.size)) })
      at = start + blob.size + 1
    }
  }
  return new Map(found.sort(byPath).map(({ path, lines }) => [path, lines]))
}

/** The baseline in a text: a Map of path -> lines. `where` names the file in a refusal. */
function parseBaseline(bytes, where) {
  let value = null
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    // not UTF-8 or not JSON: refused below
  }
  if (!isObject(value) || !Object.values(value).every((n) => Number.isSafeInteger(n) && n >= 1)) {
    cannot(`${safeText(where)} is not a JSON object of file paths and line counts`)
  }
  return new Map(Object.entries(value))
}

/** The work tree's baseline: a Map, empty when the file is not there. */
function readBaseline(top, path) {
  const full = join(top, path)
  let fd
  try {
    if (!lstatSync(full).isFile()) cannot(`${safeText(path)} is not a regular file`)
    fd = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    if (fstatSync(fd).size > MAX_BASELINE) cannot(`${safeText(path)} is larger than ${MAX_BASELINE} bytes`)
    return parseBaseline(readFileSync(fd), path)
  } catch (error) {
    if (error instanceof CannotCheck) throw error
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return new Map()
    return cannot(`${safeText(path)} cannot be read`)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** The baseline at `commit`: a Map, or null when the commit has no such file. `where` names it in a refusal. */
function readBaselineAt(top, commit, path, where = `${path} at the base`) {
  const blob = git(top, ['cat-file', 'blob', `${commit}:${path}`])
  return blob.ok ? parseBaseline(blob.stdout, where) : null
}

// ── the check ────────────────────────────────────────────────────────────────

/**
 * Checks the repo whose top folder is `top`. `sizeLimit` is the settings' sizeLimit and `base` a ref or null.
 * `commit`, a full commit id or null, is the commit to measure: its files and its baseline are read from git, not
 * from the work tree, and --base's merge base is taken with it, not with HEAD (local-gate.mjs passes each pushed commit).
 * Returns { code, findings, notes } (printed lines, the findings first), or { code, error } for 2 and 3.
 */
export function sizeCheck(top, { sizeLimit, base = null, commit = null }) {
  try {
    const limit = sizeLimit.lines
    if (limit === null) return { code: 0, findings: [], notes: [`${NAME}: off`] }
    if (commit !== null && !COMMIT.test(commit)) cannot(`${safeText(String(commit))} is not a full commit id`)
    const files = commit === null ? measured(top, sizeLimit) : measuredAt(top, sizeLimit, commit)
    const listed = commit === null ? readBaseline(top, sizeLimit.baseline) : (readBaselineAt(top, commit, sizeLimit.baseline, sizeLimit.baseline) ?? new Map())
    const findings = []
    const notes = []
    const warnings = []
    const grew = new Set()
    for (const [path, lines] of files) {
      const entry = listed.get(path)
      const shown = safeText(path)
      if (lines > limit) {
        if (entry === undefined) findings.push({ path, line: `${NAME}: ${shown} has ${lines} lines (limit ${limit})` })
        else if (lines > entry) grew.add(path)
        else if (lines < entry) notes.push({ path, line: `${NAME}: baseline can shrink: ${shown} has ${lines} lines, write ${lines}` })
        continue
      }
      if (entry !== undefined) notes.push({ path, line: `${NAME}: baseline can shrink: ${shown} has ${lines} lines, under the limit; remove it` })
      if (lines >= sizeLimit.warnAt * limit - 1e-9) warnings.push({ path, line: `${NAME}: warning: ${shown} has ${lines} lines` })
    }
    for (const path of listed.keys()) {
      if (!files.has(path)) notes.push({ path, line: `${NAME}: note: ${safeText(path)} is in the baseline but is not a checked file; it is dropped` })
    }
    if (base !== null) {
      const before = readBaselineAt(top, mergeBaseOf(top, base, commit ?? 'HEAD'), sizeLimit.baseline)
      if (before !== null) for (const [path, lines] of listed) if (!before.has(path) || lines > before.get(path)) grew.add(path)
    }
    for (const path of grew) findings.push({ path, line: `${NAME}: baseline grew: ${safeText(path)}` })
    const lines = (items) => items.sort(byPath).map((item) => item.line)
    if (findings.length > 0) return { code: 1, findings: lines(findings), notes: [...lines(notes), ...lines(warnings)] }
    return { code: 0, findings: [], notes: [...lines(notes), ...lines(warnings), `${NAME}: ok (${files.size} files checked, limit ${limit})`] }
  } catch (error) {
    if (error instanceof CannotCheck) return { code: error.code, error: error.message }
    return { code: 2, error: `an error: ${safeText(error instanceof Error ? error.message : String(error))}` }
  }
}

/** Writes the baseline: today's files over the limit. Returns the line to print; refuses (CannotCheck) when it cannot write. */
function writeBaseline(top, sizeLimit) {
  const over = [...measured(top, sizeLimit)].filter(([, lines]) => lines > sizeLimit.lines)
  const target = join(top, sizeLimit.baseline)
  if (existsSync(target) && !lstatSync(target).isFile()) cannot(`${safeText(sizeLimit.baseline)} is a link or not a regular file; it is not written`)
  mkdirSync(dirname(target), { recursive: true })
  const inside = relative(realpathSync(top), realpathSync(dirname(target)))
  if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) cannot(`${safeText(sizeLimit.baseline)} is outside the repo; it is not written`)
  const temporary = join(dirname(target), `.${basename(target)}.${process.pid}.tmp`)
  try {
    writeFileSync(temporary, `${JSON.stringify(Object.fromEntries(over), null, 2)}\n`, { flag: 'wx', mode: 0o644 })
    chmodSync(temporary, 0o644)
    renameSync(temporary, target)
  } catch {
    try {
      unlinkSync(temporary)
    } catch {
      // not made
    }
    cannot(`${safeText(sizeLimit.baseline)} cannot be written`)
  }
  return `${NAME}: wrote ${over.length} files to ${safeText(sizeLimit.baseline)}`
}

// ── the command line ─────────────────────────────────────────────────────────

/** { command, base } from the arguments, or null when they are neither of the two forms of the usage. */
function parse(args) {
  const [command, ...rest] = args
  if (command === 'check' && rest.length === 0) return { command, base: null }
  if (command === 'check' && rest.length === 2 && rest[0] === '--base' && isBase(rest[1])) return { command, base: rest[1] }
  if (command === 'baseline' && rest.length === 1 && rest[0] === '--write') return { command, base: null }
  return null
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
  const { ok, error, top } = openRepo(system.cwd())
  if (ok !== true || typeof top !== 'string') {
    system.err(`${NAME}: ${safeText(error || 'the repo cannot be read')}\n`)
    return 2
  }
  const settings = readWorkTreeSettings(top)
  if (settings.ok !== true) {
    system.err(`${NAME}: the settings are in error: ${settings.errors.join('; ')}\n`)
    return 3
  }
  const { sizeLimit } = settings.settings
  if (asked.command === 'baseline') {
    try {
      if (sizeLimit.lines === null) {
        system.out(`${NAME}: off\n`)
        return 0
      }
      system.out(`${writeBaseline(top, sizeLimit)}\n`)
      return 0
    } catch (caught) {
      system.err(`${NAME}: ${caught instanceof CannotCheck ? caught.message : `an error: ${safeText(String(caught?.message ?? caught))}`}\n`)
      return caught instanceof CannotCheck ? caught.code : 2
    }
  }
  const found = sizeCheck(top, { sizeLimit, base: asked.base })
  if (found.error !== undefined) {
    system.err(`${NAME}: ${found.error}\n`)
    return found.code
  }
  for (const line of [...found.findings, ...found.notes]) system.out(`${line}\n`)
  return found.code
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
