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
/** The story id (contract C5): digits, a dot, digits and one optional letter. Every reader of a story id uses it. */
export const STORY_ID = String.raw`\d+\.\d+[a-z]?`
const ID = `(\\d+\\.\\d+[a-z]*)` // STORY_ID plus any more letters, which `idOf` then drops (`17.27ab` is `17.27`)
const STORY = new RegExp(`(?<![A-Za-z])story[-/]?${ID}`, 'i')
const STORY_LOOSE = new RegExp(`(?<![A-Za-z])story[-/ ]?${ID}`, 'gi')
const STORY_LINE = new RegExp(`^[ \\t]*Story:[ \\t]*(?:story[-/ ]?)?${ID}`, 'im')
const STORY_FILE = new RegExp(`(?<![A-Za-z])STORY-${ID}[A-Za-z0-9._-]*\\.md(?![A-Za-z0-9])`, 'gi')
const STORY_PART = new RegExp(`(?:^|[\\\\/])${ID}(?:-[^\\\\/]*)?(?:[\\\\/]|$)`)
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

/** The id of a match: lower case; two or more letters are no letter (`17.27ab` is `17.27`). */
export const idOf = (id) => (id === undefined ? undefined : /[a-z]{2}$/i.test(id) ? id.replace(/[a-z]+$/i, '') : id.toLowerCase())
/** The text without its fenced code blocks (a line of three backticks or tildes opens and closes one). */
export function unfenced(text) {
  let open = false
  return String(text ?? '').split('\n').filter((line) => (/^[ \t]*(```|~~~)/.test(line) ? ((open = !open), false) : !open)).join('\n')
}
const all = (pattern, text) => [...text.matchAll(pattern)].map((m) => m[1])
const ids = (pattern, text) => all(pattern, text).map(idOf)
const epicOf = (story) => Number(story.split('.')[0])

/**
 * Where an agent belongs: { epic, story, stories } (a number or null, an id or null, how many different ids its brief
 * names). The story: the brief's `Story:` line, else a `STORY-<id>...md` file it names (the one of the agent's own
 * branch or folder when it names several, else the first), else the branch, else the working folder, else the first
 * loose id; where the brief names an epic folder, only a loose id of such an epic. With no story the epic is the named
 * folder's: the branch's own when it is one of them, else the first.
 */
export function placeOf({ brief, branch, cwd }) {
  const text = unfenced(brief)
  const on = branch === 'HEAD' ? '' : branch ?? ''
  const own = idOf(STORY.exec(on)?.[1] ?? STORY.exec(cwd ?? '')?.[1] ?? STORY_PART.exec(cwd ?? '')?.[1])
  const files = ids(STORY_FILE, text)
  const loose = ids(STORY_LOOSE, text)
  const folders = all(FOLDER, text).map(Number)
  const story = idOf(STORY_LINE.exec(text)?.[1]) ?? (files.includes(own) ? own : files[0]) ?? own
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
