#!/usr/bin/env node
// builder-return.mjs: checks the fixed return block that ends a builder's final reply, against git and the check
// records, so the lead never reads a log and never trusts "running".
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, reads the check records (check-records.mjs) and starts only git, from a list of arguments
// and never through a shell. Importing it runs nothing; the system argument of each function is for tests.
//
//   node .saen/builder-return.mjs check --epic <folder> --story <id> [--base <branch>] <file | ->
//       reads the last 5 lines of the reply (a file, or `-` for standard input) and checks, in this order:
//         STATUS: done | blocked | stopped          any other word, `running` included, is refused
//         COMMIT: <12 to 40 hex>                    the start of the tip of the branch `story/<id>-*`
//         FILES: <path>, <path>, ...                the same set as `git diff --name-only <base>...<COMMIT>`
//         CHECKS: <record id> <kind> <exit>; ...    or `none`: each a check record of the story with that kind and
//                                                   exit code (the id is check-records.mjs recordId), run at
//                                                   COMMIT or an ancestor of it
//         OPEN: <one line> | none                   `none` is not allowed with blocked or stopped
//       A done return, a fix return too, also needs story-ready.mjs's unit record at COMMIT when checks.ready is on
//       (story-ready-records.mjs UNIT SUITES; `UNITS: ...`, with the command that makes it).
//       <base> defaults to the epic's integration branch: the committed integrationBranch setting at HEAD, filled
//       with the folder's {NN} and {slug}, else `feature/epic-<folder name>`.
//       Prints `builder-return: ok` (done with `CHECKS: none` also prints `builder-return: no checks recorded`) and
//       exits 0, or one line per mismatch (`FILES: missing <path>`, `FILES: extra <path>`, `CHECKS: no record <id>`,
//       ...) and exits 1. A reply over 64 KiB, or a block line with a control or direction character, is refused
//       (exit 1) and the text shown escaped; no block at all prints `builder-return: no return block`.
// Exit codes: 0 ok; 1 refused or mismatched; 2 bad arguments, or not started from its file.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { readAll, recordId } from './check-records.mjs'
import { readySettings, unitFindings } from './story-ready-records.mjs'

const NAME = 'builder-return'
const MAX_REPLY = 64 * 1024
const KEYS = ['STATUS', 'COMMIT', 'FILES', 'CHECKS', 'OPEN']
const WORDS = ['done', 'blocked', 'stopped']
const USAGE = `usage: node .saen/${NAME}.mjs check --epic <folder> --story <id> [--base <branch>] <file | ->`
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

/** UNITS: story-ready.mjs's unit-suite rule for the returned commit `tip`; what was not checked goes to stderr. */
function units(tip, { story, epic, from }, system) {
  const top = system.git(['rev-parse', '--show-toplevel']).stdout.trim()
  const gits = { git: (_, args) => system.git(args) }
  const settings = top === '' ? { on: false } : readySettings(top, gits)
  const base = system.git(['merge-base', from, tip]).stdout.trim()
  if (settings.error !== undefined) return system.err(`${NAME}: units not checked: the settings are in error\n`), []
  if (!settings.on || !settings.units || base === '') return []
  let records
  try { records = system.records().map((one) => one.record).filter((r) => r.story === story) } catch (error) {
    return [`UNITS: records cannot be read (${esc(error.message)})`]
  }
  const found = unitFindings({ top, tip, from: base, id: story, folder: epic }, records, gits)
  for (const line of found.said) system.err(`${NAME}: ${line}\n`)
  return found.lines.map((line) => `UNITS: ${line}`)
}

/** The mismatches of a parsed block against git and the records: an array of lines (empty: ok). `notes` gets one line
 * for each accepted check: whether it ran at the returned commit or an earlier one. */
export function compare(keys, { story, epic, base }, system = SYSTEM, notes = []) {
  const out = []
  let full = null
  if (!WORDS.includes(keys.STATUS)) out.push(`STATUS: ${esc(keys.STATUS)} is not ${WORDS.join(', ')}`)
  if (['blocked', 'stopped'].includes(keys.STATUS) && keys.OPEN === 'none') out.push(`OPEN: needs a reason when STATUS is ${keys.STATUS}`)
  const tips = system.git(['for-each-ref', '--format=%(objectname)', `refs/heads/story/${story}-*`])
  const tip = tips.stdout.trim().split('\n').filter(Boolean)
  if (!/^[0-9a-f]{12,40}$/.test(keys.COMMIT)) out.push(`COMMIT: ${esc(keys.COMMIT)} is not 12 to 40 hex`)
  else if (tip.length > 1) out.push(`COMMIT: more than one branch matches story/${story}-*`)
  else if (!tip.some((id) => id.startsWith(keys.COMMIT))) out.push(`COMMIT: ${keys.COMMIT} is not the tip of story/${story}-*`)
  else {
    full = tip.find((id) => id.startsWith(keys.COMMIT))
    const from = base ?? integrationOf(system.git(['show', 'HEAD:.saen/process.json']).stdout, epic)
    if (keys.STATUS === 'done') out.push(...units(full, { story, epic, from }, system))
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
    if (['--epic', '--story', '--base'].includes(rest[i]) && i + 1 < rest.length) asked[rest[i].slice(2)] = rest[++i]
    else if (from === null && (rest[i] === '-' || !rest[i].startsWith('-'))) from = rest[i]
    else return system.err(`${USAGE}\n`), 2
  }
  if (verb !== 'check' || from === null || !STORY.test(asked.story ?? '') || !FOLDER.test(basename(asked.epic ?? '')) ||
    (asked.base !== undefined && !BRANCH.test(asked.base))) return system.err(`${USAGE}\n`), 2
  let text
  try { text = system.input(from).toString('utf8') } catch { return system.err(`${NAME}: cannot read ${esc(from)}\n`), 2 }
  const block = parseBlock(text)
  if (block.problems !== undefined) {
    system.out(`${block.bare ? block.problems[0] : block.problems.map((p) => `${NAME}: ${p}`).join('\n')}\n`)
    return 1
  }
  const notes = []
  const problems = compare(block.keys, { story: asked.story, epic: basename(asked.epic), base: asked.base }, system, notes)
  if (problems.length > 0) return system.out(`${problems.join('\n')}\n`), 1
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
