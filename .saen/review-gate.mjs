// review-gate.mjs: the review rule (kit 1.9.7): on an epic's integration branch, the final review comes before the full
// check, so a run of commands.verifyPr there needs a done final review of the same code (review-record.mjs).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's scripts beside it. It starts git from a list of arguments and, for the pre-push
// hook's own run only, `node broker.mjs run` with `node local-gate.mjs verify` (both beside this file); never a shell.
// Importing it runs nothing; it has no command line. The system argument of each function is for tests.
//
// WHERE IT APPLIES. full-check.mjs start (and its runner), `local-gate.mjs verify` (so the pre-push hook's own run too),
// `broker.mjs run` of HEAD's commands.verifyPr text (byte-equal, as `bash -c <text>`), nightly.mjs, the pre-push hook
// (forPush: every pushed ref that is not light, with or without a pass record) and the watchman call reviewRule.
// THE BRANCHES judged for a commit C (final review #3): the branch the caller names (nightly: its branch; the hook: the
// pushed ref), else HEAD's, and always every local and remote-tracking branch whose tip is C (`git for-each-ref
// --points-at`), so a detached HEAD or another branch name never takes C off the rule. Each that is an epic's
// integration branch (full-check-plan.mjs integrationName of exactly one folder of docs/epics in C, by C's
// integrationBranch pattern) applies the rule for its epic; one refusal refuses the run. A list git cannot give refuses
// it too. With none, no review rule applies, and the run says so in one line: `review rule: off (<why>)`.
//
// THE RULE. A run on commit C passes when the epic has a `done` final review on a commit R, R is C or an ancestor of it,
// and every path the change from B to C touches is
//   (a) any path, when B is a commit of a `fixed` range of that review (R..S, S an ancestor of C): the commits inside a
//       recorded fix range count as reviewed; B is then S, else R;
//   (b) a test file, added or changed (never deleted, renamed or of another type): check-records.mjs isTestFile with
//       the default branch's checks.testFiles (opt-in.mjs readDefaultChecks, as fail-before.mjs and chain-links.mjs
//       read them), git's rename detection on;
//   (c) a document: change-map.mjs isDocument (`*.md`, `docs/`), any change.
// Each done final review of the epic is tried, the newest first. Else the run is refused with the reason and the
// commands that record a review, or a fix when a review has findings (review-record.mjs hasFindings). Records that cannot be read, or default settings in error, refuse it too.
// --NO-REVIEW (full-check.mjs only): a reason of 10 to 300 printable characters starts the run anyway; the runner adds
// a `no-review` line with its run id to the review store (review-record.mjs recordNoReview) before the run, and one
// that cannot be written refuses it. With a review that covers the run, --no-review is not needed and not recorded.
// THE LEASE LABEL. A full run on an epic's integration branch takes its lease as `<run id> review <id>`, or
// `<run id> no-review`, so `broker.mjs status` shows which review it stands on (labelOf). Off such a branch: the run id.
// THE PRE-PUSH HOOK (leasedVerify): with the broker on (SAEN_BROKER not `off`), the hook's own run of verify is
// `broker.mjs run --class final --what 'local-gate pre-push' -- node local-gate.mjs verify`, so it takes a final lease;
// verify inside a live lease (inLease) writes no machine-wide hold (the lease books the room). Off: verify as before,
// with its hold.
// THE PASS RECORD after `broker.mjs run` of the verifyPr text (forBroker): when the command exits 0, local-gate.mjs's
// passFor saves the pass record with verify's own checks (the judge base, known failures, the top folder, HEAD, its
// tree and the clean state before and after). The command must be the text verify runs and must run in the top
// folder; else, and on a tree that was not clean, nothing is saved, and one line says why. Under optIn.judgeFromMain
// (verify gives the run SAEN_JUDGE_BASE; this run and full-check.mjs's had none) nothing is saved either (passNot).
//
// THE RELEASE RUN (kit 1.9.8, story 119.4, H8; releaseRule): a release run is judged by its start commit S and the release
// review (review-record.mjs `start --kind release --version <v> --commit <S>`), never by an epic's final review: it
// passes when a done release review of that version covers S as THE RULE above has it (R is S or an ancestor, and the
// change to S is test files and documents, or inside a fix range); else it is refused with the commands that record one.
// THE 1.9.8 FULL-RUN RULE (full-run-rule.mjs planRun) comes before the review rule in forVerify: under the 1.9.8 rules a
// verify on a commit that is neither a default ref's tip nor a release start commit is refused ({ refused, run }: the
// rule's line, which local-gate.mjs prints as `verify refused: <line>`). touchedPass and loadTouched are full-run-rule.mjs's,
// for local-gate.mjs's pass records (the push and post-status).
//
// Exports: SYSTEM, integrationName, reviewRule(asked, system), releaseRule(asked, system), labelOf(rule, runId),
// forVerify(top, commit), forPush, leasedVerify(top, system), touchedPass, loadTouched, and two that return promises:
// forBroker(argv, system), inLease(env).
import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { isDocument } from './change-map.mjs'
import { isTestFile, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { loadTouched, planRun, touchedPass } from './full-run-rule.mjs' // it imports this file too: no top-level use either way
import { openRepo, readDefaultChecks } from './opt-in.mjs'
import { hasFindings, readLines, recordNoReview, reviewsOf } from './review-store.mjs'
import { safeText } from './run-ledger.mjs'
// Never a static import of broker.mjs, local-gate.mjs or full-check-plan.mjs (which imports broker.mjs): those two load
// this file while their own top-level await runs, and a cycle back to them would never settle. They are loaded when used.

const HERE = dirname(fileURLToPath(import.meta.url))
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const MAX_NAMED = 3
const PATTERN = 'feature/epic-{NN}-{slug}'

/** full-check-plan.mjs integrationName, the same steps (a test pins the two equal): the integration branch of the epic
 * folder `<NN>-<slug>`, by the settings' integrationBranch pattern. */
export function integrationName(settingsText, epic) {
  const [, number, slug] = /^(\d+)-(.*)$/.exec(epic) ?? [null, '', '']
  const set = attempt(() => JSON.parse(settingsText)?.integrationBranch)
  const pattern = typeof set === 'string' && set.includes('{NN}') ? set : PATTERN
  return pattern.replace('{NN}', number).replace('{slug}', slug)
}
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const why = (error) => safeText(error instanceof Error ? error.message : String(error)).slice(0, 300)
const short = (commit) => commit.slice(0, 12)

/** check-records.mjs's system (git, state folder, repo id), the environment and spawnSync. Tests pass their own. */
export const SYSTEM = Object.freeze({ ...RECORDS_SYSTEM, env: () => process.env, spawnSync })

/** This file's system for the repo at `top`, with the caller's state folder, clock and environment when it has them
 * (never its git: full-check.mjs's and nightly.mjs's answer in another shape). */
const storesOf = (top, system) => ({ ...SYSTEM, ...Object.fromEntries(['stateDir', 'wall', 'env', 'spawnSync']
  .filter((key) => typeof system?.[key] === 'function').map((key) => [key, system[key]])), cwd: () => top })

/** HEAD's branch name, or null when HEAD is detached or git cannot say. */
function branchOf(top, system) {
  const ran = system.git(top, ['symbolic-ref', '-q', '--short', 'HEAD'])
  return ran.status === 0 && ran.stdout.trim() !== '' ? ran.stdout.trim() : null
}

/** The local and remote-tracking branch names whose tip is `commit` (THE BRANCHES at the top of this file); null when
 * git cannot list them. A remote-tracking name drops `refs/remotes/<remote>/`. */
function branchesAt(top, commit, system) {
  const ran = system.git(top, ['for-each-ref', '--points-at', commit, '--format=%(refname)', 'refs/heads/', 'refs/remotes/'])
  if (ran.status !== 0) return null
  return ran.stdout.split('\n').filter(Boolean)
    .map((ref) => ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref.split('/').slice(3).join('/'))
}

/** The epic folder whose integration branch `branch` is, at `commit`; null when none, or more than one. */
function epicOf(top, commit, branch, system) {
  const shown = system.git(top, ['cat-file', 'blob', `${commit}:.saen/process.json`])
  const text = shown.status === 0 ? shown.stdout : ''
  const listed = system.git(top, ['ls-tree', '-d', '--name-only', `${commit}:docs/epics`])
  const folders = listed.status === 0 ? listed.stdout.split('\n').filter(Boolean) : []
  const fits = folders.filter((folder) => integrationName(text, folder) === branch)
  return fits.length === 1 ? fits[0] : null
}

const isAncestor = (top, a, b, system) => a === b || system.git(top, ['merge-base', '--is-ancestor', a, b]).status === 0

/** Why the change from `base` to `commit` is more than test files added or changed and documents; null when it is not. */
function changeWhy(top, base, commit, patterns, system) {
  if (base === commit) return null
  const ran = system.git(top, ['diff', '--name-status', '-z', '-M', '--no-ext-diff', base, commit, '--'])
  if (ran.status !== 0) return `git cannot read the change ${short(base)}..${short(commit)}`
  const fields = ran.stdout.split('\0')
  const bad = []
  for (let at = 0; at < fields.length && fields[at] !== '';) {
    const status = fields[at]
    const paths = /^[RC]/.test(status) ? [fields[at + 1], fields[at + 2]] : [fields[at + 1]]
    at += paths.length + 1
    if (paths.every((path) => typeof path === 'string' && isDocument(path))) continue
    const test = paths.some((path) => isTestFile(path, patterns))
    if (test && /^[AM]$/.test(status)) continue
    if (test && status === 'D') bad.push(`test file deleted: ${paths[0]}`)
    else if (test && /^[RC]/.test(status)) bad.push(`test file renamed: ${paths[0]} -> ${paths[1]}`)
    else bad.push(`code changed: ${paths.at(-1)}`)
  }
  if (bad.length === 0) return null
  return `${bad.slice(0, MAX_NAMED).join('; ')}${bad.length > MAX_NAMED ? `; and ${bad.length - MAX_NAMED} more` : ''}`
}

/** Why `review` does not cover `commit`, or null when it does (THE RULE at the top of this file). */
function coverWhy(top, review, commit, patterns, system) {
  if (!isAncestor(top, review.commit, commit, system)) return `review ${review.id} is of ${short(review.commit)}, which ${short(commit)} does not hold`
  const fixes = review.fixes.filter((fix) => isAncestor(top, review.commit, fix, system) && isAncestor(top, fix, commit, system))
  let first = null
  for (const base of [...fixes.reverse(), review.commit]) {
    const found = changeWhy(top, base, commit, patterns, system)
    if (found === null) return null
    first ??= found
  }
  return `${first}, after review ${review.id} on ${short(review.commit)}, outside its fix ranges`
}

/**
 * The review rule for a run of commands.verifyPr on `commit` in the repo at `top` (THE RULE at the top of this file).
 * branch: the branch to judge besides the branches whose tip is `commit` (default: HEAD's; THE BRANCHES at the top of
 * this file); noReview: full-check.mjs's --no-review reason; run: the run's id, to record a --no-review against it;
 * via: 'full-check' adds the --no-review way to a refusal, 'pr' names the epic PR in it. Returns { off, line } when no judged branch is an epic's
 * integration branch, { epic, review, line } when a done final review covers the run, { epic, noReview, line } when
 * --no-review starts it anyway, else { epic, refused } (for each epic; the first refusal wins).
 */
export function reviewRule({ top, commit, branch, noReview, run, via }, system = SYSTEM) {
  const own = storesOf(top, system)
  const good = COMMIT.test(commit ?? '')
  const at = good ? branchesAt(top, commit, own) : []
  if (at === null) return { refused:`git cannot list the branches whose tip is ${commit}, so the review rule cannot be judged` }
  const names = [...new Set([branch ?? branchOf(top, own), ...at].filter((name) => typeof name === 'string'))]
  if (names.length === 0) return { off: 'no branch', line: 'review rule: off (HEAD is on no branch)' }
  const epics = good ? [...new Set(names.map((name) => epicOf(top, commit, name, own)).filter((epic) => epic !== null))] : []
  if (epics.length === 0) return { off: names.join(', '), line: `review rule: off (${safeText(names.join(', '))} ${names.length === 1 ? 'is' : 'are'} not an epic's integration branch)` }
  const rules = epics.map((epic) => epicRule({ top, commit, epic, noReview, run, via }, own))
  return rules.find((one) => one.refused !== undefined) ?? rules[0]
}

/** reviewRule for one epic whose integration branch is judged. */
function epicRule({ top, commit, epic, noReview, run, via }, own) {
  let found
  try {
    const checks = readDefaultChecks(top, (...args) => own.git(top, args))
    if (checks.error !== undefined) return { epic, refused: `the default branch's settings are in error: ${checks.error}` }
    const patterns = checks.checks.testFiles ?? []
    const reviews = reviewsOf(readLines(own), own.wall())
    const finals = reviews.filter((one) => one.epic === epic && one.kind === 'final' && one.state === 'done')
    found = finals.reverse().map((review) => ({ review, why: coverWhy(top, review, commit, patterns, own), fixable: hasFindings(review, reviews) }))
  } catch (error) {
    return { epic, refused: `the review records cannot be read: ${why(error)}` }
  }
  const hit = found.find((one) => one.why === null)
  if (hit !== undefined) {
    return { epic, review: hit.review.id, line: `review rule: final review ${hit.review.id} on ${short(hit.review.commit)} covers ${short(commit)}` }
  }
  const reason = found[0]?.why ?? `no done final review of ${epic}`
  if (noReview !== undefined) {
    if (run !== undefined) {
      try {
        recordNoReview({ epic, commit, run, reason: noReview }, own)
      } catch (error) {
        return { epic, refused: `the --no-review reason cannot be recorded in the review store: ${why(error)}` }
      }
    }
    return { epic, noReview, line: `review rule: --no-review (${safeText(noReview)}), recorded against the run (${reason})` }
  }
  const record = `node .saen/review-record.mjs start --epic ${epic} --commit ${commit} --kind final, then done --id <id> --findings <ids|none>`
  const fixable = found.find((one) => one.fixable) // final review #5: the fix way only for a review with findings
  const fix = fixable ? `; for a fix of its findings: node .saen/review-record.mjs fixed --id ${fixable.review.id} --commit ${commit}` : ''
  const anyway = via === 'full-check' ? '; or start it anyway: node .saen/full-check.mjs start --no-review "<reason>"' : ''
  const what = via === 'pr' ? 'the epic PR' : 'the full check' // pr: epic-pr-rules.mjs reviewLines (F-M2)
  return { epic, refused: `the final review comes before ${what} on ${epic}'s integration branch: ${reason}; record the review: ${record}${fix}${anyway}` }
}

/** The lease label of a full run (THE LEASE LABEL at the top of this file); undefined off an epic's integration branch. */
export function labelOf(rule, runId) {
  if (runId === undefined || rule.epic === undefined) return undefined
  return rule.review !== undefined ? `${runId} review ${rule.review}` : `${runId} no-review`
}

/** The release rule for a release run of `version` whose start commit is `start` (THE RELEASE RUN at the top of this
 * file): { review, line } or { refused }. */
export function releaseRule({ top, start, version }, system = SYSTEM) {
  const own = storesOf(top, system)
  let found
  try {
    const checks = readDefaultChecks(top, (...args) => own.git(top, args))
    if (checks.error !== undefined) return { refused: `the default branch's settings are in error: ${checks.error}` }
    const reviews = reviewsOf(readLines(own), own.wall())
    found = reviews.filter((one) => one.kind === 'release' && one.version === version && one.state === 'done').reverse()
      .map((review) => ({ review, why: coverWhy(top, review, start, checks.checks.testFiles ?? [], own) }))
  } catch (error) {
    return { refused: `the review records cannot be read: ${why(error)}` }
  }
  const hit = found.find((one) => one.why === null)
  if (hit !== undefined) return { review: hit.review.id, line: `review rule: release review ${hit.review.id} on ${short(hit.review.commit)} covers the release start ${short(start)}` }
  const record = `node .saen/review-record.mjs start --kind release --version ${version} --commit ${start}, then done --id <id> --findings <ids|none>`
  return { refused: `the release review comes before the release run of ${version}: ${found[0]?.why ?? `no done release review of ${version}`}; record it: ${record}` }
}

/** For local-gate.mjs verify: { refused, run? } or { line }: the 1.9.8 full-run rule first (run: its refusal), then
 * the review rule. */
export function forVerify(top, commit, system = SYSTEM) {
  const plan = planRun({ top, commit, system })
  if (plan.refused !== undefined) return { refused: plan.refused, run: plan.refused }
  const rule = reviewRule({ top, commit }, system)
  return rule.refused !== undefined ? { refused: rule.refused } : { line: plan.line === null ? rule.line : `${plan.line}; ${rule.line}` }
}
export { loadTouched, touchedPass }

/** For the pre-push hook (final review #3): the refusal lines of the pushed refs that are not light, `heavy` a list of
 * { ref, commit }, each judged with its pushed branch (a ref under refs/heads/) besides the branches at its commit,
 * whether or not it has a pass record; [] when none is refused. */
export function forPush(top, heavy, system = SYSTEM) {
  return heavy.flatMap(({ ref, commit }) => {
    const branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref
    const rule = reviewRule({ top, commit, branch }, system)
    return rule.refused !== undefined ? [`${ref}: ${commit}: ${rule.refused}`] : []
  })
}

/** A promise of true when SAEN_LEASE names a live lease of this user (broker.mjs grantOf) and the broker is on. */
export async function inLease(env) {
  if (env.SAEN_BROKER === 'off' || env.SAEN_LEASE === undefined) return false
  const { grantOf } = await import('./broker.mjs')
  return attempt(() => grantOf(env.SAEN_LEASE)) !== null
}

/** The pre-push hook's own run of verify (THE PRE-PUSH HOOK at the top of this file): its exit code, or null with the
 * broker off. */
export function leasedVerify(top, system = SYSTEM) {
  const own = storesOf(top, system)
  const env = own.env()
  if (env.SAEN_BROKER === 'off') return null
  const args = [join(HERE, 'broker.mjs'), 'run', '--class', 'final', '--what', 'local-gate pre-push', '--', process.execPath, join(HERE, 'local-gate.mjs'), 'verify']
  const ran = own.spawnSync(process.execPath, args, { cwd: top, env, stdio: ['ignore', 'inherit', 'inherit'], shell: false })
  return Number.isInteger(ran.status) ? ran.status : 1
}

/** Why a run of `ran` (the verifyPr text it ran, with no SAEN_JUDGE_BASE) may not save verify's pass record `pass`
 * (local-gate.mjs passFor), or null when it may (final review #4: a record keeps judgeBase only for a run that had it). */
export function passNot(pass, ran) {
  if (pass.judge !== null) return `optIn.judgeFromMain is on: verify runs commands.verifyPr with SAEN_JUDGE_BASE=${pass.judge}, and this run had none`
  return pass.command !== ran ? "verify runs another commands.verifyPr (the merge base's, optIn.judgeFromMain)" : null
}

/** The text of commands.verifyPr in `commit`'s committed settings, or null. */
function verifyPrAt(top, commit, system) {
  const shown = system.git(top, ['cat-file', 'blob', `${commit}:.saen/process.json`])
  const text = shown.status === 0 ? attempt(() => JSON.parse(shown.stdout)?.commands?.verifyPr) : null
  return typeof text === 'string' ? text : null
}

/**
 * For `broker.mjs run` (THE PASS RECORD at the top of this file): null when `argv` is not `bash -c <commands.verifyPr>`
 * of HEAD (or of verify's merge base), else { refused } by the review rule, or { line, after(code) }: after the
 * command, the line about the pass record (null when the command did not exit 0). A promise.
 */
export async function forBroker(argv, system = SYSTEM) {
  if (!Array.isArray(argv) || argv.length !== 3 || basename(argv[0] ?? '') !== 'bash' || argv[1] !== '-c') return null
  const opened = attempt(() => openRepo(system.cwd()))
  if (opened?.ok !== true) return null
  const top = opened.top
  const own = storesOf(top, system)
  const head = own.git(top, ['rev-parse', '--verify', 'HEAD^{commit}'])
  const commit = head.status === 0 ? head.stdout.trim() : ''
  if (!COMMIT.test(commit)) return null
  let [pass, passWhy] = [null, null]
  try {
    const { passFor, SYSTEM: GATE_SYSTEM } = await import('./local-gate.mjs')
    pass = passFor(top, { ...GATE_SYSTEM, out: () => {}, err: () => {} })
  } catch (error) {
    passWhy = why(error)
  }
  if (argv[2] !== verifyPrAt(top, commit, own) && argv[2] !== pass?.command) return null
  const rule = reviewRule({ top, commit }, own)
  if (rule.refused !== undefined) return { refused: rule.refused }
  const t0 = Date.now()
  const after = (code) => {
    if (code !== 0) return null
    const here = attempt(() => realpathSync(system.cwd()))
    let not = passWhy ?? passNot(pass, argv[2])
    if (not === null && here !== attempt(() => realpathSync(top))) not = 'the command did not run in the top folder, as verify runs it'
    if (not === null) {
      try {
        pass.save((Date.now() - t0) / 60_000)
        return `pass record: saved for ${commit}`
      } catch (error) {
        not = why(error)
      }
    }
    return `pass record: not saved (${not})`
  }
  return { line: rule.line, after }
}
