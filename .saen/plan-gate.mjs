// plan-gate.mjs: the Ready gate (kit 1.9.8, story 119.8). Under the 1.9.8 rules the owner's "Ready to implement?" is
// not asked (ask-guard.mjs), and a Ready record does not count (approvals.mjs), until every story passes the spec
// check (plan-spec.mjs) and one done design attack of the whole plan covers the plan as it stands.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, git (from a list of arguments, never a shell), plan-spec.mjs, review-record.mjs,
// approvals-mockups.mjs and rules-198.mjs (read only). It changes nothing, and importing it runs nothing.
//
// planHash(top, epic, commit) -> 64 hex (H9): sha256 over each story's Goal, Tasks, Done When (ticks and `- → ...`
//   evidence lines stripped), Files, Risk line, Model line and Break-it list (ticks and evidence stripped), in
//   story-id order, then BATCHES.md; blank lines and trailing spaces are left out. README.md, STATUS.md, HANDOFF.md,
//   _evidence/ and a story's other sections are not in it, so the Ready record's own README commit, later ticks and
//   evidence leave it unchanged. Throws when the commit or the folder cannot be read. (Its code is in plan-spec.mjs,
//   so the spec check reads it too; this file exports it.)
//
// readyLines(top, epic, { at, system, note, carried }) -> [line]: specLines at the commit judged (`at`, HEAD by
//   default: the question's; approvals.mjs passes the Ready record's first commit), plus THE ATTACK RULE: a done design-attack
//   record of the epic (review-record.mjs) whose commit's planHash, or its one `fixed` commit's, equals the planHash
//   at the commit judged; else
//     plan: no done design attack on this plan (node .saen/review-record.mjs start --epic <folder> --commit <commit>
//     --kind design-attack)
//   Any later change of the hash needs a new design attack (ruling R1). A record done without the guard layer
//   (attested self) counts only while the repo has no guard layer (no .saen/agent-runs.mjs, and no default ref's kit
//   lock lists the guard); then `note` (stderr by default) gets `plan: design attack <id> is self-attested`.
//   Throws when the commit, the folder or the review store cannot be read: the callers refuse. With no such record
//   here, and only when `carried` is given ({ session, quote } of a Ready record that itself counted as carried:
//   readyRecordState passes it; the question, ask-guard.mjs, never does: PR fix S-H1), THE CARRIED ATTACK (119.19,
//   ruling R31.4; approvals-carried-file.mjs carriedAttack) covers the plan judged when the accepted carried Ready line
//   of that session and quote names an attack for that very plan hash; `note` then gets
//   `plan: design attack <id> carried from another machine (accepted <time>)`. A plan changed after it is not covered.
//
// attacksOn(top, epic, commit, system) -> [record]: this machine's done design-attack records covering the plan at
//   `commit` (approvals-carry.mjs write names the last one on a carried Ready line).
//
// readyAt(top, epic, tip, readme) -> the first commit of `tip`'s history whose README.md holds a Ready line that the
//   text `readme` holds (approvals.mjs's copy), or null.
//
// readyRecordState(found, top, ready) -> null or a refusal text (approvals.mjs's one call, DW-6): under rules198 of the
//   epic at its copy's commit (a work tree's HEAD), the Ready record counts only when readyLines judged at the record's
//   first commit prints nothing. `ready`: the approvals check's chosen Ready entry; when it counted as carried
//   (`carried: true`), readyLines gets its session and quote. Never throws: a failure is a refusal text (fails closed).
//
//   node .saen/plan-gate.mjs check --epic <folder>   (PR fix F-M7) the spec problems of the epic at HEAD (plan-spec.mjs
//   specLines), one a line, then a summary line; exit 0 when none, 1 when any, 2 for bad arguments or no epic folder.
//   The step before the design attack (docs/workflow/plan.md).
//
// Exports: SYSTEM, planHash, attacksOn, readyLines, readyAt, readyRecordState, main.
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { gitEnv, openRepo, SAFE_GIT } from './opt-in.mjs'
import { commitOf, planHash, specLines } from './plan-spec.mjs'
export { planHash } // planHash at the top of this file
import { readLines, reviewsOf, SYSTEM as REVIEW_SYSTEM } from './review-store.mjs'
import { guardListed } from './approvals-mockups.mjs'
import { rules198 } from './rules-198.mjs'
import { carriedAttack } from './approvals-carried-file.mjs'

const READY = /^- \*\*Ready to implement\*\*: [0-9]{4}/ // also git's -G (an extended regex)
const SHOWN = 5
const short = (commit) => commit.slice(0, 12)
const why = (error) => String(error?.message ?? error).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').slice(0, 300)

function git(top, args) {
  const r = spawnSync('git', ['--no-replace-objects', '--literal-pathspecs', ...SAFE_GIT, ...args], {
    cwd: top,
    env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }),
    stdio: ['ignore', 'pipe', 'ignore'],
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 60_000,
  })
  return { ok: !r.error && r.status === 0, out: r.stdout ?? '' }
}

// ── the gate ─────────────────────────────────────────────────────────────────

/** True when the repo at `top` has the guard layer: its .saen/agent-runs.mjs, or a default ref's lock lists it. */
const guardOn = (top) => existsSync(join(top, '.saen', 'agent-runs.mjs')) || guardListed(top)

/** The done design-attack records of this machine that cover the plan at `commit` (THE ATTACK RULE), oldest first. */
export function attacksOn(top, epic, commit, system, { want = planHash(top, epic, commit), hashAt } = {}) {
  const own = { ...REVIEW_SYSTEM, ...(system ?? {}), cwd: () => top }
  const hashOf = hashAt ?? ((one) => { try { return planHash(top, epic, one) } catch { return null } })
  const guard = guardOn(top)
  return reviewsOf(readLines(own), own.wall()).filter((one) => one.kind === 'design-attack' && one.epic === epic &&
    one.state === 'done' && (one.done.attested !== 'self' || !guard) &&
    (hashOf(one.commit) === want || (one.fixes.length > 0 && hashOf(one.fixes[0]) === want)))
}

/** The Ready gate's lines for the epic at the commit judged (readyLines at the top of this file). */
export function readyLines(top, epic, { at = 'HEAD', system, note, carried } = {}) {
  const own = { ...REVIEW_SYSTEM, ...(system ?? {}), cwd: () => top }
  const commit = commitOf(top, at)
  const lines = specLines(top, epic, commit, undefined, own)
  const hashes = new Map()
  const hashAt = (one) => {
    if (!hashes.has(one)) {
      try {
        hashes.set(one, planHash(top, epic, one))
      } catch {
        hashes.set(one, null) // a commit with no such epic folder covers no plan
      }
    }
    return hashes.get(one)
  }
  const want = planHash(top, epic, commit)
  hashes.set(commit, want)
  const covering = attacksOn(top, epic, commit, system, { want, hashAt })
  // 119.19 (R31.4): THE CARRIED ATTACK, only for a Ready record that itself counted as carried (PR fix S-H1)
  const taken = covering.length === 0 && carried ? carriedAttack(top, epic, want, own, carried) : null
  if (taken !== null) {
    ;(note ?? ((line) => process.stderr.write(`${line}\n`)))(`plan: design attack ${taken.attack} carried from another machine (accepted ${taken.accepted})`)
  } else if (covering.length === 0) {
    lines.push(`plan: no done design attack on this plan (node .saen/review-record.mjs start --epic ${epic} --commit ${short(commit)} --kind design-attack)`)
  } else if (covering.every((one) => one.done.attested === 'self')) {
    ;(note ?? ((line) => process.stderr.write(`${line}\n`)))(`plan: design attack ${covering[0].id} is self-attested`)
  }
  return lines
}

/** The first commit of `tip`'s history whose README holds a Ready line of `readme` (readyAt at the top of this file). */
export function readyAt(top, epic, tip, readme) {
  const want = new Set(String(readme).split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => READY.test(l)))
  if (want.size === 0) return null
  const path = `docs/epics/${epic}/README.md`
  const log = git(top, ['log', '--reverse', '--format=%H', '-G', READY.source, commitOf(top, tip), '--', path])
  for (const commit of log.ok ? log.out.match(/^[0-9a-f]{40,64}$/gm) ?? [] : []) {
    const text = git(top, ['cat-file', 'blob', `${commit}:${path}`])
    if (text.ok && text.out.split('\n').some((l) => want.has(l.replace(/\r$/, '')))) return commit
  }
  return null
}

/** approvals.mjs's Ready record check (readyRecordState at the top of this file). */
export function readyRecordState(found, top, ready) {
  try {
    const tip = found.copy.commit ?? commitOf(found.copy.root, 'HEAD')
    if (!rules198(top, found.folder, tip)) return null
    const first = readyAt(top, found.folder, tip, found.readme)
    if (first === null) return `the Ready record is in no commit of ${short(tip)}: commit README.md, then ask again (kit 1.9.8)`
    const carried = ready?.carried === true ? { session: ready.session, quote: ready.message?.text } : undefined
    const lines = readyLines(top, found.folder, { at: first, carried })
    if (lines.length === 0) return null
    const more = lines.length > SHOWN ? `; and ${lines.length - SHOWN} more` : ''
    const shallow = git(top, ['rev-parse', '--is-shallow-repository']).out.trim() === 'true'
      ? ' (under the 1.9.8 rules because this is a shallow clone: git cannot show when the kit adopted 1.9.8)' : ''
    return `not counted${shallow}: the Ready gate at its commit ${short(first)} has ${lines.length} problem(s): ${lines.slice(0, SHOWN).join('; ')}${more}`
  } catch (error) {
    return `not counted: the Ready gate cannot be judged (${why(error)})`
  }
}

// ── the command line (PR fix F-M7) ───────────────────────────────────────────

const USAGE = 'usage: node .saen/plan-gate.mjs check --epic <folder>'
const FOLDER = /^\d{1,4}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
/** What `main` asks of the system. A test passes its own. */
export const SYSTEM = Object.freeze({ cwd: () => process.cwd(), out: (text) => process.stdout.write(text), err: (text) => process.stderr.write(text) })

/** `check --epic <folder>`: the spec problems at HEAD (specLines), one a line; exit 0 none, 1 some, 2 bad use. */
export function main(args, given = SYSTEM) {
  const system = { ...SYSTEM, ...given }
  const [verb, flag, folder] = args
  if (args.length !== 3 || verb !== 'check' || flag !== '--epic' || !FOLDER.test(folder ?? '')) return system.err(`plan-gate: the arguments are missing, unknown or badly shaped\n${USAGE}\n`), 2
  const repo = openRepo(system.cwd())
  if (!repo.ok) return system.err(`plan-gate: ${why(repo.error)}\n`), 2
  if (lstatSync(join(repo.top, 'docs', 'epics', folder), { throwIfNoEntry: false })?.isDirectory() !== true) return system.err(`plan-gate: no epic folder docs/epics/${folder}\n`), 2
  try {
    const lines = specLines(repo.top, folder, commitOf(repo.top, 'HEAD'), undefined, system.review) // review: a test's review store
    for (const line of lines) system.out(`${why(line)}\n`)
    system.out(lines.length === 0 ? `plan-gate: the spec of ${folder} passes at HEAD; next, its design attack\n` : `plan-gate: ${lines.length} spec problem(s) in ${folder} at HEAD\n`)
    return lines.length === 0 ? 0 : 1
  } catch (error) {
    return system.err(`plan-gate: ${why(error)}\n`), 1
  }
}

function startedFromFile() {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (startedFromFile()) process.exitCode = main(process.argv.slice(2))
