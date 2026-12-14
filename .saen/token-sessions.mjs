// token-sessions.mjs: the rules of token-collect.mjs (kit 1.8.5): the epic marks and the split of a main session (R2),
// and the epic, the story and the stage of an agent.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Node built-ins only; importing it
// runs nothing. A main session's assistant messages each belong to one epic: the one last named before the message by
// the owner's typed words or by a tool input (an agent's brief too); a tool result sets nothing. Before the first mark
// the epic is the branch's, else none. markOf reads the patterns only and keeps no text.
//
// An agent belongs to one epic only (placeOf), whatever epic is collected, so no two collections count it. stageOf is
// the rule of the token hook (agent-runs.mjs) with `other` for none: the hook is in the guard layer, which this layer
// cannot import and which must run without this one, so the rule stands in both and a test holds them equal.

const BRANCH_EPIC = /(?:^|[\\/-])epic[-/](\d+)(?!\d)/
const MARK = /docs\/epics\/(\d+)-|(?<![A-Za-z])epic-(\d+)(?!\d)|(?<![A-Za-z])story[-/ ]?(\d+)\.\d+/gi
const STORY = /(?<![A-Za-z])story[-/]?(\d+\.\d+)/i
const STORY_LOOSE = /(?<![A-Za-z])story[-/ ]?(\d+\.\d+)/gi
const STORY_LINE = /^[ \t]*Story:[ \t]*(?:story[-/ ]?)?(\d+\.\d+)/im
const STORY_FILE = /(?<![A-Za-z])STORY-(\d+\.\d+)[A-Za-z0-9._-]*\.md(?![A-Za-z0-9])/g
const STORY_PART = /(?:^|[\\/])(\d+\.\d+)(?:-[^\\/]*)?(?:[\\/]|$)/
const FOLDER = /(?<![A-Za-z0-9])epics\/(\d{1,4})-/g
const STAGE_LINE = /^[ \t]*Stage:[ \t]*([A-Za-z][A-Za-z-]*)[ \t]*\r?$/gim
const STAGES = [
  'research', 'stories', 'design-attack', 'tests', 'build', 'merge', 'checks', 'walk', 'security-review',
  'final-review', 'fix', 'fix-review', 'other', 'plan', 'batch-check', 'final', 'release',
]
const TYPE_STAGE = new Map([['sl-builder', 'build'], ['sl-reviewer', 'final-review'], ['sl-walker', 'walk'], ['sl-merger', 'merge']])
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

const all = (pattern, text) => [...text.matchAll(pattern)].map((m) => m[1])
const epicOf = (story) => Number(story.split('.')[0])

/**
 * Where an agent belongs: { epic, story, stories } (a number or null, an id or null, how many different ids its brief
 * names). The story: the brief's `Story:` line, else a `STORY-<id>...md` file it names (the one of the agent's own
 * branch or folder when it names several, else the first), else the branch, else the working folder, else the first
 * loose id; where the brief names an epic folder, only a loose id of such an epic. With no story the epic is the named
 * folder's: the branch's own when it is one of them, else the first.
 */
export function placeOf({ brief, branch, cwd }) {
  const text = brief ?? ''
  const on = branch === 'HEAD' ? '' : branch ?? ''
  const own = STORY.exec(on)?.[1] ?? STORY.exec(cwd ?? '')?.[1] ?? STORY_PART.exec(cwd ?? '')?.[1]
  const files = all(STORY_FILE, text)
  const loose = all(STORY_LOOSE, text)
  const folders = all(FOLDER, text).map(Number)
  const story = STORY_LINE.exec(text)?.[1] ?? (files.includes(own) ? own : files[0]) ?? own
    ?? loose.find((id) => folders.length === 0 || folders.includes(epicOf(id))) ?? null
  const named = folders.includes(branchEpic(on)) ? branchEpic(on) : folders[0] ?? null
  return { epic: story === null ? named : epicOf(story), story, stories: new Set(loose).size }
}

/** The stage of an agent: the hook's rule (see the top), `other` for none. */
export function stageOf(type, brief) {
  const said = all(STAGE_LINE, brief ?? '').map((word) => word.toLowerCase()).find((word) => STAGES.includes(word))
  if (type === 'sl-reviewer' && (said === 'security-review' || said === 'design-attack')) return said
  return TYPE_STAGE.get(type) ?? said ?? 'other'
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
