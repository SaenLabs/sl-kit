// review-fix.mjs: the fix-review record of review-record.mjs, and the model tiers a review's hook lines must keep (kit
// 1.9.8, story 119.20). review-record.mjs calls the functions here and hands them its own store and git helpers
// (`kit`), so this file imports no review-record.mjs (no import cycle).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's scripts beside it; git only through the kit given. Importing it runs nothing.
//
// THE FIX REVIEW (A2-H4, A2-H6). `start --kind fix-review --epic <folder> --base <sha> --commit <sha>`: --base must be
// the commit of a done final or security review of the epic and an ancestor of --commit (not the same commit). One
// fix-review per epic and base: a second start (open, stale or done ones count) is refused unless `--owner-ruling
// "<quote>"` names an owner message holding `re-review` (THE RULING). start prints that the brief goes to an
// `sl-reviewer` agent with the line `Stage: fix-review` (agent-runs.mjs gives that run the stage fix-review), on a
// Fable-tier model, and names the range <base>..<commit> and the paths rereview-gate.mjs untrustedLines gives. Its
// finding ids are F-<H|M|L><n>. Its start line: { v: 1, time, op: 'start', id, epic, kind: 'fix-review', commit, base }.
// `done`, where the guard layer is on, needs a hook line of stage fix-review at or after start, of an sl-reviewer
// subagent, whose `model` and every entry of `models` is on the Fable tier (model-check.mjs tierOf), and whose agent id
// no done line holds: the id is stored (`agent`) and used once. `fixed --commit` binds at most one commit, and only
// when its findings are not none, so a review with no findings exempts no range.
//
// THE TIERS (A2-M15). Under rules-198.mjs rules198, `done` of a fix-review, final, security review or design attack
// (PR fix S-L5 / F-L11: its `models` are judged too, fable; it takes no owner ruling, so it runs again), with the guard
// layer on, refuses when a hook line of its stage since start has no `models` (a 1.9.7 hook's line), has `modelsMore:
// true`, or holds in `models` a model below the kind's tier (model-check.mjs STAGE_TABLE: fix-review and
// security-review fable; final-review opus or fable), naming the model: a review that ran partly below its tier does
// not count. The way out: `done ... --owner-ruling "<quote>"`, an owner message holding `accept review` and the review
// id, used once.
//
// THE RULING (119.4's ruling rules, BATCHES.md "The ruling line"): the quote, 12 to 300 characters, is found in an owner
// message of this repo's sessions within the 24 h before (full-run-rule.mjs findOwnerQuote), after the start of the
// day of the epic's Ready record (README.md at the review's commit; none: refused); it holds the key words (case
// ignored), names no other epic, and its message (session and byte offset) was used by no ruling line before. Its use
// is the review store's line { v: 1, time, op: 'ruling', kind: 're-review' | 'accept-review', epic, id, session,
// offset, hex } (hex: the quote's sha256, 8 hex), written before the record it allows.
//
// Exports: FIX_FINDING, RULING_KINDS, fixLine, fixFinding, fixStart, tierCheck, rulingText.
import { namesOtherEpic, normalise } from './approvals-transcript.mjs'
import { parseRecords } from './approvals-records.mjs'
import { STAGE_TABLE, tierOf } from './model-check.mjs'
import { rules198 } from './rules-198.mjs'
import { safeText } from './run-ledger.mjs'

export const FIX_FINDING = /^F-[HML]\d{1,4}$/
export const RULING_KINDS = Object.freeze(['re-review', 'accept-review'])
const STAGE = { 'fix-review': 'fix-review', final: 'final-review', security: 'security-review', 'design-attack': 'design-attack' } // design-attack: S-L5 / F-L11
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/
const ID = /^r[0-9a-f]{12}$/
const EPIC = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const AGENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const START = ['v', 'time', 'op', 'id', 'epic', 'kind', 'commit', 'base']
const RULING = ['v', 'time', 'op', 'kind', 'epic', 'id', 'session', 'offset', 'hex']
const isText = (value, shape) => typeof value === 'string' && shape.test(value)
const short = (commit) => commit.slice(0, 12)
const shown = (value) => safeText(String(value)).slice(0, 80)
const keysAre = (value, keys) => Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))

/** For review-store.mjs isLine: null when `value` is no line of this file's shapes, else whether it is a good one. */
export function fixLine(value) {
  const start = value.op === 'start' && (value.kind === 'fix-review' || Object.hasOwn(value, 'base'))
  const ruling = value.op === 'ruling' && RULING_KINDS.includes(value.kind)
  if (!start && !ruling) return null
  if (value.v !== 1 || !isText(value.time, TIME) || Number.isNaN(Date.parse(value.time))) return false
  if (start) return keysAre(value, START) && value.kind === 'fix-review' && isText(value.id, ID) && isText(value.epic, EPIC) && isText(value.commit, COMMIT) && isText(value.base, COMMIT)
  return keysAre(value, RULING) && isText(value.epic, EPIC) && isText(value.id, ID) && isText(value.session, SESSION) &&
    Number.isSafeInteger(value.offset) && value.offset >= 0 && isText(value.hex, /^[0-9a-f]{8}$/)
}

/** The first finding id of a fix-review that is not F-<H|M|L><n>, or undefined. */
export const fixFinding = (review, findings) => (review.kind === 'fix-review' ? findings.find((one) => !FIX_FINDING.test(one)) : undefined)

/** A status line for a ruling line of this file, or null. */
export const rulingText = (line) => (RULING_KINDS.includes(line.kind)
  ? `ruling: ${line.kind} of review ${line.id} (${line.epic}), ${line.time}: owner message at ${line.offset} of session ${line.session}` : null)

/** THE RULING: finds the owner message `quote` names, holding `words`, and adds its use; refuses (kit.refuse) why not. */
async function useRuling({ top, epic, id, kind, words, quote, commit, system, kit }) {
  const head = `the owner ruling is refused`
  const said = normalise(quote ?? '')
  const missing = words.find((word) => !said.includes(normalise(word)))
  if (missing !== undefined) kit.refuse(`${head}: the quote does not hold "${shown(missing)}"`)
  const number = Number(/^(\d{1,4})-/.exec(epic)?.[1] ?? NaN)
  if (namesOtherEpic({ text: quote }, number)) kit.refuse(`${head}: the quote names another epic, not epic ${number}`)
  const readme = system.git(top, ['cat-file', 'blob', `${commit}:docs/epics/${epic}/README.md`])
  const ready = readme.status === 0 ? parseRecords(readme.stdout).ready : null
  const after = Date.parse(`${ready?.date ?? ''}T00:00:00Z`)
  if (Number.isNaN(after)) kit.refuse(`${head}: docs/epics/${epic}/README.md at ${short(commit)} has no Ready to implement record`)
  const { findOwnerQuote } = await import('./full-run-rule.mjs') // it imports review-store.mjs, which imports this file: never at the top
  const found = findOwnerQuote({ top, quote, after }, system)
  if (found.why !== undefined) kit.refuse(`${head}: ${safeText(found.why)}`)
  const used = kit.readLines(system).find((one) => one.op === 'ruling' && one.session === found.session && one.offset === found.offset)
  if (used !== undefined) kit.refuse(`${head}: that owner message was used already (${used.time}): each ruling is used once`)
  kit.appendReview({ v: 1, time: new Date(system.wall()).toISOString(), op: 'ruling', kind, epic, id, session: found.session, offset: found.offset, hex: found.hex }, system)
}

/** `start --kind fix-review` (THE FIX REVIEW); returns the exit code, refuses through kit.refuse. */
export async function fixStart(asked, top, system, kit) {
  const [commit, base] = [kit.commitOf(top, asked.commit, system), kit.commitOf(top, asked.base, system)]
  const reviews = kit.reviewsOf(kit.readLines(system), system.wall()).filter((one) => one.epic === asked.epic)
  if (!reviews.some((one) => ['final', 'security'].includes(one.kind) && one.state === 'done' && one.commit === base)) {
    kit.refuse(`--base ${short(base)} is the commit of no done final or security review of ${asked.epic}: name that review's commit`)
  }
  if (base === commit || !kit.holds(top, base, commit, system)) kit.refuse(`${short(base)} is not an ancestor of ${short(commit)}: a fix pass is <base>..<commit>`)
  const id = system.newId()
  if (!ID.test(id)) throw new Error('no review id could be made')
  const { untrustedLines } = await import('./rereview-gate.mjs') // it imports review-store.mjs, which imports this file: never at the top
  const found = untrustedLines(top, asked.epic, base, commit, system)
  if (found.error) kit.refuse(`the new lines cannot be read: ${safeText(found.error)}`)
  const earlier = reviews.filter((one) => one.kind === 'fix-review' && one.base === base)
  if (earlier.length > 0) {
    if (asked['owner-ruling'] === undefined) {
      kit.refuse(`${asked.epic} has a fix-review of the final review on ${short(base)} already (${earlier.map((one) => one.id).join(', ')}): one per review; ` +
        'a second needs an owner ruling holding "re-review": --owner-ruling "<the words>"')
    }
    await useRuling({ top, epic: asked.epic, id, kind: 're-review', words: ['re-review'], quote: asked['owner-ruling'], commit, system, kit })
  }
  const paths = found.off ? 'none (no untrusted-input paths set)' : found.length === 0 ? 'none'
    : found.map((one) => `${safeText(one.path).slice(0, 200)} (${one.count})`).join(', ')
  kit.appendReview({ v: 1, time: new Date(system.wall()).toISOString(), op: 'start', id, epic: asked.epic, kind: 'fix-review', commit, base }, system)
  system.out(`started: fix-review of ${asked.epic} on ${short(commit)}; when it ends: node .saen/review-record.mjs done --id ${id} --findings <ids|none>\n`)
  system.out("the brief goes to an sl-reviewer agent and carries the line `Stage: fix-review` (the token log gives its run that stage), on a Fable-tier model; " +
    `it reviews only the new lines of ${short(base)}..${short(commit)} in: ${paths}; finding ids are F-<H|M|L><n>\n`)
  system.out(`${id}\n`)
  return 0
}

/** Why a hook line breaks THE TIERS for `tiers`, or null. */
function tierWhy(run, stage, tiers) {
  const who = `the ${stage} hook line of agent ${shown(run.agentId ?? '-')}`
  if (!Array.isArray(run.models)) return `${who} has no models (a 1.9.7 hook's line), so the models it ran on cannot be told`
  if (run.modelsMore === true) return `${who} ran on more than 8 models (modelsMore), so not every one can be checked`
  const below = run.models.find((model) => !tiers.includes(tierOf(model)))
  return below === undefined ? null : `${who} ran partly on ${shown(below)} (${tierOf(below)}), below ${tiers.join(' or ')}`
}

/** THE TIERS and, for a fix-review, its attesting agent: { agent } (null for other kinds); refuses through kit.refuse. */
export async function tierCheck({ review, runs, top, system, kit, quote }) {
  const stage = STAGE[review.kind]
  if (stage === undefined) return { agent: null }
  const tiers = STAGE_TABLE[stage].tiers
  const strict = typeof review.epic === 'string' && rules198(top, review.epic, review.commit)
  const off = strict ? runs.map((run) => tierWhy(run, stage, tiers)).find((one) => one !== null) : undefined
  if (off !== undefined && off !== null) {
    if (review.kind === 'design-attack') kit.refuse(`${off}: a design attack that ran partly below its tier does not count; run the attack again on a Fable-tier model, then done`)
    if (quote === undefined) {
      kit.refuse(`${off}: a review that ran partly below its tier does not count. The way out is an owner ruling holding "accept review" and ${review.id}: ` +
        `node .saen/review-record.mjs done --id ${review.id} --findings <ids|none> --owner-ruling "<the words>"`)
    }
    await useRuling({ top, epic: review.epic, id: review.id, kind: 'accept-review', words: ['accept review', review.id], quote, commit: review.commit, system, kit })
  }
  if (review.kind !== 'fix-review') return { agent: null }
  const used = new Set(kit.readLines(system).filter((one) => one.op === 'done' && typeof one.agent === 'string').map((one) => one.agent))
  const why = []
  for (const run of runs) {
    const models = Array.isArray(run.models) ? run.models : []
    if (!isText(run.agentId, AGENT) || run.agentType !== 'sl-reviewer') why.push('a line that is no sl-reviewer hook line')
    else if (![run.model, ...models].every((model) => tierOf(model) === 'fable')) {
      why.push(`agent ${shown(run.agentId)} ran on ${[run.model, ...models].map(tierOf).filter((tier) => tier !== 'fable')[0]}, not fable`)
    } else if (used.has(run.agentId)) why.push(`agent ${shown(run.agentId)} attested a review already`)
    else return { agent: run.agentId }
  }
  kit.refuse(`the token log has no fix-review run since ${review.start} that attests fix-review ${review.id} (${[...new Set(why)].slice(0, 3).join('; ') || 'no line'}): ` +
    'run one Fable sl-reviewer agent whose brief holds the line Stage: fix-review, then done')
}
