#!/usr/bin/env node
// fix-lane-check.mjs: says whether a fix keeps to the limits of the fix lane that can be counted: its branch,
// its note, its number of files and their paths. It cannot tell whether a fix is risky.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and git only. It changes nothing, runs no hook and does not fetch.
//
//   node .saen/fix-lane-check.mjs    no arguments
//
// Exit codes: 0 every check passed; 1 an error: something could not be read, or the yes could not be written;
// 2 any argument was given, or the script was not started from its file by its full name but as a folder
// (`node <folder>`), without its extension, or given to node as text, through stdin or with -e; 3 refused, or
// the lane is off, or the settings are in error. Anything unclear is refused or an error. The yes goes to stdout.
// Anything else goes to stderr: one reason, the first one found, then the two commits when they are known.
// Every line is safe to print.
//
// 0 MEANS THAT THE SYSTEM TOOK EVERY BYTE OF THE YES, not that anyone read it. A write that fails, or that only
// takes a part, is never 0. A full pipe that waits for its reader makes the script wait too, with no limit; one
// that does not wait gets a few seconds. When stderr cannot be written, the exit code does not change. Node opens
// /dev/null in place of a closed stdout, so that cannot be told from `> /dev/null`. `node --check` and an import
// do not run the script, and exit 0: so a yes is exit code 0 and the two lines, never the code alone.
//
// WHAT IT COMPARES: HEAD and its one merge base with origin/main (the exact ref refs/remotes/origin/main). Both
// are read once, as full ids, and only those two commits decide the result. The merge base must be the commit
// that origin/main names: a branch cut from an older main is refused until it is rebased onto origin/main. It is
// an error when HEAD or its branch is not the same at the end, and in a shallow clone, because its history is cut
// short. The settings come only from the merge base. HEAD's switch is read first, but only to refuse: a lane
// that is off at HEAD is refused before origin/main is needed. GIT_* variables, replace refs and grafts are
// ignored. This script's git commands also override the git config that could change their output.
//
// WHICH REPO: the git repo of the working folder, never the one that holds this script. The opt-in.mjs beside
// this script chooses it and reads the settings: so the merge base's copies of the two scripts, together in a
// folder outside the repo, check the branch in the working folder. Its openRepo runs before any other git
// command, and anything but a yes from it is an error. Every git command, the settings reader's too, runs in
// the top folder that it gave, with its SAFE_GIT and gitEnv. So a bare repo that a PR planted in a folder is
// never used, whatever the working folder is. The header of opt-in.mjs says how, and what this does not cover.
//
// WHAT IT REFUSES, besides a lane that is off and settings in error:
//   - a merge base that is not origin/main itself, and HEAD and origin/main with no merge base or more than one;
//   - a HEAD that is not on a branch named fix/<slug>;
//   - a work tree with changes that are not committed, or files that are not tracked. A file that git ignores
//     does not count (the user's own ignore list counts too). This check only catches work that was left out;
//   - anything but one new note in docs/fixes: docs/fixes/YYYY-MM-DD-<slug>.md, with the branch's slug, a real
//     date and mode 100644. Its content must not be that of a file in the merge base, as in a copy or a rename.
//     Every other change in that folder is refused. The note is the only path that is not counted;
//   - no other path, or more than five. A deleted file counts as one and a rename as two;
//   - a symbolic link or a submodule on either side of a change, a changed file mode, and a new executable file;
//   - a path in RISK_PATHS below, which no setting can change;
//   - a path that fits a pattern in fixLane.riskPaths, and such a pattern that fits no file in the merge base.
// A path that is not valid UTF-8, or is longer than 4096 characters, is an error, in the merge base too.
// `matchesPath` says how a pattern fits a path, and `fold` and `forms` how letter case is ignored.
//
// Importing this file runs nothing. It exports LIMITS: { maxFiles, noteFolder, branchPrefix }.
import { spawnSync } from 'node:child_process'
import { existsSync, realpathSync, writeSync } from 'node:fs'
import { createRequire } from 'node:module'
import { devNull } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export const LIMITS = Object.freeze({ maxFiles: 5, noteFolder: 'docs/fixes', branchPrefix: 'fix/' })

/** The built-in risk paths, as patterns (see matchesPath). No setting can remove one. */
const RISK_PATHS = [
  '**/.*/**', // a file or folder name that starts with a dot
  '**/CLAUDE.md',
  '**/AGENTS.md',
  '**/*.sql',
  '**/migrations/*/**', // any file in a folder named migrations, not a file with that name
  ...[
    'package.json',
    'package-lock.json',
    'npm-shrinkwrap.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'yarn.lock',
    'requirements*.txt',
    'pyproject.toml',
    'poetry.lock',
    'uv.lock',
    'Pipfile',
    'Pipfile.lock',
    'setup.py',
    'setup.cfg',
    'Dockerfile*',
  ].map((name) => `**/${name}`),
  // a Compose file is a .yml or .yaml file with docker-compose anywhere in its name, or with compose as a whole
  // word in it: between the start or one of . - _ and one of those or the end. Each of the 16 pairs is a pattern
  ...['yml', 'yaml'].flatMap((ext) => [
    ...['', '*.', '*-', '*_'].flatMap((before) =>
      ['', '.*', '-*', '_*'].map((after) => `**/${before}compose${after}.${ext}`),
    ),
    `**/*docker-compose*.${ext}`,
  ]),
  'docs/WORKFLOW.md',
  'docs/workflow/**',
  'docs/process/**',
  'docs/epics/EPIC-BLUEPRINT.md',
  'docs/epics/_*.md',
]

const MAIN = 'refs/remotes/origin/main'
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/ // without the m flag, $ never matches before a line break
const MAX_OUTPUT = 256 * 1024 * 1024
const GIT_TIMEOUT_MS = 60_000
const WRITE_TIMEOUT_MS = 5000
const WRITE_PAUSE_MS = 20
const MAX_LINE = 500
const MAX_PATH = 4096 // no system can check out a longer path, and it bounds the time that matching takes

// The same set of characters, printed the same way, as in opt-in.mjs: control characters, and the marks that
// reorder the text around them or break a line.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g // eslint-disable-line no-control-regex

/** One safe line: hidden characters are escaped, line breaks among them, and a very long text is cut. */
function safeLine(text) {
  const line = text.replace(HIDDEN, (c) => {
    const code = c.charCodeAt(0)
    return code <= 0xff ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`
  })
  return line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}...` : line
}

/** A path as a reason shows it: in quotes, so its first and last characters can be seen. */
const show = (path) => JSON.stringify(path)

/** The script can tell that the change may not use the lane. Any other error means that it cannot tell. */
class Refusal extends Error {}

function refuse(reason) {
  throw new Refusal(reason)
}

// ── git ──────────────────────────────────────────────────────────────────────

// These win over the repo's and the user's git config. No hook or file monitor runs.
const CONFIG = [`core.hooksPath=${devNull}`, 'core.fsmonitor=false', 'core.untrackedCache=false']

/**
 * The repo that the opt-in.mjs beside this script chooses: its top folder, and the options and the environment
 * that every git command gets. Without any one of them, node or git would use its own, so each is checked.
 * The environment has no GIT_* variable but these. They ignore grafts (the graft file is a path that cannot
 * exist), write nothing to the index, and give no way to reach another repo, so a partial clone does not fetch.
 */
function findRepo({ openRepo, SAFE_GIT, gitEnv }) {
  const { ok, error, top } = openRepo()
  if (ok !== true) throw new Error(error || 'openRepo in opt-in.mjs gave no result')
  if (typeof top !== 'string' || !isAbsolute(top)) throw new Error('openRepo in opt-in.mjs gave no top folder')
  const graftFile = join(devNull, 'none')
  const env = gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_GRAFT_FILE: graftFile, GIT_OPTIONAL_LOCKS: '0' })
  if (env === null || typeof env !== 'object') throw new Error('gitEnv in opt-in.mjs gave no environment')
  return { top, env, options: ['--no-replace-objects', ...SAFE_GIT, ...CONFIG.flatMap((c) => ['-c', c])] }
}

/** Runs git in the top folder of `repo`, and throws unless it exits with one of the codes in `good`. */
function git(repo, args, good = [0]) {
  const result = spawnSync('git', [...repo.options, ...args], {
    cwd: repo.top,
    env: repo.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: MAX_OUTPUT,
    timeout: GIT_TIMEOUT_MS,
  })
  if (result.error) throw new Error(`git ${args[0]} failed: ${result.error.message}`)
  if (!good.includes(result.status)) throw new Error(`git ${args[0]} failed: ${result.stderr.toString('utf8').trim()}`)
  return result
}

/** What git printed, as text. It is never changed to fit: bytes that are not UTF-8 are an error. */
function readText(repo, args, good) {
  const { stdout } = git(repo, args, good)
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(stdout)
  } catch {
    throw new Error(`the output of git ${args[0]} cannot be read: it is not valid UTF-8`)
  }
}

/** The full id of HEAD's commit, and the full name of its branch (`HEAD` when it is not on one). */
function readHead(repo) {
  const match = /^([0-9a-f]{40,64})\n([^\n]+)\n$/.exec(readText(repo, ['rev-parse', 'HEAD', '--symbolic-full-name', 'HEAD']))
  if (!match) throw new Error('the output of git rev-parse cannot be read')
  return { head: match[1], branch: match[2] }
}

/** The full ids of origin/main and of the one merge base of `head` and origin/main. */
function readMergeBase(repo, head) {
  // with its history cut short, a repo can show the wrong merge base, or one in place of two
  const shallow = readText(repo, ['rev-parse', '--is-shallow-repository'])
  if (shallow !== 'false\n') throw new Error('this is a shallow clone: its history is cut short, so the merge base is not known')

  // show-ref takes the exact name only; rev-parse would also take a local branch or a tag with such a name
  const main = readText(repo, ['show-ref', '--verify', '--hash', MAIN]).trim()
  const type = readText(repo, ['cat-file', '-t', main]).trim()
  if (type !== 'commit') throw new Error(`origin/main is a ${type}, not a commit`)

  // git merge-base exits 1 when there is none
  const bases = readText(repo, ['merge-base', '--all', main, head], [0, 1]).split('\n').filter(Boolean)
  if (bases.length === 0) refuse('HEAD and origin/main have no merge base')
  if (bases.length > 1) refuse('HEAD and origin/main have more than one merge base')
  if (!/^[0-9a-f]{40,64}$/.test(bases[0])) throw new Error('the output of git merge-base cannot be read')
  return { main, base: bases[0] }
}

function checkWorkTree(repo) {
  // git config can add the stash to the output
  const args = ['status', '--porcelain=v2', '--untracked-files=all', '--ignore-submodules=none', '--no-show-stash']
  const { stdout, stderr } = git(repo, args)
  if (stdout.length > 0) refuse('the work tree is not clean: commit or remove every change first')
  // git only warns about a file or folder that it cannot read, and then says nothing about what is in it
  if (stderr.length > 0) throw new Error(`git status could not read everything: ${stderr.toString('utf8').trim()}`)
}

/** What git printed with -z: texts that each end with a NUL. Anything after the last NUL is an error. */
function readFields(repo, args) {
  const fields = readText(repo, args).split('\0')
  if (fields.pop() !== '') throw unreadable(args[0])
  return fields
}
const unreadable = (command) => new Error(`the output of git ${command} cannot be read`)
const isPath = (path) => typeof path === 'string' && path.length >= 1 && path.length <= MAX_PATH

const NO_MODE = '000000' // git's mode for the side on which the file does not exist
const NORMAL = '100644'
const FILE_MODES = [NORMAL, '100755']
const NOT_FILES = { 120000: 'a symbolic link', 160000: 'a submodule' }
const isMode = (mode) => FILE_MODES.includes(mode) || Object.hasOwn(NOT_FILES, mode)

/** Every path that differs between the two commits, with its mode on each side. It changes no path and skips none. */
function readChanges(repo, base, head) {
  const args = ['diff', '--raw', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none']
  // git config can also limit the output to the working folder, name a file that sets the order, or shorten the ids
  args.push('--no-relative', `-O${devNull}`, '--no-abbrev', base, head, '--')
  const fields = readFields(repo, args)
  const changes = []
  const seen = new Set()
  for (let i = 0; i < fields.length; i += 2) {
    const match = /^:(\d{6}) (\d{6}) [0-9a-f]{40,64} ([0-9a-f]{40,64}) ([ADMT])$/.exec(fields[i])
    const path = fields[i + 1]
    if (!match || !isPath(path) || seen.has(path)) throw unreadable('diff')
    const [, oldMode, newMode, newId, letter] = match
    const oldIsRight = letter === 'A' ? oldMode === NO_MODE : isMode(oldMode)
    const newIsRight = letter === 'D' ? newMode === NO_MODE : isMode(newMode)
    if (!oldIsRight || !newIsRight) throw unreadable('diff')
    seen.add(path)
    changes.push({ path, letter, oldMode, newMode, newId })
  }
  return changes
}

/** Every file, link and submodule of a commit, with its mode and id. */
function readFiles(repo, commit) {
  return readFields(repo, ['ls-tree', '-r', '-z', '--full-tree', commit]).map((field) => {
    const match = /^(\d{6}) (?:blob|commit) ([0-9a-f]{40,64})\t([^]+)$/.exec(field)
    if (!match || !isMode(match[1]) || !isPath(match[3])) throw unreadable('ls-tree')
    return { mode: match[1], id: match[2], path: match[3] }
  })
}

// ── the rules ────────────────────────────────────────────────────────────────

/**
 * The text with letter case taken out. Neither step is enough alone, beyond ASCII: only the first turns the
 * Kelvin sign into a k, only the second turns the long s into an s, and the second also makes the two small
 * forms of the Greek sigma one letter, where the first picks one of them by its place in a word. A few
 * different letters become the same one (the Turkish dotless i and i, for example), so the match can only be
 * too wide: when in doubt, the fix is refused.
 */
const fold = (text) => text.toLowerCase().toUpperCase()

/**
 * A path or a pattern in the two forms that are compared, each split at the slashes. The first is the text
 * itself. In the second, an accent written as its own character is the same as one that is part of the letter,
 * and characters that cannot be seen are taken out: some systems take such names as the same file. A match in
 * either form is a match.
 */
const forms = (text) =>
  [text, text.normalize('NFD').replace(/\p{Default_Ignorable_Code_Point}/gu, '')].map((form) => fold(form).split('/'))

/**
 * True when the whole of `items` fits `pattern`, in which `star` stands for any number of items, none
 * included. When something does not fit, only the last star is tried again, one item further on. The stars
 * before it never need that, so the number of steps is at most the two lengths multiplied.
 */
function fits(pattern, items, star, same) {
  let p = 0
  let i = 0
  let afterStar = -1 // the place in the pattern after the last star
  let next = 0 // the item to go on from when that star is tried again
  while (i < items.length) {
    if (p < pattern.length && pattern[p] === star) {
      p += 1
      afterStar = p
      next = i
    } else if (p < pattern.length && same(pattern[p], items[i])) {
      p += 1
      i += 1
    } else if (afterStar >= 0) {
      next += 1
      p = afterStar
      i = next
    } else {
      return false
    }
  }
  while (p < pattern.length && pattern[p] === star) p += 1
  return p === pattern.length
}

const sameCharacter = (a, b) => a === b
const fitsPart = (pattern, part) => fits(pattern, part, '*', sameCharacter)

/**
 * True when a path fits a pattern; both are given as their `forms`. The whole path is compared, and letter case
 * does not count. `*` stands for any characters inside one part of the path. `**`, as a whole part, stands for
 * any number of parts, none included, so `a/**` also covers a file named `a`.
 */
const matchesPath = (pattern, path) => pattern.some((parts, form) => fits(parts, path[form], '**', fitsPart))

/** Refuses a repo pattern that protects nothing. Links and submodules are refused anyway, so they do not count. */
function checkPatterns(patterns, baseFiles) {
  const files = baseFiles.filter(({ mode }) => FILE_MODES.includes(mode)).map(({ path }) => forms(path))
  for (const pattern of patterns) {
    const parts = forms(pattern)
    if (!files.some((file) => matchesPath(parts, file))) {
      refuse(`a pattern in fixLane.riskPaths matches no file in the merge base: ${show(pattern)}`)
    }
  }
}

const findRisk = (patterns, path) => patterns.find((pattern) => matchesPath(forms(pattern), forms(path)))

/** The built-in risk paths come first, so no repo pattern can take the place of one. */
function checkPath({ path }, riskPaths) {
  const builtIn = findRisk(RISK_PATHS, path)
  if (builtIn) refuse(`a built-in risk path (${builtIn}): ${show(path)}`)
  const own = findRisk(riskPaths, path)
  if (own) refuse(`a repo risk path (${show(own)}): ${show(path)}`)
}

function isRealDate(text) {
  const date = new Date(`${text}T00:00:00Z`) // a day that the month does not have becomes a day of the next month
  return !text.startsWith('0000') && !Number.isNaN(date.getTime()) && date.toISOString().startsWith(`${text}T`)
}

/** Finds the note, and refuses any other change in its folder, whatever the letter case of the folder's name. */
function findNote(changes, baseFiles, slug) {
  const folder = `${LIMITS.noteFolder}/`
  const named = `the note must be named ${folder}YYYY-MM-DD-${slug}.md`
  const isNamed = ({ path }) => /^\d{4}-\d{2}-\d{2}$/.test(path.slice(folder.length, -`-${slug}.md`.length))
    && path.startsWith(folder) && path.endsWith(`-${slug}.md`)
  const inFolder = changes.filter(({ path }) => fold(`${path}/`).startsWith(fold(folder)))
  if (inFolder.length === 0) refuse(`no note was added: ${named}`)

  const note = inFolder.find((change) => isNamed(change) && change.letter === 'A') ?? inFolder[0]
  const other = inFolder.find((change) => change !== note)
  if (other) refuse(`only the note may change in ${LIMITS.noteFolder}: ${show(other.path)}`)
  if (!isNamed(note)) refuse(`${named}: ${show(note.path)}`)
  if (!isRealDate(note.path.slice(folder.length, folder.length + 10))) refuse(`the note's date is not a real date: ${show(note.path)}`)
  if (note.letter !== 'A') refuse(`the note must be a new file: ${show(note.path)}`)
  if (note.newMode !== NORMAL) refuse(`the note must be a normal file (mode ${NORMAL}): ${show(note.path)}`)
  if (baseFiles.some(({ id }) => id === note.newId)) refuse(`the note must be a new file, not a copy or a rename: ${show(note.path)}`)
  return note
}

/** Both sides count, so a link or a submodule that is deleted, or that becomes a file, is refused too. */
function checkType({ path, letter, oldMode, newMode }) {
  for (const mode of [oldMode, newMode]) {
    if (Object.hasOwn(NOT_FILES, mode)) refuse(`${NOT_FILES[mode]}: ${show(path)}`)
  }
  const before = letter === 'A' ? NORMAL : oldMode
  if (letter !== 'D' && newMode !== before) refuse(`a change of file mode, or a new executable file: ${show(path)}`)
}

// ── the check ────────────────────────────────────────────────────────────────

/** The opt-in.mjs beside this script. It is loaded here, and what it must export is checked, so that a bad one is an error. */
async function loadReader() {
  let reader
  try {
    reader = await import('./opt-in.mjs')
  } catch (error) {
    throw new Error(`opt-in.mjs cannot be loaded from the folder of this script: ${error}`)
  }
  const { SAFE_GIT } = reader
  let missing = ['readCommitSettings', 'openRepo', 'gitEnv'].find((name) => typeof reader[name] !== 'function')
  const hasOptions = Array.isArray(SAFE_GIT) && SAFE_GIT.length > 0 && SAFE_GIT.every((text) => typeof text === 'string')
  if (!missing && !hasOptions) missing = 'SAFE_GIT'
  if (missing) throw new Error(`the opt-in.mjs in the folder of this script has no ${missing}`)
  return reader
}

/** Checks everything. Returns the lines that say yes; a refusal and an error are thrown. */
async function check(compared) {
  const reader = await loadReader()
  const repo = findRepo(reader) // before any other git command

  // HEAD and origin/main are read once. From here on, only full commit ids are used.
  const { head, branch } = readHead(repo)
  // The switch first, so an off lane is refused without origin/main. HEAD's settings can only refuse: a yes
  // needs the merge base's, and a change to the settings file is a built-in risk path. An error in them is
  // left to the merge base's settings, which are read the same way and report it.
  const atHead = reader.readCommitSettings(head, repo.top)
  if (atHead.ok === true && atHead.settings.optIn.fixLane !== true) refuse('optIn.fixLane is off at HEAD')

  const { main, base } = readMergeBase(repo, head)
  compared.ids = `${base.slice(0, 12)}..${head.slice(0, 12)}`
  // the settings come from the merge base, so an older one would judge the fix by settings that main has changed
  if (base !== main) refuse("the merge base is not origin/main's tip: rebase onto origin/main first")

  const { ok, errors, settings } = reader.readCommitSettings(base, repo.top)
  if (ok !== true) {
    const more = errors.length > 1 ? ` (and ${errors.length - 1} more)` : ''
    refuse(`the settings in the merge base are in error: ${errors[0]}${more}`)
  }
  if (settings.optIn.fixLane !== true) refuse('optIn.fixLane is off in the merge base')

  const prefix = `refs/heads/${LIMITS.branchPrefix}`
  const slug = branch.startsWith(prefix) ? branch.slice(prefix.length) : ''
  if (!SLUG.test(slug)) {
    refuse(`HEAD is not on a ${LIMITS.branchPrefix}<slug> branch (1 to 64 characters: a to z, 0 to 9 and -, not starting with -)`)
  }

  checkWorkTree(repo)

  const changes = readChanges(repo, base, head)
  const baseFiles = readFiles(repo, base)
  const note = findNote(changes, baseFiles, slug)
  const counted = changes.filter((change) => change !== note)
  if (counted.length === 0) refuse('no file changed besides the note, so nothing was checked')
  if (counted.length > LIMITS.maxFiles) {
    refuse(`${counted.length} files changed, and at most ${LIMITS.maxFiles} may (the note is not counted)`)
  }
  for (const change of counted) checkType(change)

  const { riskPaths } = settings.fixLane
  checkPatterns(riskPaths, baseFiles)
  for (const change of counted) checkPath(change, riskPaths)

  const now = readHead(repo)
  if (now.head !== head || now.branch !== branch) throw new Error('HEAD moved while the script ran')
  return [
    `eligible by path: ${counted.length} of ${LIMITS.maxFiles} files, ${riskPaths.length} repo risk patterns, ${compared.ids}`,
    'This does not show that the fix is low risk.',
  ]
}

/**
 * Writes all of the text, or throws. process.stdout does not do for a yes: for a file it takes a partial write
 * as a whole one, and for a pipe it reports an error only later. A full pipe that does not wait gives EAGAIN:
 * the write is then tried again after a short sleep, but not for long.
 */
function writeAll(fd, text) {
  const bytes = Buffer.from(text)
  const end = performance.now() + WRITE_TIMEOUT_MS
  let written = 0
  while (written < bytes.length) {
    try {
      const size = writeSync(fd, bytes, written)
      if (size === 0) throw new Error('a write took nothing')
      written += size
    } catch (error) {
      if (error.code !== 'EAGAIN' || performance.now() > end) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WRITE_PAUSE_MS)
    }
  }
}

/** Prints each line on stderr, safe and with the script's name, and returns the exit code it is given. */
function report(code, ...lines) {
  try {
    writeAll(2, lines.map((line) => `fix-lane-check: ${safeLine(line)}\n`).join(''))
  } catch {
    // the exit code still says it
  }
  return code
}

const errorText = (error) => `error: ${error instanceof Error ? error.message : error}`

async function main() {
  const compared = { ids: '' }
  try {
    const lines = await check(compared)
    try {
      writeAll(1, `${lines.join('\n')}\n`)
    } catch (error) {
      throw new Error(`the result could not be written: ${error.message}`)
    }
    return 0
  } catch (error) {
    const ids = compared.ids ? [`compared ${compared.ids}`] : []
    if (error instanceof Refusal) return report(3, `refused: ${error.message}`, ...ids)
    return report(1, errorText(error), ...ids)
  }
}

/**
 * How node started this script: 'file' from its file, also through a symbolic link; 'text' when node was given
 * its text, through stdin or with -e; 'search' when node had to look for it: for `node <folder>`, when the
 * folder's package.json (or index.js) leads to this script, and for `node x`, when x.js does; null when it was
 * not started but imported. (As in opt-in.mjs, which has only the folder.)
 */
function startedFrom() {
  try {
    const own = fileURLToPath(import.meta.url)
    // node names such code `[eval1]`, in the working folder; an imported file has its own name
    if (/^\[eval\d+\]$/.test(basename(own))) return 'text'
    // with -e or -p, argv[1] is only the code's first argument, whatever it names, so this script was imported
    const [, arg] = process.argv
    if (process.execArgv.some((option) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(option))) return null
    const script = realpathSync(own)
    if (existsSync(arg) && realpathSync(arg) === script) return 'file'
    // When node starts a file, argv[1] is a full path, and node looks for the file as require() does. The path
    // alone is not enough to tell: another script in the folder can be the one that was started, and import this one
    if (!isAbsolute(arg)) return null
    return realpathSync(createRequire(own).resolve(arg)) === script ? 'search' : null
  } catch {
    return null
  }
}

const started = startedFrom()
if (started === 'file' && process.argv.length > 2) {
  process.exitCode = report(2, 'error: this script takes no arguments')
} else if (started === 'file') {
  // Only `stop` can end the process with 0, and it does so at once, so no later error can change the result.
  // Without a result, node would exit 0 when a broken opt-in.mjs never finishes loading, or ends the process.
  let code
  const stop = (result) => {
    code = result
    process.exit(code)
  }
  process.on('exit', () => {
    if (code === undefined) process.exitCode = report(1, 'error: the script ended before it had a result')
  })
  // an error that nothing catches: one safe line in place of node's stack trace
  process.on('uncaughtException', (error) => stop(report(1, errorText(error))))
  main().then(stop)
} else if (started !== null) {
  // doing nothing and exiting 0 would look like a yes, and the working folder's opt-in.mjs is not the one to load
  process.exitCode = report(2, 'error: start this script from its file, by its full name, not from a folder, through stdin or with -e')
}
