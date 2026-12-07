#!/usr/bin/env node
// frozen-tests.mjs: fixes a story's acceptance tests by their hashes, so that the builder cannot change, delete,
// skip or thin them without a check failing, and shows that they fail before the build.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and git only. It does not fetch. Only `record` writes, and only the story file.
//
//   node .saen/frozen-tests.mjs record <story file>                     the lead, after the test writer's commit
//   node .saen/frozen-tests.mjs check  <story file> --base <commit>     at READY and in the repo's checks
//   node .saen/frozen-tests.mjs prove  <story file> -- <command> [args...]   the lead, before the builder starts
//
// Exit codes: 0 pass; 1 a finding or a refusal (one line per finding); 2 a usage error; 3 the settings are not
// good. Results and findings go to stdout, usage and settings errors to stderr. Every line is safe to print.
//
// THE STORY FILE is a path that fits docs/epics/*/stories/STORY-*.md, from the repo's top folder (a path from the
// working folder is taken there first). THE TABLE is the story template's, word for word: the section
// `## Acceptance tests`, after `## Done When` and before `## Platform concerns touched`, with the header row
// `| Test file | SHA-256 | Covers |`, a separator row, and one row per test file:
//     | `path/to/acceptance.test.ts` | `sha256-<64 lower-case hex digits>` | DW-1, DW-2 |
// Before `record`, the hash cell is empty or the template's placeholder. Under the table, a line
// `- DW-N: no test, because <reason>` for each Done When item no test can cover. A section whose only content is
// the line `Not used` has no rows. Other prose in the section is allowed. Any other header, a row in another form,
// a second table, a `- DW-` line in another form, a path listed twice, or the section given twice is a finding.
// Hashes are of the committed blob (`git cat-file blob`), never the work tree, so line-ending and filter settings
// cannot change them.
//
// record   Each listed file must be committed at HEAD as a regular file (mode 100644 or 100755), and unchanged in
//          the work tree (git status says nothing about it, and it is not a link on disk). It writes each file's
//          SHA-256 into its row's hash cell and changes no other byte of the story; it prints `updated <n>`. A
//          second run prints `updated 0`. Any finding: exit 1 and nothing is written.
// check    Reads the switch optIn.frozenTests from the settings of the commit --base names: off, one line and exit
//          0; in error, exit 3. Everything else counts from THE BASE, the merge base of that commit and HEAD
//          (git merge-base), so naming the integration branch's tip works when it already holds other stories of
//          the batch: their tests and records are not in the story branch, and are not counted. No common commit:
//          exit 1. It reads the table from the base's copy of the story, never HEAD's or the disk's. The summary
//          line names both: `<base>..<HEAD> (the merge base of <--base> and HEAD)`. A finding when:
//            - the base's table has no rows, or a row has no hash ("nothing was frozen");
//            - a listed file at HEAD is gone, a link, a submodule, changed mode, or its blob has another hash
//              (a rename is a delete: renames are never followed);
//            - HEAD's copy of the story's `## Acceptance tests` section is not byte for byte the base's;
//            - an added line in a test file of `git diff -U0 --no-renames --no-ext-diff --no-textconv <base> HEAD`
//              holds a skip, only or todo marker (MARKERS below);
//            - the number of test declarations in all test files at HEAD is lower than at the base (both counts,
//              and each file whose count fell).
// prove    The work tree must be clean (the story file itself may differ: `record` has just written it), every
//          row must have a hash, every listed file must be committed at HEAD with that hash, and each must be an
//          argument of the command. Then it runs the command with no shell, in the top folder, with no input and
//          gitEnv(). A non-zero exit is the proof: it prints the `proved:` line and exits 0. Exit 0 → exit 1 (the
//          tests prove nothing yet); a signal or a timeout (PROVE_TIMEOUT_MS) → exit 1 (not a proof). Any refusal
//          runs nothing. `record` and `prove` read the settings on disk only to refuse when they are in error.
//
// TEST FILES are paths that fit TEST_PATTERNS, matched with matchesPath from opt-in.mjs. Declarations counted: JS
// it( and test( with their .each/.concurrent forms; Python `def test_` and `async def test_`.
//
// KEPT STRICT, ON PURPOSE: a formatting-only edit of a frozen file and a legitimate new skipIf both fail. The lead
// rules on each such case at the READY check and records the ruling in the story. No switch or option lets one
// through. What this cannot see: a marker reached through an alias (`const s = it.skip`), a runner config that
// excludes files (those belong in judgeFiles), and a test that fails before the build for the wrong reason (the
// lead reads one failure). The count is static: `it.each` and `parametrize` count once.
//
// WHICH REPO: the git repo of the working folder, chosen by openRepo from opt-in.mjs; every git command runs in its
// top folder with SAFE_GIT, gitEnv, no replace refs and literal pathspecs. Importing this file runs nothing.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync, statSync, writeSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, join, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import {
  gitEnv,
  isCommitName,
  matchesPath,
  openRepo,
  pathPatternProblem,
  readCommitSettings,
  readWorkTreeSettings,
  SAFE_GIT,
} from './opt-in.mjs'

const NAME = 'frozen-tests'
const STORY_PATTERN = 'docs/epics/*/stories/STORY-*.md'
const TEST_PATTERNS = Object.freeze(['**/*.test.*', '**/*.spec.*', '**/test_*.py', '**/*_test.py', '**/__tests__/**'])
const HEADING = '## Acceptance tests'
const DONE_WHEN = '## Done When'
const CONCERNS = '## Platform concerns touched'
const HEADER = ['Test file', 'SHA-256', 'Covers']
const PLACEHOLDER = '`sha256-<64 lower-case hex digits>`'
const REGULAR = ['100644', '100755']
const MAX_STORY_BYTES = 4 * 1024 * 1024
const MAX_GIT_BYTES = 1024 * 1024 * 1024
const GIT_TIMEOUT_MS = 120_000
const PROVE_TIMEOUT_MS = 60 * 60 * 1000
const USAGE = [
  'usage: node .saen/frozen-tests.mjs record <story file>',
  '       node .saen/frozen-tests.mjs check <story file> --base <commit>',
  '       node .saen/frozen-tests.mjs prove <story file> -- <command> [args...]',
].join('\n')

/** Skip, only and todo markers, on an added line of a test file. */
const MARKERS = [
  // vitest, jest and Playwright: it/test/describe with a marker, through any chain (test.describe.only, it.concurrent.skip)
  /(?<![\w$.])(?:it|test|describe)(?:\.\w+)*\.(?:skip|only|todo|skipIf|runIf|fails|fixme|fail)\b/,
  /(?<![\w$.])(?:xit|xtest|xdescribe|fit|fdescribe)\s*[(.`]/,
  // node:test
  /[{,]\s*(?:skip|todo|only)\s*(?=[:,}])/,
  /(?<![\w$.])t\.(?:skip|todo)\s*\(/,
  // pytest and unittest
  /\bpytest\.mark\.(?:skip|skipif|xfail)\b/,
  /\bpytest\.(?:skip|xfail|importorskip)\s*\(/,
  /\bunittest\.(?:skip|skipIf|skipUnless|expectedFailure)\b/,
  /@(?:skip|skipIf|skipUnless|expectedFailure)\b/,
]
const JS_DECLARATION = /(?<![\w$.])(?:it|test)(?:\.concurrent)?(?:\.each)?\s*[(`]/g
const PY_DECLARATION = /^[ \t]*(?:async[ \t]+)?def[ \t]+test_\w*[ \t]*\(/gm

class Usage extends Error {}
class Stop extends Error {} // a refusal: exit 1

/** Text with control and invisible characters escaped, safe to print on one line. */
function safe(value) {
  return String(value).replace(
    /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/gu,
    (c) => `\\u{${c.codePointAt(0).toString(16)}}`,
  )
}
const out = (line) => process.stdout.write(`${NAME}: ${safe(line)}\n`)
const err = (line) => process.stderr.write(`${NAME}: ${safe(line)}\n`)
const sha256 = (bytes) => `sha256-${createHash('sha256').update(bytes).digest('hex')}`
const isTestFile = (path) => TEST_PATTERNS.some((pattern) => matchesPath(pattern, path))
const utf8 = (bytes) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)

// ── git ──────────────────────────────────────────────────────────────────────

function runGit(top, args, input) {
  const r = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], {
    cwd: top,
    input,
    env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1' }),
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    maxBuffer: MAX_GIT_BYTES,
    timeout: GIT_TIMEOUT_MS,
  })
  if (r.error) throw new Stop(`cannot run git ${args[0]}: ${r.error.message}`)
  return { ok: r.status === 0, stdout: r.stdout, stderr: r.stderr.toString('utf8') }
}
function git(top, args, input) {
  const r = runGit(top, args, input)
  if (!r.ok) throw new Stop(`git ${args.filter((a) => !a.startsWith('-')).slice(0, 1)} failed: ${r.stderr.split('\n')[0]}`)
  return r.stdout
}

/** The full id of a commit name; a name that is unknown or fits more than one thing is a usage error. */
function commitId(top, name) {
  const r = runGit(top, ['-c', 'core.warnAmbiguousRefs=true', 'rev-parse', '--verify', `${name}^{commit}`])
  const full = r.stdout.toString('utf8').trim()
  if (!r.ok || !/^[0-9a-f]{40,64}$/.test(full)) throw new Usage(`${name} is not a known commit`)
  if (/is ambiguous/.test(r.stderr)) throw new Usage(`${name} is the name of more than one thing; give the full id`)
  return full
}

/** Every entry of a commit's tree: path → { mode, id }. */
function treeOf(top, commit) {
  const entries = new Map()
  const listed = git(top, ['ls-tree', '-r', '-z', '--full-tree', commit])
  let start = 0
  while (start < listed.length) {
    const end = listed.indexOf(0, start)
    const entry = listed.subarray(start, end === -1 ? listed.length : end).toString('utf8')
    start = end === -1 ? listed.length : end + 1
    const match = /^(\d{6}) \w+ ([0-9a-f]{40,64})\t(.*)$/s.exec(entry)
    if (match) entries.set(match[3], { mode: match[1], id: match[2] })
  }
  return entries
}

/** The bytes of each blob id. */
function blobsOf(top, ids) {
  const unique = [...new Set(ids)]
  const blobs = new Map()
  if (unique.length === 0) return blobs
  const all = git(top, ['cat-file', '--batch'], `${unique.join('\n')}\n`)
  let at = 0
  while (at < all.length) {
    const lineEnd = all.indexOf(10, at)
    const header = all.subarray(at, lineEnd).toString('utf8')
    const match = /^([0-9a-f]+) (\w+) (\d+)$/.exec(header)
    if (!match) throw new Stop(`git cat-file gave an object it cannot read: ${header}`)
    const size = Number(match[3])
    blobs.set(match[1], all.subarray(lineEnd + 1, lineEnd + 1 + size))
    at = lineEnd + 1 + size + 1
  }
  return blobs
}

/** git status entries (paths), not counting `except`. */
function dirtyPaths(top, pathspec = []) {
  const listed = git(top, [
    'status',
    '--porcelain=v1',
    '-z',
    '--no-renames',
    '--untracked-files=all',
    '--ignore-submodules=none',
    '--',
    ...pathspec,
  ])
  return listed
    .toString('utf8')
    .split('\0')
    .filter((entry) => entry.length > 3)
    .map((entry) => entry.slice(3))
}

// ── the story and its table ──────────────────────────────────────────────────

/** The story path from the top folder, or a usage error. */
function storyPath(top, arg) {
  const from = resolve(realpathSync(process.cwd()), arg)
  const path = relative(top, from).split(sep).join('/')
  if (path === '' || path === '..' || path.startsWith('../') || !matchesPath(STORY_PATTERN, path)) {
    throw new Usage(`the story file must be a path in the repo that fits ${STORY_PATTERN}`)
  }
  return path
}

/** The bytes of the story file on disk: a regular file, not a link. */
function readStory(top, path) {
  let fd
  try {
    fd = openSync(join(top, path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile()) throw new Stop(`${path} is not a regular file`)
    if (stat.size > MAX_STORY_BYTES) throw new Stop(`${path} is larger than ${MAX_STORY_BYTES} bytes`)
    return readFileSync(fd)
  } catch (error) {
    if (error instanceof Stop) throw error
    if (error.code === 'ELOOP') throw new Stop(`${path} is a symbolic link`)
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new Stop(`${path} is missing`)
    throw new Stop(`${path} cannot be read: ${error.message}`)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function storyText(bytes, path) {
  try {
    return utf8(bytes)
  } catch {
    throw new Stop(`${path} is not valid UTF-8`)
  }
}

/** The positions of the `|` that bound a table line's cells, or null when it is not one table line. */
function bars(line) {
  const at = []
  for (let i = 0; i < line.length; i += 1) if (line[i] === '|') at.push(i)
  return at
}

/**
 * The story's `## Acceptance tests`: { problems, rows, sections }. `sections` are the raw texts of every such
 * section (heading to the next heading of level 1 or 2), for comparing two copies. Each row is
 * { path, hash, line, from, to }: `hash` null before record; `from` and `to` bound the hash cell in the line.
 */
function parseStory(text, story) {
  const lines = text.split('\n')
  const plain = lines.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
  const problems = []
  const problem = (index, what) => problems.push(`${story}: line ${index + 1}: ${what}`)

  const headings = []
  let fence = null
  for (const [index, line] of plain.entries()) {
    const opens = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (opens) {
      if (fence === null) fence = opens[1]
      else if (opens[1][0] === fence[0] && opens[1].length >= fence.length) fence = null
      continue
    }
    if (fence !== null) continue
    const heading = /^(#{1,6})(?:[ \t]|$)/.exec(line)
    if (heading) headings.push({ index, level: heading[1].length, text: line.trimEnd() })
  }
  const ends = (start) => {
    const next = headings.find((h) => h.index > start && h.level <= 2)
    return next ? next.index : lines.length
  }
  const found = headings.filter((h) => h.text === HEADING)
  const sections = found.map((h) => lines.slice(h.index, ends(h.index)).join('\n'))
  if (found.length === 0) {
    problems.push(`${story}: there is no ${HEADING} section`)
    return { problems, rows: [], sections }
  }
  if (found.length > 1) problems.push(`${story}: ${HEADING} is there ${found.length} times`)

  const start = found[0].index
  const doneWhen = headings.find((h) => h.text === DONE_WHEN)
  const concerns = headings.find((h) => h.text === CONCERNS)
  if (doneWhen && doneWhen.index > start) problem(start, `${HEADING} must come after ${DONE_WHEN}`)
  if (concerns && concerns.index < start) problem(start, `${HEADING} must come before ${CONCERNS}`)

  const rows = []
  let state = 'before' // before, header, separator, rows, after
  let notUsed = false
  for (let index = start + 1; index < ends(start); index += 1) {
    const line = plain[index]
    const trimmed = line.trim()
    if (trimmed === '') continue
    if (trimmed.startsWith('|')) {
      if (state === 'after') {
        problem(index, 'a second table: the section holds one')
        continue
      }
      const at = bars(line)
      const cells = at.slice(0, -1).map((bar, n) => line.slice(bar + 1, at[n + 1]).trim())
      const closed = line.trimEnd().endsWith('|') && line.trimStart().startsWith('|')
      if (state === 'before') {
        if (!closed || cells.length !== 3 || cells.some((cell, n) => cell !== HEADER[n])) {
          problem(index, `the header row must be | ${HEADER.join(' | ')} |`)
        }
        state = 'header'
      } else if (state === 'header') {
        if (!closed || cells.length !== 3 || !cells.every((cell) => /^:?-{3,}:?$/.test(cell))) {
          problem(index, 'the separator row |---|---|---| must follow the header row')
        }
        state = 'rows'
      } else {
        const form = 'a row not in the form | `path` | `sha256-<64 lower-case hex digits>` | DW-1, DW-2 |'
        const path = /^`([^`]+)`$/.exec(cells[0] ?? '')
        const hash = /^`(sha256-[0-9a-f]{64})`$/.exec(cells[1] ?? '')
        const pending = cells[1] === '' || cells[1] === PLACEHOLDER
        if (!closed || cells.length !== 3 || !path || !(hash || pending) || !/^DW-\d+(?:, DW-\d+)*$/.test(cells[2])) {
          problem(index, form)
        } else if (pathPatternProblem(path[1]) !== null || path[1].includes('*')) {
          problem(index, `${path[1]} is not a path from the top folder`)
        } else if (rows.some((r) => r.path === path[1])) {
          problem(index, `${path[1]} is listed twice`)
        } else {
          rows.push({ path: path[1], hash: hash ? hash[1] : null, line: index, from: at[1] + 1, to: at[2] })
        }
      }
      continue
    }
    if (state !== 'before') state = 'after'
    if (trimmed === 'Not used') notUsed = true
    else if (/^- DW-/.test(trimmed) && !/^- DW-\d+: no test, because \S/.test(trimmed)) {
      problem(index, 'a line under the table must read - DW-N: no test, because <reason>')
    }
  }
  if (state === 'header') problem(start, 'the separator row |---|---|---| must follow the header row')
  if (notUsed && state !== 'before') problem(start, 'the section holds both a table and Not used')
  return { problems, rows, sections }
}

/** Why a tree entry is not a regular file, or null. */
function notRegular(entry, where) {
  if (!entry) return `not committed at ${where}`
  if (entry.mode === '120000') return `a symbolic link at ${where}`
  if (entry.mode === '160000') return `a submodule at ${where}`
  if (!REGULAR.includes(entry.mode)) return `not a regular file at ${where}`
  return null
}

/** Why a listed file is not as committed at HEAD on disk, or null. */
function notOnDisk(top, path) {
  try {
    const stat = lstatSync(join(top, path))
    if (stat.isSymbolicLink()) return 'a symbolic link in the work tree'
    if (!stat.isFile()) return 'not a regular file in the work tree'
  } catch {
    return 'missing in the work tree'
  }
  return dirtyPaths(top, [path]).length > 0 ? 'differs from HEAD in the work tree' : null
}

function settingsOk(result, where) {
  if (result.ok) return
  for (const error of result.errors) err(error)
  const e = new Error(`the settings ${where} are in error`)
  e.settings = true
  throw e
}

// ── the commands ─────────────────────────────────────────────────────────────

function record(top, story) {
  settingsOk(readWorkTreeSettings(top), 'on disk')
  const text = storyText(readStory(top, story), story)
  const { problems, rows } = parseStory(text, story)
  const findings = [...problems]
  if (problems.length === 0 && rows.length === 0) findings.push(`${story}: the table has no rows to record`)
  const head = findings.length === 0 ? treeOf(top, 'HEAD') : new Map()
  if (findings.length === 0) {
    for (const row of rows) {
      const why = notRegular(head.get(row.path), 'HEAD') ?? notOnDisk(top, row.path)
      if (why) findings.push(`${row.path}: ${why}`)
    }
  }
  if (findings.length > 0) return refuse(findings)

  const blobs = blobsOf(top, rows.map((row) => head.get(row.path).id))
  const lines = text.split('\n')
  const updated = []
  for (const row of rows) {
    const hash = sha256(blobs.get(head.get(row.path).id))
    if (hash === row.hash) continue
    const line = lines[row.line]
    lines[row.line] = `${line.slice(0, row.from)} \`${hash}\` ${line.slice(row.to)}`
    updated.push(`recorded ${row.path} ${hash}`)
  }
  if (updated.length > 0) {
    const fd = openSync(join(top, story), constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_TRUNC)
    try {
      const bytes = Buffer.from(lines.join('\n'), 'utf8')
      let written = 0
      while (written < bytes.length) written += writeSync(fd, bytes, written)
    } finally {
      closeSync(fd)
    }
  }
  for (const line of updated) out(line)
  out(`updated ${updated.length}`)
  return 0
}

/** Each added line of a test file between the two commits: { path, line, text }. */
function addedLines(top, base, head, paths) {
  const added = []
  for (const path of paths) {
    const diff = git(top, [
      'diff',
      '-U0',
      '--no-renames',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--no-relative',
      '--text',
      base,
      head,
      '--',
      path,
    ]).toString('utf8')
    let inHunk = false
    let number = 0
    for (const line of diff.split('\n')) {
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
      if (hunk) {
        inHunk = true
        number = Number(hunk[1])
      } else if (!inHunk) {
        continue
      } else if (line.startsWith('+')) {
        added.push({ path, line: number, text: line.slice(1) })
        number += 1
      } else if (line.startsWith(' ')) {
        number += 1
      }
    }
  }
  return added
}

/** The number of test declarations in each test file of a tree. */
function countTests(top, tree) {
  const files = [...tree].filter(([path, entry]) => REGULAR.includes(entry.mode) && isTestFile(path))
  const blobs = blobsOf(top, files.map(([, entry]) => entry.id))
  const counts = new Map()
  for (const [path, entry] of files) {
    const text = blobs.get(entry.id).toString('utf8')
    const pattern = path.toLowerCase().endsWith('.py') ? PY_DECLARATION : JS_DECLARATION
    counts.set(path, (text.match(pattern) ?? []).length)
  }
  return counts
}

function check(top, story, baseName) {
  const given = commitId(top, baseName)
  const settings = readCommitSettings(given, top)
  settingsOk(settings, `at ${given.slice(0, 12)}`)
  if (!settings.settings.optIn.frozenTests) {
    out(`optIn.frozenTests is off at ${given.slice(0, 12)}: nothing to check`)
    return 0
  }
  const head = commitId(top, 'HEAD')
  // THE BASE: the merge base of --base and HEAD (the header of this file)
  const fork = runGit(top, ['merge-base', given, head])
  const base = fork.stdout.toString('utf8').trim()
  if (!fork.ok || !/^[0-9a-f]{40,64}$/.test(base)) throw new Stop(`${given.slice(0, 12)} and HEAD have no common commit`)
  const compared = `${base.slice(0, 12)}..${head.slice(0, 12)} (the merge base of ${given.slice(0, 12)} and HEAD)`
  const baseTree = treeOf(top, base)
  const headTree = treeOf(top, head)
  const findings = []

  // the base's table
  const storyAt = (tree) => {
    const entry = tree.get(story)
    if (!entry || !REGULAR.includes(entry.mode)) return null
    return storyText(blobsOf(top, [entry.id]).get(entry.id), story)
  }
  const baseText = storyAt(baseTree)
  let rows = []
  let baseSections = []
  if (baseText === null) {
    findings.push(`nothing was frozen: ${story} is not a file in the base`)
  } else {
    const parsed = parseStory(baseText, story)
    findings.push(...parsed.problems)
    rows = parsed.rows
    baseSections = parsed.sections
    if (parsed.problems.length === 0 && rows.length === 0) findings.push("nothing was frozen: the base's table has no rows")
    for (const row of rows) if (row.hash === null) findings.push(`nothing was frozen: ${row.path} has no hash in the base's table`)
  }

  // HEAD's copy of the table
  if (baseText !== null) {
    const headText = storyAt(headTree)
    const headSections = headText === null ? null : parseStory(headText, story).sections
    if (headSections === null || headSections.join('\0') !== baseSections.join('\0')) {
      findings.push(`the story changed its own table: HEAD's ${HEADING} is not the base's`)
    }
  }

  // the frozen files, judged by the base's hashes
  const frozen = rows.filter((row) => row.hash !== null)
  const headBlobs = blobsOf(
    top,
    frozen.map((row) => headTree.get(row.path)).filter((entry) => entry && REGULAR.includes(entry.mode)).map((entry) => entry.id),
  )
  for (const row of frozen) {
    const entry = headTree.get(row.path)
    const before = baseTree.get(row.path)
    if (!entry) {
      findings.push(`${row.path}: gone at HEAD`)
      continue
    }
    const why = notRegular(entry, 'HEAD')
    if (why) {
      findings.push(`${row.path}: ${why}`)
      continue
    }
    if (!before) findings.push(`${row.path}: not committed in the base`)
    else if (before.mode !== entry.mode) findings.push(`${row.path}: its mode changed from ${before.mode} to ${entry.mode}`)
    const hash = sha256(headBlobs.get(entry.id))
    if (hash !== row.hash) findings.push(`${row.path}: changed: ${hash} at HEAD, ${row.hash} frozen`)
  }

  // markers on added lines of test files
  const changed = git(top, ['diff', '--name-only', '-z', '--no-renames', '--no-ext-diff', '--no-relative', base, head])
    .toString('utf8')
    .split('\0')
    .filter((path) => path !== '' && isTestFile(path) && headTree.has(path))
  for (const { path, line, text } of addedLines(top, base, head, changed)) {
    for (const marker of MARKERS) {
      const match = marker.exec(text)
      if (match) {
        findings.push(`${path}:${line}: a new skip, only or todo marker: ${match[0].trim()}`)
        break
      }
    }
  }

  // the number of tests
  const before = countTests(top, baseTree)
  const after = countTests(top, headTree)
  const total = (counts) => [...counts.values()].reduce((sum, n) => sum + n, 0)
  if (total(after) < total(before)) {
    findings.push(`the number of tests fell from ${total(before)} at the base to ${total(after)} at HEAD`)
    for (const [path, n] of before) {
      const now = after.get(path) ?? 0
      if (now < n) findings.push(`${path}: ${n} -> ${now} tests`)
    }
  }

  if (findings.length > 0) return refuse(findings, compared)
  out(`ok: ${frozen.length} frozen files unchanged, no new skip, only or todo marker, ${total(before)} -> ${total(after)} tests, ${compared}`)
  return 0
}

function prove(top, story, command) {
  settingsOk(readWorkTreeSettings(top), 'on disk')
  const text = storyText(readStory(top, story), story)
  const { problems, rows } = parseStory(text, story)
  const findings = [...problems]
  if (problems.length === 0 && rows.length === 0) findings.push(`${story}: the table has no rows`)
  for (const row of rows) if (row.hash === null) findings.push(`${row.path}: no hash recorded: run record first`)
  if (findings.length > 0) return refuse(findings)

  const dirty = dirtyPaths(top).filter((path) => path !== story)
  if (dirty.length > 0) findings.push(`the work tree is not clean: ${dirty.slice(0, 5).join(', ')}`)
  const head = commitId(top, 'HEAD')
  const tree = treeOf(top, head)
  const regular = rows.filter((row) => notRegular(tree.get(row.path), 'HEAD') === null)
  const blobs = blobsOf(top, regular.map((row) => tree.get(row.path).id))
  const args = new Set(command.slice(1).map((arg) => resolve(top, arg)))
  for (const row of rows) {
    const why = notRegular(tree.get(row.path), 'HEAD')
    if (why) findings.push(`${row.path}: ${why}`)
    else if (sha256(blobs.get(tree.get(row.path).id)) !== row.hash) {
      findings.push(`${row.path}: off its hash: HEAD's blob is not ${row.hash}`)
    }
    if (!args.has(join(top, row.path))) findings.push(`${row.path}: not an argument of the command`)
  }
  if (findings.length > 0) return refuse(findings)

  const r = spawnSync(command[0], command.slice(1), {
    cwd: top,
    env: gitEnv(),
    stdio: ['ignore', 'inherit', 'inherit'],
    shell: false,
    timeout: PROVE_TIMEOUT_MS,
    killSignal: 'SIGKILL',
  })
  if (r.error && r.error.code === 'ETIMEDOUT') return refuse([`stopped: not a proof (timed out after ${PROVE_TIMEOUT_MS / 60000} minutes)`])
  if (r.error) return refuse([`cannot run the command: ${r.error.message}`])
  if (r.signal) return refuse([`stopped: not a proof (signal ${r.signal})`])
  if (r.status === 0) return refuse(['the tests pass before the build: they prove nothing yet'])
  out(`proved: the acceptance tests fail before the build (exit ${r.status}) on ${head}`)
  return 0
}

function refuse(findings, compared) {
  for (const finding of findings) out(`finding: ${finding}`)
  out(`failed: ${findings.length} finding${findings.length === 1 ? '' : 's'}${compared ? `, ${compared}` : ''}`)
  return 1
}

/** The command and its arguments, or a usage error. */
function parseArgs(args) {
  const [command, story, ...rest] = args
  if (!['record', 'check', 'prove'].includes(command)) throw new Usage('the command must be record, check or prove')
  if (typeof story !== 'string' || story === '' || story.startsWith('-') || /[\u0000-\u001f\u007f]/.test(story)) {
    throw new Usage('the story file is missing or not a path')
  }
  if (command === 'record' && rest.length !== 0) throw new Usage('record takes the story file only')
  if (command === 'check') {
    const [option, base] = rest
    if (rest.length !== 2 || option !== '--base') throw new Usage('check takes the story file and --base <commit>')
    if (!isCommitName(base) || !/^[A-Za-z0-9][A-Za-z0-9._/~^@{}-]*$/.test(base)) {
      throw new Usage('the base must be a commit name: letters, digits and . _ / ~ ^ @ { } -, not starting with -')
    }
  }
  if (command === 'prove' && (rest[0] !== '--' || rest.length < 2 || rest[1] === '')) {
    throw new Usage('prove takes the story file, then --, then the command and its arguments')
  }
  return { command, story, rest }
}

// Returns the exit code. Output is written before returning, and the process ends on its own.
function main(args) {
  try {
    const { command, story: arg, rest } = parseArgs(args)
    const { ok, error, top } = openRepo()
    if (!ok) throw new Stop(error)
    const story = storyPath(top, arg)
    if (command === 'record') return record(top, story)
    if (command === 'check') return check(top, story, rest[1])
    return prove(top, story, rest.slice(1))
  } catch (error) {
    if (error instanceof Usage) {
      process.stderr.write(`${NAME}: usage error: ${safe(error.message)}\n${USAGE}\n`)
      return 2
    }
    if (error && error.settings) {
      err(error.message)
      return 3
    }
    if (error instanceof Stop) return refuse([error.message])
    return refuse([`unexpected error: ${error && error.message ? error.message : error}`])
  }
}

/**
 * How node started this script: 'file' from its file, also through a symbolic link; 'text' when node was given
 * its text, through stdin or with -e; 'folder' for `node <folder>`; null when it was imported.
 */
function startedFrom() {
  try {
    const own = fileURLToPath(import.meta.url)
    if (/^\[eval\d+\]$/.test(basename(own))) return 'text'
    const [, arg] = process.argv
    if (realpathSync(arg) === realpathSync(own)) return 'file'
    const isCode = process.execArgv.some((option) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(option))
    if (isCode || !statSync(arg).isDirectory()) return null
    return realpathSync(createRequire(own).resolve(arg)) === realpathSync(own) ? 'folder' : null
  } catch {
    return null
  }
}

const started = startedFrom()
if (started === 'file') process.exitCode = main(process.argv.slice(2))
if (started === 'text' || started === 'folder') {
  process.stderr.write(`${NAME}: usage error: start this script from its file, not from a folder, through stdin or with -e\n`)
  process.exitCode = 2
}
