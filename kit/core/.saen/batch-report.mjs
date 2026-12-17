// batch-report.mjs: what a batch check says when it ends: each part's test totals, the skipped tests its log shows,
// the stories merged in this batch that nothing read, and, when the browser checks ran less than the changed screens
// need, what was not checked. It keeps the logs of a green run.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins and the
// kit's scripts beside it. It starts only git, through the system's function (and affected-tests.mjs's own), from a
// list of arguments. Importing it runs nothing; it has no command line.
//
// Everything here is a report: nothing in this file changes a part's result, the exit code or a record. It writes
// fix-plan.json, which only says what to fix.
//
// LOGS. A green run's part logs are copied to `<state folder>/batch-logs/<repo>-<epic>/<time>-<random>/` (folders
// 0700, files 0600) and the temp folder is removed; the newest 5 runs of an epic stay. When they cannot be copied the
// temp folder is removed too, and no half-copied run folder stays. A red run keeps its temp folder.
// TOTALS. test-summary.mjs on each log: the counts line for a green part, all of its lines for a red one.
// SKIPPED. When no skip check judged a part (commands.skipList not set, or the run failed), the names of the skipped
// tests its log shows, at most 40, and how many more there are.
// STORIES. Each story of the epic whose merge is in base..HEAD and has no `merge-readers summary` or `accept` record
// at that merge or a later commit: one warning. It never refuses.
// UNITS. Each of those merged stories with no green unit record of its story tip (the merge's second parent), as
// builder-return.mjs unitsCheck judges it, with its setting and exemptions: one warning. It never refuses.
//
// THE FAILURES OF A RED RUN (failuresEnd). After the report, one list of every failure of every red part: each test that
// test-summary.mjs failuresIn finds in the part's log, in every format the log holds and also when a run that stopped
// left no count line, all of them, not the first 40; for a red part whose log names none, the part with why it is red.
// A part whose command stopped at its first failure is named, because its list may be short: its log shows `Bail out!`
// (TAP), `Testing stopped early after` or `<n> did not run` (Playwright), ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL (pnpm), a
// Vitest `Tests` row whose counts add up to less than its total, or a line `STOPPED: <check name>` that the repo's
// command prints for a check that stopped at its first failing step (named with that check); or its command holds
// --bail, --test-bail or --max-failures, chains steps with &&, or runs turbo without --continue.
// THE FIX PLAN, `fix-plan.json` in the run's folder (mode 0600): the failures grouped by failing test file; two groups
// are joined when their tests read one common changed file, as the change map has it (readersOf); one fix story for
// each group. Its files are its test files and the changed files they read, so two groups share no file and their
// fixers can run side by side. Everything is one group when the map cannot place a failure: a failure with no file, a
// file that is not exactly one known test file (checks.testFiles counts), a red part whose log names no failure, a
// changed file the map cannot read, or a map that failed. A log path is placed from the top folder, the working
// folder, or as the end of one known path; two candidates place nothing.
// The plan and the last line name the same complete check, run once after the fixes (sameCheck).
// THE CHANGE MAP (readersOf). For each changed file of base..head that is not a test file by the kit's rule (at most
// 200; a checks.testFiles pattern may cover a check's helper, so those count), the test and check files that read it: one call of affected-tests.mjs in this process, with
// checks.testFiles as more roots. `unplaced` names a deleted code file, one affected-tests.mjs places by its group
// (its group's tests are its readers), and a code file that no test or check file reads in a folder that holds one (a
// helper the map cannot follow); more than 200 changed files, a diff that cannot be read or a call that fails is
// `why`. batch-check.mjs hands the readers to commands.checksForChange (readersFor) and turns an answer of names to
// FULL when the map cannot tell, or when readers were handed on and the answer has no line `READERS: used`.
//
// THE SAME CHECK (sameCheck). With --parts, the newest batch check of the epic on HEAD or a commit of its history is
// judged: when its parts are not all green, a run that leaves out a part it ran is refused, with the command. A part
// is never re-run alone to turn a red check green.
//
// Exports: KEEP, MAX_MAPPED, lessOf, report, readLog (test-summary.mjs's), readersOf, stoppedEarly, failuresEnd,
// sameCheck.
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { main as affectedTests } from './affected-tests.mjs'
import { batchState, readBatches } from './batch-records.mjs'
import { unitsCheck } from './builder-return.mjs'
import { isDocument } from './change-map.mjs'
import { isTestFile, read } from './check-records.mjs'
// merge-check.mjs imports batch-check.mjs, which imports this file: a cycle, safe while nothing is used at load time.
// It must stay a static import: import() would wait for batch-check.mjs, which waits for this.
// affected-tests.mjs runs git itself (spawnSync, a list of arguments, no shell) when readersOf calls it.
import { findMerge } from './merge-check.mjs'
import { HIDDEN, parseChecks } from './rerun-records.mjs'
import { openState, safeText } from './run-ledger.mjs'
import { skippedInLog } from './skipped-tests.mjs'
import { failuresIn, readLog, summarize } from './test-summary.mjs'

export { readLog }
export const KEEP = 5
export const MAX_MAPPED = 200
const FIX_PLAN = 'fix-plan.json'
const AFFECTED = /^affected-tests: \d+ tests for \d+ changed files/
const BOM = new RegExp(`^${String.fromCharCode(0xfeff)}`)
const MAX_SKIPPED = 40
const RUN_NAME = /^\d{8}T\d{9}Z-/
const STORY_FILE = /^STORY-(\d{1,4}\.\d{1,3}[a-z]?)(?:-.*)?\.md$/
const MAP_AGE = /is (\d+) commits old \(most: (\d+)\)/
const NO_MAP = /^(?:there is no map yet|no map's commit|the maps cannot be read|the map's age cannot be read)/ // findMap
const why = (error) => safeText(error instanceof Error ? error.message : String(error)).slice(0, 300)

/** What is said in place of "passed" for a screens part that owes checks to the full run, else null. */
export function lessOf({ owed, key, names }) {
  if (!owed) return null
  const named = `the ${names.length} named check${names.length === 1 ? '' : 's'}`
  const ran = names.length > 0 ? `${named}${key ? ' and the key checks' : ''} only` : key ? 'key checks only' : 'no check run'
  const left = owed.checks.includes('FULL') ? 'every other browser check' : String(owed.checks.length)
  const age = MAP_AGE.exec(owed.reason)
  const because = age ? `map ${age[1]} commits old, limit ${age[2]}` : NO_MAP.test(owed.reason) ? 'no map' : owed.reason
  return `${ran}; not checked: ${left} (${because})`
}

/** Copies the logs of a green run into the state folder: the run's folder. Throws when it cannot. */
function keepLogs({ system, epic, logs }) {
  const repo = createHash('sha256').update(system.repo(system.cwd()).repo).digest('hex').slice(0, 12)
  const folder = join(openState(system).path, 'batch-logs', `${repo}-${epic}`)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const run = mkdtempSync(join(folder, `${new Date(system.wall()).toISOString().replace(/[-:.]/g, '')}-`))
  try {
    for (const { path } of Object.values(logs)) {
      copyFileSync(path, join(run, basename(path)))
      chmodSync(join(run, basename(path)), 0o600)
    }
  } catch (error) {
    rmSync(run, { recursive: true, force: true })
    throw error
  }
  const older = readdirSync(folder, { withFileTypes: true })
    .filter((one) => one.isDirectory() && RUN_NAME.test(one.name) && one.name !== basename(run))
    .map((one) => one.name).sort()
  for (const name of older.slice(0, Math.max(0, older.length - (KEEP - 1)))) {
    rmSync(join(folder, name), { recursive: true, force: true })
  }
  return run
}

/** Prints one part's totals and the skipped tests its log shows. */
function sayPart(say, one, path) {
  const text = readLog(path)
  if (text === null) return say(`${one.part}: the log cannot be read: ${path}`)
  const { lines, counts } = summarize(text, path)
  for (const line of one.ok ? lines.slice(0, 1) : lines) say(`${one.part}: ${line}`)
  if (one.skipState !== 'not-checked') return
  const names = skippedInLog(text)
  const shown = names.slice(0, MAX_SKIPPED)
  for (const name of shown) say(`${one.part}: skipped: ${name}`)
  const more = Math.max(names.length, counts?.skip ?? 0) - shown.length
  if (more > 0) say(`${one.part}: and ${more} more skipped tests${shown.length === 0 ? ', which the log does not name' : ''}`)
}

/** The stories merged in base..head: { git, on(older, newer), stories: [{ id, merge }] }. */
function mergedStories({ top, system, epic, base, head }) {
  const git = (...args) => {
    const ran = system.git(top, args)
    return ran.status === 0 ? ran.stdout : null
  }
  const files = readdirSync(join(top, 'docs', 'epics', epic, 'stories'))
  const ids = [...new Set(files.map((name) => STORY_FILE.exec(name)?.[1]).filter(Boolean))].sort()
  const on = (older, newer) => git('merge-base', '--is-ancestor', older, newer) !== null
  const stories = ids.map((id) => ({ id, merge: findMerge(git, 'HEAD', id)?.commit ?? null }))
    .filter(({ merge }) => merge !== null && !on(merge, base) && on(merge, head))
  return { git, on, stories }
}

/** The ids of those with no merge-readers summary. */
function unread(ctx) {
  const { on, stories } = mergedStories(ctx)
  const records = read({ kind: 'merge-readers', epic: ctx.epic }, ctx.system)
    .filter((one) => one.what === 'merge-readers summary' || one.what === 'merge-readers accept')
  return stories.filter(({ id, merge }) => !records.some((one) => one.story === id && on(merge, one.commit) &&
    on(one.commit, ctx.head))).map(({ id }) => id)
}

/** Those with no green unit record of their tip: [{ id, tip }]. Throws when it cannot be judged. */
function unitless(ctx) {
  const { git, stories } = mergedStories(ctx)
  const records = read({}, ctx.system)
  return stories.flatMap(({ id, merge }) => {
    const parent = git('rev-parse', '--verify', '--quiet', `${merge}^2`)?.trim()
    const [tip, before] = parent ? [parent, `${merge}^1`] : [merge, ctx.base] // no second parent: a fast-forward
    const found = unitsCheck({ top: ctx.top, tip, base: before, story: id, epic: ctx.epic }, ctx.system, records)
    if (found.error !== undefined) throw new Error(`settings in error: ${found.error}`)
    return found.lines.length === 0 ? [] : [{ id, tip }]
  })
}

/**
 * Says what each part ran and which merged stories nothing read, and keeps or leaves the logs. ctx: { top, system,
 * say, epic, base, head, folder (the temp folder), logs: { part: { path } } }. results: { part, ok, none (no command
 * ran), skipState }.
 */
export function report(ctx, results) {
  const { system, say, folder, logs, epic } = ctx
  let kept = null
  const green = results.every((one) => one.ok)
  if (green) {
    try {
      kept = keepLogs(ctx)
    } catch (error) {
      say(`the logs of this run are not kept: they could not be copied to the state folder (${why(error)})`)
    }
  }
  for (const one of results) {
    if (one.none) continue
    try {
      sayPart(say, one, kept === null ? logs[one.part].path : join(kept, basename(logs[one.part].path)))
    } catch (error) {
      say(`${one.part}: no summary of its log: ${why(error)}`)
    }
  }
  if (green) rmSync(folder, { recursive: true, force: true }) // after the summaries, which read it when nothing was kept
  if (kept !== null) say(`logs kept in ${kept} (the newest ${KEEP} runs of ${epic})`)
  try {
    for (const id of unread(ctx)) {
      say(`warning: ${id} was merged in this batch with no merge-readers summary; run node .saen/merge-check.mjs ` +
        `readers --epic ${epic} --story ${id}`)
    }
  } catch (error) {
    say(`warning: the merged stories could not be checked for a merge-readers summary: ${why(error)}`)
  }
  try {
    for (const { id, tip } of unitless(ctx)) {
      say(`warning: ${id} was merged in this batch with no green unit record covering its tip ${tip.slice(0, 12)}`)
    }
  } catch (error) {
    say(`warning: the merged stories could not be checked for a unit record: ${why(error)}`)
  }
}

// ── the change map, the failures and the fix plan ────────────────────────────
/** The answer of commands.checksForChange: { scope: names | shared | full, names (also beside FULL), readersUsed (a
 * line `READERS: used`) }; throws. batch-check.mjs exports it. */
export function parseAnswer(bytes) {
  const word = (line) => line.replace(BOM, '').trim().toUpperCase()
  const WORDS = ['FULL', 'SHARED', 'READERS: USED']
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).split('\n') // throws for bad bytes
  const scope = text.some((line) => word(line) === 'FULL') ? 'full' : text.some((line) => word(line) === 'SHARED') ? 'shared' : 'names'
  const all = parseChecks(Buffer.from(text.filter((line) => !WORDS.includes(word(line))).join('\n')))
  const readersUsed = text.some((line) => word(line) === 'READERS: USED')
  return { scope, names: [...new Set(all)].sort(), readersUsed } // rerun.mjs: every line checked
}

/** The change map of the batch, read once a run: readersOf for ctx { top, system, base, head }. */
const mapOf = (ctx) => (ctx.mapped ??= readersOf(ctx, ctx.system))

/**
 * For commands.checksForChange: writes `readers.txt` in the run's folder, lines `<test file>\t<changed file>`, and
 * returns { file, blind(answer) }: null, or the reason an answer of names counts as FULL: the map cannot tell, or
 * readers were handed on and the answer has no line `READERS: used` (R7: no silent miss).
 */
export async function readersFor(ctx) {
  const mapped = await mapOf(ctx)
  const file = join(ctx.folder, 'readers.txt')
  const lines = mapped.sources.flatMap(({ path, readers }) => readers.map((test) => `${test}\t${path}\n`))
  writeFileSync(file, lines.join(''), { flag: 'wx', mode: 0o600 })
  const first = mapped.unplaced[0]
  const reason = mapped.why ?? (first === undefined ? null : `${first.path} (${first.why})`)
  const blind = (answer) => (reason !== null ? `the change map cannot tell which checks read the changed files: ${reason}`
    : lines.length > 0 && !answer.readersUsed ? 'commands.checksForChange got the readers of the changed files in ' +
      '$SAEN_READERS and did not print READERS: used' : null)
  return { file, blind }
}
/**
 * After a red batch check, the same complete check (see the top of this file): null, or why the run is refused, with
 * the command to run. Refused when `asked` (the --parts list; undefined: every part, never refused) leaves out a part
 * that the newest batch check of the epic on HEAD or a commit of its history ran, and that commit's parts are not all
 * green. all: the parts the settings at HEAD set. Throws when the batch records cannot be read.
 */
export function sameCheck({ top, epic, head, all, asked }, system) {
  if (asked === undefined) return null
  const lines = readBatches({ epic }, system)
  const before = lines.findLast((line) => line.commit === head ||
    system.git(top, ['merge-base', '--is-ancestor', line.commit, head]).status === 0)
  if (before === undefined) return null
  const ran = all.filter((part) => lines.some((line) => line.commit === before.commit && line.part === part))
  const left = ran.filter((part) => !asked.includes(part))
  if (left.length === 0 || batchState(lines, before.commit, ran).green) return null
  const parts = ran.length === all.length ? '' : ` --parts ${ran.join(',')}`
  return `the last batch check of this epic, on ${before.commit.slice(0, 12)}, is red: the same complete check runs ` +
    `once, never a part alone (left out: ${left.join(', ')}): node .saen/batch-check.mjs --epic ${epic}${parts}`
}

/**
 * The change map of base..head (see the top of this file): { sources: [{ path, readers }], unplaced: [{ path, why,
 * readers (true when the group's tests stand in) }], why (null, or why there is no map at all) }.
 */
export async function readersOf({ top, base, head, settings }, system) {
  const none = (reason) => ({ sources: [], unplaced: [], why: reason })
  const testFiles = settings?.checks?.testFiles ?? []
  const list = (args) => {
    const ran = system.git(top, args)
    return ran.status === 0 ? ran.stdout.split('\0').filter(Boolean) : null
  }
  const [diff, known] = [list(['diff', '--name-only', '--no-renames', '-z', base, head, '--']), list(['ls-files', '-z'])]
  if (diff === null || known === null) return none('the changed files cannot be read')
  const changed = diff.filter((path) => !isTestFile(path)).sort() // a checks.testFiles pattern may cover a helper too
  if (changed.length > MAX_MAPPED) return none(`more than ${MAX_MAPPED} changed source files`)
  const [sources, unplaced, asked] = [[], [], []]
  for (const path of changed) {
    if (HIDDEN.test(path)) unplaced.push({ path: safeText(path), why: 'its name holds a control character', readers: false })
    else if (!existsSync(join(top, path))) {
      if (!isDocument(path)) unplaced.push({ path, why: 'deleted', readers: false })
    }
    else asked.push(path)
  }
  // the folders that hold a test or check file: a code file there that nothing reads is a helper the map cannot follow
  const checkFolders = new Set(known.filter((path) => isTestFile(path, testFiles)).map((path) => dirname(path)))
  const each = (path, readers, how, why) => {
    sources.push({ path, readers })
    if (how === 'group') unplaced.push({ path, why, readers: true })
    if (how === 'none' && !isDocument(path) && checkFolders.has(dirname(path))) {
      unplaced.push({ path, why: 'it sits beside the checks and no test or check file is known to read it', readers: false })
    }
  }
  if (asked.length === 0) return { sources, unplaced, why: null }
  await new Promise((done) => setImmediate(done)) // a signal or a wait line is not held up by the map
  let out = ''
  const code = await affectedTests(asked.map((path) => `./${path}`),
    { cwd: () => top, out: (text) => (out += text), err: () => {}, testFiles, each })
  if (code === 2 || !out.split('\n').some((line) => AFFECTED.test(line))) {
    return none(`affected-tests.mjs could not read the changed files (exit ${code})`)
  }
  return { sources, unplaced, why: null }
}

/** The signs in a red part's log (and its commands) that it stopped at its first failure: one text each. */
export function stoppedEarly(text, commands = []) {
  // eslint-disable-next-line no-control-regex
  const lines = String(text ?? '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').split(/\r?\n/)
  const found = []
  for (const line of lines) {
    const named = /^\s*STOPPED:\s*(\S.*?)\s*$/i.exec(line)
    if (named) found.push(`${safeText(named[1]).slice(0, 200)} stopped at its first failure`)
    if (/^\s*Bail out!/.test(line)) found.push('TAP: Bail out!')
    const early = /Testing stopped early after \d+ maximum allowed failures?/.exec(line)
    if (early) found.push(`Playwright: ${early[0]}`)
    const unrun = /^\s+(\d+) did not run\b/.exec(line)
    if (unrun) found.push(`Playwright: ${unrun[1]} did not run`)
    if (line.includes('ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL')) found.push('pnpm stopped at the first failing package')
    const row = /^\s*Tests\s+(.*)\((\d+)\)\s*$/.exec(line)
    const counted = row ? [...row[1].matchAll(/(\d+) [a-z]+/g)].reduce((sum, one) => sum + Number(one[1]), 0) : 0
    if (row && counted < Number(row[2])) found.push(`Vitest: ${Number(row[2]) - counted} of ${row[2]} tests did not run`)
  }
  for (const command of commands) {
    const flag = /(?:^|\s)(--(?:bail|test-bail|max-failures))(?![\w-])/.exec(command ?? '')
    if (flag) found.push(`its command holds ${flag[1]}`)
    if ((command ?? '').includes('&&')) found.push('its command chains steps with &&: a step after a failing one does not run')
    if (/(?:^|[\s/])turbo\s/.test(command ?? '') && !/--continue\b/.test(command)) {
      found.push('its command runs turbo without --continue, which stops at the first failing task')
    }
  }
  return [...new Set(found)]
}

/** The repo path of a file a log names, or null when it is not exactly one file that git knows. */
function placeFile(file, top, known) {
  if (file === null) return null
  const found = new Set()
  for (const from of [top, process.cwd()]) { // the parts run in the top folder; test-summary.mjs shortens from the working one
    const own = relative(top, resolve(from, file))
    if (!own.startsWith('..') && !isAbsolute(own) && known.has(own)) found.add(own)
  }
  if (!isAbsolute(file)) for (const path of known) if (path.endsWith(`/${file}`)) found.add(path)
  return found.size === 1 ? [...found][0] : null
}

/** The fix stories: groups of failing test files joined by a changed source file that tests of both read. */
function groupsOf(failures, mapped, one = false) {
  const files = [...new Set(failures.map((failure) => failure.file).filter((file) => file !== null))].sort()
  const parent = new Map(files.map((file) => [file, file]))
  const root = (file) => (parent.get(file) === file ? file : root(parent.get(file)))
  for (const { readers } of mapped.sources) {
    const hit = readers.filter((reader) => parent.has(reader))
    for (const reader of hit.slice(1)) parent.set(root(reader), root(hit[0]))
  }
  const groups = new Map()
  for (const file of files) groups.set(one ? '' : root(file), [...(groups.get(one ? '' : root(file)) ?? []), file])
  if (groups.size === 0) groups.set('', [])
  return [...groups.values()].map((tests) => {
    const reads = mapped.sources.filter(({ readers }) => readers.some((reader) => tests.includes(reader)))
      .map(({ path }) => path)
    return { tests, reads, failures: one ? failures : failures.filter((failure) => tests.includes(failure.file)) }
  })
}

/**
 * Ends a red run (see the top of this file): says one list of every failure of every red part, names a part that
 * stopped at its first failure, writes fix-plan.json in the run's folder and says how to run the same check again.
 * ctx: { top, system, say, epic, head, base, folder, logs, commands, parts (the --parts list, or undefined) }.
 * results: { part, ok, why }. ran: the parts this run ran. Returns the plan.
 */
export async function failuresEnd(ctx, results, ran) {
  const { top, system, say, folder, logs } = ctx
  const texts = { units: ['unitAll'], 'units-shared': ['unitShared'], screens: ['runChecks', 'keyChecks'] }
  const how = { commandsOf: (part) => (texts[part] ?? []).map((key) => ctx.commands?.[key]),
    rerun: `node .saen/batch-check.mjs --epic ${ctx.epic}${ctx.parts ? ` --parts ${ran.join(',')}` : ''}` }
  const [failures, parts] = [[], []]
  for (const one of results.filter((result) => !result.ok)) {
    const text = readLog(logs[one.part].path) ?? ''
    const listed = failuresIn(text).map(({ file, line, name }) => ({ part: one.part, file, line, name }))
    if (listed.length === 0) {
      listed.push({ part: one.part, file: null, line: null, name: `its log names no failing test (${one.why})` })
    }
    failures.push(...listed)
    parts.push({ part: one.part, why: one.why, log: logs[one.part].path, failures: listed.length,
      stoppedEarly: stoppedEarly(text, how.commandsOf(one.part)) })
  }
  const listing = system.git(top, ['ls-files', '-z'])
  const known = new Set(listing.status === 0 ? listing.stdout.split('\0').filter(Boolean) : [])
  const testFiles = ctx.settings?.checks?.testFiles ?? []
  const placed = failures.map((one) => {
    const path = placeFile(one.file, top, known)
    return { ...one, file: path ?? one.file, known: path !== null && isTestFile(path, testFiles) }
  })
  const lost = placed.find((one) => !one.known)
  const mapped = await mapOf(ctx) // also for one failing file: its story is told the changed files it reads
  const gone = mapped.unplaced.find((one) => !one.readers)
  let oneGroup = null
  if (lost !== undefined) {
    oneGroup = lost.file === null ? `the map cannot place a failure of ${lost.part} that names no test file`
      : `the map cannot place ${lost.file}: it is not one known test file`
  } else if (mapped.why !== null) oneGroup = `the change map cannot be read: ${mapped.why}`
  else if (gone !== undefined) oneGroup = `the change map cannot place ${gone.path} (${gone.why})`
  const clean = placed.map(({ known: _known, ...one }) => one)
  const groups = oneGroup === null ? groupsOf(clean, mapped) : groupsOf(clean, mapped, true)
  const stories = groups.map((group, at) => ({ id: `fix-${at + 1}`, tests: group.tests, reads: group.reads,
    files: [...new Set([...group.tests, ...group.reads])].sort(), failures: group.failures }))
  const plan = { v: 1, epic: ctx.epic, commit: ctx.head, base: ctx.base, time: new Date(system.wall()).toISOString(),
    rerun: how.rerun, failures: clean.length, parts, oneGroup, stories }
  say(`failures: ${clean.length} in ${parts.length} red part${parts.length === 1 ? '' : 's'}, every one:`)
  for (const one of clean) {
    say(`fail: ${one.part}: ${one.file ?? '?'}${one.line === null ? '' : `:${one.line}`} ${one.name}`)
  }
  for (const part of parts) {
    for (const sign of part.stoppedEarly) say(`stopped early: ${part.part}: ${sign}; its list may be short`)
  }
  const path = join(folder, FIX_PLAN)
  try {
    writeFileSync(path, `${JSON.stringify(plan, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
    const many = stories.length === 1 ? '1 fix story' : `${stories.length} fix stories that share no file, so their ` +
      'fixers can run side by side'
    say(`fix plan: ${many}${oneGroup === null ? '' : ` (one group: ${oneGroup})`}: ${path}`)
  } catch (error) {
    say(`fix plan: not written (${why(error)})`)
  }
  for (const story of stories) {
    say(`${story.id}: ${story.tests.join(', ') || 'no test file'}${story.reads.length > 0 ? `; reads ${story.reads.join(', ')}` : ''}`)
  }
  say(`after the fixes, run the same complete check once, never one part alone: ${how.rerun}`)
  return plan
}
