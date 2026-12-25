/**
 * agent-runs-target.mjs — where the token hook (agent-runs.mjs) puts the line of an agent that stopped in a linked
 * worktree other than the epic tree (kit 1.9.8, story 119.18): the epic tree's log, never a file of that worktree, so
 * a story worktree's `git status` stays empty and the lead's READY finds the build line where it reads it.
 *
 * Part of the process kit (guard layer): identical in every repo, not edited in a repo. agent-runs.mjs loads it by
 * name (its system.load, as it loads usage-lines.mjs) and calls targetLog once; importing it runs nothing. It loads
 * session-roles.mjs (core) through the same system.load for the epic tree, which runs git to list the worktrees; it
 * reads the worktree's `.git` file and writes nothing itself (the folder of the place is made by agent-runs.mjs's own
 * helpers, passed in as system.paths, so the link checks are the hook's).
 *
 * targetLog(repo, system) -> a place { file, folder?, fallback? } (agent-runs.mjs WHERE THE LINE GOES), or null when
 * the line goes where kit 1.9.7 put it: `repo` is no linked worktree (the main worktree, or no git repo), or it is the
 * epic tree itself. repo: the folder that holds the hook's `.saen`; system: agent-runs.mjs's system with `epic` (the
 * line's epic number, or null) and `paths` ({ gitCommon, epicNames, evidenceLog, fallbackLog, kindOf } of
 * agent-runs.mjs).
 *
 * THE RULE. The epic tree is the one session-roles.mjs integrationTree(repo, epic) names (THE EPIC TREE there; the
 * rule is not restated here). A linked worktree whose branch is not that integration branch (a story, fix or driver
 * worktree, or a detached HEAD): the line goes to docs/epics/<the one real folder `<epic>-…`>/_evidence/agent-runs.jsonl
 * of the epic tree. No epic number, no epic tree (none, or more than one worktree on that branch), session-roles.mjs
 * not beside this file, or no such folder in the epic tree: <git common folder>/saen/agent-runs.jsonl (with `epic:
 * null`, as agent-runs.mjs writes a fallback line). Never a file of the worktree the agent stopped in.
 */
import { realpathSync } from 'node:fs'
import { join } from 'node:path'

const realOf = (path) => {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

/** See the top of this file. */
export async function targetLog(repo, system) {
  const { gitCommon, epicNames, evidenceLog, fallbackLog, kindOf } = system.paths
  const common = gitCommon(repo)
  if (common === null || kindOf(join(repo, '.git')) !== 'file') return null // no git repo, or the main worktree
  const fallback = () => ({ file: fallbackLog(common), fallback: true })
  const epic = typeof system.epic === 'string' && /^\d{1,4}$/.test(system.epic) ? system.epic : null
  if (epic === null) return fallback()
  const roles = await system.load('session-roles.mjs')
  let tree = null
  try {
    tree = typeof roles?.integrationTree === 'function' ? roles.integrationTree(repo, epic) : null
  } catch {
    tree = null
  }
  const [here, there] = [realOf(repo), typeof tree === 'string' ? realOf(tree) : null]
  if (there === null) return fallback()
  if (there === here) return null // the epic tree itself: as before
  const fits = epicNames(there).filter((name) => name.startsWith(`${epic}-`))
  const file = fits.length === 1 ? evidenceLog(there, fits[0]) : null
  return file === null ? fallback() : { file, folder: fits[0] }
}
