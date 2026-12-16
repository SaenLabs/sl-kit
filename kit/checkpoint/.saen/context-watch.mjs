#!/usr/bin/env node
// context-watch.mjs: reminds a session to write its state to files and compact, at a checkpoint (kit 1.9.0).
//
// Part of the process kit (checkpoint layer): identical in every repo, not edited in a repo. It uses Node built-ins
// only. It starts git only to read the current branch (from a list of arguments, never a shell, over 3 s given up).
// Importing it runs nothing; a test imports main, decide and focus. It NEVER blocks: every error is exit 0 with
// nothing printed, and it never starts /compact (no hook can).
//
// Claude Code hook inputs carry no context size. statusline-context.mjs writes it from the status line to
// <state dir>/context/<session id>.json (`{ time, tokens, percent }`, contract C4); this script reads that file. The
// state dir is $SAEN_STATE_DIR, else ~/.saen-kit.
//
//   PostToolUse (matcher Bash|AskUserQuestion)   the reminder, below
//   PreCompact                                    the focus for the summary, below
//
// THE REMINDER is given, as the extra context of the event, only when ALL hold:
//   - the C4 file of THIS session (named by the hook's session_id; another session's file is never read) is a plain
//     file, 4 KiB at most, written within the last 10 minutes, and shows a whole number of tokens from the repo's
//     `context.remindAt` to 100,000,000 (text, 1e12 or anything else: silent). `context.remindAt` is read from
//     .saen/process.json at HEAD of the repo of the hook's cwd, only at a checkpoint (git, 3 s at most); a whole number
//     from 1000 to 10,000,000, else 500,000;
//   - the call just made was a checkpoint: a Bash `git merge` at the start of a command that SUCCEEDED (the result
//     shows `Merge made by`, `Fast-forward` or `Updating a..b`, and no conflict) while the folder it ran in (the hook's
//     cwd, or its `git -C <path>` folders taken from there; a quoted -C path is not followed: no checkpoint) is on an
//     integration branch (`feature/epic-*`); a Bash `gh pr create` whose result shows a `/pull/<n>` link; or an
//     answered AskUserQuestion that is an approval question (a question or header saying approve, approval, sign off,
//     go ahead or `ready to <verb>`). A command that only prints the words (an echo) is not one: the words must be at
//     the start of a command outside quotes, and the result must show the merge. A merge with conflicts, any other
//     call, a count below `context.remindAt`, a file that is missing or old: no reminder;
//   - the call was the lead's: a call from inside a subagent (the payload has an `agent_id`, as the hooks reference
//     gives it there) is never reminded; its checkpoint is kept (<state dir>/context/<session id>.pending, mode 0600,
//     its key and time) and the reminder goes to the lead at the lead's next call this hook sees, within 2 hours, as if
//     that call were the checkpoint; the pending mark is then removed;
//   - this checkpoint was not reminded already: the key (the tool_use_id, else a hash of the command and result) is
//     kept in <state dir>/context/<session id>.reminded (mode 0600; the last key only), so a second run of the hook
//     for one call is silent, and 50 merges in a row give one reminder each.
// The words: `Context is at <n>k tokens. This is a checkpoint: write the state to the epic's files (README status,
// HANDOFF, BATCHES rulings), then run /compact.`, printed as {"hookSpecificOutput":{"hookEventName":"PostToolUse",
// "additionalContext":"<words>"}}.
//
// THE FOCUS (PreCompact): Claude Code uses the hook's stdout as instructions for the compaction summary (checked
// against the hooks reference, https://code.claude.com/docs/en/hooks, 2026-12-15: "stdout as instructions for the
// compaction summary", 10,000 characters at most; it has no JSON form for this). The text names, from the epic folder
// of the repo the session is in (the newest folder of docs/epics/ that holds a README.md, BATCHES.md or HANDOFF.md,
// folders starting with `_` left out): the epic, the batch (the first `batch <n>` line of its HANDOFF.md or README.md),
// the open stories (story files whose Status is not Done, Merged, Released or Complete), the files that hold the state
// (README.md, HANDOFF.md, BATCHES.md, STATUS.md, where they exist) and the last ruling (the last `R<n>` ruling line of
// BATCHES.md). It prints nothing when no epic folder is found.
//
// THE HOOK ENTRIES are rows of HOOKS in watchman-rules.mjs, added by `node .saen/hooks.mjs add` (R1).
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

export const MIN_TOKENS = 500_000
const MAX_TOKENS = 100_000_000
const FRESH_MS = 10 * 60_000
const MAX_INPUT = 4 * 1024 * 1024
const MAX_FILE = 1024 * 1024
const INPUT_MS = 5000
const GIT_MS = 3000
const SESSION = /^[A-Za-z0-9_-]{1,128}$/
const INTEGRATION = /^feature\/epic-/
const MERGED = /Merge made by|^Fast-forward\s*$|^Updating [0-9a-f]+\.\.[0-9a-f]+/m
const CONFLICT = /CONFLICT|Automatic merge failed|fix conflicts/i
const APPROVAL = /\b(?:approv\w*|sign[- ]off|go ahead|ready to \w+)/i
const PENDING_MS = 2 * 60 * 60_000
const OVER = /^(?:Done|Merged|Released|Complete|Completed)\b/i

/** The state folder: $SAEN_STATE_DIR (a full path), else .saen-kit in the home of the user record. */
export function stateDir(env = process.env) {
  const given = env.SAEN_STATE_DIR
  return given !== undefined && given.startsWith('/') ? given : join(userInfo().homedir, '.saen-kit')
}

/** The first `max` bytes of a plain file (never a link) as text; null when absent, not plain or unreadable. */
function readPlain(path, max) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    if (!fstatSync(fd).isFile()) return null
    const buffer = Buffer.alloc(max)
    return buffer.subarray(0, readSync(fd, buffer, 0, max, 0)).toString('utf8')
  } catch { return null } finally { if (fd !== undefined) closeSync(fd) }
}

/** The tokens of this session's C4 file when it is fresh, sane and at least `min`, else null. */
export function tokensOf(base, session, nowMs, min = MIN_TOKENS) {
  const text = readPlain(join(base, 'context', `${session}.json`), 4096)
  let value
  try { value = JSON.parse(text) } catch { return null }
  const { time, tokens } = value ?? {}
  if (!Number.isFinite(time) || nowMs - time > FRESH_MS || time - nowMs > 60_000) return null
  return Number.isInteger(tokens) && tokens >= min && tokens <= MAX_TOKENS ? tokens : null
}

/** The commands of a Bash line that run at the start of a command: quotes emptied, split at ; & | and newlines. */
function starts(command) {
  const bare = String(command).replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""')
  return bare.split(/&&|\|\||[;&|\n]/).map((part) => part.trim().replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, ''))
}
const GIT_MERGE = /^git((?:\s+(?:-C\s+\S+|-c\s+\S+|--no-pager))*)\s+merge(?:\s|$)/

/** The folder a `git [options] merge` part runs in: the cwd, then each -C path from there; null for a quoted path. */
function mergeFolder(part, cwd) {
  const paths = [...GIT_MERGE.exec(part)[1].matchAll(/-C\s+(\S+)/g)].map((m) => m[1])
  if (paths.includes('""') || typeof cwd !== 'string' || !cwd.startsWith('/')) return null
  return paths.reduce((at, path) => resolve(at, path), cwd)
}
const GH_PR = /^gh\s+pr\s+create(?:\s|$)/

const textOf = (response) => {
  if (typeof response === 'string') return response
  if (response === null || typeof response !== 'object') return ''
  return [response.stdout, response.stderr, response.output].filter((one) => typeof one === 'string').join('\n')
}

/** The branch of a folder, or '' (git over 3 s, or not a repo, is ''). */
function branchOf(cwd) {
  if (typeof cwd !== 'string' || !cwd.startsWith('/')) return ''
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  const result = spawnSync('git', ['-c', 'safe.bareRepository=explicit', 'rev-parse', '--abbrev-ref', 'HEAD'], {
    cwd, env: { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }, stdio: ['ignore', 'pipe', 'ignore'],
    timeout: GIT_MS, encoding: 'utf8',
  })
  return result.status === 0 ? result.stdout.trim() : ''
}

/** Whether the PostToolUse payload is a checkpoint; `branch` reads the branch (a test passes its own). */
export function isCheckpoint(payload, branch = branchOf) {
  const name = payload?.tool_name
  if (name === 'AskUserQuestion') {
    const answer = payload.tool_response
    const asked = Array.isArray(payload.tool_input?.questions) ? payload.tool_input.questions : []
    if (!asked.some((one) => APPROVAL.test(`${one?.question ?? ''} ${one?.header ?? ''}`))) return false
    return typeof answer === 'string' ? answer.trim() !== '' : answer !== null && typeof answer === 'object' && Object.keys(answer).length > 0
  }
  if (name !== 'Bash') return false
  const command = payload.tool_input?.command
  if (typeof command !== 'string') return false
  const result = textOf(payload.tool_response)
  const parts = starts(command)
  const merge = parts.find((part) => GIT_MERGE.test(part))
  if (merge !== undefined) {
    const folder = mergeFolder(merge, payload.cwd)
    return MERGED.test(result) && !CONFLICT.test(result) && folder !== null && INTEGRATION.test(branch(folder))
  }
  return parts.some((part) => GH_PR.test(part)) && /\/pull\/\d+/.test(result)
}

/** The reminder words for a token count. */
export const words = (tokens) =>
  `Context is at ${Math.round(tokens / 1000)}k tokens. This is a checkpoint: write the state to the epic's files ` +
  '(README status, HANDOFF, BATCHES rulings), then run /compact.'

/** The key of one checkpoint: its tool_use_id, else a hash of the command and the result. */
const keyOf = (payload) => (typeof payload.tool_use_id === 'string' && payload.tool_use_id !== '' ? payload.tool_use_id
  : createHash('sha256').update(JSON.stringify([payload.tool_input, payload.tool_response])).digest('hex'))

/** true when this key was the last one reminded; records it otherwise (false when it could not be kept: silent then). */
function alreadyOrRecord(base, session, key) {
  const dir = join(base, 'context')
  const path = join(dir, `${session}.reminded`)
  try {
    if (lstatSync(dir).isSymbolicLink() || lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return true
    if (readPlain(path, 512)?.trim() === key) return true
    const temp = `${path}.${process.pid}.tmp`
    writeFileSync(temp, key, { mode: 0o600, flag: 'w' })
    chmodSync(temp, 0o600)
    renameSync(temp, path)
    return false
  } catch { return true }
}

/** `context.remindAt` of the repo of `cwd`, read at HEAD; 500,000 when it is not set, not readable or out of range. */
export function remindAtOf(cwd) {
  if (typeof cwd !== 'string' || !cwd.startsWith('/')) return MIN_TOKENS
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  const result = spawnSync('git', ['-c', 'safe.bareRepository=explicit', 'show', 'HEAD:.saen/process.json'], {
    cwd, env: { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }, stdio: ['ignore', 'pipe', 'ignore'],
    timeout: GIT_MS, encoding: 'utf8', maxBuffer: MAX_FILE,
  })
  let value
  try { value = result.status === 0 ? JSON.parse(result.stdout)?.context?.remindAt : undefined } catch { value = undefined }
  return Number.isInteger(value) && value >= 1000 && value <= 10_000_000 ? value : MIN_TOKENS
}

/** The pending mark a subagent's checkpoint left: its key when under 2 hours old, else null; removed when `take`. */
function pendingOf(base, session, nowMs, take) {
  const path = join(base, 'context', `${session}.pending`)
  let mark
  try { mark = JSON.parse(readPlain(path, 1024)) } catch { mark = null }
  if (take && mark !== null) { try { unlinkSync(path) } catch { /* gone already */ } }
  return typeof mark?.key === 'string' && Number.isFinite(mark.time) && nowMs - mark.time <= PENDING_MS && mark.time - nowMs <= 60_000 ? mark.key : null
}

/** Keeps a subagent's checkpoint for the lead (silent when it cannot be kept). */
function markPending(base, session, key, nowMs) {
  const dir = join(base, 'context')
  const path = join(dir, `${session}.pending`)
  try {
    if (lstatSync(dir).isSymbolicLink() || lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return
    const temp = `${path}.${process.pid}.tmp`
    writeFileSync(temp, JSON.stringify({ key, time: nowMs }), { mode: 0o600, flag: 'w' })
    chmodSync(temp, 0o600)
    renameSync(temp, path)
  } catch { /* never block */ }
}

/** The reminder text for a PostToolUse payload, or null. `nowMs`, `branch` and `remindAt` are for tests. */
export function decide(payload, env = process.env, nowMs = Date.now(), branch = branchOf, remindAt = remindAtOf) {
  const session = payload?.session_id
  if (payload?.hook_event_name !== 'PostToolUse' || typeof session !== 'string' || !SESSION.test(session)) return null
  const base = stateDir(env)
  const own = isCheckpoint(payload, branch)
  if (typeof payload.agent_id === 'string' && payload.agent_id !== '') return (own && markPending(base, session, keyOf(payload), nowMs), null)
  const pending = pendingOf(base, session, nowMs, true)
  const key = own ? keyOf(payload) : pending
  const tokens = key === null ? null : tokensOf(base, session, nowMs, 1000)
  if (tokens === null || tokens < remindAt(payload.cwd)) return null
  if (alreadyOrRecord(base, session, key)) return null
  return words(tokens)
}

// ── the focus ──

const clip = (text, n = 200) => String(text).replace(/[^\x20-\x7E]/g, ' ').trim().slice(0, n)

/** The text of the focus for the epic folder `dir` (its name is the epic), or null. */
export function focus(dir, name) {
  const read = (file) => readPlain(join(dir, file), MAX_FILE) ?? ''
  const held = ['README.md', 'HANDOFF.md', 'BATCHES.md', 'STATUS.md'].filter((file) => readPlain(join(dir, file), 1) !== null)
  const batch = [read('HANDOFF.md'), read('README.md')].flatMap((text) => text.split('\n')).find((line) => /\bbatch\s+\d+/i.test(line))
  let open = []
  try {
    open = readdirSync(join(dir, 'stories')).filter((f) => /^STORY-[\w.-]+\.md$/.test(f)).sort().slice(0, 200).filter((file) => {
      const status = /^\*\*Status\*\*:\s*(.+)$/m.exec(readPlain(join(dir, 'stories', file), 16 * 1024) ?? '')?.[1] ?? ''
      return !OVER.test(status.trim())
    }).map((file) => file.replace(/^STORY-/, '').replace(/\.md$/, ''))
  } catch { /* no stories folder */ }
  const ruling = read('BATCHES.md').split('\n').filter((line) => /^[-*]\s+\*\*R\d+/.test(line)).at(-1)
  return [
    `Compaction focus: keep what is needed to carry on the epic "${clip(name, 100)}" after the summary.`,
    `Batch: ${batch === undefined ? 'not stated' : clip(batch)}`,
    `Open stories: ${open.length === 0 ? 'none found' : clip(open.join(', '), 600)}`,
    `Files that hold the state (read them again after compacting): ${held.length === 0 ? 'none' : held.map((f) => `docs/epics/${clip(name, 100)}/${f}`).join(', ')}`,
    `Last ruling: ${ruling === undefined ? 'none found' : clip(ruling)}`,
  ].join('\n')
}

/** The newest epic folder under `top`/docs/epics (not starting with `_`) that holds a state file, or null. */
export function epicFolder(top) {
  const root = join(top, 'docs', 'epics')
  try {
    return readdirSync(root).filter((name) => /^[A-Za-z0-9][\w.-]{0,99}$/.test(name)).map((name) => {
      const dir = join(root, name)
      const stat = lstatSync(dir)
      const has = ['README.md', 'BATCHES.md', 'HANDOFF.md'].some((f) => readPlain(join(dir, f), 1) !== null)
      return stat.isDirectory() && has ? { name, dir, time: stat.mtimeMs } : null
    }).filter(Boolean).sort((a, b) => b.time - a.time || (a.name < b.name ? 1 : -1))[0] ?? null
  } catch { return null }
}

/** The repo top of a folder (git), or ''. */
function topOf(cwd) {
  if (typeof cwd !== 'string' || !cwd.startsWith('/')) return ''
  const result = spawnSync('git', ['-c', 'safe.bareRepository=explicit', 'rev-parse', '--show-toplevel'], {
    cwd, stdio: ['ignore', 'pipe', 'ignore'], timeout: GIT_MS, encoding: 'utf8',
  })
  return result.status === 0 ? result.stdout.trim() : ''
}

async function readStdin() {
  const chunks = []
  let size = 0
  const timer = new Promise((done) => setTimeout(() => done(null), INPUT_MS).unref())
  const reading = (async () => {
    for await (const chunk of process.stdin) {
      size += chunk.length
      if (size > MAX_INPUT) return ''
      chunks.push(chunk)
    }
    return Buffer.concat(chunks).toString('utf8')
  })()
  return (await Promise.race([reading, timer])) ?? ''
}

/** The whole hook: reads the event, prints the reminder or the focus. Always returns 0. */
export async function main(input = readStdin, out = (text) => process.stdout.write(text), env = process.env) {
  try {
    const payload = JSON.parse(await input())
    if (payload?.hook_event_name === 'PostToolUse') {
      const text = decide(payload, env)
      if (text !== null) out(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: text } })}\n`)
    } else if (payload?.hook_event_name === 'PreCompact') {
      const top = topOf(payload.cwd)
      const epic = top === '' ? null : epicFolder(top)
      if (epic !== null) out(`${focus(epic.dir, epic.name)}\n`)
    }
  } catch { /* never block */ }
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main()
}
