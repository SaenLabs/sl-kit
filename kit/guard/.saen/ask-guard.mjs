#!/usr/bin/env node
// ask-guard.mjs: a Claude Code PreToolUse hook (matcher `AskUserQuestion`) that lets only the lead session ask the
// owner in pair mode (kit 1.8.3).
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the core layer's session-roles.mjs beside it, loaded only for an AskUserQuestion call.
//
// It reads the hook JSON on stdin. Exit 0 with no output: no decision. Exit 2 with one line on stderr: refused. It
// never prints the question, and no override passes a refusal.
//
// WHO MAY ASK, in pair mode (session-roles.mjs THE MODE), read from the repo whose `.saen/` holds this file, whatever
// the payload's `cwd`. A subagent counts as its main session:
//   - a session opened outside the main worktree never asks, whatever docs/epics/SESSION-ACTIVE.md says, and also when
//     it is missing or in error: the lead is always opened in the main worktree;
//   - the `Worker:` of that file never asks: it writes an escalation and tells the lead;
//   - while a `Lead:` is named, only that lead asks. A session with no role, a former lead or a call whose session is
//     not known is refused, so a worker that releases its role gains nothing;
//   - while no `Lead:` is named, every session of the main worktree but the worker asks.
// ANY DOUBT PASSES, so that a broken file never blocks the owner's questions in the lead (the other pair guards refuse
// on doubt): single mode, a mode that cannot be read, in the main worktree a role file that is missing or in error, a
// repo with no main worktree to open (bare) or whose worktrees cannot be read, session-roles.mjs missing, a payload
// that is not JSON or not PreToolUse, stdin over 1 MiB or not ended within 5 s, a failure here.
//
// The hook entry is printed by `node .saen/watchman.mjs hooks --print`.
//
// Exports SYSTEM, askLine(folder), NO_ROLE and main(args, system), which returns the exit code. Importing this file
// runs nothing.
import { realpathSync } from 'node:fs'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const MAX_INPUT = 1024 * 1024
const INPUT_MS = 5000
const MAX_FOLDER = 120
// control characters, and the marks that hide or reorder text
const UNSAFE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu

/** The worker's line. The folder is escaped, then cut to 120 characters. */
export function askLine(folder) {
  const shown = String(folder).replace(UNSAFE, (c) => `\\u{${c.codePointAt(0).toString(16)}}`).slice(0, MAX_FOLDER)
  return 'ask-guard: in pair mode the worker does not ask the owner. Write the question with node .saen/escalate.mjs ' +
    `add --epic ${shown} ... and send the lead the line it prints.`
}
/** The line of a session with no role while a lead is named. */
export const NO_ROLE =
  'ask-guard: in pair mode only the lead asks the owner; this session has no role. If this is the lead after a ' +
  'clear, claim the lead first (docs/workflow/sessions.md).'

/** Everything this script asks of the system. A test passes its own. */
export const SYSTEM = Object.freeze({
  /** The hook input: a promise of its bytes, or null when stdin is over 1 MiB, fails or does not end within 5 s. */
  stdin: () =>
    new Promise((done) => {
      const chunks = []
      let size = 0
      const timer = setTimeout(() => done(null), INPUT_MS)
      process.stdin.on('error', () => done(null))
      process.stdin.on('data', (chunk) => {
        size += chunk.length
        if (size > MAX_INPUT) done(null)
        else chunks.push(chunk)
      })
      process.stdin.on('end', () => {
        clearTimeout(timer)
        done(Buffer.concat(chunks))
      })
    }),
  err: (text) => process.stderr.write(text),
  /** The repo whose `.saen/` holds this file. */
  repo: () => fileURLToPath(new URL('..', import.meta.url)),
  roles: () => import(new URL('session-roles.mjs', import.meta.url).href),
})

/** The refusal line of a hook call, or null when it passes. */
async function refusal(payload, system) {
  if (payload?.hook_event_name !== 'PreToolUse' || payload.tool_name !== 'AskUserQuestion') return null
  const roles = await system.roles()
  const repo = system.repo()
  if (roles.pairMode(repo) !== 'pair') return null
  const { active, why } = roles.activeRoles(repo)
  const role = roles.roleOf(active, roles.sessionOfHook(payload))
  if (role === 'worker') return askLine(active.worker.epic)
  const main = roles.mainTree(repo)
  if (main.why || main.bare) return null
  if (realpathSync(main.path) !== realpathSync(repo)) return NO_ROLE
  if (why !== null) return null
  return role === 'lead' || active.lead === null ? null : NO_ROLE
}

/** Returns the exit code. A test passes its own system. */
export async function main(args, given = SYSTEM) {
  const system = { ...SYSTEM, ...given }
  try {
    const bytes = await system.stdin()
    if (bytes === null) return 0
    const line = await refusal(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), system)
    if (line === null) return 0
    system.err(`${line}\n`)
    return 2
  } catch {
    return 0 // any doubt passes (see the top of this file)
  }
}

function startedFromFile() {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (startedFromFile()) {
  const code = await main(process.argv.slice(2))
  process.stderr.write('', () => process.exit(code))
}
