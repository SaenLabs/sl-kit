#!/usr/bin/env node
// override-first.mjs: override first, the hard rules and the owner's quote (kit 1.9.0, story 112.9).
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo. Node built-ins only; it is given
// the helper (approvals-guard.mjs: `kitModule`, `slowPassable`, and for the pair rules `KIT_TOP`, `PAIR_FILES`,
// `kitListed`) by guard-timing.mjs, pair-guard.mjs or agent-start-guard.mjs, which loads this file through
// kitModule. Without this file the guards behave as in kit 1.8.7. Importing this file runs nothing.
//
// A refusal that is not owner-only and not hard reads SAEN_GUARD_OVERRIDE before its slow work (the pair rules here). An
// approvals refusal of an epic is owner-only: it passes only after its check, when the reason quotes the owner's own
// words; the agent's own reason never passes it. Failed, internal and fixed refusal lines take no override.
//
// Exports:
//   HARD                 the hard safety rules, one list: { name, rule, holds(request, slowNull) }. No override passes them
//   hardRule(request, slowNull)  the rule of HARD that the request holds, or null
//   hardLine(rule)       `No override passes this refusal: <rule>.`
//   OVERRIDABLE_KEYS     the refusal keys an override may pass, each with its pattern in require-lease.mjs OVERRIDABLE
//   HARD_KEYS            the refusal keys no override passes (a test lists the keys of the four guards and fails when
//                        one is on neither list)
//   pairFirst(helper, request, env)  a promise: true when a good override passes the pair rules before they are checked
//                        (never when the request writes a file the rules guard, holds a sessions.mjs command or an
//                        unreadable text: `file` and `claim` take no override; never when a pair file or the mode cannot
//                        be read)
//   ownerOnlyPattern(pattern)  whether a refusal's pattern is owner-only
//   hardened(helper, request, gate, result, env)  the refusal `result` with the hard line as its last line when an override
//                        is set and the request holds a hard rule, else the result
//   ownerBar(helper, verdict, input, env)  a promise: null to go on, { pass: true } when the owner's quote passes the
//                        refusals (logged with ownerOnly, session and offset), else { text, before }: the refusal's
//                        last line with the owner-away words, and the lines before it
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'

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

/** True when the files and mode the pair rules need load, as approvals-guard.mjs decidePair asks of them (no git else). */
async function pairLoads(helper) {
  const top = helper.KIT_TOP
  if (!top) return false
  const gone = [...helper.PAIR_FILES, '.saen/approvals.mjs'].filter((path) => !existsSync(join(top, path)))
  if (gone.length > 0 && helper.kitListed(top, gone)) return false
  const [A, roles] = [await helper.kitModule('./approvals.mjs'), await helper.kitModule('./session-roles.mjs')]
  return roles !== null && (A !== null || roles.readMode(top).mode === 'single')
}

/** True when a good override passes the pair rules first (see the top of this file). */
export async function pairFirst(helper, request, env = process.env.SAEN_GUARD_OVERRIDE) {
  if (request.unreadable || request.files.length > 0 || request.added.length > 0 || request.sessions.length > 0) return false
  const lease = await helper.kitModule('./require-lease.mjs')
  return lease && (await pairLoads(helper)) ? lease.overrideFirst('pair rules not checked', [env], {}) : false
}

/** The refusal with the hard line last, when an override is set and the request holds a hard rule. */
export async function hardened(helper, request, gate, result, env = process.env.SAEN_GUARD_OVERRIDE) {
  const lease = await helper.kitModule('./require-lease.mjs')
  const slowNull = result.key === 'slow' && request.kind === 'command' && helper.slowPassable?.(request, gate) === null
  const rule = hardRule(request, slowNull)
  if (!lease || rule === null || reasonOf(lease, env) === null) return result
  return { ...result, text: hardLine(rule), before: [result.before, result.text].filter(Boolean).join('\n') || undefined }
}

/** The approvals refusals of an epic are owner-only; a check given up (`approvals slow check`) is not. */
export const ownerOnlyPattern = (pattern) => pattern.startsWith('approvals ') && !pattern.startsWith('approvals slow check')

/** The owner's quote for an owner-only refusal (see the top of this file). */
export async function ownerBar(helper, verdict, input, env = process.env.SAEN_GUARD_OVERRIDE) {
  const refusals = verdict.refusals ?? []
  const lease = refusals.some((r) => ownerOnlyPattern(r.pattern)) ? await helper.kitModule('./require-lease.mjs') : null
  if (!lease) return null
  const reasons = refusals.map((r) => reasonOf(lease, r.override === undefined ? env : r.override))
  if (reasons.some((reason) => reason === null)) return null // the ordinary refusal: settle
  const refuse = (r) => ({ text: lease.ownerAway(r.lines.at(-1).replace(/^command-guard: /, '')), before: r.lines.slice(0, -1) })
  const R = await helper.kitModule('./guard-records.mjs')
  const offsets = []
  for (const [n, r] of refusals.entries()) {
    if (!ownerOnlyPattern(r.pattern)) continue
    const found = R ? await lease.ownerPass(R, input?.cwd, r.pattern, reasons[n], input?.transcript_path) : null
    if (found === null) return refuse(r)
    offsets[n] = found.offset
  }
  for (const [n, r] of refusals.entries()) {
    const more = ownerOnlyPattern(r.pattern) ? { ownerOnly: true, session: input.session_id ?? null, offset: offsets[n] } : {}
    if (!(await lease.logOverride(r.pattern, reasons[n], undefined, more))) return refuse(r)
  }
  return { pass: true }
}
