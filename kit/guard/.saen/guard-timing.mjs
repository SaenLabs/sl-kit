#!/usr/bin/env node
// guard-timing.mjs: the command guard's timed approvals verdict and its refusal record (kit 1.8.8; its own file since
// kit 1.9.0, so command-guard.mjs keeps within its size).
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo. Node built-ins only; it is
// given approvals-guard.mjs (`helper`, which loads this file for command-guard.mjs through kitModule) and loads
// guard-records.mjs beside it through the same kitModule. Without guard-records.mjs the verdict is 1.8.7's: nothing is
// recorded and nothing stored is used. Importing this file runs nothing.
//
// timedVerdict(helper, request, { gate, input, notes, slow }) runs the approvals check in its worker with the 8 s
// limit. A check given up first tries the last approved verdict whose inputs have not changed (a pass with one line in
// `notes`), then a logged override (1.8.6); a refusal for time is `slow` (the guard's line) with the slowest part; a
// pass after half the limit puts its time in `notes`. A hook call that names its session writes one timing line.
// It gives null to pass, or { key, text, before } to refuse (text undefined: the guard's fixed line for key).
// Kit 1.9.0 (override-first.mjs beside this file): a refusal for a request that holds a hard rule says that no override
// passes it; a check given up still reads the approvals from files (R93); the approvals refusals of an epic are owner-only (the owner's quote, then the owner-away words), so no
// override is taken before the check runs.
// keepRefusal(helper, input, { guard, key, ms, line }) records the refusal line of such a hook call; it never throws.
// It gives the line to print, for any call: an owner-only line without require-lease.mjs's push ask (command-guard.mjs's
// own owner-away refusals) gets the ask before the owner-away words, unless alerts.ownerPush is false.
import process from 'node:process'

/** Only a hook call that names its session is recorded (a hand-run or test payload is not). */
export const recorded = (input) => typeof input?.session_id === 'string' && input.session_id !== ''

const recordsOf = (helper) => helper.kitModule('./guard-records.mjs').catch(() => null)

/** The approvals verdict of `request` for command-guard.mjs (see the top of this file). */
export async function timedVerdict(helper, request, { gate, input, notes, slow }) {
  const F = await helper.kitModule('./override-first.mjs').catch(() => null)
  const refused = async (result) => (F ? F.hardened(helper, request, gate, result) : result)
  const pending = helper.runWorker(request, true)
  let verdict = await helper.withLimit(pending)
  const R = await recordsOf(helper)
  const t = R?.took(pending.progress)
  const timed = (label) => {
    if (!R || !t) return
    const limit = helper.LIMIT_MS
    if (recorded(input)) R.timing({ repo: R.repoOf(input.cwd), guard: 'command-guard', part: t.part, ms: t.ms, limit, verdict: label })
    const warn = label === 'pass' ? R.warnLine('command-guard', t, limit) : null // an override after a slow check: as 1.8.7
    if (warn) notes.push(warn)
  }
  if (verdict.slow && R && helper.slowPassable?.(request, gate)) {
    const cached = await R.cachedPass(request, t)
    if (cached?.line) {
      notes.push(cached.line)
      timed('cached')
      return null
    }
  }
  if (verdict.slow && F && helper.slowPassable?.(request, gate)) {
    const refusals = await F.slowApprovals(helper, request) // the approvals part, from files: what it refuses is owner-only
    if (refusals.length > 0) verdict = { refusals }
  }
  if (verdict.slow && (await helper.settleSlow?.(request, gate))) {
    timed('override')
    return null
  }
  if (verdict.slow || verdict.failed || verdict.key) {
    timed(verdict.slow ? 'slow' : 'failed')
    if (verdict.slow && R) return refused({ key: 'slow', text: R.slowLine(slow, t) })
    return refused({ key: verdict.slow ? 'slow' : (verdict.key ?? 'internal') })
  }
  const bar = verdict.line || !verdict.refusals ? null : await F?.ownerBar(helper, verdict, input)
  if (bar?.pass) return timed('override'), null
  const lines = bar ? [...bar.before, bar.text] : verdict.line ? [verdict.line] : await helper.settle(verdict, process.env.SAEN_GUARD_OVERRIDE)
  timed(lines ? 'refused' : 'pass')
  if (!lines) return null
  const last = lines.at(-1).replace(/^command-guard: /, '')
  const result = { key: 'approvals', text: bar || verdict.line ? last : await owner(helper, last, input?.cwd),before: lines.slice(0, -1).join('\n') || undefined }
  return refused(result)
}

/** The refusal line of an approvals refusal with the owner-away words (override-first.mjs: only the owner can pass it). */
const owner = async (helper, text, cwd) => (await helper.kitModule('./require-lease.mjs'))?.ownerAway(text, cwd) ?? text

/** The line to print (an owner-only one with the push ask before its owner-away words), after recording the refusal of
 * a hook call that names its session (guard-records.mjs refusal); a failure is left out. */
export async function keepRefusal(helper, input, { guard, key, ms, line }) {
  let said = line
  try {
    const lease = await helper.kitModule('./require-lease.mjs')
    const ownerOnly = lease?.ownerAwayIn(line) ?? false // C1: ownerOnly
    const ask = ownerOnly ? lease.ownerPush?.(input?.cwd) : null
    if (ask && !line.includes(ask)) said = line.replace(lease.OWNER_AWAY, `${ask}\n${lease.OWNER_AWAY}`)
    if (recorded(input)) {
      const R = await recordsOf(helper)
      R?.refusal({ repo: R.repoOf(input.cwd), guard, key, ms, line, ownerOnly, shape: R.shapeOf?.(input) ?? undefined }) // 1.9.2: THE SHAPE
    }
  } catch {
    // a record never changes a decision
  }
  return said
}
