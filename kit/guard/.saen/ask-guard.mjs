#!/usr/bin/env node
// ask-guard.mjs: a Claude Code PreToolUse hook (matcher `AskUserQuestion`) that lets only the lead session ask the
// owner in pair mode (kit 1.8.3), and in every mode refuses a question the owner already answered in the session
// (kit 1.8.4).
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the core layer's session-roles.mjs, approvals-transcript.mjs and opt-in.mjs beside it,
// loaded only for an AskUserQuestion call. It runs git only to read its common folder, from a list of arguments.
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
// ASKED ONCE (kit 1.8.4), in every mode and after the pair rules above (a refusal of theirs comes first). The main
// session's log (approvals-transcript.mjs mainTranscript of the payload's `transcript_path`, so a subagent's call reads
// its main session's) is read with ownerMessages, with the cache approvals.mjs keeps (`<git common folder>/
// saen-approvals`, offsets only, never text), so a later call reads only what the log gained. A question of
// `tool_input.questions` whose normalise()d text equals the question of an owner's `answer` there is refused:
//   ask-guard: question <k> was answered earlier in this session (<time>); use that answer, or ask what is still open
//   in other words
// k counts from 1, the first answered question of the call; time is the answer's, in UTC. A question asked and not
// answered (dismissed), a typed message, a peer's or a subagent's text, and another session's log are no answer.
// ANY DOUBT PASSES here too: no transcript_path, a log that ownerMessages cannot read (missing, a link, another
// user's), more than MAX_READ (64 MiB) of it not yet read (no cache, or a cache that holds less),
// approvals-transcript.mjs missing or failing, no `questions`. It writes nothing of its own; the cache is
// ownerMessages'.
//
// The hook entry is printed by `node .saen/watchman.mjs hooks --print`.
//
// Exports SYSTEM, askLine(folder), NO_ROLE, askedLine(k, time) and main(args, system), which returns the exit code.
// Importing this file runs nothing.
import { spawnSync } from 'node:child_process'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const MAX_INPUT = 1024 * 1024
const INPUT_MS = 5000
const MAX_FOLDER = 120
const MAX_READ = 64 * 1024 * 1024
const MAX_CACHE = 16 * 1024 * 1024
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

/** The line of a question the owner answered earlier in the session. */
export const askedLine = (k, time) =>
  `ask-guard: question ${k} was answered earlier in this session (${new Date(time).toISOString().slice(0, 19)}Z); ` +
  'use that answer, or ask what is still open in other words'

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
  transcript: () => import(new URL('approvals-transcript.mjs', import.meta.url).href),
  /** `<git common folder>/saen-approvals` of the repo, or null. */
  cacheDir: async (repo) => {
    const { SAFE_GIT, gitEnv } = await import(new URL('opt-in.mjs', import.meta.url).href)
    const ran = spawnSync('git', [...SAFE_GIT, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd: repo, env: gitEnv({ LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' }), stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8', timeout: 3000, shell: false,
    })
    const folder = ran.status === 0 && !ran.error ? ran.stdout.replace(/\n$/, '') : ''
    return folder.startsWith('/') ? join(folder, 'saen-approvals') : null
  },
  uid: () => (typeof process.getuid === 'function' ? process.getuid() : null),
  maxRead: MAX_READ,
})

/** The refusal line of a hook call, or null when it passes. Each check passes on any doubt of its own. */
async function refusal(payload, system) {
  if (payload?.hook_event_name !== 'PreToolUse' || payload.tool_name !== 'AskUserQuestion') return null
  const pair = await pairRefusal(payload, system).catch(() => null)
  return pair ?? (await askedBefore(payload, system).catch(() => null))
}

/** The bytes of the log at `path` that a read would still have to read: its size less the cache's, when it fits. */
function unread(path, file) {
  const log = lstatSync(path)
  try {
    const info = lstatSync(file)
    const held = info.isFile() && info.size <= MAX_CACHE ? JSON.parse(readFileSync(file, 'utf8')) : {}
    const fits = held?.dev === log.dev && held.ino === log.ino && Number.isSafeInteger(held.size)
    return fits && held.size <= log.size ? log.size - held.size : log.size
  } catch {
    return log.size
  }
}

/** ASKED ONCE (see the top of this file): the line, or null. */
async function askedBefore(payload, system) {
  const questions = payload.tool_input?.questions
  if (!Array.isArray(questions) || questions.length === 0) return null
  const t = await system.transcript()
  const path = t.mainTranscript(payload.transcript_path)
  if (path === null) return null
  const cacheDir = await system.cacheDir(system.repo())
  const id = t.sessionOf(path)
  const file = cacheDir === null ? null : join(cacheDir, `${id}.json`)
  if (unread(path, file ?? '') > system.maxRead) return null
  const read = t.ownerMessages(path, { ...t.SYSTEM, uid: system.uid, cacheDir })
  if (read?.ok !== true || !Array.isArray(read.messages)) return null
  const answered = new Map()
  for (const m of read.messages) if (m.kind === 'answer') answered.set(t.normalise(m.question), m.time)
  for (const [i, one] of questions.entries()) {
    const time = typeof one?.question === 'string' ? answered.get(t.normalise(one.question)) : undefined
    if (Number.isFinite(time)) return askedLine(i + 1, time)
  }
  return null
}

/** The pair rules (see the top of this file): the line, or null. */
async function pairRefusal(payload, system) {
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
