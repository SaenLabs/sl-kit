#!/usr/bin/env node
// release-checks.mjs: the release checklist (kit 1.9.8): what each epic asks the release to verify, added through this
// command only, and the release's own order: start, the release run, tick, close (design attack H1, H2, H3, H5).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's scripts beside it. It starts only git, from a list of arguments and never
// through a shell. Importing it runs nothing; the system argument of main is for tests.
//
//   node .saen/release-checks.mjs add --epic <folder> --what <text> --verify <kind:value>[,..] [--paths <pattern>[,..]]
//       --evidence test|screenshot|log-line|live-row|manual
//       adds an entry to docs/releases/checks/next/<folder>.md and prints its id, `<epic number>-<n>`, alone. kind:
//       route, flow, screen, device or manual; --paths: opt-in.mjs path patterns of the files the entry covers (M4)
//   node .saen/release-checks.mjs add --epic <folder> --none "<reason>"
//       records that the epic has nothing to check at release (10 to 300 printable characters)
//       `add` runs only in a worktree on the epic's integration branch (the default refs' integrationBranch, else
//       feature/epic-{NN}-{slug}), never in a story worktree or on the default branch (H2)
//   node .saen/release-checks.mjs correct --id <id> --why <text> [--what ..] [--verify ..] [--paths ..] [--evidence ..]
//       adds a row that supersedes the entry's fields given; on an entry already on a default ref only --verify and
//       --paths, and only adding items: none is dropped or swapped (H3)
//   node .saen/release-checks.mjs status [--epic <folder>]
//       one line an entry, `<id> <epic> open|ticked|none <what>`, then `entries: <n> open, <m> ticked`
//   node .saen/release-checks.mjs start --version <v>
//       once every checklist file is intact on disk and at HEAD (release-checks-file.mjs readChecklist), committed,
//       and append-only over every default-ref commit since the last close (historyLines, M3): adds to _release.md a
//       start row holding HEAD's commit. Open entries do not stop it: they are ticked after the release run
//   node .saen/release-checks.mjs tick --id <id> --evidence <kind>:<value> [--evidence ..]
//       after a start row and the release run: the evidence release-checks-evidence.mjs takes (L4)
//   node .saen/release-checks.mjs close --version <v>
//       once no entry is open, a passing release-run record is on the start commit, and owed.mjs owedLines of every
//       epic merged since the last close (an epic file in next/, or a docs/epics/<folder> changed on the default branch
//       since then), judged against that run, print nothing (H5): adds a close row, moves next/'s files to
//       docs/releases/checks/<v>/ (each made new, O_EXCL, never a link) and leaves next/ a new _release.md whose
//       Follows line is the close row's hash
// Exit codes: 0 done; 1 refused or a chain broken; 2 bad arguments, or not started from its file.
// It writes nothing outside docs/releases/checks/ (release-checks-file.mjs THE WRITES): docs/releases/<v>.md
// (release-report.mjs) and docs/releases/<slug>/HANDOFF.md stay untouched.
//
// Exports: SYSTEM, main(args, system).
import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, isAbsolute } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { defaultRefCommits } from './check-chain.mjs'
import { openRepo } from './opt-in.mjs'
import { safeText } from './run-ledger.mjs'
import { owedAtClose, parseEvidence, passingRuns, releaseRuns, SYSTEM as EVIDENCE_SYSTEM, tickProblem } from './release-checks-evidence.mjs'
import { appendOnly, appendRow, createFile, diskFiles, EPIC, EVIDENCE, headerOf, historyLines, isPaths, isText, isVerify,
  NEXT, parseFile, readChecklist, Refusal, RELEASE, removeFile, ROOT, rowLine, sinceClose, VERSION } from './release-checks-file.mjs'

const NAME = 'release-checks'
const INTEGRATION = 'feature/epic-{NN}-{slug}'
const ID = /^\d{1,4}-\d{1,4}$/
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const USAGE = [
  'usage: node .saen/release-checks.mjs add --epic <folder> --what <text> --verify <kind:value>[,..] [--paths <pattern>[,..]]',
  '         --evidence test|screenshot|log-line|live-row|manual',
  '       node .saen/release-checks.mjs add --epic <folder> --none "<reason>"',
  '       node .saen/release-checks.mjs correct --id <id> --why <text> [--what ..] [--verify ..] [--paths ..] [--evidence ..]',
  '       node .saen/release-checks.mjs status [--epic <folder>]',
  '       node .saen/release-checks.mjs start --version <v>',
  '       node .saen/release-checks.mjs tick --id <id> --evidence <kind>:<value> [--evidence ..]',
  '       node .saen/release-checks.mjs close --version <v>',
].join('\n')
const FLAGS = {
  add: ['epic', 'what', 'verify', 'paths', 'evidence', 'none'],
  correct: ['id', 'why', 'what', 'verify', 'paths', 'evidence'],
  status: ['epic'],
  start: ['version'],
  tick: ['id', 'evidence'],
  close: ['version'],
}
const short = (sha) => String(sha).slice(0, 12)
/** An error's text as it may be printed, line by line (a refusal can name several rows). */
const why = (error) => String(error instanceof Error ? error.message : error).split('\n').slice(0, 50)
  .map((line) => safeText(line).slice(0, 600)).join('\n')
const refuse = (text) => {
  throw new Refusal(text)
}

/** release-checks-evidence.mjs's system (git, state folder, clock, the release runs, the owner's log) and out and err.
 * Tests pass their own. */
export const SYSTEM = Object.freeze({
  ...EVIDENCE_SYSTEM,
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
})

// ── the arguments ────────────────────────────────────────────────────────────
const SHAPES = {
  epic: [(v) => EPIC.test(v), 'an epic folder name (<number>-<name>)'],
  what: [(v) => isText(v, 1, 300), '1 to 300 characters, with no control character, line break or |'],
  verify: [(v) => v.split(',').every(isVerify), 'route:, flow:, screen:, device: or manual: items, each 1 to 200 characters, with no | or ,'],
  paths: [(v) => v.split(',').every(isPaths), 'path patterns (opt-in.mjs), with no |'],
  evidence: [(v) => EVIDENCE.includes(v), 'test, screenshot, log-line, live-row or manual'],
  none: [(v) => isText(v, 10, 300), '10 to 300 printable characters, with no |'],
  id: [(v) => ID.test(v), 'an entry id (<epic number>-<n>)'],
  why: [(v) => isText(v, 10, 300), '10 to 300 printable characters, with no |'],
  version: [(v) => VERSION.test(v), 'a version such as 1.2.3'],
}
/** { command, ...values } or { bad } (why an argument is bad, exit 2). */
function parse(args) {
  const [command, ...rest] = args
  if (!Object.hasOwn(FLAGS, command ?? '')) return { bad: 'no command, or an unknown one' }
  const asked = { command, given: [] }
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i], rest[i + 1]]
    const name = /^--([a-z]+)$/.exec(flag ?? '')?.[1]
    if (!FLAGS[command].includes(name) || typeof value !== 'string') {
      return { bad: `${safeText(String(flag)).slice(0, 40)} is not an option of ${command}, or has no value` }
    }
    if (command === 'tick' && name === 'evidence') {
      asked.given.push(value)
      continue
    }
    if (Object.hasOwn(asked, name)) return { bad: `--${name} is given twice` }
    if (!SHAPES[name][0](value)) return { bad: `--${name} must be ${SHAPES[name][1]}` }
    asked[name] = value
  }
  const has = (...names) => names.every((one) => asked[one] !== undefined)
  const lacks = (...names) => names.every((one) => asked[one] === undefined)
  const fit = {
    add: has('epic') && (asked.none !== undefined ? lacks('what', 'verify', 'paths', 'evidence') : has('what', 'verify', 'evidence')),
    correct: has('id', 'why') && !lacks('what', 'verify', 'paths', 'evidence'),
    status: true,
    start: has('version'),
    close: has('version'),
    tick: has('id') && asked.given.length > 0,
  }[command]
  if (!fit) return { bad: `${command} lacks an option it needs, or has options that do not go together` }
  if (command === 'tick') {
    asked.evidence = parseEvidence(asked.given)
    if (asked.evidence === null) {
      return { bad: '--evidence must be run:<record id>, test:<path>, screenshot:<path>, log-line:<record id>:<text>, ' +
        'live-row:<row>@<path> or quote:<text>, each kind once' }
    }
  }
  return asked
}
const listOf = (value) => (value === undefined ? undefined : value.split(','))

// ── the repo ─────────────────────────────────────────────────────────────────
const gitOf = (top, system) => (...args) => {
  const r = system.git(top, args)
  return { ok: r.status === 0, out: r.stdout ?? '' }
}
/** The checklist on disk, or refuses naming the broken file and row. */
function intact(top, system, commit = null) {
  const read = readChecklist(top, commit, system)
  if (read.error) refuse(`the checklist is broken${commit === null ? '' : ` at ${short(commit)}`}: ${read.error}`)
  return read
}
/** Whether the epic's integration branch is `branch` (the default refs' integrationBranch, as check-gate.mjs). */
function isIntegration(top, epic, branch, system) {
  const git = gitOf(top, system)
  let template = INTEGRATION
  for (const ref of defaultRefCommits((...args) => system.git(top, args))) {
    const shown = git('show', `${ref}:.saen/process.json`)
    let value = null
    try { value = shown.ok ? JSON.parse(shown.out).integrationBranch : null } catch { /* not JSON: the default */ }
    if (typeof value === 'string' && value.includes('{NN}')) {
      template = value
      break
    }
  }
  const [, nn] = EPIC.exec(epic)
  const escaped = template.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const fits = new RegExp(`^${escaped.replace('\\{NN\\}', `0*${Number(nn)}`).replace('\\{slug\\}', '[^/]+')}$`)
  return fits.test(branch)
}
/** The line a new row chains to: the last row, else the Follows line. */
const lastLine = (text, rows, name) => rows.at(-1)?.line ?? (text === null ? headerOf(name) : text.split('\n'))[5]
/** Adds the row of `op` to next/<name>; build(parsed rows) gives [id, data] after the file on disk is checked again. */
function addRow(top, name, op, build, system) {
  const own = name === RELEASE ? '_release' : name.slice(0, -3)
  let line = null
  appendRow(top, `${NEXT}/${name}`, (text) => {
    const parsed = text === null ? { rows: [] } : parseFile(name, text)
    if (parsed.error) refuse(`${NEXT}/${name}: ${parsed.error}; nothing written`)
    const [id, data] = build(parsed.rows)
    line = rowLine(lastLine(text, parsed.rows, own), op, id, new Date(system.wall()).toISOString(), data)
    return `${text === null ? `${headerOf(own).join('\n')}\n` : ''}${line}\n`
  })
  return line
}
const onlyEntry = (read, id) => {
  const found = read.entries.filter((one) => one.id === id)
  if (found.length !== 1) refuse(found.length === 0 ? `there is no entry ${id}` : `${id} names entries of two epics`)
  return found[0]
}

// ── the commands ─────────────────────────────────────────────────────────────
function add(asked, top, system) {
  const git = gitOf(top, system)
  const branch = git('symbolic-ref', '-q', 'HEAD').out.trim().replace(/^refs\/heads\//, '')
  if (!isIntegration(top, asked.epic, branch, system)) {
    refuse(`add runs only in a worktree on ${asked.epic}'s integration branch; this one is on ${safeText(branch) || 'no branch'}`)
  }
  if (!lstatSync(`${top}/docs/epics/${asked.epic}`, { throwIfNoEntry: false })?.isDirectory()) refuse(`there is no docs/epics/${asked.epic}`)
  intact(top, system)
  const number = String(Number(EPIC.exec(asked.epic)[1]))
  let id = null
  addRow(top, `${asked.epic}.md`, asked.none === undefined ? 'add' : 'none', (rows) => {
    id = `${number}-${rows.filter((row) => row.op !== 'correct').length + 1}`
    return [id, asked.none === undefined
      ? { what: asked.what, verify: listOf(asked.verify), paths: listOf(asked.paths) ?? [], evidence: asked.evidence }
      : { reason: asked.none }]
  }, system)
  system.out(`${id}\n`)
  return 0
}

function correct(asked, top, system) {
  const entry = onlyEntry(intact(top, system), asked.id)
  if (entry.none) refuse(`${entry.id} is a none entry: add an entry instead`)
  const git = gitOf(top, system)
  const onDefault = defaultRefCommits((...args) => system.git(top, args))
    .some((ref) => git('show', `${ref}:${entry.path}`).out.split('\n').includes(entry.row.line))
  const fields = Object.fromEntries(['what', 'verify', 'paths', 'evidence'].filter((key) => asked[key] !== undefined)
    .map((key) => [key, ['verify', 'paths'].includes(key) ? listOf(asked[key]) : asked[key]]))
  if (onDefault) {
    if (fields.what !== undefined || fields.evidence !== undefined) {
      refuse(`${entry.id} is on a default ref: correct may only add --verify and --paths items`)
    }
    for (const key of ['verify', 'paths']) {
      const dropped = fields[key] === undefined ? [] : entry[key].filter((item) => !fields[key].includes(item))
      if (dropped.length > 0) refuse(`${entry.id} is on a default ref: correct may not drop or swap ${key} ${safeText(dropped.join(','))}`)
    }
  }
  addRow(top, basename(entry.path), 'correct', () => [entry.id, { why: asked.why, ...fields }], system)
  system.out(`corrected: ${entry.id}\n`)
  return 0
}

function status(asked, top, system) {
  const read = readChecklist(top, null, system)
  if (read.error) {
    system.err(`${NAME}: the checklist is broken: ${read.error}\n`)
    return 1
  }
  const shown = read.entries.filter((one) => asked.epic === undefined || one.epic === asked.epic)
  for (const one of shown) system.out(`${one.id} ${one.epic} ${one.state} ${safeText(one.what)}\n`)
  const count = (state) => shown.filter((one) => one.state === state).length
  system.out(`entries: ${count('open')} open, ${count('ticked')} ticked\n`)
  return 0
}

/** Refuses with every line of the checklist's history since the last close that breaks append-only. */
function historyIntact(top, system) {
  const git = gitOf(top, system)
  const head = git('rev-parse', 'HEAD').out.trim()
  const lines = [...historyLines(top, system), ...defaultRefCommits((...args) => system.git(top, args))
    .filter((ref) => ref !== head && git('merge-base', '--is-ancestor', ref, head).ok)
    .flatMap((ref) => appendOnly(top, ref, head, system))]
  if (lines.length > 0) refuse(`the checklist is not append-only:\n${[...new Set(lines)].join('\n')}`)
  return head
}

function start(asked, top, system) {
  intact(top, system)
  const git = gitOf(top, system)
  const head = git('rev-parse', 'HEAD').out.trim()
  if (!COMMIT.test(head)) refuse('HEAD is no commit')
  intact(top, system, head)
  const changes = git('status', '--porcelain', '-z', '--untracked-files=all', '--', ROOT).out.split('\0').filter(Boolean)
  // an untracked dot-file (.DS_Store) is no checklist change (F-L4)
  if (changes.some((one) => !/^\?\? (?:.*\/)?\.[^/]*$/s.test(one))) refuse(`${ROOT} has changes that are not committed: commit the checklist first`)
  if (existsSync(`${top}/${ROOT}/${asked.version}`)) refuse(`${asked.version} is already closed (${ROOT}/${asked.version})`)
  historyIntact(top, system)
  addRow(top, RELEASE, 'start', () => [asked.version, { commit: head }], system)
  system.out(`started: release ${asked.version} on ${short(head)}; next: the release run, then tick each entry, then close\n`)
  return 0
}

function tick(asked, top, system) {
  const read = intact(top, system)
  const { start: begun } = read.release
  if (begun === null) refuse('no start row: tick follows start --version <v> and the release run')
  const entry = onlyEntry(read, asked.id)
  if (entry.none) refuse(`${entry.id} is a none entry: there is nothing to tick`)
  if (entry.state === 'ticked') refuse(`${entry.id} is already ticked`)
  const problem = tickProblem({ top, entry, start: begun, given: asked.evidence }, system)
  if (problem) refuse(problem)
  addRow(top, RELEASE, 'tick', () => [entry.id, { epic: entry.epic, evidence: asked.given }], system)
  system.out(`ticked: ${entry.id}\n`)
  return 0
}

function close(asked, top, system) {
  const read = intact(top, system)
  const { start: begun } = read.release
  if (begun === null || begun.version !== asked.version) refuse(`there is no start row of ${asked.version}`)
  if (existsSync(`${top}/${ROOT}/${asked.version}`)) refuse(`${ROOT}/${asked.version} is already there`)
  const head = historyIntact(top, system)
  const open = read.entries.filter((one) => one.state === 'open')
  if (open.length > 0) refuse(open.map((one) => `entry ${one.id} (${one.epic}) is open: tick it first`).join('\n'))
  const run = passingRuns(releaseRuns(top, system), begun).at(-1)
  if (!run) refuse(`no passing release run of ${asked.version} on ${short(begun.commit)}`)
  const git = gitOf(top, system)
  const changed = git('log', '--format=', '--name-only', '--full-history', begun.commit,
    ...sinceClose(top, begun.commit, system), '--', 'docs/epics/').out.split('\n')
  const epics = [...new Set([...read.entries.map((one) => one.epic),
    ...changed.map((path) => path.split('/')[2]).filter((one) => one && EPIC.test(one))])].sort()
  const owed = owedAtClose({ top, start: begun, run, epics }, system)
  if (owed.length > 0) refuse(`what merged epics owe is not covered by release run ${run.id}:\n${owed.join('\n')}`)
  const line = addRow(top, RELEASE, 'close', () => [asked.version, { commit: head, run: run.id }], system)
  const disk = diskFiles(top)
  if (disk.error) refuse(disk.error)
  for (const [path, text] of disk.files) createFile(top, `${ROOT}/${asked.version}/${basename(path)}`, text)
  for (const path of disk.files.keys()) removeFile(top, path)
  createFile(top, `${NEXT}/${RELEASE}`, `${headerOf('_release', /([0-9a-f]{16}) \|$/.exec(line)[1]).join('\n')}\n`)
  system.out(`closed: release ${asked.version}; ${disk.files.size} files moved to ${ROOT}/${asked.version}/\n`)
  return 0
}

/** Returns the exit code. A test passes its own system. */
export async function main(args, system = SYSTEM) {
  const asked = parse(args)
  if (asked.bad) {
    system.err(`${NAME}: ${asked.bad}\n${USAGE}\n`)
    return 2
  }
  try {
    const repo = openRepo(system.cwd())
    if (!repo.ok) refuse(`no repo here: ${repo.error}`)
    const own = { ...system, cwd: () => repo.top }
    return { add, correct, status, start, tick, close }[asked.command](asked, repo.top, own)
  } catch (error) {
    system.err(`${NAME}: ${error instanceof Refusal ? 'refused: ' : 'failed: '}${why(error)}\n`)
    return 1
  }
}

/** How node started this script: 'file', 'text' (stdin, -e), 'search' (`node <folder>`), or null when imported. */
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
if (started === 'file') process.exitCode = await main(process.argv.slice(2))
else if (started !== null) process.exitCode = (process.stderr.write(`${NAME}: start this script from its file, by its full name\n${USAGE}\n`), 2)
