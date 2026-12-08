#!/usr/bin/env node
// review-tier.mjs: picks the review a pull request gets from the paths its branch changed. Tier A is the full final
// review (Fable over the risky files, Opus over the rest, every changed line read once), tier B one narrow review,
// tier C the READY check only.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and git only, and it changes nothing but the --paths file.
//
//   node .saen/review-tier.mjs --base <ref> [--paths <file>]
//
// It prints `tier: A`, `tier: B` or `tier: C`, then one `because: <path> (<rule>)` line per path that set the tier, in
// path order: at most 20 on the screen, then `because: … and <k> more (all <n> in <file>)`, or, without --paths,
// `because: … and <k> more (run with --paths <file> to list all <n>)`. An empty diff prints
// `because: no changed path (docs only)`. --paths <file> writes every path that set the tier, one per line (escaped as
// on the screen), whatever their number: the list a reviewer reads, since the screen's cap is for the screen only. The
// file is replaced; a link or anything that is not a regular file there is refused (exit 2). It is the one file the
// script writes.
//
// Exit codes: 0 a tier was picked; 2 bad arguments, a base that is no commit, a repo or a diff that cannot be read, or
// the script was not started from its file but as a folder, through stdin or with -e; 3 the settings at the merge base
// are in error, or the system is not Linux or macOS.
//
// THE CHANGED PATHS are those of `git diff --name-status --no-renames <merge base> HEAD`, the merge base being the one
// of HEAD and the base. Only commits count. A rename is a deletion and an addition, so both paths are judged: a tier-A
// file renamed to a Markdown name still gives A.
//
// THE RULES, highest first, for each path (patterns are opt-in.mjs's path patterns, matchesPath):
//   A  it fits a `reviewTiers.tierA` pattern             because: <path> (reviewTiers.tierA: <pattern>)
//   A  it is under `docs/epics/*/stories/`              because: <path> (epic story)
//   B  it fits a `reviewTiers.rules` pattern             because: <path> (reviewTiers.rules: <pattern>)
//   C  `CHANGELOG.md` (any folder)                       because: <path> (version)
//   C  `package.json` or `package-lock.json` (any folder), changed (not added or deleted), JSON objects on both
//      sides, whose only changed keys are the top `version` and, in a lock, `packages[""].version` (the root
//      package's)                                        because: <path> (version)
//   C  any other Markdown file (`.md`)                   because: <path> (docs only)
//   B  any other path                                    because: <path> (code)
// The PR's tier is the highest of its paths' tiers; the because lines are the paths of that tier. So rule files (the
// `rules` patterns, by default `docs/WORKFLOW.md`, `docs/workflow/**`, `docs/process/**`, `.saen/**`, `CLAUDE.md` and
// `.claude/agents/**`) are at least tier B, and C needs every path to be docs only or a version change.
//
// THE SETTINGS. `reviewTiers` is read from the merge base's committed `.saen/process.json` (opt-in.mjs
// readCommitSettings), as story-scope.mjs reads `story.companions`: a branch that empties `tierA` or `rules` in its own
// copy still gets the base's tier. Settings in error there are exit 3, with each error named.
//
// WHAT THE TIER DOES NOT DECIDE. The lead may raise the tier, never lower it; a Must finding of a tier-B review
// raises the PR to tier A once. `local-gate.mjs pr-check` holds the PR text's `Review tier:` line to this tier.
//
// WHICH REPO. opt-in.mjs's openRepo chooses it from the working folder; every git command runs in its top folder with
// SAFE_GIT and gitEnv, with no replace refs, hooks or external diff. Every printed value has its control characters
// and direction marks escaped.
//
// Importing this file runs nothing. It exports SYSTEM, main, isBase, pathTier and versionOnly, for its tests, and
// reviewTier, which local-gate.mjs's pr-check uses; a test passes its own system to main, nothing else can swap it.
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, isAbsolute } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { gitEnv, matchesPath, openRepo, readCommitSettings, SAFE_GIT } from './opt-in.mjs'
import { safeText } from './run-ledger.mjs'

const NAME = 'review-tier'
const USAGE = 'usage: node .saen/review-tier.mjs --base <ref> [--paths <file>]'
const GIT_TIMEOUT_MS = 60_000
const MAX_GIT_BYTES = 64 * 1024 * 1024
const MAX_BECAUSE = 20
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
// a branch, tag or commit name, and ~ ^ @ for a relative one: nothing a shell or git would read as an option
const BASE = /^[A-Za-z0-9._/~^@-]{1,256}$/
const STORIES = 'docs/epics/*/stories/**'
const RANK = { A: 3, B: 2, C: 1 }

/** Everything this script asks of the system besides git and its files. A test passes its own to main. */
export const SYSTEM = Object.freeze({
  platform: process.platform,
  cwd: () => process.cwd(),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
})

/** True when `base` may reach git: a ref name that no shell or git reads as an option. */
export const isBase = (base) => typeof base === 'string' && BASE.test(base) && !base.startsWith('-')

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Deep equality of two JSON values; the order of an object's keys does not count. */
function same(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]))
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a)
    return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]))
  }
  return Object.is(a, b)
}

/** A copy of a package file's JSON without the version keys a release changes (THE RULES at the top). */
function withoutVersion(value, lock) {
  const copy = structuredClone(value)
  delete copy.version
  if (lock && isObject(copy.packages) && isObject(copy.packages[''])) delete copy.packages[''].version
  return copy
}

/**
 * True when `before` and `after` (the texts of `path` at the merge base and HEAD) differ only in their version keys:
 * `package.json` its top `version`, `package-lock.json` that and `packages[""].version`. False for any other path.
 */
export function versionOnly(path, before, after) {
  const name = basename(path)
  if ((name !== 'package.json' && name !== 'package-lock.json') || typeof before !== 'string' || typeof after !== 'string') return false
  try {
    const [a, b] = [JSON.parse(before), JSON.parse(after)]
    if (!isObject(a) || !isObject(b)) return false
    const lock = name === 'package-lock.json'
    return same(withoutVersion(a, lock), withoutVersion(b, lock))
  } catch {
    return false // not JSON on one side
  }
}

/**
 * One path's tier and rule: { tier, rule }. `tiers` is the `reviewTiers` setting; `isVersion` says whether the path's
 * change is a version change only (versionOnly; only asked for package files).
 */
export function pathTier(path, tiers, isVersion = () => false) {
  const a = tiers.tierA.find((pattern) => matchesPath(pattern, path))
  if (a !== undefined) return { tier: 'A', rule: `reviewTiers.tierA: ${a}` }
  if (matchesPath(STORIES, path)) return { tier: 'A', rule: 'epic story' }
  const b = tiers.rules.find((pattern) => matchesPath(pattern, path))
  if (b !== undefined) return { tier: 'B', rule: `reviewTiers.rules: ${b}` }
  const name = basename(path)
  if (name.toLowerCase() === 'changelog.md') return { tier: 'C', rule: 'version' }
  if ((name === 'package.json' || name === 'package-lock.json') && isVersion()) return { tier: 'C', rule: 'version' }
  if (/\.md$/i.test(name)) return { tier: 'C', rule: 'docs only' }
  return { tier: 'B', rule: 'code' }
}

// ── git ──────────────────────────────────────────────────────────────────────

class CannotCheck extends Error {
  constructor(code, why) {
    super(why)
    this.code = code
  }
}
const cannot = (why, code = 2) => {
  throw new CannotCheck(code, why)
}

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

/** The paths changed between two commits, in path order, each with its status letter (--no-renames). */
function changedPaths(top, from, to) {
  const ran = git(top, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--name-status', '-z', '--no-renames', from, to, '--'])
  if (!ran.ok) cannot('git cannot list the changed paths')
  const fields = ran.stdout.toString('utf8').split('\0')
  if (fields.pop() !== '') cannot('git listed the changed paths in a form this script does not read')
  const paths = new Map()
  for (let i = 0; i < fields.length; i += 2) {
    const [status, path] = [fields[i], fields[i + 1]]
    if (!/^[ACDMTUX]$/.test(status) || typeof path !== 'string' || path === '') cannot('git listed a changed path this script does not read')
    paths.set(path, status)
  }
  return [...paths].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([path, status]) => ({ path, status }))
}

/** The text of `path` at `commit`, or null when it is not there or not UTF-8. */
function textAt(top, commit, path) {
  const ran = git(top, ['cat-file', 'blob', `${commit}:${path}`])
  if (!ran.ok) return null
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(ran.stdout)
  } catch {
    return null
  }
}

/**
 * The tier of HEAD against `base`, in the repo whose top folder is `top`: { code: 0, tier, because, paths } (because:
 * the printed lines after the tier line; paths: every path that set the tier, escaped), or { code, error } (2 or 3, as
 * the exit codes at the top). `pathsFile` is the --paths file the capped line names, or null.
 */
export function reviewTier(top, base, pathsFile = null) {
  try {
    if (!isBase(base)) cannot('the base is missing or not a branch, tag or commit name')
    const baseId = commitOf(top, base)
    if (baseId === null) cannot(`${base} is not a commit in this repo`)
    const head = commitOf(top, 'HEAD')
    if (head === null) cannot('git cannot read HEAD')
    const merged = git(top, ['merge-base', baseId, head])
    const mergeBase = merged.ok ? merged.stdout.toString('latin1').trim() : ''
    if (!COMMIT.test(mergeBase)) cannot(`HEAD and ${base} have no merge base`)
    const settings = readCommitSettings(mergeBase, top)
    if (settings.ok !== true) cannot(`the settings at the merge base are in error: ${settings.errors.join('; ')}`, 3)
    const tiers = settings.settings.reviewTiers
    const judged = changedPaths(top, mergeBase, head).map(({ path, status }) => {
      const isVersion = () => status === 'M' && versionOnly(path, textAt(top, mergeBase, path), textAt(top, head, path))
      return { path, ...pathTier(path, tiers, isVersion) }
    })
    if (judged.length === 0) return { code: 0, tier: 'C', because: ['because: no changed path (docs only)'], paths: [] }
    const tier = judged.reduce((best, one) => (RANK[one.tier] > RANK[best] ? one.tier : best), 'C')
    const setters = judged.filter((one) => one.tier === tier)
    const because = setters.slice(0, MAX_BECAUSE).map(({ path, rule }) => `because: ${safeText(path)} (${safeText(rule)})`)
    if (setters.length > MAX_BECAUSE) {
      const more = setters.length - MAX_BECAUSE
      const where = pathsFile === null ? `run with --paths <file> to list all ${setters.length}` : `all ${setters.length} in ${safeText(pathsFile)}`
      because.push(`because: … and ${more} more (${where})`)
    }
    return { code: 0, tier, because, paths: setters.map(({ path }) => safeText(path)) }
  } catch (error) {
    if (error instanceof CannotCheck) return { code: error.code, error: safeText(error.message) }
    return { code: 2, error: `an error: ${safeText(error instanceof Error ? error.message : String(error))}` }
  }
}

// ── the command line ─────────────────────────────────────────────────────────

/** Writes `paths`, one per line, to `file`; a link or a file that is not regular there is refused. Returns an error or null. */
function writePaths(file, paths) {
  try {
    const there = lstatSync(file, { throwIfNoEntry: false })
    if (there !== undefined && !there.isFile()) return `${safeText(file)} is a link or not a regular file; it is not written`
    writeFileSync(file, paths.map((path) => `${path}\n`).join(''), { mode: 0o644 })
    return null
  } catch (error) {
    return `${safeText(file)} cannot be written: ${safeText(error instanceof Error ? error.message : String(error))}`
  }
}

/** Returns the exit code. A test passes its own system; the command line cannot. */
export async function main(args, system = SYSTEM) {
  const withPaths = args.length === 4 && args[2] === '--paths' && typeof args[3] === 'string' && args[3] !== '' && !args[3].startsWith('-')
  if ((args.length !== 2 && !withPaths) || args[0] !== '--base' || !isBase(args[1])) {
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
  const pathsFile = withPaths ? args[3] : null
  const found = reviewTier(top, args[1], pathsFile)
  if (found.code !== 0) {
    system.err(`${NAME}: ${found.error}\n`)
    return found.code
  }
  const unwritten = pathsFile === null ? null : writePaths(pathsFile, found.paths)
  if (unwritten !== null) {
    system.err(`${NAME}: ${unwritten}\n`)
    return 2
  }
  system.out(`tier: ${found.tier}\n${found.because.join('\n')}\n`)
  return 0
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
