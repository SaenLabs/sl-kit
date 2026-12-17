#!/usr/bin/env node
// builder-return.mjs: checks the fixed return block that ends a builder's final reply, against git and the check
// records, so the lead never reads a log and never trusts "running".
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, reads the check records (check-records.mjs) and starts only git, from a list of arguments
// and never through a shell. Importing it runs nothing; the system argument of each function is for tests.
//
//   node .saen/builder-return.mjs check --epic <folder> --story <id> [--base <branch>] [--branch fix/<name>] <file | ->
//       reads the last 5 lines of the reply (a file, or `-` for standard input) and checks, in this order:
//         STATUS: done | blocked | stopped          any other word, `running` included, is refused
//         COMMIT: <12 to 40 hex>                    the start of the tip of the branch `story/<id>-*` (with --branch,
//                                                   kit 1.9.2: of that fix branch)
//         FILES: <path>, <path>, ...                the same set as `git diff --name-only <base>...<COMMIT>`
//         CHECKS: <record id> <kind> <exit>; ...    or `none`: each a check record of the story with that kind and
//                                                   exit code (the id is check-records.mjs recordId), run at
//                                                   COMMIT or an ancestor of it
//         OPEN: <one line> | none                   `none` is not allowed with blocked or stopped
//       A done return, a fix return too, also needs a unit record at COMMIT (UNIT SUITES; `UNITS: ...`).
//
// UNIT SUITES (1.9.0): unitsCheck, for this script, story-ready.mjs, a merge script and the batch check. With
// checks.ready on and no `unitsBeforeReady: false` committed on the default branch: commands.unitAll and unitShared,
// each when set in the settings at the merge base, need an own-tests or light-check record (of any story) of exactly
// that command (`bash -c`, `sh -c` or its words) or of it with another stack list (STACK LISTS), exit 0, clean, that
// `covers` the tip and does not count zero tests.
// STACK LISTS (1.9.2, story 113.1 DW-4b; unitArgvs, the one matcher every caller of unitsCheck uses, batch-report.mjs
// too). A record counts when its command equals the setting in every word but one: the setting's one word that lists
// pool stacks (`t1,t2,t3`, or `<name>=t1,t2,t3`), each a name of broker.stacks.names in the settings of every default
// ref (poolStacks: the pool; a stack it does not name, an owner's own, never counts). The record's word, the same
// `<name>=` before it, names the stacks the run used: one or more of the setting's word, each once, in that word's
// order or the pool's. Nothing else may differ, so a run that selects fewer tests never counts. Only the exact command
// counts when the setting has no such word, two of them, or one of more than 12 names, or when no default ref names a
// pool. With the broker's own pool (story 113.7) the command carries no stack list, so it is matched exactly.
// Not checked, with one line on stderr: neither set, or work cut from a kit without this rule (the merge base's copy of
// this file has no such rule; or it has no copy and its kit lock names a version before 1.9.0). GAP: a record holds no folder and no environment, so the command run in a subfolder, or with a filter in
// the environment, passes; check-records.mjs refuses to record the exact command below the top folder, not yet a
// STACK LISTS form of it.
//
//       <base> defaults to the epic's integration branch: the committed integrationBranch setting at HEAD, filled
//       with the folder's {NN} and {slug}, else `feature/epic-<folder name>`.
//       Prints `builder-return: ok` (done with `CHECKS: none` also prints `builder-return: no checks recorded`) and
//       exits 0, or one line per mismatch (`FILES: missing <path>`, `FILES: extra <path>`, `CHECKS: no record <id>`,
//       ...) and exits 1. A reply over 64 KiB, or a block line with a control or direction character, is refused
//       (exit 1) and the text shown escaped; no block at all prints `builder-return: no return block`.
// Exit codes: 0 ok; 1 refused or mismatched; 2 bad arguments, or not started from its file; 3 a done return and the
// default branch's settings in error (as story-ready.mjs).
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { covers, read, readAll, recordId, SYSTEM as RECORDS } from './check-records.mjs'
import { readCommitSettings, readDefaultChecks } from './opt-in.mjs'

const NAME = 'builder-return'
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const MAX_REPLY = 64 * 1024
const KEYS = ['STATUS', 'COMMIT', 'FILES', 'CHECKS', 'OPEN']
const WORDS = ['done', 'blocked', 'stopped']
const USAGE = `usage: node .saen/${NAME}.mjs check --epic <folder> --story <id> [--base <branch>] [--branch fix/<name>] <file | ->`
const STORY = /^\d{1,4}\.\d{1,3}[a-z]?$/
const FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/
const HIDDEN = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u061c\\u200e\\u200f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]', 'u')
const HIDDEN_ALL = new RegExp(HIDDEN.source, 'gu')
const esc = (text) => String(text).replace(HIDDEN_ALL, (ch) => `\\u{${ch.codePointAt(0).toString(16)}}`)

/** git in the working folder, from a list of arguments: { status, stdout }. */
function gitRun(args) {
  const ran = spawnSync('git', ['--no-replace-objects', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    env: { PATH: process.env.PATH ?? '', LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } })
  return { status: ran.error ? null : ran.status, stdout: ran.stdout ?? '' }
}
/** unitsCheck's system for a caller that passes none: check-records.mjs's, and its reader. */
const CHECK_SYSTEM = Object.freeze({ ...RECORDS, readRecords: (filter, system) => read(filter, system) })
/** The kit's own system; a test passes git, records (the store's lines) and its own out, err and input. */
export const SYSTEM = Object.freeze({
  git: gitRun,
  records: () => readAll(),
  input: (from) => (from === '-' ? readFileSync(0) : readFileSync(from)),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
})

/** The block of a reply: { keys: { STATUS: text, ... } } or { problems: [lines] }. */
export function parseBlock(text) {
  if (Buffer.byteLength(text) > MAX_REPLY) return { problems: [`reply is over 64 KiB, refused; its end: ${esc(text.slice(-200))}`] }
  const lines = text.split(/\r?\n/)
  while (lines.length > 0 && lines.at(-1).trim() === '') lines.pop()
  const last = lines.slice(-KEYS.length)
  if (!last.some((line) => KEYS.some((key) => line.startsWith(`${key}:`)))) return { problems: [`${NAME}: no return block`], bare: true }
  const bad = last.filter((line) => HIDDEN.test(line))
  if (bad.length > 0) return { problems: bad.map((line) => `refused, control or direction character: ${esc(line)}`) }
  const problems = []
  const keys = {}
  for (const [at, key] of KEYS.entries()) {
    const line = last.length === KEYS.length ? last[at] : undefined
    if (line === undefined || !line.startsWith(`${key}: `) || line.slice(key.length + 2).trim() === '') {
      problems.push(`${key}: missing or not in order (line ${at + 1} of the last 5)`)
    } else keys[key] = line.slice(key.length + 2).trim()
  }
  return problems.length > 0 ? { problems } : { keys }
}

/** The epic's integration branch: the committed setting integrationBranch with {NN} and {slug} filled, else
 * feature/epic-<folder>, as merge-check.mjs reads it. */
function integrationOf(settingsText, epic) {
  let template = null
  try { template = JSON.parse(settingsText ?? '').integrationBranch } catch { /* no settings: the default */ }
  const parts = /^(\d+)-(.+)$/.exec(epic)
  if (typeof template !== 'string' || template === '' || !parts) return `feature/epic-${epic}`
  return template.replaceAll('{NN}', parts[1]).replaceAll('{slug}', parts[2])
}

/** True when the work at `from` was cut from a kit without the unit rule: its copy of this script lacks it, or it has
 * no copy (kit 1.8.x had none) and its kit lock names a version before 1.9.0. No copy and no such lock: asked. */
function cutBeforeRule(top, from, system) {
  const own = system.git(top, ['cat-file', 'blob', `${from}:.saen/builder-return.mjs`])
  if (own.status === 0) return !own.stdout.includes('unitsBeforeReady')
  let version = null
  try { version = JSON.parse(system.git(top, ['cat-file', 'blob', `${from}:.saen/process-kit.lock.json`]).stdout).kitVersion } catch { /* no lock */ }
  const [, major, minor] = /^(\d+)\.(\d+)\.\d+/.exec(String(version)) ?? []
  return Number(major) < 1 || (Number(major) === 1 && Number(minor) < 9)
}

const SHELLS = ['bash', '/bin/bash', 'sh', '/bin/sh']
const MAX_LISTED = 12
const LIST_WORD = /^((?:--?)?[A-Za-z_][A-Za-z0-9_-]*=)?([^\s,=]+(?:,[^\s,=]+)*)$/
const argvCache = new Map()
const argvOf = (words) => createHash('sha256').update(words.join('\0')).digest('hex')

/** The pool (STACK LISTS): the names in broker.stacks.names of every default ref (as opt-in.mjs readDefaultChecks finds
 * them: origin's HEAD, main and master, else the local main and master), [] when one has none or cannot be read.
 * `run(...args)`: git in the top folder `top`, { status, stdout }. */
export function poolStacks(top, run) {
  const head = run('symbolic-ref', '-q', 'refs/remotes/origin/HEAD')
  const named = head.status === 0 && /^refs\/remotes\/origin\/\S+$/.test(head.stdout.trim()) ? [head.stdout.trim()] : []
  const at = (refs) => [...new Set(refs)].map((ref) => run('rev-parse', '--verify', '-q', `${ref}^{commit}`))
    .filter((r) => r.status === 0 && COMMIT.test(r.stdout.trim())).map((r) => r.stdout.trim())
  const remote = at([...named, 'refs/remotes/origin/main', 'refs/remotes/origin/master'])
  let pool = null
  for (const commit of new Set(remote.length > 0 ? remote : at(['refs/heads/main', 'refs/heads/master']))) {
    const read = readCommitSettings(commit, top)
    const names = read.ok && Array.isArray(read.settings.broker?.stacks?.names) ? read.settings.broker.stacks.names : []
    pool = (pool ?? names).filter((name) => names.includes(name))
  }
  return pool ?? []
}

/** The other texts of `text` with its one stack list replaced (STACK LISTS); [] when only the exact text counts. */
function stackVariants(text, pool) {
  const words = text.split(' ')
  const lists = words.flatMap((word, at) => {
    const [, prefix = '', list] = LIST_WORD.exec(word) ?? []
    const names = list?.split(',') ?? []
    return names.length > 0 && names.every((name) => pool.includes(name)) && new Set(names).size === names.length
      ? [{ at, prefix, names }] : []
  })
  if (lists.length !== 1 || lists[0].names.length > MAX_LISTED) return []
  const { at, prefix, names } = lists[0]
  const out = new Set()
  for (const order of [names, [...names].sort((a, b) => pool.indexOf(a) - pool.indexOf(b))]) {
    for (let mask = 1; mask < 2 ** order.length; mask++) {
      const used = order.filter((_, i) => (mask >> i) & 1)
      out.add([...words.slice(0, at), `${prefix}${used.join(',')}`, ...words.slice(at + 1)].join(' '))
    }
  }
  out.delete(text)
  return [...out]
}

/** THE MATCHER (UNIT SUITES, STACK LISTS): the set of record argv values (sha256 of the words joined by NUL) that run
 * the command `text`: its words, `bash -c`, `/bin/bash -c`, `sh -c` or `/bin/sh -c` it, each also with its stack list
 * replaced by the pool stacks a run used. `pool`: the pool stack names (poolStacks). */
export function unitArgvs(text, pool = []) {
  const key = JSON.stringify([text, pool])
  if (!argvCache.has(key)) {
    const forms = (one) => [one.split(' '), ...SHELLS.map((shell) => [shell, '-c', one])]
    argvCache.set(key, new Set([text, ...stackVariants(text, pool)].flatMap(forms).map(argvOf)))
  }
  return argvCache.get(key)
}

/** UNIT SUITES (the top of this file): tip `tip` against the branch or commit `base`. Returns { lines (findings), said
 * (why nothing was checked), runs (commands that make the missing records), error (the default branch's settings in
 * error: the caller exits 3) }. `records`: every record, when the caller has read them. */
export function unitsCheck({ top, tip, base, story = null, epic = null }, system = CHECK_SYSTEM, records = null) {
  const out = (more) => ({ lines: [], said: [], runs: [], ...more })
  const skip = (text) => out({ said: [`units not checked: ${text}`] })
  const settings = readDefaultChecks(top, (...args) => system.git(top, args))
  if (settings.error !== undefined) return out({ error: settings.error })
  if (settings.checks.ready !== true || settings.checks.unitsBeforeReady === false) return out()
  const from = system.git(top, ['merge-base', base, tip]).stdout.trim()
  if (!COMMIT.test(from)) return skip(`${esc(base)} and ${tip.slice(0, 12)} have no merge base`)
  if (cutBeforeRule(top, from, system)) return skip('the story was cut before the kit had this rule')
  const read = readCommitSettings(from, top)
  if (!read.ok) return skip(`the settings at ${from.slice(0, 12)} are in error`)
  const { commands } = read.settings
  const names = ['unitAll', 'unitShared'].filter((name) => commands[name])
  if (names.length === 0) return skip('commands.unitAll is not set')
  try { records ??= system.readRecords({}, system) } catch (error) { return out({ lines: [`check records cannot be read: ${esc(error.message)}`] }) }
  const found = out()
  let pool = []
  try { pool = poolStacks(top, (...args) => system.git(top, args)) } catch { /* no pool read: the exact command only */ }
  for (const name of names) {
    const text = commands[name]
    const argv = unitArgvs(text, pool)
    // a summary that counts no test passed or failed is a run of nothing
    const green = records.some((r) => ['own-tests', 'light-check'].includes(r.kind) && r.exit === 0 && r.clean === true &&
      argv.has(r.argv) && !(r.summary?.pass === 0 && r.summary.fail === 0) &&
      covers(r, tip, epic === null ? [] : [`docs/epics/${epic}/`], top, system))
    if (green) continue
    const as = story === null ? `light-check --epic ${epic ?? '<epic folder>'} --what units` : `own-tests --story ${story} --class builder --what ${story}-units`
    const run = `node .saen/broker.mjs run --record ${as} -- bash -c '${text.replaceAll("'", "'\\''")}'`
    found.runs.push(run)
    found.lines.push(`no green unit record (commands.${name}) covering ${tip.slice(0, 12)} (only unitsBeforeReady: false ` +
      `committed on the default branch turns this off); run from the top folder: ${esc(run)}`)
  }
  return found
}

/** UNITS: unitsCheck for the returned commit `tip`: { lines, error }. */
function units(tip, { story, epic, from }, system) {
  const top = system.git(['rev-parse', '--show-toplevel']).stdout.trim()
  if (top === '') return { lines: [] }
  const found = unitsCheck({ top, tip, base: from, story, epic }, { git: (_, args) => system.git(args),
    readRecords: () => system.records().map((one) => one.record) })
  for (const line of found.said) system.err(`${NAME}: ${line}\n`)
  return { lines: found.lines.map((line) => `UNITS: ${line}`), error: found.error }
}

/** The mismatches of a parsed block against git and the records: an array of lines (empty: ok). `notes` gets one line
 * for each accepted check: whether it ran at the returned commit or an earlier one. */
export function compare(keys, { story, epic, base, branch }, system = SYSTEM, notes = []) {
  const out = []
  let full = null
  if (!WORDS.includes(keys.STATUS)) out.push(`STATUS: ${esc(keys.STATUS)} is not ${WORDS.join(', ')}`)
  if (['blocked', 'stopped'].includes(keys.STATUS) && keys.OPEN === 'none') out.push(`OPEN: needs a reason when STATUS is ${keys.STATUS}`)
  const named = branch ?? `story/${story}-*` // kit 1.9.2: a fix/<name> branch (merge-story.mjs --branch)
  const tips = system.git(['for-each-ref', '--format=%(objectname)', `refs/heads/${named}`])
  const tip = tips.stdout.trim().split('\n').filter(Boolean)
  if (!/^[0-9a-f]{12,40}$/.test(keys.COMMIT)) out.push(`COMMIT: ${esc(keys.COMMIT)} is not 12 to 40 hex`)
  else if (tip.length > 1) out.push(`COMMIT: more than one branch matches ${named}`)
  else if (!tip.some((id) => id.startsWith(keys.COMMIT))) out.push(`COMMIT: ${keys.COMMIT} is not the tip of ${esc(named)}`)
  else {
    full = tip.find((id) => id.startsWith(keys.COMMIT))
    const from = base ?? integrationOf(system.git(['show', 'HEAD:.saen/process.json']).stdout, epic)
    const asked = keys.STATUS === 'done' ? units(full, { story, epic, from }, system) : { lines: [] }
    out.push(...asked.lines)
    if (asked.error !== undefined) {
      out.push(`UNITS: settings in error: ${esc(asked.error)}`)
      out.settingsError = true
    }
    const diff = system.git(['diff', '--name-only', '--no-renames', '-z', `${from}...${full}`])
    if (diff.status !== 0) out.push(`FILES: git cannot diff ${esc(from)}...${keys.COMMIT}`)
    else {
      const real = new Set(diff.stdout.split('\0').filter(Boolean))
      const said = new Set(keys.FILES.split(',').map((p) => p.trim()).filter(Boolean))
      for (const path of [...real].sort()) if (!said.has(path)) out.push(`FILES: missing ${esc(path)}`)
      for (const path of [...said].sort()) if (!real.has(path)) out.push(`FILES: extra ${esc(path)}`)
    }
  }
  if (keys.CHECKS !== 'none') {
    let stored = []
    try { stored = system.records() } catch (error) { out.push(`CHECKS: records cannot be read (${esc(error.message)})`) }
    const entries = keys.CHECKS.split(';').map((e) => e.trim()).filter(Boolean)
    if (entries.length === 0) out.push('CHECKS: no entry; write none when no check ran')
    for (const entry of entries) {
      const [id, kind, exit, extra] = entry.split(/\s+/)
      const found = extra === undefined ? stored.find((one) => recordId(one.line) === id && one.record.story === story &&
        one.record.kind === kind && String(one.record.exit) === exit) : undefined
      if (found === undefined) out.push(`CHECKS: no record ${esc(entry)}`)
      else if (full !== null && found.record.commit === full) notes.push(`check ${id} ran at the returned commit`)
      else if (full !== null) { // with no commit of the story, COMMIT is already a mismatch
        const at = String(found.record.commit).slice(0, 12)
        if (system.git(['merge-base', '--is-ancestor', found.record.commit, full]).status !== 0) {
          out.push(`CHECKS: ${id} ran at ${at}, not at COMMIT or an ancestor of it`)
        } else notes.push(`check ${id} ran at the earlier commit ${at}`)
      }
    }
  }
  return out
}

/** Returns the exit code. */
export function main(args, system = SYSTEM) {
  const [verb, ...rest] = args
  const asked = {}
  let from = null
  for (let i = 0; i < rest.length; i++) {
    if (['--epic', '--story', '--base', '--branch'].includes(rest[i]) && i + 1 < rest.length) asked[rest[i].slice(2)] = rest[++i]
    else if (from === null && (rest[i] === '-' || !rest[i].startsWith('-'))) from = rest[i]
    else return system.err(`${USAGE}\n`), 2
  }
  if (verb !== 'check' || from === null || !STORY.test(asked.story ?? '') || !FOLDER.test(basename(asked.epic ?? '')) ||
    (asked.base !== undefined && !BRANCH.test(asked.base)) ||
    (asked.branch !== undefined && !/^fix\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(asked.branch))) return system.err(`${USAGE}\n`), 2
  let text
  try { text = system.input(from).toString('utf8') } catch { return system.err(`${NAME}: cannot read ${esc(from)}\n`), 2 }
  const block = parseBlock(text)
  if (block.problems !== undefined) {
    system.out(`${block.bare ? block.problems[0] : block.problems.map((p) => `${NAME}: ${p}`).join('\n')}\n`)
    return 1
  }
  const notes = []
  const problems = compare(block.keys, { story: asked.story, epic: basename(asked.epic), base: asked.base,
    branch: asked.branch }, system, notes)
  if (problems.length > 0) return system.out(`${problems.join('\n')}\n`), problems.settingsError ? 3 : 1
  system.out(`${notes.map((n) => `${NAME}: ${n}\n`).join('')}${NAME}: ok\n${block.keys.STATUS === 'done' && block.keys.CHECKS === 'none' ? `${NAME}: no checks recorded\n` : ''}`)
  return 0
}

/** How node started this script: 'file', or null when imported. */
function startedFrom() {
  try {
    const own = fileURLToPath(import.meta.url)
    const [, arg] = process.argv
    if (basename(own).startsWith('[eval')) return null
    return existsSync(arg) && statSync(arg).isFile() && realpathSync(arg) === realpathSync(own) ? 'file' : null
  } catch {
    return null
  }
}
if (startedFrom() === 'file') process.exitCode = main(process.argv.slice(2))
