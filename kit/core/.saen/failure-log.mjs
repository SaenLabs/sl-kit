#!/usr/bin/env node
// failure-log.mjs: every failed run and guard override of an epic in one list, with the cause, the fix and the
// prevention of each, and the lists the retro and the kit need.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's own stores. It starts nothing. Importing it runs nothing; the system argument
// of each function is for tests.
//
//   node .saen/failure-log.mjs list --epic E [--open]
//       one line a failure: `<id> <time> <source> <story or -> <open|explained> <what>`, oldest first, then a count and
//       `not matched to an epic: <n> broker stops, <n> guard overrides`. --open lists only the failures with no cause
//       and exits 1 while there is one; otherwise exit 0.
//   node .saen/failure-log.mjs explain <id> [<id> ...] --cause TEXT --fix TEXT --prevent TEXT [--kit] [--epic E]
//       adds the three texts to a failure (10 to 500 characters each); a second call replaces them. --kit says the
//       cause is the kit (once said it stays). --epic is needed for a broker stop or a guard override. Up to 200 ids
//       share the same texts; all or none: an unknown, badly shaped or repeated id writes nothing and is named.
//   node .saen/failure-log.mjs explain --open --epic E (--story S | --what TEXT) --cause T --fix T --prevent T [--kit]
//       the same for the open failures of story S, or whose shown text holds TEXT (plain text). One that already has
//       a cause is left alone. --open alone, or a TEXT under 4 characters, is refused. It prints each failure it
//       explained as `list` does, then the number still open; none found is exit 1.
//   node .saen/failure-log.mjs add --epic E --what TEXT [--story S] [--kit]
//       adds a problem no script saw, such as an unclear rule; prints its id.
//   node .saen/failure-log.mjs report --epic E
//       writes docs/epics/<E>/_evidence/failures.md (one row a failure; the same cause grouped; no cause first), and
//       one draft per --kit cause through kit-feedback.mjs new. Nothing is sent.
// Exit codes: 0 done; 1 refused, a finding, or a store that cannot be read; 2 usage; 3 not in a repo.
//
// WHERE THEY COME FROM (read from there, never copied): the check records (a failed run; fail-before runs, which are
// meant to fail, are never listed; a full run that ended `changed` or `incomplete` is one, whatever its exit code, a
// `cut` one is not: the PR rule asks for its files), the re-run records (verdict fail), the batch records
// (`<repo id>.batches.jsonl` of the check-records folder; no file is no lines; a part on a tree that was not clean
// failed too), the broker's idle stops, and the guard override log. A stop and an override carry no epic: one is
// listed only when its label or pattern names the epic folder or one of its stories (`<epic number>.<n>`); the
// others are counted. Failures a script or a person added (`addFailure`, `add`) are in `<state
// folder>/failures/<repo id>.jsonl`, with the explain lines: one JSON object a line, the last line of an id wins.
//
// FOR THE OTHER KIT SCRIPTS: addFailure(entry, system) adds { epic, story, source, what, commit, checks, complete, kit }
// (id, time and v are added) and returns the id, or null after one line when it cannot: it never throws and never
// changes the caller's exit code.
import { createHash, randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { history } from './broker-log.mjs'
import { read as readChecks, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { main as feedback, scan, SYSTEM as FEEDBACK } from './kit-feedback.mjs'
import { EPIC, readReruns } from './rerun-records.mjs'
import { appendLine, openState, safeText } from './run-ledger.mjs'

const NAME = 'failure-log'
const USAGE = `usage: node .saen/${NAME}.mjs list --epic E [--open] | explain <id>... --cause T --fix T --prevent T [--kit]` +
  ` [--epic E] | explain --open --epic E --story S|--what T --cause T ... | add --epic E --what T [--story S] [--kit] | report --epic E`
export const SOURCES = Object.freeze(['run', 'override', 'broker-stop', 'by-hand'])
const PREFIX = { run: 'r', override: 'o', 'broker-stop': 's', 'by-hand': 'h' }
const STORY = /^\d{1,4}\.\d{1,3}[a-z]?$/
const ID = /^[a-z]-[0-9a-f]{8}$/
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const VALUE_FLAGS = ['epic', 'story', 'cause', 'fix', 'prevent', 'what']
const MIN_TEXT = 10
const MIN_WHAT = 4 // less of a text would fit nearly every failure
const MAX_TEXT = 500
const MAX_CHECKS = 200
const OVERRIDES = 'guard-overrides.jsonl'
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/
const why = (error) => (error instanceof Error ? error.message : String(error))
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const clip = (text, n = MAX_TEXT) => safeText(String(text)).slice(0, n)

/** check-records.mjs's system (state folder, repo id, git, uid, clock) and what this file adds. Tests pass their own. */
export const SYSTEM = Object.freeze({
  ...RECORDS_SYSTEM,
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  names: () => process.env.PUBLIC_SAFE_NAMES_FILE,
})

const repoId = (system) => {
  const id = attempt(() => system.repo(system.cwd()).repo)
  if (typeof id !== 'string' || id === '') throw new Error('the working folder is not in a git repo')
  return id
}
const storeOf = (system) => `failures/${repoId(system)}.jsonl`

/** The lines of a store of the state folder, `.1` first, as parsed objects; a line that is not JSON is skipped. */
function lines(state, name, system) {
  const found = []
  for (const one of [`${name}.1`, name]) {
    const text = state.read(one)?.toString('utf8') ?? ''
    for (const line of text.split('\n')) {
      const value = attempt(() => JSON.parse(line))
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) found.push(value)
    }
  }
  return found
}

// ── adding ───────────────────────────────────────────────────────────────────
const isText = (value, min = 1) => typeof value === 'string' && value.length >= min && value.length <= MAX_TEXT &&
  !HIDDEN.test(value)
function problem(entry) {
  if (entry === null || typeof entry !== 'object') return 'no entry'
  if (typeof entry.epic !== 'string' || !EPIC.test(entry.epic)) return 'epic is not an epic folder name'
  if (entry.story !== null && entry.story !== undefined && !(typeof entry.story === 'string' && STORY.test(entry.story))) {
    return 'story is not <epic>.<n>'
  }
  if (!SOURCES.includes(entry.source)) return `source is none of ${SOURCES.join(', ')}`
  if (!isText(entry.what)) return `what is not a text of 1 to ${MAX_TEXT} characters`
  if (entry.commit !== null && entry.commit !== undefined && !(typeof entry.commit === 'string' && COMMIT.test(entry.commit))) {
    return 'commit is not a commit id'
  }
  const { checks } = entry
  if (checks !== undefined && !(Array.isArray(checks) && checks.length <= MAX_CHECKS && checks.every((c) => isText(c)))) {
    return `checks is not a list of at most ${MAX_CHECKS} names`
  }
  return null
}
/** Adds one failure. Returns its id, or null after one line on `system.err` when it cannot. Never throws. */
export function addFailure(entry, system = SYSTEM) {
  try {
    const bad = problem(entry)
    if (bad !== null) throw new Error(bad)
    const id = `${PREFIX[entry.source]}-${randomBytes(4).toString('hex')}`
    const line = { v: 1, id, time: new Date(system.wall()).toISOString(), epic: entry.epic, story: entry.story ?? null,
      source: entry.source, what: entry.what, commit: entry.commit ?? null, checks: entry.checks ?? [],
      complete: entry.complete === true, kit: entry.kit === true }
    appendLine(openState(system), storeOf(system), line)
    return id
  } catch (error) {
    try { system.err(`${NAME}: the failure was not recorded (${clip(why(error), 200)}); the run goes on\n`) } catch { /* none */ }
    return null
  }
}

// ── reading ──────────────────────────────────────────────────────────────────
const numberOf = (epic) => /^(\d+)-/.exec(epic)?.[1]
/** { story } when `text` names the epic folder or one of its stories; null when it names neither. */
function names(text, epic) {
  const n = numberOf(epic)
  const story = new RegExp(`(?<![0-9.])(${Number(n)}\\.\\d{1,3}[a-z]?)(?![0-9])`).exec(text)?.[1] ?? null
  return story !== null || text.includes(epic) ? { story } : null
}
const failed = (r) => r.exit !== 0 || (r.signal !== null && r.signal !== undefined)
const UNPROVEN = ['changed', 'incomplete', 'fail'] // what a full-run record says when it passed nothing
const noPass = (r) => failed(r) || (r.kind === 'full-run' && UNPROVEN.includes(r.what))
const word = (r) => `exited ${r.exit}${r.signal ? ` (signal ${clip(r.signal, 16)})` : ''}`

/** The failures other stores hold, for `epic` (null: every epic a record names), as { list, loose }. */
function derived(epic, system, state) {
  const list = []
  const fits = (value) => (epic === null ? typeof value === 'string' : value === epic)
  const add = (prefix, key, rest) => list.push({ v: 1, id: `${prefix}-${sha256(key).slice(0, 8)}`, checks: [],
    complete: false, kit: false, ...rest })
  const tryRead = (label, fn) => { try { return fn() } catch (error) { system.err(`${NAME}: ${label} not read (${clip(why(error), 200)})\n`); return [] } }
  for (const r of tryRead('the check records', () => readChecks({}, system))) {
    if (!fits(r.epic) || r.kind === 'fail-before' || !noPass(r)) continue
    add('r', `check ${JSON.stringify(r)}`, { time: r.time, epic: r.epic, story: r.story, source: 'run', commit: r.commit,
      what: clip(`${r.kind} run (${r.what}) ${word(r)}`) })
  }
  for (const r of tryRead('the re-run records', () => readReruns({}, system))) {
    if (!fits(r.epic) || r.verdict !== 'fail') continue
    add('r', `rerun ${JSON.stringify(r)}`, { time: r.time, epic: r.epic, story: null, source: 'run', commit: r.commit,
      what: clip(`re-run ${word(r)}`) })
  }
  const batch = `check-records/${repoId(system)}.batches.jsonl`
  for (const r of lines(state, batch, system)) {
    if (!fits(r.epic) || typeof r.time !== 'string' || !(failed(r) || r.clean === false)) continue
    add('r', `batch ${JSON.stringify(r)}`, { time: r.time, epic: r.epic, story: null, source: 'run',
      commit: COMMIT.test(r.commit) ? r.commit : null, what: clip(`batch check, part ${clip(r.part, 40)} ${word(r)}` +
        (r.clean === false ? ', tree not clean or HEAD moved' : '')) })
  }
  const loose = { stops: 0, overrides: 0 }
  const id = repoId(system)
  const sort = (label, rows, type, text) => {
    for (const row of rows) {
      if (row.repo !== id || typeof row.time !== 'string') continue
      const found = epic === null ? null : names(String(text(row)), epic)
      if (found === null) { loose[label] += 1; continue }
      add(PREFIX[type], `${type} ${JSON.stringify(row)}`, { time: row.time, epic, story: found.story, source: type,
        commit: null, what: clip(type === 'override' ? `guard override of ${row.pattern}: ${row.reason ?? ''}`
          : `idle stop of ${row.what}: ${row.reason ?? ''}`) })
    }
  }
  sort('stops', tryRead('the broker events', () => history({ type: 'stop' }, system)), 'broker-stop', (r) => r.what)
  sort('overrides', lines(state, OVERRIDES, system), 'override', (r) => r.pattern)
  return { list, loose }
}

/** Every failure of `epic` with its texts: [{ ...failure, cause?, fix?, prevent? }], oldest first, and the counts. */
function collect(epic, system) {
  const state = openState(system)
  const { list, loose } = derived(epic, system, state)
  const store = lines(state, storeOf(system), system)
  const added = store.filter((l) => typeof l.what === 'string' && typeof l.id === 'string' &&
    (epic === null || l.epic === epic))
  // a red full run under the 1.8.5 rules adds its own failure, with the names: its check record is not shown as well
  for (const l of added.filter((one) => one.source === 'run' && one.what.startsWith('full run: '))) {
    const at = list.findLastIndex((r) => r.what.startsWith('full-run run ') && r.epic === l.epic &&
      r.commit === l.commit && r.time <= l.time)
    if (at >= 0) list.splice(at, 1)
  }
  const all = [...list, ...added]
  const byId = new Map(all.map((one) => [one.id, one]))
  for (const line of store) {
    const one = line.explain === true ? byId.get(line.id) : undefined
    if (one !== undefined) Object.assign(one, { cause: line.cause, fix: line.fix, prevent: line.prevent, kit: line.kit === true })
  }
  const rows = [...byId.values()].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0))
  return { rows, loose, state }
}
const isOpen = (one) => typeof one.cause !== 'string'

// ── the commands ─────────────────────────────────────────────────────────────
const show = (one) => `${one.id} ${one.time} ${one.source} ${one.story ?? '-'} ${isOpen(one) ? 'open' : 'explained'}` +
  `${one.kit ? ' kit' : ''} ${clip(one.what, 120)}\n`
function list(opts, system) {
  const { rows, loose } = collect(opts.epic, system)
  const shown = opts.open ? rows.filter(isOpen) : rows
  for (const one of shown) system.out(show(one))
  const open = rows.filter(isOpen).length
  system.out(`${NAME}: ${rows.length} failures, ${open} without a cause\n`)
  system.out(`${NAME}: not matched to an epic: ${loose.stops} broker stops, ${loose.overrides} guard overrides\n`)
  return opts.open && open > 0 ? 1 : 0
}

function explain(opts, system) {
  for (const key of ['cause', 'fix', 'prevent']) {
    if (!isText(opts[key], MIN_TEXT)) {
      system.err(`${NAME}: --${key} must be a text of ${MIN_TEXT} to ${MAX_TEXT} characters, on one line\n`)
      return 2
    }
  }
  const { rows } = collect(opts.epic ?? null, system)
  let picked
  if (opts.open) {
    const fits = (r) => isOpen(r) && (opts.story === undefined || r.story === opts.story) &&
      (opts.what === undefined || clip(r.what, 120).includes(opts.what))
    picked = rows.filter(fits)
    if (picked.length === 0) { system.err(`${NAME}: no open failure fits\n`); return 1 }
  } else {
    const bad = opts.ids.filter((id) => !ID.test(id))
    if (bad.length > 0) { system.err(`${NAME}: not an id: ${bad.map((id) => clip(id, 40)).join(', ')}\n`); return 2 }
    const twice = opts.ids.filter((id, i) => opts.ids.indexOf(id) !== i)
    const unknown = opts.ids.filter((id) => !rows.some((r) => r.id === id))
    if (twice.length + unknown.length > 0) {
      system.err(`${NAME}: nothing written; ` + [twice.length > 0 && `given twice: ${twice.join(', ')}`,
        unknown.length > 0 && `no failure ${unknown.join(', ')}${opts.epic ? '' : ' (a broker stop or an override needs --epic)'}`]
        .filter(Boolean).join('; ') + '\n')
      return 1
    }
    picked = opts.ids.map((id) => rows.find((r) => r.id === id))
  }
  if (picked.length > MAX_CHECKS) { system.err(`${NAME}: ${picked.length} failures; at most ${MAX_CHECKS} at once\n`); return 1 }
  for (const one of picked) {
    appendLine(openState(system), storeOf(system), { v: 1, id: one.id, time: new Date(system.wall()).toISOString(),
      epic: one.epic, source: one.source, kit: opts.kit === true || one.kit === true, cause: opts.cause, fix: opts.fix,
      prevent: opts.prevent, explain: true })
  }
  const after = collect(opts.epic ?? null, system).rows
  const ids = new Set(picked.map((r) => r.id))
  for (const one of after.filter((r) => ids.has(r.id))) system.out(show(one))
  system.out(`${NAME}: ${picked.length} explained, ${after.filter((r) => isOpen(r)).length} still open\n`)
  return 0
}

function add(opts, system) {
  const entry = { epic: opts.epic, story: opts.story ?? null, source: 'by-hand', what: opts.what, kit: opts.kit === true }
  const bad = problem(entry)
  if (bad !== null || !isText(opts.what, MIN_TEXT)) {
    system.err(`${NAME}: ${bad ?? `--what must be a text of ${MIN_TEXT} to ${MAX_TEXT} characters`}\n`)
    return 2
  }
  const id = addFailure(entry, system)
  if (id === null) return 1
  system.out(`${NAME}: added ${id}\n`)
  return 0
}

const cell = (text) => String(text ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ')
const row = (one) => `| ${[one.id, one.source, one.story ?? '-', one.time, one.what, one.cause ?? '', one.fix ?? '',
  one.prevent ?? ''].map(cell).join(' | ')} |\n`
const HEAD = '| Id | Source | Story | Time | What | Cause | Fix | Prevention |\n|---|---|---|---|---|---|---|---|\n'

function document(epic, rows, loose) {
  const open = rows.filter(isOpen)
  let text = `# Failures of epic ${epic}\n\n${rows.length} failures, ${open.length} without a cause. Not matched to an ` +
    `epic: ${loose.stops} broker stops, ${loose.overrides} guard overrides.\n`
  if (open.length > 0) text += `\n## No cause yet (${open.length})\n\n${HEAD}${open.map(row).join('')}`
  const groups = new Map()
  for (const one of rows.filter((r) => !isOpen(r))) groups.set(one.cause, [...(groups.get(one.cause) ?? []), one])
  for (const [cause, group] of [...groups].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    text += `\n## Cause (${group.length}): ${cell(cause)}\n\n${HEAD}${group.map(row).join('')}`
  }
  return text
}

/** Writes `text` over `path` through a temporary file; refuses a link in the way. */
function writeOver(path, text) {
  if (attempt(() => lstatSync(path).isSymbolicLink(), false)) throw new Error(`${path} is a link`)
  const draft = `${path}.${process.pid}.tmp`
  writeFileSync(draft, text, { flag: 'w', mode: 0o644 })
  renameSync(draft, path)
}

const section = (text, heading, body) => text.replace(new RegExp(`(## ${heading}\\n\\n)<!--[\\s\\S]*?-->`), `$1${body}`)
/** One draft through kit-feedback.mjs new, filled in; false after a line when it is refused. */
async function draft(epic, cause, group, top, system) {
  const fixes = [...new Set(group.flatMap((one) => [one.fix, one.prevent]))].join(' ')
  const body = [`# ${clip(cause, 80)}`, '', cause, '', fixes].join('\n')
  const file = system.names()
  const found = scan(body, attempt(() => (file ? readFileSync(file, 'utf8') : ''), '').split('\n')
    .map((l) => l.trim().toLowerCase().replace(/[^a-z0-9]/g, '')).filter((l) => l !== '' && !l.startsWith('#')))
  if (found.length > 0) {
    system.err(`${NAME}: no draft for ${group[0].id}: ${found.map((f) => f.rule).join(', ')} in its texts\n`)
    return false
  }
  let said = ''
  const slug = `failure-${numberOf(epic)}-${sha256(cause).slice(0, 6)}`
  const code = await feedback(['new', slug], { ...FEEDBACK, cwd: () => top, out: (t) => { said += t }, err: system.err })
  const path = /wrote (\S+);/.exec(said)?.[1]
  if (code !== 0 || path === undefined) {
    system.err(`${NAME}: no draft for ${group[0].id}: kit-feedback.mjs new did not write ${slug}\n`)
    return false
  }
  let text = readFileSync(join(top, path), 'utf8')
  text = section(text, 'Problem', cause)
  text = section(text, 'Proposal', fixes)
  text = section(text, 'Evidence', `${group.length} failures of one epic.`)
  text = section(text, 'How general', 'this repo')
  text = section(text, 'Kit area', 'see the problem')
  writeFileSync(join(top, path), text)
  system.out(`${NAME}: draft ${path}\n`)
  return true
}

async function report(opts, system) {
  const top = system.repo(system.cwd()).worktree
  const epicDir = join(top ?? '', 'docs', 'epics', opts.epic)
  if (typeof top !== 'string' || !attempt(() => lstatSync(epicDir).isDirectory(), false)) {
    system.err(`${NAME}: docs/epics/${clip(opts.epic, 100)} is not a folder here\n`)
    return 1
  }
  const evidence = join(epicDir, '_evidence')
  const kind = attempt(() => lstatSync(evidence), null)
  if (kind === null) mkdirSync(evidence)
  else if (!kind.isDirectory()) throw new Error('_evidence is a link or not a folder')
  const { rows, loose } = collect(opts.epic, system)
  writeOver(join(evidence, 'failures.md'), document(opts.epic, rows, loose))
  system.out(`${NAME}: wrote docs/epics/${opts.epic}/_evidence/failures.md (${rows.length} failures)\n`)
  const causes = new Map()
  for (const one of rows.filter((r) => r.kit && !isOpen(r))) causes.set(one.cause, [...(causes.get(one.cause) ?? []), one])
  let code = 0
  for (const [cause, group] of causes) if (!(await draft(opts.epic, cause, group, top, system))) code = 1
  return code
}

// ── the command line ─────────────────────────────────────────────────────────
function parse(args) {
  const [command, ...rest] = args
  const flags = { list: ['open'], add: ['kit'], explain: ['kit', 'open'], report: [] }[command]
  const values = { list: ['epic'], report: ['epic'], add: ['epic', 'what', 'story'],
    explain: ['epic', 'cause', 'fix', 'prevent', 'story', 'what'] }[command]
  if (flags === undefined) return null
  const opts = {}
  for (let i = 0; i < rest.length; i += 1) {
    const key = rest[i].startsWith('--') ? rest[i].slice(2) : null
    if (key === null && command === 'explain') (opts.ids ??= []).push(rest[i])
    else if (key === null || opts[key] !== undefined) return null
    else if (flags.includes(key)) opts[key] = true
    else if (values.includes(key) && rest[i + 1] !== undefined) opts[key] = rest[(i += 1)]
    else return null
  }
  const epicOk = typeof opts.epic === 'string' && EPIC.test(opts.epic)
  const fits = { list: epicOk, report: epicOk, add: epicOk && opts.what !== undefined,
    explain: (opts.epic === undefined || epicOk) && (opts.open
      ? epicOk && opts.ids === undefined && (opts.story === undefined) !== (opts.what === undefined) &&
        (opts.story === undefined || STORY.test(opts.story)) && (opts.what === undefined || opts.what.trim().length >= MIN_WHAT)
      : opts.ids !== undefined && opts.story === undefined && opts.what === undefined) }[command]
  return fits ? { command, opts } : null
}

/** Returns the exit code. A test passes its own system; the command line cannot. */
export async function main(args, system = SYSTEM) {
  const parsed = parse(args)
  if (parsed === null) {
    system.err(`${NAME}: the arguments are missing, unknown or badly shaped\n${USAGE}\n`)
    return 2
  }
  try {
    repoId(system)
  } catch {
    system.err(`${NAME}: this is not a git repo\n`)
    return 3
  }
  try {
    return await { list, explain, add, report }[parsed.command](parsed.opts, system)
  } catch (error) {
    system.err(`${NAME}: ${clip(why(error), 300)}\n`)
    return 1
  }
}

function startedHere() {
  try {
    return typeof process.argv[1] === 'string' && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}
if (startedHere()) process.exitCode = await main(process.argv.slice(2))
