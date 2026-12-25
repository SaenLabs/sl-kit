// full-run-rule.mjs: when a full run may start (kit 1.9.8, story 119.4; design attack H6, H7, H8, H11, M8, M14). The
// full run, the full browser walk, journeys and phone runs (fullCheck.only commands run only inside a full check) happen
// once per release and in the main run; any other full run needs an owner ruling given for it.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's scripts beside it, and starts only git, from a list of arguments. Importing it
// runs nothing. Its imports never reach broker.mjs, local-gate.mjs, check-chain.mjs or the full-check files: broker.mjs
// loads it (through broker-run.mjs) while its own top-level await runs. So the default refs and the release start row
// are read here with the same steps as check-chain.mjs defaultRefCommits and release-checks-file.mjs parseFile.
//
// THE RULE (planRun), for a run of commands.verifyPr on commit C (full-check.mjs start and its runner, `broker.mjs run`
// of the verifyPr text, a hand-run `local-gate.mjs verify`), in this order:
//   old      C's epic is not under the 1.9.8 rules (rules-198.mjs rules198; C with no epic is judged as the epic
//            NO_EPIC, which asks whether C's branch began after the repo took 1.9.8, H11): 1.9.7's rules hold and
//            nothing is said
//   release  C is a release start commit: docs/releases/checks/next/_release.md at C, its hash chain intact, has a start
//            row of version V on commit S with no close after it; S is C, or an ancestor whose change to C is documents
//            only (change-map.mjs isDocument); and S is in a default ref's history. Judged before main: a release run on
//            the default tip still needs its release review
//   main     C is the tip of a default ref (origin/HEAD's target, origin/main, origin/master; with none, local main or
//            master), whatever branch, or a detached HEAD, it is on: the main run
//   released C changes only documents after a commit S with a passed, clean release run (the release-run records): the
//            release close commit and the documents after a release (F-H6)
//   ruled    anything else, on any branch name (H6): only with an owner ruling (THE RULING); with none it is refused, and
//            the refusal names the touched check (`node .saen/batch-check.mjs --epic <epic>`). A commit of no epic (a
//            fix/ or chore branch, F-H6) takes the ruling route too, without the epic's steps (its Ready, another epic)
// THE RULING (`full-check.mjs start --owner-ruling "<quote>"`, H7). The quote, 12 to 300 characters, is found in an owner
// message (approvals-transcript.mjs ownerMessages: a typed message or a question-box answer; never assistant, subagent or
// peer text) of a session log of this repo: `<home>/.claude/projects/<name>/<session id>.jsonl`, <name> the path of one of
// the repo's worktrees with every character but A-Z, a-z and 0-9 as `-` (session-roles.mjs's rule), each log changed in
// the last 24 h (at most MAX_LOGS, newest first). CLAUDE_CODE_SESSION_ID chooses nothing. The message must be within the
// 24 h before the run; the quote itself must hold the words `full run`; the message must not start with a refusal word
// (approvals-transcript.mjs refusalStart); name no other epic; come after the epic's Ready to implement message (the
// first owner message that fits the README's Ready record at C, as approvals.mjs fits words, date and key; with none
// found, the end of the day after the record's date); and not have been used before. The epic: --epic, or the
// integration branch C is the tip of; with neither, the epic steps are skipped and the ruling line names NO_EPIC.
// USED ONCE: the runner adds the review store's ruling line (review-record.mjs recordRuling: the session and the byte
// offset of the message) before the run, once the rest of the plan holds; a second use of the message is refused.
// THE RELEASE RUN (planOf, for full-check.mjs; H8): its lease is of class `release`; it needs a done release review that
// covers S (review-gate.mjs releaseRule); --no-review is refused; it does not start inside another live lease (its class
// is its own lease's); and it does not wait for an epic's batch-check units record (the units run inside its own
// command). At the end the runner writes the release-run record (runRecord; check-records-next.mjs writeReleaseRun):
// { v: 1, time, kind: 'release-run', version: V, commit: S, clean, what, run, lease }, what from the result (passed pass,
// cut cut, incomplete or changed incomplete, failed, timed-out, over-memory or cancelled fail; refused none), clean true
// only when the tree was clean and did not change. With SAEN_BROKER=off the review rule and the record hold the same.
// THE LEASE LABELS (labelOf, M8, lead ruling R22): `<run id> rel <V> rv <8 hex>` (rv: the review id's first 8 hex after
// its `r`); a ruled run `<run id> rv <8 hex> ruling <8 hex>` (ruling: the first 8 hex of the quote's sha256), `<run id>
// no-review ruling <8 hex>` with --no-review, `<run id> ruling <8 hex>` with no review; each at most 64 characters (the
// broker's limit): the run id is cut from its end to fit, never past its time; a release label whose version is too
// long for that drops ` rv <8 hex>`, then has its version cut from its end (F-L3). No label holds a parenthesis, so a
// 1.9.7 broker on the same machine counts the lease (F-L1). Any other run keeps full-check-results.mjs's (1.9.7's).
// THE PUSH (touchedPass, for local-gate.mjs, M8): under the 1.9.8 rules a commit that is the tip of exactly one epic's
// integration branch counts as passed when story 119.3's touchedLines (epic-pr-rules.mjs) prints nothing, and as not
// passed, with those lines, otherwise, whatever pass record it has; else null (the pass record decides as in 1.9.7).
// epic-pr-rules.mjs is loaded by loadTouched (a promise; a test passes system.touchedLines); not loaded: not passed.
//
// THE BUILDER WHY (useOwnerWhy, 119.11, R22): broker-builder.mjs's owner-named --why passes when its quoted text is an
// owner message (findOwnerQuote: THE RULING's matching steps, without the epic's) within 24 h, used once; logged.
//
// Exports: SYSTEM, NO_EPIC, planRun({ top, commit, ownerRuling, system, epic }), findRuling, findOwnerQuote({ top, quote,
// after, within }, system), useOwnerWhy({ top, why, what }, system), releaseStartOf, labelOf,
// planOf(around, asked, system), runRecord(around, plan, facts, system), touchedPass(top, commit, system), loadTouched.
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { dateFits, keyFits, namesOtherEpic, normalise, ownerMessages, refusalStart, wordsFit, SYSTEM as TRANSCRIPT_SYSTEM } from './approvals-transcript.mjs'
import { parseRecords } from './approvals-records.mjs'
import { classRange, leastCpus, reserveOf } from './broker-caps.mjs'
import { isDocument } from './change-map.mjs'
import { appendChained, chained, isRecord, storeName, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { readBoth, writeReleaseRun } from './check-records-next.mjs'
import { integrationName, releaseRule } from './review-gate.mjs'
import { readLines, recordRuling, recordWhy, usedFor } from './review-store.mjs'
import { rules198 } from './rules-198.mjs'
import { safeText } from './run-ledger.mjs'

/** The epic a commit with none is judged as by rules198: no README, so only where its branch began counts. */
export const NO_EPIC = '0-no-epic'
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const EPIC = /^\d{1,4}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/ // as rules-198.mjs takes an epic folder
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.]{1,40})?$/ // release-checks-file.mjs's
const LEASE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const LOG_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/
const FULL_RUN = /(?<![\p{L}\p{N}])full run/u
// release-checks-file.mjs's file: its path, row, Follows line and header length
const RELEASE_FILE = 'docs/releases/checks/next/_release.md'
const ROW = /^\| ([a-z]+) \| ([^ |]+) \| ([^ |]+) \| (\{[^|]*\}) \| ([0-9a-f]{16}) \|$/
const FOLLOWS = /^Follows: (none|[0-9a-f]{16})$/
const [HEADER_LINES, FOLLOWS_AT] = [9, 5]
const [DAY, MAX_LOGS, QUOTE, LABEL_MAX] = [86_400_000, 200, { min: 12, max: 300 }, 64] // LABEL_MAX: broker.mjs WHAT
const RUN_KEPT = 'w0123456789ab-20261224T100000000'.length // a run id kept to its time (broker-full-only.mjs CUT_RUN)
const RUN_WHAT = { passed: 'pass', cut: 'cut', incomplete: 'incomplete', changed: 'incomplete', failed: 'fail', 'timed-out': 'fail', 'over-memory': 'fail', cancelled: 'fail' }
const STORE = { chained, appendChained, storeName, isRecord } // check-records.mjs's store, for check-records-next.mjs
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const short = (commit) => String(commit).slice(0, 12)
const iso = (ms) => new Date(ms).toISOString()
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const why = (error) => safeText(error instanceof Error ? error.message : String(error)).slice(0, 300)

/** check-records.mjs's system (git, state folder, repo id, wall clock), the home whose ~/.claude is read, the transcript
 * reader's and touchedLines (null: epic-pr-rules.mjs's, once loadTouched settled). Tests pass their own. */
export const SYSTEM = Object.freeze({
  ...RECORDS_SYSTEM,
  home: () => userInfo().homedir,
  transcript: TRANSCRIPT_SYSTEM,
  touchedLines: null,
})
/** This file's system for the repo at `top`, with the caller's state folder, clock, home, out and the two readers when
 * it has them (never its git: full-check.mjs's answers in another shape). */
const storesOf = (top, system) => ({
  ...SYSTEM,
  env: () => process.env,
  ...Object.fromEntries(['stateDir', 'wall', 'home', 'out', 'env', 'cpus'].filter((key) => typeof system?.[key] === 'function')
    .map((key) => [key, system[key]])),
  ...(system?.transcript ? { transcript: system.transcript } : {}),
  touchedLines: system?.touchedLines ?? null,
  cwd: () => top,
})
const gitOf = (top, system) => (...args) => {
  const r = system.git(top, args)
  return { status: r.status, stdout: typeof r.stdout === 'string' ? r.stdout : String(r.stdout ?? '') }
}

// ── the commits ──────────────────────────────────────────────────────────────
/** The default refs' tips: every remote one that resolves, else local main or master (check-chain.mjs's steps). */
function defaultTips(git) {
  const head = git('symbolic-ref', '-q', 'refs/remotes/origin/HEAD')
  const named = head.status === 0 && /^refs\/remotes\/origin\/\S+$/.test(head.stdout.trim()) ? [head.stdout.trim()] : []
  const resolved = (refs) => [...new Set(refs)].flatMap((ref) => {
    const r = git('rev-parse', '--verify', '-q', `${ref}^{commit}`)
    return r.status === 0 && COMMIT.test(r.stdout.trim()) ? [r.stdout.trim()] : []
  })
  const remote = resolved([...named, 'refs/remotes/origin/main', 'refs/remotes/origin/master'])
  return [...new Set(remote.length > 0 ? remote : resolved(['refs/heads/main', 'refs/heads/master']))]
}
const holds = (git, a, b) => a === b || git('merge-base', '--is-ancestor', a, b).status === 0

/** The open start row of _release.md's text: { version, commit } or null (a broken chain or header, or a close after). */
function startRow(text) {
  const lines = String(text).split('\n')
  if (lines[0] !== '# Release checks: _release' || !FOLLOWS.test(lines[FOLLOWS_AT] ?? '')) return null
  let [before, start] = [lines[FOLLOWS_AT], null]
  for (const line of lines.slice(HEADER_LINES).filter((one) => one !== '')) {
    const found = ROW.exec(line)
    const own = line.slice(0, -' 0123456789abcdef |'.length)
    if (!found || sha256(`${before}\n${own}`).slice(0, 16) !== found[5]) return null
    before = line
    const data = attempt(() => JSON.parse(found[4]))
    if (found[1] === 'start') start = VERSION.test(found[2]) && COMMIT.test(data?.commit ?? '') ? { version: found[2], commit: data.commit } : null
    if (found[1] === 'close') start = null
  }
  return start
}

/** The release C starts (THE RULE's release): { version, commit } (commit: S, the start row's), or null. */
export function releaseStartOf(top, commit, system = SYSTEM) {
  const git = gitOf(top, storesOf(top, system))
  const shown = git('cat-file', 'blob', `${commit}:${RELEASE_FILE}`)
  const start = shown.status === 0 ? startRow(shown.stdout) : null
  if (start === null) return null
  if (start.commit !== commit) {
    if (!holds(git, start.commit, commit)) return null
    const changed = git('diff', '--name-only', '--no-renames', '-z', start.commit, commit, '--')
    if (changed.status !== 0 || changed.stdout.split('\0').some((path) => path !== '' && !isDocument(path))) return null
  }
  return defaultTips(git).some((tip) => holds(git, start.commit, tip)) ? start : null
}

/** True when the change from `from` to `to` (from an ancestor of to, or equal) is documents only. */
const docsOnly = (git, from, to) => {
  if (from === to) return true
  if (!holds(git, from, to)) return false
  const changed = git('diff', '--name-only', '--no-renames', '-z', from, to, '--')
  return changed.status === 0 && changed.stdout.split('\0').every((path) => path === '' || isDocument(path))
}

/** THE RULE's released (F-H6): the newest passed, clean release run (check-records-next.mjs's release-run records) on
 * a commit S that C holds with documents only between: { version, commit: S }, or null (none, or a store that cannot
 * be read). So the release close commit and the documents after a release take no ruling. */
function releasedOf(top, commit, system) {
  const git = gitOf(top, system)
  const runs = attempt(() => readBoth(system, STORE).map((one) => one.record), []).filter((one) => one.kind === 'release-run' &&
    one.what === 'pass' && one.clean === true && COMMIT.test(one.commit ?? ''))
  return runs.reverse().find((one) => docsOnly(git, one.commit, commit)) ?? null
}

/** The epic of `commit`: `asked` (--epic), else the one folder of docs/epics at it whose integration branch is HEAD's
 * (when HEAD is that commit) or a branch whose tip it is; null for none or two. */
function epicAt(commit, asked, git) {
  if (asked !== undefined && asked !== null) return EPIC.test(asked) ? asked : null
  const head = git('rev-parse', '--verify', '-q', 'HEAD^{commit}').stdout.trim() === commit ? git('symbolic-ref', '-q', '--short', 'HEAD') : null
  const at = git('for-each-ref', '--points-at', commit, '--format=%(refname)', 'refs/heads/', 'refs/remotes/')
  const names = new Set([...(head?.status === 0 ? [head.stdout.trim()] : []), ...(at.status === 0 ? at.stdout.split('\n').filter(Boolean)
    .map((ref) => (ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref.split('/').slice(3).join('/'))) : [])])
  const settings = git('cat-file', 'blob', `${commit}:.saen/process.json`)
  const listed = git('ls-tree', '-d', '--name-only', `${commit}:docs/epics`)
  const folders = listed.status === 0 ? listed.stdout.split('\n').filter((one) => EPIC.test(one)) : []
  const fits = folders.filter((folder) => names.has(integrationName(settings.status === 0 ? settings.stdout : '', folder)))
  return fits.length === 1 ? fits[0] : null
}

// ── the rule ─────────────────────────────────────────────────────────────────
/**
 * THE RULE at the top of this file for a run on `commit` in the repo at `top`: { kind, epic, line } (kind old, main,
 * release with { version, commit: S } beside, released, or ruled with `ruling`: findRuling's), or { refused }. `epic`
 * is --epic.
 * It writes nothing (planOf records a ruling).
 */
export function planRun({ top, commit, ownerRuling, system = SYSTEM, epic: asked }) {
  const own = storesOf(top, system)
  const git = gitOf(top, own)
  if (typeof commit !== 'string' || !COMMIT.test(commit)) return { refused: 'full run rule: there is no commit to judge' }
  const epic = epicAt(commit, asked, git)
  if (!rules198(top, epic ?? NO_EPIC, commit)) return { kind: 'old', epic, line: null }
  const release = releaseStartOf(top, commit, own)
  if (release !== null) {
    return { kind: 'release', epic: null, ...release, line: `full run rule: the release run of ${release.version} on ${short(release.commit)}` }
  }
  if (defaultTips(git).includes(commit)) return { kind: 'main', epic, line: `full run rule: ${short(commit)} is a default ref's tip (the main run)` }
  const released = releasedOf(top, commit, own)
  if (released !== null) {
    return { kind: 'released', epic, line: `full run rule: ${short(commit)} changes only documents after ${short(released.commit)}, whose release run of ${released.version} passed` }
  }
  const what = `${short(commit)} is neither a default ref's tip nor a release start commit`
  if (ownerRuling === undefined) {
    return { refused: `full run rule: ${what}: the full run is for the release (node .saen/release-checks.mjs start --version <v>) ` +
      `and the main run; an epic's commits take the touched check: node .saen/batch-check.mjs --epic ${epic ?? '<epic folder>'}; ` +
      'or quote the owner message that asks for this full run: --owner-ruling "<the words>"' }
  }
  const found = findRuling({ top, commit, epic, quote: ownerRuling }, own)
  if (found.why !== undefined) return { refused: `full run rule: ${what}, and the owner ruling is refused: ${found.why}` }
  return { kind: 'ruled', epic, ruling: found, line: `full run rule: the owner ruling of ${iso(found.time)} (session ${found.session.slice(0, 8)}) starts it` }
}

/** This repo's session logs changed in the last 24 h (THE RULING): { paths } or { why }. */
function sessionLogs(top, now, system) {
  const listed = gitOf(top, system)('worktree', 'list', '--porcelain')
  if (listed.status !== 0) return { why: "git cannot list this repo's worktrees" }
  const names = new Set(listed.stdout.split('\n').filter((line) => line.startsWith('worktree ')).map((line) => line.slice(9).replace(/[^A-Za-z0-9]/g, '-')))
  const projects = join(system.home(), '.claude', 'projects')
  const uid = typeof process.getuid === 'function' ? process.getuid() : null
  const found = []
  for (const name of names) {
    const folder = join(projects, name)
    if (lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() !== true) continue // a link is not read
    for (const file of attempt(() => readdirSync(folder), []).filter((one) => LOG_NAME.test(one))) {
      const info = lstatSync(join(folder, file), { throwIfNoEntry: false })
      if (info?.isFile() && (uid === null || info.uid === uid) && info.mtimeMs > now - DAY) found.push({ path: join(folder, file), at: info.mtimeMs })
    }
  }
  return { paths: found.sort((a, b) => b.at - a.at).slice(0, MAX_LOGS).map((one) => one.path) }
}

/** The owner message `quote` names for a full run of `epic` on `commit` (THE RULING): { session, offset, time, hex } or
 * { why }. */
export function findRuling({ top, commit, epic, quote }, system = SYSTEM) {
  const own = storesOf(top, system)
  const bad = quoteWhy(quote)
  if (bad !== null) return { why: bad }
  if (!FULL_RUN.test(normalise(quote))) return { why: 'the quote does not hold the words "full run"' } // S-L2: the quote, not the whole message
  const noEpic = typeof epic !== 'string' // F-H6: a commit of no epic (a fix/ or chore branch) has no Ready to come after
  const readme = noEpic ? null : gitOf(top, own)('cat-file', 'blob', `${commit}:docs/epics/${epic}/README.md`)
  const ready = readme?.status === 0 ? parseRecords(readme.stdout).ready : null
  if (!noEpic && !ready?.words) return { why: `docs/epics/${epic}/README.md at ${short(commit)} has no Ready to implement record` }
  const read = messagesOf(top, own)
  if (read.why !== undefined) return read
  const fitsReady = (m) => (ready.session === null || m.session === ready.session) && wordsFit(ready.words, m) && dateFits(ready.date, m.time) &&
    keyFits(m, 'ready') && !refusalStart(m)
  const readyAt = noEpic ? -Infinity : Math.min(Date.parse(`${ready.date}T00:00:00Z`) + 2 * DAY, ...read.messages.filter(fitsReady).map((m) => m.time))
  const used = usedOf(own)
  const number = noEpic ? NaN : Number(epic.split('-')[0])
  return pick(read.messages, [
    ...quoteTests(quote, own.wall(), DAY),
    [(m) => !refusalStart(m), () => 'the owner message starts with a refusal (no, not, wait, stop, change, hold)'],
    [(m) => noEpic || !namesOtherEpic(m, number), () => `the owner message names another epic, not epic ${number}`],
    [(m) => m.time > readyAt, () => `the owner message is not after ${epic}'s Ready to implement message (${iso(readyAt)})`],
    [(m) => !used.has(`${m.session}:${m.n}`), (fits) => `that owner message was used ${used.get(`${fits[0].session}:${fits[0].n}`)} already: each ruling is used once`],
  ], quote)
}

/** An owner message of this repo's sessions holding `quote` (THE RULING's matching steps, for 119.11's owner-named
 * --why too): a typed message or a question-box answer, 12 to 300 characters quoted, not starting with a refusal word,
 * after `after` (ms; none: any) and within `within` ms (default 24 h) before now: { session, offset, time, hex } or
 * { why }. It reads the session logs only; whether the message was used is the caller's. */
export function findOwnerQuote({ top, quote, after = -Infinity, within = DAY }, system = SYSTEM) {
  const own = storesOf(top, system)
  const bad = quoteWhy(quote)
  if (bad !== null) return { why: bad }
  const read = messagesOf(top, own)
  if (read.why !== undefined) return read
  return pick(read.messages, [...quoteTests(quote, own.wall(), within),
    [(m) => !refusalStart(m), () => 'the owner message starts with a refusal (no, not, wait, stop, change, hold)'],
    [(m) => m.time > after, () => `the owner message is not after ${iso(after)}`]], quote)
}

const quoteWhy = (quote) => {
  const chars = typeof quote === 'string' ? [...quote].length : 0
  return chars < QUOTE.min || chars > QUOTE.max || HIDDEN.test(quote) ? `the quote must be ${QUOTE.min} to ${QUOTE.max} characters, with no control character` : null
}
/** The owner messages of this repo's session logs: { messages: [{ n, time, text, kind, session }] } or { why }. */
function messagesOf(top, own) {
  const logs = sessionLogs(top, own.wall(), own)
  if (logs.why !== undefined) return { why: logs.why }
  return { messages: logs.paths.flatMap((path) => {
    const read = ownerMessages(path, own.transcript)
    const session = path.split('/').at(-1).replace(/\.jsonl$/, '')
    return read.ok ? read.messages.map((one) => ({ ...one, session })) : []
  }) }
}
const quoteTests = (quote, now, within) => [
  [(m) => normalise(m.text).includes(normalise(quote)), () => "no owner message of this repo's sessions (their logs changed in the last 24 h) holds that quote"],
  [(m) => m.time <= now && m.time > now - within, () => `the owner message is not within the ${Math.round(within / 3_600_000)} h before the run`],
]
/** The first message every test keeps: { session, offset, time, hex }, or { why } of the first test none passes. */
function pick(messages, tests, quote) {
  let fits = messages
  for (const [test, said] of tests) {
    const kept = fits.filter(test)
    if (kept.length === 0) return { why: said(fits) }
    fits = kept
  }
  return { session: fits[0].session, offset: fits[0].n, time: fits[0].time, hex: sha256(quote).slice(0, 8) }
}
/** The owner messages used already (the review store's ruling lines): `<session>:<offset>` -> what used it. */
const usedOf = (own) => new Map(readLines(own).filter((line) => line.op === 'ruling').map((line) => [`${line.session}:${line.offset}`, usedFor(line)]))

/** 119.11 (lead ruling R22): an owner-named `--why` of a builder run passes when the text between its double quotes is
 * an owner message (findOwnerQuote, within 24 h) whose message and quote hex were not used before; the use is added to
 * the review store as { v: 1, time, op: 'ruling', kind: 'builder-why', what, session, offset, hex }. null (passes), or
 * the refusal line. */
export function useOwnerWhy({ top, why, what }, system = SYSTEM) {
  const head = 'builder run refused: a --why that names the owner passes only when the text between its double quotes is an owner message of this repo\'s sessions within 24 h, used once'
  const quote = /"([^"]+)"/.exec(String(why ?? ''))?.[1]
  if (quote === undefined || typeof top !== 'string') return `${head}; this one quotes none: give the reason without naming the owner`
  try {
    const own = storesOf(top, system)
    const found = findOwnerQuote({ top, quote }, own)
    if (found.why !== undefined) return `${head}: ${safeText(found.why)}`
    const used = usedOf(own).get(`${found.session}:${found.offset}`) ??
      (readLines(own).some((line) => line.op === 'ruling' && line.hex === found.hex) ? 'for a builder run' : undefined)
    if (used !== undefined) return `${head}: that owner message was used ${used} already`
    recordWhy({ what: String(what ?? '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 64) || 'builder', session: found.session, offset: found.offset, hex: found.hex }, own)
    return null
  } catch (error) {
    return `${head}: it cannot be judged (${safeText(error instanceof Error ? error.message : String(error)).slice(0, 200)})`
  }
}

/** The lease label (THE LEASE LABELS at the top of this file) of a run of `rule` (planRun's) with the plan `plan`
 * (full-check-results.mjs planOf's, or the release plan), run id `run`; undefined without a run id. */
export function labelOf(rule, plan, run) {
  if (run === undefined) return undefined
  if (rule.kind !== 'release' && rule.kind !== 'ruled') return plan.label
  const rv = typeof plan.review === 'string' && /^r[0-9a-f]{12}$/.test(plan.review) ? ` rv ${plan.review.slice(1, 9)}` : ''
  if (rule.kind !== 'release') {
    const rest = `${plan.review === 'no-review' ? ' no-review' : rv} ruling ${rule.ruling.hex}` // at most 26: the run id keeps 38
    return `${run.slice(0, LABEL_MAX - rest.length)}${rest}`
  }
  // F-L3: the run id is never cut past its time (RUN_KEPT, broker-full-only.mjs CUT_RUN): a long version first drops
  // ` rv`, then is cut from its end (no `-` or `.` left last), so the label still names its run
  const room = LABEL_MAX - Math.min(run.length, RUN_KEPT) - ' rel '.length
  const version = rule.version.length + rv.length <= room ? null : rule.version.slice(0, room).replace(/[-.]+$/, '')
  const rest = version === null ? ` rel ${rule.version}${rv}` : ` rel ${version}`
  return `${run.slice(0, LABEL_MAX - rest.length)}${rest}` // the broker's 64 (R22): the run id is cut first, down to its time
}

// ── for full-check.mjs ───────────────────────────────────────────────────────
/** The room of a release run: full-check-results.mjs's, for class release, with no units record first. */
function releaseRoom(settings, system) {
  const env = system.env()
  if (env.SAEN_BROKER !== 'off' && env.SAEN_LEASE !== undefined) {
    return { refused: 'a release run takes a release lease of its own: start it outside broker.mjs run (SAEN_LEASE is set)' }
  }
  const on = typeof settings?.commands?.unitAll === 'string'
  if (!on) return { on }
  const [perShard, cpus] = [settings.fullCheck.cpuPerShard, attempt(() => system.cpus())]
  if (!Number.isInteger(cpus) || cpus < 1) return { on, perShard }
  const range = classRange('release', settings, cpus)
  const min = Math.max(range.min, Math.min(cpus - reserveOf(settings, cpus, 0).reserveCpu, leastCpus(settings)))
  return { on, perShard, cpu: { min, max: range.max === undefined ? undefined : Math.max(min, range.max) } }
}

/**
 * full-check.mjs's plan: THE RULE first, then `around` (full-check-results.mjs) planOf for every run but a release run
 * (THE RELEASE RUN at the top of this file). `asked`: planOf's, with ownerRuling (--owner-ruling). start and plan print
 * the rule's line (run undefined); the runner (run its id) records a ruling. Returns planOf's plan (with `class` and
 * `release` { version, commit } for a release run, `label` by labelOf) or { refused }.
 */
export function planOf(around, asked, system) {
  const { top, commit, epicAsked, noReview, run, ownerRuling, settings } = asked
  const rule = planRun({ top, commit, ownerRuling, system, epic: epicAsked })
  if (rule.refused !== undefined) return { refused: rule.refused }
  const say = (line) => (run === undefined && line ? attempt(() => system.out(`${line}\n`)) : null)
  say(rule.line)
  if (rule.kind !== 'release') {
    const plan = around.planOf(asked, system)
    if (plan.refused !== undefined || rule.kind !== 'ruled') return plan
    if (run !== undefined) {
      const { session, offset } = rule.ruling
      try {
        recordRuling({ epic: rule.epic ?? NO_EPIC, commit, run, session, offset }, storesOf(top, system))
      } catch (error) {
        return { refused: `full run rule: the owner ruling cannot be used: ${why(error)}` }
      }
    }
    return { ...plan, label: labelOf(rule, plan, run) }
  }
  const record = `node .saen/review-record.mjs start --kind release --version ${rule.version} --commit ${rule.commit}, then done --id <id> --findings <ids|none>`
  if (noReview !== undefined) return { refused: `--no-review is refused on a release run: the release review comes first: ${record}` }
  const review = releaseRule({ top, start: rule.commit, version: rule.version }, system)
  if (review.refused !== undefined) return { refused: review.refused }
  say(review.line)
  const room = releaseRoom(settings, storesOf(top, system))
  if (room.refused !== undefined) return room
  const plan = { ...room, review: review.review, class: 'release', release: { version: rule.version, commit: rule.commit }, run }
  return { ...plan, label: labelOf(rule, plan, run) }
}

/** The runner's record at the end: the release-run record of a release run (THE RELEASE RUN), else `around`
 * (full-check-results.mjs) appendRunRecord's full-run record. { hash } (null: none, for a refused run) or { why }. */
export function runRecord(around, plan, facts, system) {
  if (plan?.release === undefined) return around.appendRunRecord(facts, system)
  const what = RUN_WHAT[facts.result]
  if (what === undefined) return { hash: null }
  const record = { v: 1, time: iso(system.wall()), kind: 'release-run', version: plan.release.version, commit: plan.release.commit,
    clean: facts.same === true, what, run: plan.run, lease: LEASE.test(facts.leaseId ?? '') ? facts.leaseId : null }
  try {
    return { hash: writeReleaseRun(record, storesOf(facts.top, system), STORE) }
  } catch (error) {
    return { why: why(error) }
  }
}

// ── for local-gate.mjs ───────────────────────────────────────────────────────
const TOUCHED = { lines: null }
/** Loads epic-pr-rules.mjs's touchedLines for touchedPass: a promise that never rejects. */
export const loadTouched = () => import('./epic-pr-rules.mjs').then((module) => { TOUCHED.lines = module.touchedLines ?? null }, () => {})

/** THE PUSH at the top of this file: { ok: true, known: [] }, { ok: false, why }, or null (the pass record decides). */
export function touchedPass(top, commit, system = SYSTEM) {
  const own = storesOf(top, system)
  if (typeof commit !== 'string' || !COMMIT.test(commit)) return null
  const git = gitOf(top, own)
  const at = git('for-each-ref', '--points-at', commit, '--format=%(refname)', 'refs/heads/', 'refs/remotes/')
  if (at.status !== 0 || at.stdout.trim() === '') return null
  const epic = epicAt(commit, null, git)
  if (epic === null || !rules198(top, epic, commit)) return null
  const touched = own.touchedLines ?? TOUCHED.lines
  const lines = typeof touched === 'function' ? attempt(() => touched(top, epic, commit), ['checks: the batch check cannot be judged'])
    : ['checks: epic-pr-rules.mjs cannot be loaded, so the batch check cannot be judged']
  return lines.length === 0 ? { ok: true, known: [] } : { ok: false, why: `no green batch check under the 1.9.8 rules (${lines.map(safeText).join('; ')})` }
}
