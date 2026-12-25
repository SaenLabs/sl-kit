#!/usr/bin/env node
// approvals-carry.mjs: an owner approval whose session log is on another machine (kit 1.9.8, story 119.19; design
// attack A2-H1, A2-M21; lead ruling R9).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins, git
// (from a list of arguments, never a shell) and the kit's approvals.mjs, approvals-mockups.mjs, approvals-transcript.mjs,
// approvals-carried-file.mjs, approvals-carried-rule.mjs, plan-gate.mjs, plan-spec.mjs, rules-198.mjs and opt-in.mjs.
// Importing it runs nothing.
//
//   node .saen/approvals-carry.mjs write --epic <folder>    on the machine that holds the owner's session log
//   node .saen/approvals-carry.mjs accept --epic <folder>   on the machine that reads it, by the owner, in a terminal
//
// A MISTAKE GUARD, NOT A SECURITY BOUNDARY (ruling R9): the carried file is a committed file a forged commit can hold,
// and an agent that can run a terminal outside Claude can type `yes`. It stops a slip, not an attack.
//
// THE CARRIED FILE: docs/epics/<folder>/_evidence/approvals-carried.jsonl, one JSON line per quote of a record:
// { v: 1, time, epic, record, session, offset, at, quote, sha256, plan, prev }. `record` is the record's name as
// approvals.mjs prints it (Plan approved, UI approved, Ready to implement); `offset` the byte offset of the owner
// message's line in its session log; `at` the message's time (ISO); `quote` the record's words as the README holds them
// (a record holds one quote, so one line a record); `sha256` of the owner message's text; `plan` plan-gate.mjs planHash
// of the epic at the README's Ready record's first commit (plan-gate.mjs readyAt; HEAD when no commit holds one: PR fix
// F-H3, so a later BATCHES.md line does not void it); `prev` the sha256 of the line before (its text, no line
// break), 64 zeros for the first. A Ready to implement line also holds `attack` before `prev`: the id of the done design attack of its plan on the
// writing machine (plan-gate.mjs attacksOn; ruling R31.4), which the reading machine's Ready gate takes for that plan
// only, once the line is accepted there (approvals-carried-file.mjs carriedAttack). The file's shape, chain and accept
// lines are approvals-carried-file.mjs's. The
// chain is intact when every line has this shape and its `prev`. Only `write` writes it; the guard refuses a hand write
// (checklist-guard.mjs, key `carried`). Owner rulings (119.4) are never carried: they are read from the session logs of
// the machine that runs the gate.
//
// WRITE runs the approvals check of the epic as `approvals.mjs check` does (the logs found by hand); refused, nothing
// written, when the check refuses, the epic is not under rules198 (rules-198.mjs), a quote is over 300 characters (named
// with its record: shorten the README quote, the owner's words still fitting), or the work tree's carried file has a
// broken chain, or a Ready record is to be carried and no done design attack of the plan at HEAD is on this machine
// (refused, naming the review-record.mjs start command; the plan and the attack are judged at the commit `plan` is).
// For each record whose owner message it found in a session log on this machine it appends a line, unless
// a line of that epic and record with the same sha256 and plan is there. Commit the file with the epic.
//
// ACCEPT is refused, exit 1 and nothing written, when CLAUDECODE or CLAUDE_CODE_SESSION_ID is set (as hooks.mjs add),
// or stdin or stdout is not a terminal. It prints each carried line committed at HEAD (git show, never the work tree)
// not yet accepted on this machine (record, at, quote, session, the first 12 of plan) and asks `type yes to accept these
// <n> approvals for epic <folder>`; only the exact answer `yes` writes, for each line, { v: 1, time, epic, record,
// sha256, plan, line (the sha256 of the carried line's raw text) } to
// <state folder>/check-records/approvals-carried/<repo id>.jsonl (run-ledger.mjs: folder 0700, file 0600, this user's
// regular file, never a link; inside check-records/, so the command guard refuses a hand write there). The repo id is
// broker-log.mjs repoOf's. The command guard refuses any Bash text that holds both `approvals-carry` and `accept`
// (checklist-guard.mjs, key `carried`), so a Claude session cannot type the yes through `script` or a pipe.
//
// THE RULE (carriedFits, in approvals-carried-rule.mjs and exported here too: approvals.mjs imports it from there, never
// this file, and passes it as tsys.carriedFits; approvals-transcript.mjs makes the one call, so approvals-transcript.mjs
// imports no file of the gate's and stays light for rules-198.mjs and ask-guard.mjs). Only for an epic under rules198, and only when no session
// log of the record's session is on this machine (session-roles.mjs findSessionLog: not found), a record counts when all
// hold: the carried file at HEAD of the epic's copy has an intact chain; a line of this epic and record whose session is
// the record's and whose quote equals the record's words; an accept line that binds that line (its epic, record,
// sha256, plan and the line's own sha256); plan equal to planHash at the Ready record's first commit of that HEAD
// (readyAt; that HEAD when no commit holds one), so a plan change before the Ready record voids it and a change after it is the
// approved-spec rule's (approvals-spec.mjs); `at` not older than the epic folder's
// first commit, and within a day of the record's date (dateFits). The record then takes part in the order of the
// records as an owner message at `at` does, so 119.9's rule for a new Ready record (its answer newer than the earlier
// record's first commit) and the mockup rules read its time. Each run then prints `approvals: <record>: carried from
// another machine (written <time>, accepted <time>)` (the caller's note, else stderr). When the log is on this machine
// the log rules apply and no carried line is read.
//
// Exports: SYSTEM, CARRIED, MAX_QUOTE, carriedPath, chainOf, carriedFits, carriedCount, main.
import { createHash } from 'node:crypto'
import { appendFileSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { openRepo } from './opt-in.mjs'
import { byHand } from './approvals-mockups.mjs'
import { show, TITLE } from './approvals-transcript.mjs'
import { attacksOn, planHash, readyAt } from './plan-gate.mjs'
import { commitOf } from './plan-spec.mjs'
import { rules198 } from './rules-198.mjs'
import { acceptStore, CARRIED, carriedPath, chainOf, committed, sameAccept } from './approvals-carried-file.mjs'
import { carriedFits } from './approvals-carried-rule.mjs'

const NAME = 'approvals-carry'
const USAGE = 'usage: node .saen/approvals-carry.mjs write --epic <folder> | accept --epic <folder>'
export { CARRIED, carriedPath, chainOf }
export { carriedFits } // THE RULE, in approvals-carried-rule.mjs (approvals.mjs imports it from there, never from this file)
export const MAX_QUOTE = 300
const FOLDER = /^\d{1,4}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const MAX_FILE = 4 * 1024 * 1024
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const short = (hex) => String(hex).slice(0, 12)
const why = (error) => show(String(error?.message ?? error)).slice(0, 200)

/** What this script asks of the system. A test passes its own. */
export const SYSTEM = Object.freeze({
  cwd: () => process.cwd(),
  env: (name) => process.env[name],
  terminal: () => process.stdin.isTTY === true && process.stdout.isTTY === true,
  ask: (prompt) => new Promise((done) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    let answered = false // close fires at once inside rl.close(): the typed answer must be given first
    rl.question(prompt, (answer) => { answered = true; done(answer); rl.close() })
    rl.on('close', () => { if (!answered) done('') })
  }),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  now: () => Date.now(),
  stateDir: () => process.env.SAEN_STATE_DIR,
  home: () => userInfo().homedir, // as session-roles.mjs reads it, from the user record
  uid: () => (typeof process.getuid === 'function' ? process.getuid() : null),
})


// ── the commands ─────────────────────────────────────────────────────────────

/** The approvals check of epic `folder` as `approvals.mjs check` does it by hand: { result, chosen, carried (lines) }. */
async function check(top, folder, system) {
  const A = await import('./approvals.mjs') // when needed only: the gate's whole import tree; it never imports this file back (approvals-carried-rule.mjs)
  const [chosen, carried] = [[], []]
  const note = (line) => (/: carried from another machine \(/.test(line) ? carried.push(line) : system.err(`${line}\n`))
  const given = { ...system, ...byHand(system), note, chosen: (list) => { chosen.push(list); return list } }
  const result = A.gate({ repo: top, epic: Number(/^\d+/.exec(folder)[0]), folder }, given)
  return { result, chosen: chosen.at(-1) ?? [], carried, A }
}

/** The number of records of epic `folder` in the repo at `top` that count by THE RULE (119.20's release report): a promise. */
export async function carriedCount(top, folder, given = SYSTEM) {
  const system = { ...SYSTEM, ...given, err: () => {} }
  return (await check(top, folder, system)).carried.length
}

/** The work tree's carried file: its text ('' when absent); throws when it is a link or not a regular file. */
function workTreeText(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat === undefined) return ''
  if (!stat.isFile()) throw new Error(`${path} is not a regular file`)
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (fstatSync(fd).size > MAX_FILE) throw new Error(`${path} is over ${MAX_FILE} bytes`)
    return readFileSync(fd, 'utf8')
  } finally { closeSync(fd) }
}

async function write(top, folder, system) {
  const say = (text) => system.out(`${NAME}: ${text}\n`)
  const no = (text) => (say(`refused: ${text}; nothing written`), 1)
  if (!rules198(top, folder, 'HEAD')) return no(`epic ${show(folder)} is not under the 1.9.8 rules, so a carried approval is not read for it`)
  const { result, chosen } = await check(top, folder, system)
  if (!result.allowed) {
    for (const line of result.lines ?? []) say(line)
    return no('the approvals check refuses this epic here')
  }
  if (result.why !== 'approved') return no(`the approvals check passes this epic as ${show(result.why)}, with no owner message to carry`)
  const own = chosen.filter((one) => one.carried !== true && one.message && typeof one.message.text === 'string')
  const readme = readFileSync(join(top, 'docs', 'epics', folder, 'README.md'), 'utf8')
  const { parseRecords } = await import('./approvals-records.mjs')
  const records = parseRecords(readme)
  for (const one of own) {
    const words = records[one.key]?.words ?? ''
    if ([...words].length > MAX_QUOTE) return no(`the ${TITLE[one.key]} quote is over ${MAX_QUOTE} characters: shorten the README quote, the owner's words still fitting`)
  }
  const path = join(top, carriedPath(folder))
  const text = workTreeText(path)
  const chain = chainOf(text)
  if (chain.broken) return no(`${carriedPath(show(folder))} has a broken chain at line ${chain.broken}: restore it from git`)
  const head = readyAt(top, folder, 'HEAD', readme) ?? commitOf(top, 'HEAD') // F-H3: the plan at the Ready record's first commit
  const plan = planHash(top, folder, head)
  // R31.4: a Ready line names the done design attack of its plan on this machine (never one carried here)
  const attack = own.some((one) => one.key === 'ready') ? attacksOn(top, folder, head).at(-1)?.id : undefined // the review store the Ready gate reads (plan-gate.mjs)
  if (own.some((one) => one.key === 'ready') && attack === undefined) {
    return no(`no done design attack of plan ${short(plan)} on this machine, so the Ready record cannot be carried (node .saen/review-record.mjs start --epic ${show(folder)} --commit ${short(head)} --kind design-attack)`)
  }
  let [prev, out] = [chain.last, '']
  let written = 0
  for (const one of own) {
    const line = { v: 1, time: new Date(system.now()).toISOString(), epic: folder, record: TITLE[one.key], session: one.session, offset: one.message.n,
      at: new Date(one.message.time).toISOString(), quote: records[one.key].words, sha256: sha256(one.message.text), plan, ...(one.key === 'ready' ? { attack } : {}), prev }
    if (chain.lines.some((had) => had.epic === folder && had.record === line.record && had.sha256 === line.sha256 && had.plan === plan)) {
      say(`${line.record}: carried already (plan ${short(plan)})`)
      continue
    }
    const raw = JSON.stringify(line)
    out += `${raw}\n`
    prev = sha256(raw)
    written++
    say(`${line.record}: carried from session ${line.session} (at ${line.at}, plan ${short(plan)})`)
  }
  if (written === 0) return say('nothing new to carry'), 0
  mkdirSync(dirname(path), { recursive: true })
  appendFileSync(path, out, { flag: 'a' })
  say(`wrote ${written} line(s) to ${carriedPath(show(folder))}; commit it with the epic`)
  return 0
}

async function accept(top, folder, system) {
  const no = (text) => (system.out(`${NAME}: refused: ${text}; nothing written\n`), 1)
  if (system.env('CLAUDECODE') !== undefined || system.env('CLAUDE_CODE_SESSION_ID') !== undefined) {
    return no('accept is for the owner in a terminal, not a Claude Code session')
  }
  if (!system.terminal()) return no('accept needs a terminal to ask the owner')
  const text = committed(top, commitOf(top, 'HEAD'), folder)
  if (text === null) return no('the carried approvals file cannot be read from git at HEAD')
  const chain = chainOf(text)
  if (chain.broken) return no(`${carriedPath(show(folder))} at HEAD has a broken chain at line ${chain.broken}`)
  const store = acceptStore(top, system)
  const had = store.read()
  const open = chain.lines.map((one, i) => [one, chain.hashes[i]]).filter(([one, hash]) => one.epic === folder && !had.some((a) => sameAccept(one, a, hash)))
  if (open.length === 0) return system.out(`${NAME}: nothing to accept for epic ${show(folder)}\n`), 0
  for (const [one] of open) {
    system.out(`  ${one.record}: at ${one.at}, "${show(one.quote)}", session ${one.session}, plan ${short(one.plan)}\n`)
  }
  const answer = await system.ask(`type yes to accept these ${open.length} approvals for epic ${show(folder)}: `)
  if (answer !== 'yes') return no('the answer was not yes')
  for (const [one, line] of open) store.add({ v: 1, time: new Date(system.now()).toISOString(), epic: one.epic, record: one.record, sha256: one.sha256, plan: one.plan, line })
  system.out(`${NAME}: accepted ${open.length} approvals for epic ${show(folder)} in ${show(store.name)}\n`)
  return 0
}

/** Returns the exit code. A test passes its own system. */
export async function main(args, given = SYSTEM) {
  const system = { ...SYSTEM, ...given }
  const [verb, flag, folder] = args
  if (args.length !== 3 || !['write', 'accept'].includes(verb) || flag !== '--epic' || !FOLDER.test(folder ?? '')) {
    system.err(`${NAME}: the arguments are missing, unknown or badly shaped\n${USAGE}\n`)
    return 2
  }
  const repo = openRepo(system.cwd())
  if (!repo.ok) return system.err(`${NAME}: ${show(repo.error)}\n`), 2
  if (lstatSync(join(repo.top, 'docs', 'epics', folder), { throwIfNoEntry: false })?.isDirectory() !== true) {
    return system.err(`${NAME}: no epic folder docs/epics/${show(folder)}\n`), 2
  }
  try {
    return await (verb === 'write' ? write : accept)(repo.top, folder, system)
  } catch (error) {
    system.err(`${NAME}: ${why(error)}\n`)
    return 1
  }
}

function startedFromFile() {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (startedFromFile()) process.exitCode = await main(process.argv.slice(2))
