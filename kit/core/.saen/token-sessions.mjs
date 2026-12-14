// token-sessions.mjs: the epic marks and the split of a main session for token-collect.mjs (kit 1.8.5, ruling R2).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Node built-ins only; importing it
// runs nothing. A main session's assistant messages each belong to one epic: the one last named before the message by
// the owner's typed words or by a tool input (an agent's brief too); a tool result sets nothing. Before the first mark
// the epic is the branch's, else none. markOf reads the patterns only and keeps no text.

const BRANCH_EPIC = /(?:^|[\\/-])epic[-/](\d+)(?!\d)/
const MARK = /docs\/epics\/(\d+)-|(?<![A-Za-z])epic-(\d+)(?!\d)|(?<![A-Za-z])story[-/ ]?(\d+)\.\d+/gi
/** The longest gap between two messages that still counts as work: 10 minutes. */
export const GAP_MS = 10 * 60_000

/** The epic number of a branch name, or null. */
export function branchEpic(branch) {
  const found = BRANCH_EPIC.exec(typeof branch === 'string' ? branch : '')
  return found === null ? null : Number(found[1])
}

/** The epic number the last mark in `text` names, or null. */
export function markOf(text) {
  let last = null
  for (const m of String(text).matchAll(MARK)) last = Number(m[1] ?? m[2] ?? m[3])
  return last
}

/** The minutes of the gaps of at most 10 minutes between the sorted times (ms), one decimal. */
export function activeMinutes(times) {
  let sum = 0
  for (let i = 1; i < times.length; i += 1) if (times[i] - times[i - 1] <= GAP_MS) sum += times[i] - times[i - 1]
  return Math.round(sum / 6000) / 10
}

/**
 * The parts of a main session for `epic`: { plan, lead } (arrays of messages, each with `epic` and `time`), plan up to
 * the Ready answer given on this epic (`ready` maps epic to time), lead after it. With no answer all of it is plan.
 */
export function partsFor(messages, ready, epic) {
  const mine = messages.filter((m) => m.epic === epic)
  const at = ready.get(epic) ?? null
  return {
    plan: mine.filter((m) => at === null || (m.time ?? 0) < at),
    lead: at === null ? [] : mine.filter((m) => (m.time ?? 0) >= at),
  }
}
