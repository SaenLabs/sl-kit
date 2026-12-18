#!/usr/bin/env node
// drive-close.mjs: the epic driver's bookkeeping right before its PR gates (kit 1.9.5). drive.mjs runs it as one
// command of its gate step, in the integration worktree; it is not a gate of its own and decides nothing a person
// would: it records, writes and asks the release report's check.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Node built-ins only; it starts
// node (the kit scripts beside it) and git. Importing it runs nothing; the exports are for tests.
//
//   node .saen/drive-close.mjs --epic <folder> --log <the driver's log.jsonl>
//
// 1. CAUSES. Each open failure of the epic (failure-log.mjs list --open) that the driver retried and that a later try
//    of the same step kind of the same story then passed (in the driver's log: a step-end of that story with state
//    `ok` after the failure's time) gets its cause from the log (failure-log.mjs explain): the cause names the step
//    that failed, quotes the first line of its output (the driver's kept copy steps/<step>.<ms>.out, else the
//    failure's own text; control characters and markup removed, at most 160 characters) and the try that passed; the
//    fix is "a builder fix session (fix:<id>)" when one ended ok in between, else "the driver's retry"; the prevention
//    is "none needed: the retry passed". A failure with no later pass, or no story, is left open: the check below
//    refuses it, and nothing is invented for it.
// 2. VERSION. The epic README's `Release: <version>` line, as the commit of the branch the worktree is on (the
//    integration branch) holds it, never the work tree's copy; else `unreleased-<epic folder>`; a version that is not
//    a safe file name (VERSION below) is refused, exit 1, and so is a worktree on no branch.
// 3. THE REPORT. `release-report.mjs --version <v> --epic <folder>` writes docs/releases/<v>.md unless it is there
//    (its exit 1 with the file written is "some input could not be read", not a failure). A report whose
//    `**Epics in this release:**` line does not name the epic's folder in backticks (one written for another
//    release, whoever wrote it) is refused, exit 1: the gate never judges another epic's report. The driver commits
//    it and the epic's token log docs/epics/<folder>/_evidence/agent-runs.jsonl (writing the report collects token
//    lines into it), those two paths only, in one pathspec commit (never anything else staged), so the worktree is clean after.
// 4. THE CHECK. `release-report.mjs check --version <v> --epic <folder> --open-proposals-end-list`: the one caller of
//    that flag (an unattended run's PR opens with the owner's proposal rows open; the check prints each and their count).
// Prints what it did, one line each, then the check's own lines. Exit codes: the check's (0 ready, 1 not), 1 refused,
// 2 usage.
//
// THE RETRO (kit 1.9.5; drive.mjs imports these two):
//   copyRetroLog({ tree, epic, statePath, logPath, state }) at the retro's start: the driver's log to the epic's
//     _evidence/drive-log.jsonl, and drive-steps.mjs retroLines to its _evidence/agent-runs.jsonl, each line only when
//     that exact line is not there yet (a retro tried again adds nothing twice).
//   retroDone({ tree, epic, git }) at the retro's end: false when docs/epics/<epic>/RETRO.md is missing or blank; else
//     the driver commits what the session wrote and left uncommitted of RETRO.md, _evidence/pr-body.md,
//     _evidence/drive-log.jsonl and _evidence/agent-runs.jsonl (those paths only, one pathspec commit, no push) and it
//     is true unless that commit failed. So a retro whose own git command was refused still ends ok.
import { spawnSync } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { commitPaths, retroLines } from './drive-steps.mjs'

const NAME = 'drive-close'
const EPIC = /^\d{1,4}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
/** A version that is a safe file name: release-report.mjs's numbered form, or `unreleased-<epic folder>`. */
export const VERSION = /^(?:\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z][0-9A-Za-z.-]{0,31})?|unreleased-\d{1,4}-[a-z0-9][a-z0-9.-]{0,79})$/
const ROW = /^(\S+) (\S+) (\S+) (\S+) (open|explained)(?: kit)? (.*)$/
const kindOf = (step) => String(step).split(':')[0]
const storyOf = (step) => String(step).slice(String(step).indexOf(':') + 1).split('.').slice(0, 2).join('.')
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }

/** The version of the report: the README's `Release: <v>` line, else `unreleased-<epic>`; { version } or { why }. */
export function versionOf(readme, epic) {
  const line = /^[ \t>*_-]*Release[*_]*:[*_ \t]*`?([^\s`*]+)`?[ \t]*$/m.exec(String(readme ?? ''))
  const version = line ? line[1] : `unreleased-${epic}`
  return VERSION.test(version) && !version.includes('..') ? { version } : { why: `the README's Release line "${plain(version, 80)}" is not a safe file name` }
}

/** Plain text of one line: no control characters, no markup characters, at most `max` characters. */
export const plain = (text, max = 160) => String(text ?? '').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, ' ')
  .replace(/[`*_[\]<>|#\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, max)

/** The open failures in `failure-log.mjs list` text: [{ id, time, source, story, what }]. */
export const openRows = (text) => String(text).split('\n').map((line) => ROW.exec(line)).filter((m) => m && m[5] === 'open')
  .map((m) => ({ id: m[1], time: m[2], source: m[3], story: m[4] === '-' ? null : m[4], what: m[6] }))

/** The cause of one open failure from the driver's log (CAUSES above), or null when it gets none. log: the log's
 * entries; firstLine(stepEnd): the first line of that step's kept output, or null. -> { cause, fix, prevent } | null. */
export function causeOf(failure, log, firstLine = () => null) {
  const at = Date.parse(failure?.time ?? '')
  if (!failure?.story || !Number.isFinite(at)) return null
  const ends = log.filter((e) => e?.type === 'step-end' && storyOf(e.step) === failure.story && Number.isFinite(Date.parse(e.time)))
  const failed = ends.find((e) => Date.parse(e.time) >= at && (e.state === 'fail' || e.then === 'fix' || (typeof e.code === 'number' && e.code !== 0 && e.state !== 'ok')))
  const from = failed ? Date.parse(failed.time) : at
  const kind = failed ? kindOf(failed.step) : null
  const passed = ends.find((e) => e.state === 'ok' && Date.parse(e.time) > from && (kind === null ? kindOf(e.step) !== 'fix' : kindOf(e.step) === kind))
  if (!passed) return null
  const fix = ends.find((e) => kindOf(e.step) === 'fix' && e.state === 'ok' && Date.parse(e.time) > from && Date.parse(e.time) < Date.parse(passed.time))
  const quoted = plain((failed && firstLine(failed)) || failure.what) || 'no output kept'
  const what = failed ? `${failed.step} failed` : `a run in story ${failure.story} failed`
  return { cause: `retried by the driver: ${what} ("${quoted}"); a later try passed (${passed.step} at ${passed.time})`,
    fix: fix ? `a builder fix session (${fix.step}), then the driver's retry` : "the driver's retry", prevent: 'none needed: the retry passed' }
}

const jsonLines = (path) => attempt(() => readFileSync(path, 'utf8').split('\n').map((l) => attempt(() => JSON.parse(l))).filter(Boolean), [])

/** The retro's start (THE RETRO above): the drive log and the token lines into the epic's _evidence, no line twice. */
export function copyRetroLog({ tree, epic, statePath, logPath, state }) {
  const ev = join(tree, 'docs', 'epics', epic, '_evidence')
  mkdirSync(ev, { recursive: true })
  attempt(() => copyFileSync(logPath, join(ev, 'drive-log.jsonl')))
  const path = join(ev, 'agent-runs.jsonl')
  const have = new Set(attempt(() => readFileSync(path, 'utf8'), '').split('\n'))
  const add = retroLines(state, (name) => jsonLines(join(statePath, name)), jsonLines(logPath)).map((l) => JSON.stringify(l))
    .filter((line) => !have.has(line) && (have.add(line), true))
  if (add.length > 0) appendFileSync(path, add.map((line) => `${line}\n`).join(''))
  return add.length
}

/** The retro's end (THE RETRO above): whether it is done; commits what the session left uncommitted. git(...args). */
export function retroDone({ tree, epic, git }) {
  const dir = `docs/epics/${epic}`
  if (String(attempt(() => readFileSync(join(tree, dir, 'RETRO.md'), 'utf8'), '')).trim() === '') return false
  const paths = [`${dir}/RETRO.md`, `${dir}/_evidence/pr-body.md`, `${dir}/_evidence/drive-log.jsonl`, `${dir}/_evidence/agent-runs.jsonl`]
  return typeof commitPaths(git, paths, `docs(${epic}): the retro, committed by the epic driver`) !== 'string'
}

const SYSTEM = Object.freeze({
  node: (args, cwd) => spawnSync(process.execPath, args, { cwd, encoding: 'utf8', timeout: 600_000, maxBuffer: 32 * 1024 * 1024 }),
  git: (args, cwd) => spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 120_000 }),
  out: (text) => process.stdout.write(text),
  cwd: () => process.cwd(),
})

/** The command; the exit code. */
export function main(args, system = SYSTEM) {
  const opts = {}
  for (let i = 0; i < args.length; i += 2) {
    const key = { '--epic': 'epic', '--log': 'log' }[args[i]]
    if (!key || typeof args[i + 1] !== 'string' || key in opts) return system.out(`usage: node .saen/drive-close.mjs --epic <folder> --log <log.jsonl>\n`), 2
    opts[key] = args[i + 1]
  }
  if (!EPIC.test(opts.epic ?? '') || !opts.log) return system.out(`usage: node .saen/drive-close.mjs --epic <folder> --log <log.jsonl>\n`), 2
  const [top, here] = [system.cwd(), dirname(fileURLToPath(import.meta.url))]
  const kit = (script, ...rest) => system.node([join(here, script), ...rest], top)
  const say = (line) => system.out(`${NAME}: ${line}\n`)
  // 1. causes
  const log = attempt(() => readFileSync(opts.log, 'utf8').split('\n').map((l) => attempt(() => JSON.parse(l))).filter(Boolean), [])
  const steps = join(dirname(opts.log), 'steps')
  const firstLine = (e) => attempt(() => readFileSync(join(steps, `${e.step.replace(/[^A-Za-z0-9._-]/g, '_')}.${Date.parse(e.time)}.out`), 'utf8')
    .split('\n').find((l) => l.trim() !== ''), null)
  const listed = kit('failure-log.mjs', 'list', '--epic', opts.epic, '--open')
  for (const failure of openRows(listed.stdout)) {
    const found = causeOf(failure, log, firstLine)
    if (!found) { say(`failure ${failure.id} left open: no later passing try of its story in the driver's log`); continue }
    const ran = kit('failure-log.mjs', 'explain', failure.id, '--epic', opts.epic, '--cause', found.cause, '--fix', found.fix, '--prevent', found.prevent)
    say(ran.status === 0 ? `failure ${failure.id}: ${found.cause}` : `failure ${failure.id}: explain ended ${ran.status}: ${plain(`${ran.stdout}${ran.stderr}`)}`)
  }
  // 2. the version, from the README as the integration branch's commit holds it (never the work tree's copy)
  const branch = String(system.git(['symbolic-ref', '-q', '--short', 'HEAD'], top).stdout ?? '').trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(branch)) return say('refused: the integration worktree is on no branch'), 1
  const readme = system.git(['show', `refs/heads/${branch}:docs/epics/${opts.epic}/README.md`], top)
  const got = versionOf(readme.status === 0 ? readme.stdout : '', opts.epic)
  if (got.why) return say(`refused: ${got.why}`), 1
  // 3. the report, written once and committed alone
  const path = `docs/releases/${got.version}.md`
  if (!existsSync(join(top, path))) {
    const wrote = kit('release-report.mjs', '--version', got.version, '--epic', opts.epic)
    if (!attempt(() => lstatSync(join(top, path)).isFile(), false)) return say(`refused: release-report.mjs wrote no ${path} (exit ${wrote.status}): ${plain(`${wrote.stdout}${wrote.stderr}`, 300)}`), 1
    say(`wrote ${path}${wrote.status === 0 ? '' : ` (release-report.mjs exit ${wrote.status}: some input could not be read)`}`)
  }
  // a report that is there already counts only when it is this epic's: its `Epics in this release` line names it
  const epics = /^\*\*Epics in this release:\*\*(.*)$/m.exec(attempt(() => readFileSync(join(top, path), 'utf8'), '') ?? '')?.[1] ?? ''
  if (!epics.includes(`\`${opts.epic}\``)) return say(`refused: ${path} does not name ${opts.epic} in its Epics in this release line`), 1
  // the report and the epic's token log (writing the report collects token lines into it): those two paths only
  const paths = [path, `docs/epics/${opts.epic}/_evidence/agent-runs.jsonl`]
    .filter((p) => String(system.git(['status', '--porcelain', '--untracked-files=all', '--', p], top).stdout ?? '').split('\n').some((l) => l.slice(3) === p))
  if (paths.length > 0) {
    for (const g of [['add', '--', ...paths], ['commit', '-q', '-m', `docs(${opts.epic}): the release report ${got.version} and the token log, by the epic driver`, '--', ...paths]]) {
      const ran = system.git(g, top)
      if (ran.status !== 0) return say(`refused: git ${g[0]} of ${paths.join(', ')} failed: ${plain(`${ran.stdout}${ran.stderr}`, 300)}`), 1
    }
    say(`committed ${paths.join(', ')}`)
  }
  // 4. the check, with the driver's one flag
  const check = kit('release-report.mjs', 'check', '--version', got.version, '--epic', opts.epic, '--open-proposals-end-list')
  system.out(`${check.stdout ?? ''}${check.stderr ?? ''}`)
  return check.status === 0 ? 0 : 1
}

if (process.argv[1] && attempt(() => realpathSync(process.argv[1])) === attempt(() => realpathSync(fileURLToPath(import.meta.url)))) {
  process.exitCode = main(process.argv.slice(2))
}
