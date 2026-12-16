#!/usr/bin/env node
// override-first.mjs: override first, the hard rules and the owner's quote (kit 1.9.0, story 112.9).
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo. Node built-ins only; it is given
// the helper (approvals-guard.mjs: `kitModule`, `slowPassable`) by guard-timing.mjs, which loads this file through
// kitModule. Without this file the guards behave as in kit 1.8.7. Importing this file runs nothing.
//
// A refusal that is not a hard safety rule reads SAEN_GUARD_OVERRIDE before any slow work (git, a log, a mockup walk):
// a good reason (require-lease.mjs overrideReason) passes the call at once, logged `checked: false` and, for the
// approvals gate, `ownerOnly: true` (the watchman treats an unchecked override as owner-only).
//
// Exports:
//   HARD                 the hard safety rules, one list: { name, rule, holds(request, slowNull) }. No override passes them
//   hardRule(request, slowNull)  the rule of HARD that the request holds, or null
//   hardLine(rule)       `No override passes this refusal: <rule>.`
//   OVERRIDABLE_KEYS     the refusal keys an override may pass, each with its pattern in require-lease.mjs OVERRIDABLE
//   HARD_KEYS            the refusal keys no override passes (a test lists the keys of the four guards and fails when
//                        one is on neither list)
//   first(helper, request, gate, env)  a promise: true when the check is passed by a good override taken first
//   pairFirst(helper, request, env)  a promise: true when a good override passes the pair rules before they are checked
//                        (never when the request writes a file the rules guard, holds a sessions.mjs command or an
//                        unreadable text: `file` and `claim` take no override)
//   hardened(helper, request, gate, result, env)  the refusal `result` with the hard line as its last line when an override
//                        is set and the request holds a hard rule, else the result
//   ownerBar(helper, verdict, input, env)  a promise: null to go on, { pass: true } when the owner's quote passes the
//                        refusals (logged with ownerOnly, session and offset), else { text }: the refusal's last line
//                        and the owner-away words. Only the approvals refusals are owner-only
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'

const MAX_LOG = 8 * 1024 * 1024

export const HARD = Object.freeze([
  { name: 'dates', rule: 'a commit date set in the command', holds: (r) => Boolean(r.dates) },
  { name: 'gitEnv', rule: 'GIT_DIR= or another git variable set in the command', holds: (r) => Boolean(r.gitEnv) },
  { name: 'logs', rule: 'a write to a session log', holds: (r) => (r.logs ?? []).some((c) => c.writes || c.paths?.length > 0) },
  { name: 'refFiles', rule: 'a write to a ref file', holds: (r) => Boolean(r.refFiles) },
  { name: 'keys', rule: 'keys sent to another terminal', holds: (r) => Boolean(r.keys) },
  { name: 'unreadable', rule: 'text the guard cannot read', holds: (r) => Boolean(r.unreadable || r.big) },
  { name: 'refWrite', rule: 'a ref write on a slow path', holds: (r, slowNull) => slowNull === true },
])

export const hardRule = (request, slowNull = false) => HARD.find((one) => one.holds(request, slowNull))?.rule ?? null
export const hardLine = (rule) => `No override passes this refusal: ${rule}.`

export const OVERRIDABLE_KEYS = Object.freeze({
  approvals: 'approvals <epic>', slow: 'approvals slow check', checks: 'checks batch', pair: 'pair <rule>', broker: 'require-lease', epicPr: 'gh pr create',
})
export const HARD_KEYS = Object.freeze(['payload', 'internal', 'unreadable', 'hooks', 'hooksOff', 'gates', 'main', 'force', 'push', 'verb',
  'kill', 'tmux', 'redefine', 'shell', 'inline', 'records'])

const reasonOf = (lease, value) => lease.overrideReason(value ?? null)

/** True when a good override passes the check before it runs (see the top of this file). */
export async function first(helper, request, gate, env = process.env.SAEN_GUARD_OVERRIDE) {
  if (hardRule(request) !== null) return false
  const slow = helper.slowPassable?.(request, gate)
  const lease = slow ? await helper.kitModule('./require-lease.mjs') : null
  if (!lease || slow.refusals.some((r) => reasonOf(lease, r.override === undefined ? env : r.override) === null)) return false
  for (const r of slow.refusals) if (!(await lease.overrideFirst(r.pattern, [r.override === undefined ? env : r.override], { ownerOnly: true }))) return false
  return true
}

/** True when a good override passes the pair rules first (see the top of this file). */
export async function pairFirst(helper, request, env = process.env.SAEN_GUARD_OVERRIDE) {
  if (request.unreadable || request.files.length > 0 || request.added.length > 0 || request.sessions.length > 0) return false
  const lease = await helper.kitModule('./require-lease.mjs')
  return lease ? lease.overrideFirst('pair rules not checked', [env], {}) : false
}

/** The refusal with the hard line last, when an override is set and the request holds a hard rule. */
export async function hardened(helper, request, gate, result, env = process.env.SAEN_GUARD_OVERRIDE) {
  const lease = await helper.kitModule('./require-lease.mjs')
  const slowNull = request.kind === 'command' && helper.slowPassable?.(request, gate) === null
  const rule = hardRule(request, slowNull)
  if (!lease || rule === null || reasonOf(lease, env) === null) return result
  return { ...result, text: hardLine(rule), before: [result.before, result.text].filter(Boolean).join('\n') || undefined }
}

/** The time of the first refusal line of `key` in guard-refusals.jsonl for the repo (ms), or null. */
function firstRefusal(R, key, repo) {
  const file = join(R.stateDir(), R.FILES.refusals)
  if (!existsSync(file) || statSync(file).size > MAX_LOG) return null
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    try {
      const one = JSON.parse(line)
      if (one.key === key && one.repo === repo) return Date.parse(one.time)
    } catch { /* a line that is not JSON */ }
  }
  return null
}

/** The owner's quote for an owner-only refusal (see the top of this file). */
export async function ownerBar(helper, verdict, input, env = process.env.SAEN_GUARD_OVERRIDE) {
  const refusals = verdict.refusals ?? []
  const lease = refusals.length > 0 ? await helper.kitModule('./require-lease.mjs') : null
  if (!lease) return null
  const reasons = refusals.map((r) => reasonOf(lease, r.override === undefined ? env : r.override))
  if (reasons.some((reason) => reason === null)) return null // the ordinary refusal: settle
  const R = await helper.kitModule('./guard-records.mjs')
  const since = R ? firstRefusal(R, 'approvals', R.repoOf(input?.cwd)) : null
  const found = since === null ? null : await lease.ownerQuote(reasons.join(' '), input?.transcript_path, since)
  if (found === null) return { text: lease.ownerAway(refusals.at(-1).lines.at(-1).replace(/^command-guard: /, '')) }
  for (const [n, r] of refusals.entries()) {
    if (!(await lease.logOverride(r.pattern, reasons[n], undefined, { ownerOnly: true, session: input.session_id ?? null, offset: found.offset }))) return { text: lease.ownerAway(r.lines.at(-1).replace(/^command-guard: /, '')) }
  }
  return { pass: true }
}
