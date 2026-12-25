#!/usr/bin/env node
// review-record.mjs: the review records (kit 1.9.7): when an epic's final review, and its security review where sign-in,
// data or money changed, started and ended, on which commit, with which findings, and which commits fixed them.
// review-gate.mjs reads them before every run of commands.verifyPr on an epic's integration branch.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's batch-records.mjs, check-records.mjs, run-ledger.mjs and review-store.mjs (THE
// STORE's code) beside it. It starts only git, from a list of
// arguments and never through a shell. Importing it runs nothing; the system argument of each function is for tests.
//
//   node .saen/review-record.mjs start --epic <folder> --commit <sha> --kind final|security|design-attack
//       records that a review of <commit> starts (a commit of this repo that holds docs/epics/<folder>); one line, then
//       the new review id alone as the last line
//   node .saen/review-record.mjs done --id <id> --findings <ids|none>
//       records its end and its findings (a comma list of ids such as H1,M2, or none). A review whose start is over 3 h
//       old with no end is stale: it counts as ended, and `done` refuses it (start a new one)
//   node .saen/review-record.mjs fixed --id <id> --commit <sha>
//       binds the fix range <review commit>..<sha> to that review (done first; <sha> must hold the review's commit).
//       Only when there is something to fix (final review #5): the review, or a done review of its epic on the same
//       commit, has findings (hasFindings), or a red full run of the epic (a full-run check record, what fail or cut)
//       or a red units part of its batch check (batch-records.mjs, units or units-shared, exit over 0 or a signal) is
//       on a commit that holds the review's commit and that <sha> holds: the driver binds the fix of a red units:1 or
//       a red full run to both reviews (docs/workflow/drive.md). Else refused, with the reason
//   node .saen/review-record.mjs start --kind release --version <v> --commit <release start commit>
//       (kit 1.9.8, H8) records that the release review of version <v> starts: no --epic; `done` and `fixed` as for a
//       final review (its token-log stage is final-review). review-gate.mjs releaseRule reads it for a release run
//   node .saen/review-record.mjs start --kind fix-review --epic <folder> --base <sha> --commit <sha> [--owner-ruling <q>]
//       (kit 1.9.8, 119.20) one Fable review of a fix pass's new lines in untrusted-input paths; `done` takes
//       --owner-ruling too. THE FIX REVIEW and THE TIERS: review-fix.mjs's top
//   node .saen/review-record.mjs status [--epic <folder>]
//       one line a review, oldest first: `<id> <kind> <epic or release <v>> <commit 12> <state>`, the state `open since
//       <time>`, `stale (started <time>, no done in 3 h)` or `done <time>, findings <ids|none>, <attested>`, then its fix
//       ranges; then each --no-review run of full-check.mjs, then each owner ruling a full run used
// Exit codes: 0 done; 1 refused, or the store cannot be read or written; 2 bad arguments, or not started from its file.
//
// THE DESIGN ATTACK (kit 1.9.8, story 119.8, H10): `start --kind design-attack --epic <folder> --commit <plan commit>`
// records one Fable design attack of the whole plan (it is the plan review); plan-gate.mjs readyLines reads it. `start`
// prints that the attack agent's brief must carry the line `Stage: design-attack` (agent-runs.mjs reads it as the
// stage). Its finding ids are `<story id>-<H|M|L><n>` (a story of the epic) or `E-<H|M|L><n>` (the epic). `done`, where
// the guard layer is on (THE GUARD LAYER, or a default ref's kit lock lists the guard), needs a hook line of the token
// log (an `agentId` and an `agentType` that is not main) of stage design-attack, at or after `start`, whose `model` is
// on a tier model-check.mjs's STAGE_TABLE gives design-attack (fable), and whose agent id no done line of the store
// holds: the id is stored in the done line (`agent`) and used once. `fixed --id --commit` binds one commit per design
// attack, the commit that writes its findings, and only when it has findings; a second `fixed` is refused, so a later
// plan change needs a new design attack (ruling R1).
//
// THE GUARD LAYER. Where the repo has .saen/agent-runs.mjs (the guard layer's token log hook), or a default ref's kit
// lock lists the guard layer (so a deleted hook file does not turn it off), `done` of every kind needs a line of
// the token log with the stage of the review (final-review; security-review for a security review) whose `time` is at
// or after the start: the review agent's own run. The token logs read: docs/epics/<epic>/_evidence/agent-runs.jsonl of
// this worktree and of the main worktree, and <git common folder>/saen/agent-runs.jsonl (as agent-runs.mjs writes
// them; a link, or a file over 64 MiB, is not read). It is a mistake guard: the log is the user's file. Without the
// guard layer `done` says `self-attested`, and the record keeps `attested: self`.
//
// THE STORE: `<state folder>/check-records/<repo id>.reviews.jsonl`, beside the check records, with their folder and
// file modes, lock, size limit (16 MiB, then `.1`, one kept) and `prev` chain (check-records.mjs THE CHAIN: a line that
// breaks it makes the reader throw). It is a store of its own: the check-record stores keep 1.9.6's keys and kinds, so
// a 1.9.6 reader reads them as before, and one store serves every worktree of a repo.
// A LINE: one JSON object, exactly one of these (and `prev`)
//   { v: 1, time, op: 'start', id, epic, kind, commit }         kind: final, security or design-attack; commit: a full id
//   { v: 1, time, op: 'done', id, findings, attested, agent? }   findings: sorted ids, [] for none; attested: token-log
//                                                                or self; agent: the attesting agent id (design-attack)
//   { v: 1, time, op: 'fixed', id, commit }                      the fix range is the start's commit..commit
//   { v: 1, time, op: 'no-review', epic, commit, run, reason }   a full run started with --no-review (review-gate.mjs)
//   { v: 1, time, op: 'start', id, kind: 'release', version, commit }   a release review (no epic)
//   { v: 1, time, op: 'ruling', epic, commit, run, session, offset }  an owner ruling a full run used (full-run-rule.mjs,
//                                                                design attack H7): the owner message at byte `offset`
//                                                                of session `session`'s log; each is used once
//   { v: 1, time, op: 'ruling', kind: 'builder-why', what, session, offset, hex }  one a builder run's owner-named --why
//                                                                used (useOwnerWhy, R22); hex: the quote's sha256, 8 hex
//   id: `r` and 12 hex digits; time: when it was written, ISO.
//
// Exports: SYSTEM, STALE_MS, ID, isLine, readLines(system), reviewsOf(lines, now), hasFindings, appendReview(line, system),
// recordNoReview(facts, system), recordRuling(facts, system) (refuses a second use of one owner message), recordWhy,
// noReviewText(top, epics, system) (release-report.mjs), main(args, system).
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { readBatches } from './batch-records.mjs'
import { read as readRecords } from './check-records.mjs'
import { openRepo } from './opt-in.mjs'
import { repoPath, safeText } from './run-ledger.mjs'
import { STAGE_TABLE, tierOf } from './model-check.mjs'
import { guardListed } from './approvals-mockups.mjs'
import { fixFinding, fixStart, rulingText, tierCheck } from './review-fix.mjs'
import { AGENT, appendReview, COMMIT, EPIC, FINDING, hasFindings, ID, isText, KINDS, MAX_FINDINGS, readLines, reviewsOf, SYSTEM, VERSION } from './review-store.mjs'
// THE STORE and its lines are review-store.mjs's (no module this file loads imports this file back); exported here too
export { appendReview, hasFindings, ID, isLine, noReviewText, readLines, REASON, recordNoReview, recordRuling, recordWhy, reviewsOf, STALE_MS, SYSTEM } from './review-store.mjs'

const NAME = 'review-record'
const SHA_ARG = /^[0-9a-f]{7,64}$/
const STAGE = { final: 'final-review', security: 'security-review', 'design-attack': 'design-attack', release: 'final-review', 'fix-review': 'fix-review' } // agent-runs.mjs's stages
/** What a review is of: its epic, or `release <v>`. */
const nameOf = (review) => review.epic ?? `release ${review.version}`
const ATTACK_FINDING = /^(?:(\d{1,4})\.\d{1,3}[a-z]?|E)-[HML]\d{1,4}$/ // THE DESIGN ATTACK's finding ids
const MAX_LOG = 64 * 1024 * 1024
const USAGE = [
  'usage: node .saen/review-record.mjs start --epic <folder> --commit <sha> --kind final|security|design-attack',
  '       node .saen/review-record.mjs start --kind release --version <v> --commit <sha>',
  '       node .saen/review-record.mjs start --kind fix-review --epic <folder> --base <sha> --commit <sha> [--owner-ruling <quote>]',
  '       node .saen/review-record.mjs done --id <id> --findings <ids|none> [--owner-ruling <quote>]',
  '       node .saen/review-record.mjs fixed --id <id> --commit <sha>',
  '       node .saen/review-record.mjs status [--epic <folder>]',
].join('\n')
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const short = (commit) => commit.slice(0, 12)
const why = (error) => safeText(error instanceof Error ? error.message : String(error)).slice(0, 300)

class Refusal extends Error {}
const refuse = (text) => {
  throw new Refusal(text)
}

// ── the commands ─────────────────────────────────────────────────────────────
const OPTIONS = { start: ['--epic', '--commit', '--kind', '--version', '--base', '--owner-ruling'], done: ['--id', '--findings', '--owner-ruling'], fixed: ['--id', '--commit'], status: ['--epic'] }
const GOOD = {
  '--epic': (value) => EPIC.test(value),
  '--version': (value) => VERSION.test(value),
  '--commit': (value) => SHA_ARG.test(value),
  '--base': (value) => SHA_ARG.test(value),
  '--owner-ruling': (value) => value.length <= 2000, // the quote's own rules: full-run-rule.mjs findOwnerQuote
  '--kind': (value) => KINDS.includes(value),
  '--id': (value) => ID.test(value),
  '--findings': (value) => value === 'none' || (value.split(',').length <= MAX_FINDINGS && value.split(',').every((one) => FINDING.test(one))),
}

/** The command and its options, or null when anything is missing, unknown or badly shaped. */
function parse([command, ...args]) {
  const allowed = Object.hasOwn(OPTIONS, command) ? OPTIONS[command] : null
  if (allowed === null) return null
  const asked = { command }
  for (let at = 0; at < args.length; at += 2) {
    const [name, value] = [args[at], args[at + 1]]
    if (!allowed.includes(name) || value === undefined || !GOOD[name](value) || Object.hasOwn(asked, name.slice(2))) return null
    asked[name.slice(2)] = value
  }
  if (command === 'status') return asked
  // start: --epic for every kind but release, --version for release only
  const needed = command !== 'start' ? allowed.filter((name) => name !== '--owner-ruling') : ['--commit', '--kind', asked.kind === 'release' ? '--version' : '--epic', ...(asked.kind === 'fix-review' ? ['--base'] : [])]
  const extra = command === 'start' && (Object.hasOwn(asked, asked.kind === 'release' ? 'epic' : 'version') || (asked.kind !== 'fix-review' && (Object.hasOwn(asked, 'base') || Object.hasOwn(asked, 'owner-ruling'))))
  return !extra && needed.every((name) => Object.hasOwn(asked, name.slice(2))) ? asked : null
}

/** The top folder of the working folder's repo; refuses outside one. */
function topOf(system) {
  const opened = openRepo(system.cwd())
  if (opened.ok !== true || typeof opened.top !== 'string') refuse('the working folder is not in a git repo')
  return opened.top
}

/** The full id of a commit named by hex digits; refuses when it is no commit of this repo. */
function commitOf(top, sha, system) {
  const ran = system.git(top, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${sha}^{commit}`])
  const full = ran.status === 0 ? ran.stdout.trim() : ''
  if (!COMMIT.test(full)) refuse(`${sha} is not a commit of this repo`)
  return full
}

const holds = (top, a, b, system) => a === b || system.git(top, ['merge-base', '--is-ancestor', a, b]).status === 0
/** What review-fix.mjs gets from this file (it imports none of it). */
const KIT = { refuse: (text) => refuse(text), commitOf, holds, readLines: (system) => readLines(system), reviewsOf, appendReview: (line, system) => appendReview(line, system) }

/** The review `id`, read from the store; refuses when there is none. */
function reviewOf(id, system) {
  const one = reviewsOf(readLines(system), system.wall()).find((review) => review.id === id)
  if (one === undefined) refuse(`there is no review ${id}: start one with node .saen/review-record.mjs start`)
  return one
}

/** The token logs agent-runs.mjs writes for `epic` (THE GUARD LAYER at the top of this file), as paths. */
function tokenLogs(top, epic) {
  const common = attempt(() => repoPath(top))
  const main = common?.is === 'read' && basename(common.path) === '.git' ? dirname(common.path) : null
  const evidence = (root) => join(root, 'docs', 'epics', epic, '_evidence', 'agent-runs.jsonl')
  if (epic === null) return common?.is === 'read' ? [join(common.path, 'saen', 'agent-runs.jsonl')] : [] // a release review
  return [...new Set([evidence(top), ...(main === null ? [] : [evidence(main)]),
    ...(common?.is === 'read' ? [join(common.path, 'saen', 'agent-runs.jsonl')] : [])])]
}

/** The token log lines of `stage` whose time is at or after `since` (ms), oldest log first. */
function loggedRuns(paths, stage, since) {
  const found = []
  for (const path of paths) {
    const stat = attempt(() => lstatSync(path, { throwIfNoEntry: false }))
    if (!stat?.isFile() || stat.size > MAX_LOG) continue
    const text = attempt(() => readFileSync(path, 'utf8'), '')
    for (const line of text.split('\n')) {
      const value = line.trim() === '' ? null : attempt(() => JSON.parse(line))
      if (value?.stage === stage && typeof value.time === 'string' && Date.parse(value.time) >= since) found.push(value)
    }
  }
  return found
}

/** THE DESIGN ATTACK's attesting hook line: { agent } or { why } (the first line that fits, else why none does). */
function attackAgent(runs, used) {
  const tiers = STAGE_TABLE['design-attack'].tiers
  const why = []
  for (const run of runs) {
    if (!isText(run.agentId, AGENT) || typeof run.agentType !== 'string' || run.agentType === 'main') why.push('a line that is no subagent hook line')
    else if (!tiers.includes(tierOf(run.model))) why.push(`agent ${run.agentId} ran on ${tierOf(run.model)}, not ${tiers.join(' or ')}`)
    else if (used.has(run.agentId)) why.push(`agent ${run.agentId} attested a design attack already`)
    else return { agent: run.agentId }
  }
  return { why: why.length === 0 ? 'no line' : [...new Set(why)].slice(0, 3).join('; ') }
}

async function start(asked, top, system) {
  const commit = commitOf(top, asked.commit, system)
  if (asked.kind === 'release') {
    const id = system.newId()
    if (!ID.test(id)) throw new Error('no review id could be made')
    appendReview({ v: 1, time: new Date(system.wall()).toISOString(), op: 'start', id, kind: 'release', version: asked.version, commit }, system)
    system.out(`started: release review of ${asked.version} on ${short(commit)}; when it ends: node .saen/review-record.mjs done --id ${id} --findings <ids|none>\n`)
    system.out(`${id}\n`)
    return 0
  }
  if (system.git(top, ['cat-file', '-e', `${commit}:docs/epics/${asked.epic}`]).status !== 0) {
    refuse(`${short(commit)} has no docs/epics/${asked.epic}: name the epic's folder and a commit of its branch`)
  }
  if (asked.kind === 'fix-review') return fixStart(asked, top, system, KIT)
  const id = system.newId()
  if (!ID.test(id)) throw new Error('no review id could be made')
  appendReview({ v: 1, time: new Date(system.wall()).toISOString(), op: 'start', id, epic: asked.epic, kind: asked.kind, commit }, system)
  system.out(`started: ${asked.kind} review of ${asked.epic} on ${short(commit)}; when it ends: node .saen/review-record.mjs done --id ${id} --findings <ids|none>\n`)
  if (asked.kind === 'design-attack') {
    system.out("the attack agent's brief must carry the line `Stage: design-attack` (the token log gives its run that stage), " +
      'on a Fable-tier model; finding ids are <story id>-<H|M|L><n> or E-<H|M|L><n>\n')
  }
  system.out(`${id}\n`)
  return 0
}

async function done(asked, top, system) {
  const review = reviewOf(asked.id, system)
  if (review.state === 'done') refuse(`review ${review.id} is done already (${review.done.time})`)
  if (review.state === 'stale') refuse(`review ${review.id} is stale: it started ${review.start} and had no done within 3 h; start a new one`)
  const stage = STAGE[review.kind]
  const attack = review.kind === 'design-attack'
  const findings = asked.findings === 'none' ? [] : [...new Set(asked.findings.split(','))].sort()
  const number = Number(/^(\d{1,4})-/.exec(review.epic)?.[1] ?? NaN)
  const offShape = attack ? findings.find((one) => !ATTACK_FINDING.test(one) || (ATTACK_FINDING.exec(one)[1] !== undefined && Number(ATTACK_FINDING.exec(one)[1]) !== number)) : undefined
  if (offShape !== undefined) refuse(`${offShape} is not a design attack's finding id: <story id>-<H|M|L><n> for a story of ${review.epic}, or E-<H|M|L><n> for the epic`)
  if (fixFinding(review, findings) !== undefined) refuse(`${fixFinding(review, findings)} is not a fix-review's finding id: F-<H|M|L><n>`)
  if (asked['owner-ruling'] !== undefined && !['final', 'security', 'fix-review'].includes(review.kind)) refuse(`a ${review.kind} review takes no --owner-ruling`)
  let attested = 'self'
  let agent = null
  if (existsSync(join(top, '.saen', 'agent-runs.mjs')) || guardListed(top)) { // S-M3: every kind, as for a design attack
    const runs = loggedRuns(tokenLogs(top, review.epic), stage, Date.parse(review.start))
    if (runs.length === 0) {
      refuse(`the guard layer is on, and the token log has no run of stage ${stage} since review ${review.id} started (${review.start}): run the review agent, then done`)
    }
    agent = (await tierCheck({ review, runs, top, system, kit: KIT, quote: asked['owner-ruling'] })).agent // 119.20: THE TIERS
    if (attack) {
      const used = new Set(readLines(system).filter((one) => one.op === 'done' && typeof one.agent === 'string').map((one) => one.agent))
      const found = attackAgent(runs, used)
      if (found.why) refuse(`the token log has no design-attack run since ${review.start} that attests design attack ${review.id} (${found.why}): run one Fable agent whose brief holds the line Stage: design-attack, then done`)
      agent = found.agent
    }
    attested = 'token-log'
  }
  const line = { v: 1, time: new Date(system.wall()).toISOString(), op: 'done', id: review.id, findings, attested }
  appendReview(agent === null ? line : { ...line, agent }, system)
  const said = attested === 'self' ? 'self-attested (no guard layer: no token log was read)' : `the token log holds its ${stage} run`
  system.out(`done: ${review.id}, ${review.kind} review of ${nameOf(review)} on ${short(review.commit)}; findings: ${findings.join(', ') || 'none'}; ${said}\n`)
  return 0
}

/** True when a red full run of the review's epic (a full-run check record whose what is fail or cut), or a red units
 * part of its batch check (a batch line of units or units-shared with an exit over 0 or a signal), is on a commit that
 * holds the review's commit and that `commit` holds: the fix round of a red run (final review #5). */
function redRunBetween(top, review, commit, system) {
  const between = (one) => isText(one.commit, COMMIT) && holds(top, review.commit, one.commit, system) && holds(top, one.commit, commit, system)
  return readRecords({ kind: 'full-run', epic: review.epic }, system).some((one) => ['fail', 'cut'].includes(one.what) && between(one)) ||
    readBatches({ epic: review.epic }, system).some((one) => ['units', 'units-shared'].includes(one.part) &&
      (one.exit !== 0 || one.signal !== null) && between(one))
}

function fixed(asked, top, system) {
  const review = reviewOf(asked.id, system)
  if (review.state !== 'done') refuse(`review ${review.id} is not done: record its end first (done --id ${review.id} --findings <ids|none>)`)
  const commit = commitOf(top, asked.commit, system)
  if (commit === review.commit || !holds(top, review.commit, commit, system)) {
    refuse(`${short(commit)} does not come after the review's commit ${short(review.commit)}: a fix range is <review commit>..<fix commit>`)
  }
  if (review.kind === 'design-attack' || review.kind === 'fix-review') { // 119.20: a fix-review's findings bind its one fix
    const [what, later] = review.kind === 'fix-review' ? ['fix-review', 'a later fix needs a new fix-review'] : ['design attack', 'a later plan change needs a new design attack']
    if (review.fixes.length > 0) refuse(`${what} ${review.id} has its one fixed commit already (${short(review.fixes[0])}): ${later}`)
    if (review.done.findings.length === 0) refuse(`${what} ${review.id} found nothing: there is no findings commit to bind`)
  } else if (!hasFindings(review, reviewsOf(readLines(system), system.wall())) && !redRunBetween(top, review, commit, system)) {
    refuse(`review ${review.id} found nothing (nor did a review of ${nameOf(review)} on ${short(review.commit)}), and no red full run or units part of ${nameOf(review)} ` +
      `is on a commit from ${short(review.commit)} to ${short(commit)}: there is nothing to fix, so a later commit needs a new review`)
  }
  if (review.fixes.includes(commit)) refuse(`${short(review.commit)}..${short(commit)} is bound to review ${review.id} already`)
  appendReview({ v: 1, time: new Date(system.wall()).toISOString(), op: 'fixed', id: review.id, commit }, system)
  system.out(`fixed: ${short(review.commit)}..${short(commit)} is bound to review ${review.id}\n`)
  return 0
}

/** The status lines of the reviews (of one epic when given). */
export function statusLines(lines, now, epic) {
  const reviews = reviewsOf(lines, now).filter((one) => epic === undefined || one.epic === epic)
  const out = []
  for (const one of reviews) {
    const findings = one.done?.findings.join(', ') || 'none'
    const state = one.state === 'done' ? `done ${one.done.time}, findings ${findings}, ${one.done.attested === 'self' ? 'self-attested' : 'token log'}`
      : one.state === 'stale' ? `stale (started ${one.start}, no done in 3 h)` : `open since ${one.start}`
    out.push(`${one.id} ${one.kind} ${nameOf(one)} ${short(one.commit)} ${state}`)
    for (const fix of one.fixes) out.push(`  fix range: ${short(one.commit)}..${short(fix)}`)
  }
  for (const line of lines.filter((one) => one.op === 'no-review' && (epic === undefined || one.epic === epic))) {
    out.push(`no-review: full run ${line.run} on ${short(line.commit)} (${line.epic}), ${line.time}: ${line.reason}`)
  }
  for (const line of lines.filter((one) => one.op === 'ruling' && (epic === undefined || one.epic === epic))) {
    out.push(rulingText(line) ?? (line.kind === 'builder-why' ? `ruling: builder run '${line.what}' --why, ${line.time}: owner message at ${line.offset} of session ${line.session}`
      : `ruling: full run ${line.run} on ${short(line.commit)} (${line.epic}), ${line.time}: owner message at ${line.offset} of session ${line.session}`))
  }
  return out.length > 0 ? out : ['no review records']
}

/** Returns the exit code. A test passes its own system. */
export async function main(args, system = SYSTEM) {
  const asked = parse(args)
  if (asked === null) {
    system.err(`${NAME}: the arguments are missing, unknown or badly shaped\n${USAGE}\n`) // never a value
    return 2
  }
  try {
    const top = topOf(system)
    const own = { ...system, cwd: () => top }
    if (asked.command === 'start') return await start(asked, top, own)
    if (asked.command === 'done') return await done(asked, top, own)
    if (asked.command === 'fixed') return fixed(asked, top, own)
    statusLines(readLines(own), own.wall(), asked.epic).forEach((line) => system.out(`${safeText(line)}\n`))
    return 0
  } catch (error) {
    system.err(`${NAME}: ${error instanceof Refusal ? 'refused: ' : 'the review records cannot be read or written: '}${why(error)}\n`)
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
