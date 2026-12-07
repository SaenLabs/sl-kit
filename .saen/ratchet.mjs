#!/usr/bin/env node
// ratchet.mjs: says whether every baseline file of the repo stayed the same or shrank against the base commit.
// A baseline holds the findings a repo still carries (lint suppressions, known secret-scan findings, a list, a
// count); a pull request may remove them, never add.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and git (through opt-in.mjs's openRepo, SAFE_GIT and gitEnv). It changes nothing.
//
//   node .saen/ratchet.mjs check --base <commit>
//
// Exit codes: 0 no baseline grew (or none is listed); 1 a finding or a refusal, one line each on stdout, each
// starting `ratchet: `; 2 bad arguments, a commit name with any character but letters, digits and _ . / @ { } ~ ^ -
// included; 3 the base's settings are in error (each error on stderr), or HEAD or the base cannot be read.
//
// THE LIST is qualityFloor.baselines, read only from the BASE commit's copy of `.saen/process.json` (opt-in.mjs's
// readCommitSettings): a list of { file, kind }. A pull request cannot add, drop or re-kind a baseline; that is a
// change to the settings that reaches the default branch through the owner's merge. No list at the base: one line,
// exit 0. When optIn.judgeFromMain is on at the base, a baseline whose file no judgeFiles pattern of the base fits
// (opt-in.mjs's matchesPath) is a finding, because a change to it would not be listed for the owner to judge.
//
// THE FILES are the committed blobs at the base and at HEAD (never the work tree), each a regular file of at most
// 16 MiB. Each of these is a refusal (exit 1, one line): a baseline the base lists but does not have; one that is
// not at HEAD (deleted or renamed: remove it from qualityFloor.baselines on the default branch first); a symbolic
// link, a submodule or anything but a regular file; a file over 16 MiB; a file that is not UTF-8 or not valid in
// its kind; a JSON key given twice in one object (JSON.parse would keep only the last one).
//
// THE KINDS. Each is named in the settings, never guessed, and compared in its own form, never by file size:
//   eslint     ESLint's bulk suppressions file (eslint-suppressions.json): { "<file>": { "<rule>": { "count": n } } },
//              n a whole number. It grew when a (file, rule) pair is new or its count is higher.
//   gitleaks   a gitleaks JSON report used as --baseline-path: a list of findings, each an object whose File and
//              RuleID are text. It grew when the number of findings for a (File, RuleID) pair is higher (a new pair
//              included). Line numbers and fingerprints move when code moves, so they are not compared.
//   lines      one entry per line: it grew when a line that is not blank is new. Lines are compared as a set, with
//              a CR at the end taken off.
//   count      one whole number (white space around it allowed): it grew when it is higher.
// A baseline that shrank prints `shrank by <n>`: findings for eslint, gitleaks and count, lines for lines.
// Accepted: a refactor that renames a source file moves its ESLint suppressions to a new key and fails; the owner
// rules it.
import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { SAFE_GIT, gitEnv, isCommitName, matchesPath, openRepo, readCommitSettings } from './opt-in.mjs'

const USAGE = 'usage: node .saen/ratchet.mjs check --base <commit>'
const COMMIT_NAME = /^[A-Za-z0-9_][A-Za-z0-9_./@{}~^-]{0,254}$/
const MAX_BYTES = 16 * 1024 * 1024
const GIT_TIMEOUT_MS = 60_000
const SHOWN = 5 // the most items a finding names, before "and <n> more"

// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g
const safeText = (text) =>
  String(text).replace(HIDDEN, (c) => {
    const code = c.charCodeAt(0)
    return code <= 0xff ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`
  })
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key)
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isCount = (value) => Number.isSafeInteger(value) && value >= 0

/** A finding or refusal about one baseline: it ends the work on that baseline. */
class Refusal extends Error {}
/** git cannot do what it must: exit 3. */
class GitError extends Error {}

function git(top, args, maxBuffer = 1024 * 1024) {
  const result = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], {
    cwd: top,
    env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0' }),
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer,
    timeout: GIT_TIMEOUT_MS,
  })
  if (result.error) throw new GitError(`cannot run git: ${result.error.message}`)
  return { ok: result.status === 0, stdout: result.stdout }
}

/** The full id of a commit. */
function commitId(top, name) {
  const r = git(top, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`])
  const id = r.stdout.toString('utf8').trim()
  if (!r.ok || !/^[0-9a-f]{40,64}$/.test(id)) throw new GitError(`${name} is not a known commit`)
  return id
}

/**
 * The bytes of `file` in commit `id`, or null when the commit has nothing at that path. Refuses a link, a submodule,
 * anything but a regular file, and a file over MAX_BYTES. git does not go through a link in a tree, so a path under
 * a link is nothing.
 */
function blob(top, id, file, where) {
  const listed = git(top, ['ls-tree', '-z', '--full-tree', id, '--', file])
  if (!listed.ok) throw new GitError(`git cannot list ${file} at ${where}`)
  const match = /^(\d{6}) (\w+) ([0-9a-f]{40,64})\t([^\0]*)\0$/.exec(listed.stdout.toString('utf8'))
  if (!match || match[4] !== file) return null
  const [, mode, , object] = match
  if (mode === '120000') throw new Refusal(`is a symbolic link at ${where}; a baseline must be a regular file`)
  if (mode === '160000') throw new Refusal(`is a submodule at ${where}; a baseline must be a regular file`)
  if (mode !== '100644' && mode !== '100755') throw new Refusal(`is not a regular file at ${where}`)
  const size = Number(git(top, ['cat-file', '-s', object]).stdout.toString('utf8').trim())
  if (!Number.isSafeInteger(size)) throw new GitError(`git cannot read the size of ${file} at ${where}`)
  if (size > MAX_BYTES) throw new Refusal(`is larger than ${MAX_BYTES} bytes at ${where}`)
  const content = git(top, ['cat-file', 'blob', object], MAX_BYTES + 1)
  if (!content.ok) throw new GitError(`git cannot read ${file} at ${where}`)
  return content.stdout
}

// ── reading each kind ────────────────────────────────────────────────────────

function utf8(bytes, where) {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new Refusal(`is not valid UTF-8 at ${where}`)
  }
}

/** The first key that is in the same object twice, anywhere in the text, or null. `text` must be valid JSON. */
function repeatedKey(text) {
  const open = []
  for (const [token, colon] of text.matchAll(/"[^"\\]*(?:\\.[^"\\]*)*"(\s*:)?|[{}[\]]/g)) {
    if (token === '{' || token === '[') open.push(new Set())
    else if (token === '}' || token === ']') open.pop()
    else if (colon) {
      const key = JSON.parse(token.slice(0, -colon.length))
      const keys = open[open.length - 1]
      if (keys.has(key)) return key
      keys.add(key)
    }
  }
  return null
}

function json(bytes, where) {
  const text = utf8(bytes, where)
  let value
  try {
    value = JSON.parse(text)
  } catch {
    throw new Refusal(`is not valid JSON at ${where}`)
  }
  const repeated = repeatedKey(text)
  if (repeated !== null) throw new Refusal(`gives the JSON key ${safeText(JSON.stringify(repeated))} twice in one object at ${where}`)
  return value
}

/** Each kind's counts: a Map from an item's name to its count. */
const READ = {
  eslint(bytes, where) {
    const value = json(bytes, where)
    const bad = () => new Refusal(`is not an ESLint suppressions file ({ file: { rule: { count } } }) at ${where}`)
    if (!isObject(value)) throw bad()
    const counts = new Map()
    for (const [file, rules] of Object.entries(value)) {
      if (!isObject(rules)) throw bad()
      for (const [rule, entry] of Object.entries(rules)) {
        if (!isObject(entry) || Object.keys(entry).join() !== 'count' || !isCount(entry.count)) throw bad()
        counts.set(JSON.stringify([file, rule]), entry.count)
      }
    }
    return counts
  },
  gitleaks(bytes, where) {
    const value = json(bytes, where)
    const bad = () => new Refusal(`is not a gitleaks JSON report (a list of findings with File and RuleID) at ${where}`)
    if (!Array.isArray(value)) throw bad()
    const counts = new Map()
    for (const finding of value) {
      if (!isObject(finding) || typeof finding.File !== 'string' || typeof finding.RuleID !== 'string') throw bad()
      const key = JSON.stringify([finding.File, finding.RuleID])
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return counts
  },
  lines(bytes, where) {
    const counts = new Map()
    for (const line of utf8(bytes, where).split('\n')) {
      const entry = line.replace(/\r$/, '')
      if (entry.trim() !== '') counts.set(JSON.stringify([entry]), 1)
    }
    return counts
  },
  count(bytes, where) {
    const text = utf8(bytes, where).trim()
    const value = /^\d{1,15}$/.test(text) ? Number(text) : NaN
    if (!isCount(value)) throw new Refusal(`is not one whole number at ${where}`)
    return new Map([['[]', value]])
  },
}

/** An item's name as a finding prints it. */
function itemName(kind, key) {
  const parts = JSON.parse(key)
  if (kind === 'eslint') return `${parts[0]} ${parts[1]}`
  if (kind === 'gitleaks') return `${parts[0]} ${parts[1]}`
  if (kind === 'lines') return JSON.stringify(parts[0])
  return 'the count'
}

/** What grew, as text, or null; and by how much the whole shrank. */
function compare(kind, base, head) {
  const grew = []
  for (const [key, count] of head) {
    const before = base.get(key)
    if (before === undefined) grew.push(kind === 'count' ? `${count} (was nothing)` : `new: ${itemName(kind, key)}${kind === 'lines' ? '' : ` (${count})`}`)
    else if (count > before) grew.push(kind === 'count' ? `${before} to ${count}` : `${itemName(kind, key)} ${before} to ${count}`)
  }
  const total = (counts) => [...counts.values()].reduce((sum, n) => sum + n, 0)
  return { grew, shrank: total(base) - total(head) }
}

// ── the check ────────────────────────────────────────────────────────────────

function checkOne(top, baseId, headId, base, { file, kind }) {
  const name = `${safeText(file)} (${kind})`
  try {
    const before = blob(top, baseId, file, `the base ${base}`)
    if (before === null) throw new Refusal('the base lists a baseline it does not have')
    const after = blob(top, headId, file, 'HEAD')
    if (after === null) {
      throw new Refusal('is not at HEAD (deleted or renamed); remove it from qualityFloor.baselines on main first')
    }
    const { grew, shrank } = compare(kind, READ[kind](before, `the base ${base}`), READ[kind](after, 'HEAD'))
    if (grew.length > 0) {
      const more = grew.length > SHOWN ? `, and ${grew.length - SHOWN} more` : ''
      return { failed: true, line: `ratchet: ${name} grew: ${safeText(grew.slice(0, SHOWN).join('; '))}${more}` }
    }
    return { failed: false, line: `ratchet: ${name} ${shrank > 0 ? `shrank by ${shrank}` : 'did not grow'}` }
  } catch (error) {
    if (error instanceof Refusal) return { failed: true, line: `ratchet: ${name} ${error.message}` }
    throw error
  }
}

function usage(message) {
  process.stderr.write(`ratchet: ${safeText(message)}\n${USAGE}\n`)
  return 2
}

function stop(message) {
  process.stderr.write(`ratchet: ${safeText(message)}\n`)
  return 3
}

// Returns the exit code. Output is written before returning, and the process ends on its own.
function main(args) {
  const [command, option, base] = args
  if (command !== 'check') return usage('the command must be check')
  if (option !== '--base' || args.length !== 3) return usage('the only option is --base <commit>, once')
  if (!isCommitName(base) || !COMMIT_NAME.test(base)) {
    return usage('--base must name a commit: letters, digits and _ . / @ { } ~ ^ -, not starting with - or .')
  }

  const settings = readCommitSettings(base)
  if (!settings.ok) {
    for (const error of settings.errors) process.stderr.write(`ratchet: ${error}\n`)
    return stop(`the settings at the base ${base} are in error, so no baseline is checked`)
  }
  const { baselines } = settings.settings.qualityFloor
  if (baselines.length === 0) {
    process.stdout.write(`ratchet: the base ${safeText(base)} lists no baseline in qualityFloor.baselines\n`)
    return 0
  }

  const repo = openRepo()
  if (!repo.ok) return stop(repo.error)
  const lines = []
  let failed = false
  try {
    const baseId = commitId(repo.top, base)
    const headId = commitId(repo.top, 'HEAD')
    const { optIn, judgeFiles } = settings.settings
    for (const baseline of baselines) {
      if (optIn.judgeFromMain && !judgeFiles.some((pattern) => matchesPath(pattern, baseline.file))) {
        failed = true
        lines.push(
          `ratchet: ${safeText(baseline.file)} (${baseline.kind}) is a baseline that no judgeFiles pattern at the base fits; add it to judgeFiles on main`,
        )
      }
      const result = checkOne(repo.top, baseId, headId, safeText(base), baseline)
      failed ||= result.failed
      lines.push(result.line)
    }
  } catch (error) {
    if (error instanceof GitError) return stop(error.message)
    throw error
  }
  process.stdout.write(`${lines.join('\n')}\n`)
  return failed ? 1 : 0
}

process.exitCode = main(process.argv.slice(2))
