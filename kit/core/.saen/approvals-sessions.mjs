// approvals-sessions.mjs: in pair mode, whose session log may hold the owner's approval (approvals-transcript.mjs).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and session-roles.mjs, and it changes nothing. Importing it runs nothing.
// approvals-transcript.mjs waits for this file while it loads, so this file must never import that one.
//
// THE RULES (settings `sessions.mode: "pair"`, read by session-roles.mjs from the default refs; "single" has none):
//   - the mode and the role file are those of the repo gate() was called for (`tsys.top`), never of the current folder;
//     a mode that cannot be read is settings in error, never "single";
//   - each dated record names one session, ` (session <id>)`; a record with two such parts names none;
//   - the worker's session never counts as the owner, and this is tested before every other role; the caller's own
//     session counts only when the caller is the lead or a former lead;
//   - any other session must be the `Lead:` or a `Former lead:` of SESSION-ACTIVE. An owner message of a former lead
//     counts only when it is timed before that line's `Until:`;
//   - a role file in error, or one that cannot be read, refuses every dated record;
//   - the log is the one session-roles.mjs findSessionLog finds in the project folder of this repo's main worktree: the
//     lead is opened there, and the worker never is, so a role file that names the worker the lead approves nothing.
// `tsys.sessions`, the groups approvals.mjs read with its settings, spares readMode's git in single mode.
// THE WORKER (kit 1.8.4): pairOf sets `tsys.worker` true when the caller's session is the role file's worker, so the
// refusal it is given points to escalate.mjs and never says to show the owner (approvals-mockups.mjs refusalLines).
// The checks of the records (not of the log) also run when no log is read (`words: false`).
//
// Exports: pairOf(tsys, transcriptPath) -> null in single mode, { error } or { stateOf(title, record), logOf(id),
// untilOf(id) }; pairVerdict(keys, states, titles, tsys) -> the refusal when a record breaks a pair rule, else null.
import { activeRoles, findSessionLog, modeOf, readMode, sessionOfHook, SYSTEM } from './session-roles.mjs'

const PAIR = 'pair mode: '
const WORKER = `${PAIR}the worker's log never counts as the owner`

/** True when the README holds a `title` record with two session parts after its words. */
const twoSessions = (readme, title) => readme.split('\n').some((line) =>
  line.startsWith(`- **${title}**:`) && line.slice(line.lastIndexOf('"') + 1).split('(session ').length > 2)

/** The pair rules of the repo `tsys.top` for this caller (THE RULES above). */
export function pairOf(tsys, transcriptPath) {
  if (tsys.sessions && modeOf(tsys.sessions) === 'single') return null
  const { mode, why: error } = readMode(tsys.top)
  if (mode === 'single') return null
  if (mode !== 'pair') return { error }
  const system = { uid: tsys.uid ?? SYSTEM.uid, home: tsys.home ?? SYSTEM.home }
  const { active, why } = activeRoles(tsys.top, system)
  const { lead, formerLeads, worker } = active
  const caller = sessionOfHook({ transcript_path: transcriptPath })
  tsys.worker = why === null && caller !== null && caller === worker?.id
  const former = (id) => formerLeads.find((f) => f.id === id)
  const stateOf = (title, { session }) => {
    if (why !== null) return `${PAIR}${why}`
    if (!session || twoSessions(tsys.found.readme, title)) {
      return `${PAIR}the ${title} record names no session; add (session <the lead's id>)`
    }
    if (session === worker?.id) return WORKER
    if (session === lead?.id) return null
    if (former(session)) return null
    return session === caller ? WORKER : `${PAIR}session ${session.slice(0, 8)} is not a lead session`
  }
  const logOf = (id) => {
    const log = findSessionLog(id, tsys.top, system)
    return log.why || log.main ? log : { why: 'it is not a session of the main worktree, where the lead is opened' }
  }
  return {
    stateOf,
    logOf,
    untilOf: (id) => (former(id) ? Date.parse(former(id).until) : null),
  }
}

/** The refusal when a state is a pair line: those lines stand alone, once each, beside the other records' lines. */
export function pairVerdict(keys, states, titles, tsys) {
  const open = keys.filter((key) => states[key])
  if (!open.some((key) => states[key].startsWith(PAIR))) return null
  const line = (key) => `approvals: ${states[key].startsWith(PAIR) ? '' : `${titles[key]}: `}${states[key]}`
  return {
    allowed: false,
    epic: tsys.found.folder,
    first: open[0],
    noScreens: tsys.screens.every((s) => s.has === false),
    worker: tsys.worker === true,
    lines: [...new Set(open.map(line))],
  }
}
