#!/usr/bin/env node
/**
 * agent-runs.mjs — a Claude Code hook that appends one line to the token log when a subagent stops (SubagentStop) and
 * when the main session ends (SessionEnd): the model, the tokens, the minutes, the story and the stage, read from the
 * transcript. The release report (release-report.mjs) reads the log; model-check.mjs reads the models in it.
 *
 * Part of the process kit (guard layer): identical in every repo, not edited in a repo. It uses Node built-ins only,
 * never starts a process, reads one transcript and appends one line to one log. It runs as the hook only when node
 * starts it from its file; importing it runs nothing (a test imports main and SYSTEM and passes its own system).
 *
 * IT NEVER FAILS THE AGENT. It exits 0 in every case and prints nothing on stdout: no stdin, bad JSON, no or an
 * unreadable transcript, a transcript with no assistant line, a field missing or of the wrong type, a write that
 * fails, an error thrown anywhere. When it could not log, it says so in one line on stderr, `agent-runs: <why>;
 * nothing was logged`. It writes what it can read: a count it cannot read is 0, a model it cannot read is null.
 *
 * THE INPUT (the hook JSON on stdin, at most 1 MiB, read for at most 5 s). SubagentStop: agent_id, agent_type,
 * agent_transcript_path (the subagent's own transcript, not transcript_path, which is the main session's). SessionEnd:
 * session_id, transcript_path, reason (clear, resume, logout, prompt_input_exit or other; not read). Any other
 * hook_event_name: nothing, exit 0. An id or a type that is missing or not a text is `unknown`; the type of one of
 * Claude Code's own internal agents (prompt suggestions, side questions) may be the empty text, and is kept.
 *
 * THE LINE (one JSON object, one line):
 *   {time, agentId, agentType, stage, story?, branch?, model, inTokens, outTokens, cacheRead, cacheWrite, minutes,
 *    start?, end?}
 *   time      the hook's own time, ISO.   agentId  agent_id, or session_id for the main session.
 *   agentType agent_type, or `main` for the main session.
 *   stage     SubagentStop: from the agent type: sl-builder build, sl-reviewer final-review, sl-walker walk, sl-merger
 *             merge; for another type from a `Stage: <stage>` line of the agent's first user message, when it is one
 *             of the release report's stages or design-attack (R46), or (kit 1.8.2) plan, batch-check, final or
 *             release; for sl-reviewer such a line also gives security-review (R26) or design-attack (R46).
 *             Otherwise null. SessionEnd: null.
 *   model     the last assistant message's `model` (a `<synthetic>` one, which Claude Code writes for an interrupted
 *             turn, is not a model), or null. branch: the last `gitBranch` of the transcript; left out when none.
 *   inTokens, outTokens, cacheRead, cacheWrite   the sums of the assistant messages' usage: input_tokens,
 *             output_tokens, cache_read_input_tokens, cache_creation_input_tokens. A message that Claude Code wrote on
 *             several lines (one per content block, the same id) counts once, with the largest figure of each kind
 *             among its lines, as release-report.mjs counts a session; a line with no id counts as is.
 *   minutes   the last minus the first `timestamp` of the transcript, one decimal, never below 0.
 *   start, end  (kit 1.8.2) the first and the last `timestamp` of the transcript, ISO; both left out when the
 *             transcript has none. usage.mjs prints them per stage and per story.
 *   story     the first <digits>.<digits> that follows `story` or `STORY` (any case, then `-`, `/` or nothing, and not
 *             inside a longer word) in the branch, else in the last `cwd`; else a path part of the cwd that is
 *             <digits>.<digits>, alone or followed by `-` and more (the kit's worktrees are named by the story id).
 *             Neither: the key is left out.
 *
 * WHERE THE LINE GOES. <repo> is the folder that holds this script's `.saen` (as session-guard.mjs does). The epic is
 * the part before the dot of the story, else <n> of a branch `feature/epic-<n>-…` or `epic-<n>/…`. When
 * <repo>/docs/epics holds exactly one real folder (not a link) named `<n>-…`, the line goes to its
 * `_evidence/agent-runs.jsonl` (`_evidence` is made 0755 when absent; a link there is not used). Otherwise it goes to
 * <repo>/.saen/agent-runs.jsonl. One appendFileSync call writes the one line; the file is created 0600. A log file
 * that is a link or not a plain file is not written. The transcript is read line by line, the first 512 MiB of it, a
 * line of at most 64 MiB; a line that is not JSON is skipped; a transcript that is a link is not read.
 *
 * TURNING IT ON. The kit never edits Claude settings. The owner adds these two entries to `hooks` in the user-level
 * Claude settings (`~/.claude/settings.json`), keeping what is there. They run the hook only where the session's
 * project has `.saen/agent-runs.mjs`, and do nothing (exit 0, no output) elsewhere. Until they are added the hook
 * never runs; release-report.mjs check fails while they are missing (R18). `watchman.mjs hooks --print` prints them.
 *
 *   "SubagentStop": [{ "hooks": [{ "type": "command", "command": RUNS, "timeout": 30 }] }],
 *   "SessionEnd":   [{ "hooks": [{ "type": "command", "command": RUNS, "timeout": 30 }] }]
 *
 *   where RUNS is the text
 *   "d=\"${CLAUDE_PROJECT_DIR:-$PWD}\"; test -f \"$d/.saen/agent-runs.mjs\" || exit 0; exec node \"$d/.saen/agent-runs.mjs\""
 *
 *   built as the GUARD text of session-guard.mjs is: $CLAUDE_PROJECT_DIR, or the hook's working directory when that is
 *   unset or empty. The timeout matters for SessionEnd: its default budget is 1.5 s, and a per-hook timeout raises it
 *   (to the highest one in the settings files, up to 60 s).
 *
 * WHAT IS CHECKED, AND WHAT IS NOT. Checked against the Claude Code hooks reference (code.claude.com/docs/en/hooks) on
 * 2026-12-08: SubagentStop input is the common fields plus stop_hook_active, agent_id, agent_type,
 * agent_transcript_path and last_assistant_message (agent_type may be empty for internal agents); SessionEnd input is
 * the common fields plus reason, and it has no decision control.
 *
 * The transcript format is Claude Code's own, read on this machine (2026-12-08, Claude Code 2.1.332), not a
 * documented contract: the fields used (type, timestamp, cwd, gitBranch, message.id, message.model, message.usage)
 * can change with any release, and a change reads as zeros and null, never as a failure. The transcript is written
 * asynchronously, so a hook may miss its last lines. A SessionEnd run was not yet seen on this machine: it is untested
 * against a real session end until the batch 1 merge records one real line. A resumed session may be logged again
 * with its earlier turns. Nothing here knows what a token costs.
 */
import { appendFileSync, chmodSync, closeSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { StringDecoder } from 'node:string_decoder'
import { fileURLToPath } from 'node:url'

const MIB = 1024 * 1024
const LIMITS = Object.freeze({ input: MIB, inputMs: 5000, transcript: 512 * MIB, line: 64 * MIB })
const MAX_TEXT = 200
const STAGES = [
  'research', 'stories', 'design-attack', 'tests', 'build', 'merge', 'checks', 'walk', 'security-review',
  'final-review', 'fix', 'fix-review', 'other', 'plan', 'batch-check', 'final', 'release',
]
const TYPE_STAGE = new Map([['sl-builder', 'build'], ['sl-reviewer', 'final-review'], ['sl-walker', 'walk'], ['sl-merger', 'merge']])
const STORY = /(?<![A-Za-z])story[-/]?(\d+\.\d+)/i
const STORY_PART = /(?:^|[\\/])(\d+\.\d+)(?:-[^\\/]*)?(?:[\\/]|$)/
const EPIC_BRANCH = /^(?:feature\/epic-(\d+)-|epic-(\d+)\/)/
const STAGE_LINE = /^[ \t]*Stage:[ \t]*([A-Za-z][A-Za-z-]*)[ \t]*\r?$/gim

// ── the system ──

/** Everything this script asks of the system. A test passes its own to main. */
export const SYSTEM = Object.freeze({
  root: resolve(fileURLToPath(new URL('..', import.meta.url))),
  limits: LIMITS,
  now: () => Date.now(),
  /** The hook JSON as text, or null when it is over the limit, not ended in time or cannot be read. */
  readInput: (limits) =>
    new Promise((done) => {
      const chunks = []
      let size = 0
      let over = false
      const end = (value) => {
        clearTimeout(timer)
        process.stdin.removeAllListeners()
        process.stdin.on('error', () => {})
        process.stdin.destroy()
        done(value)
      }
      const timer = setTimeout(() => end(null), limits.inputMs)
      process.stdin.on('error', () => end(null))
      process.stdin.on('data', (chunk) => {
        size += chunk.length
        if (size > limits.input) over = true
        else chunks.push(chunk)
      })
      process.stdin.on('end', () => end(over ? null : Buffer.concat(chunks).toString('utf8')))
    }),
  err: (text) => process.stderr.write(text),
  appendFile: (path, text) => appendFileSync(path, text, { mode: 0o600 }),
})

// ── small helpers ──

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 0)
const text = (value, fallback) => (typeof value === 'string' ? value.slice(0, MAX_TEXT) : fallback)
/** Text for one line on stderr: control and direction characters replaced. */
const printable = (value) => String(value).replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, '?').slice(0, 200)

/** 'folder', 'file', 'link', 'other' or 'absent' for a path (lstat: a link is never followed). */
function kindOf(path) {
  try {
    const info = lstatSync(path)
    return info.isSymbolicLink() ? 'link' : info.isDirectory() ? 'folder' : info.isFile() ? 'file' : 'other'
  } catch {
    return 'absent'
  }
}

/** Says why nothing was logged, in one line on stderr; never throws. */
function say(system, why) {
  try {
    system.err(`agent-runs: ${printable(why)}\n`)
  } catch {
    // stderr is gone: nothing more to do
  }
}

// ── the transcript ──

const zeros = () => [0, 0, 0, 0]

function newFacts() {
  return { byId: new Map(), loose: zeros(), model: null, branch: null, cwd: null, first: null, last: null, brief: null }
}

/** The text of a message's content: the text, or the text parts joined by a newline. */
function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter((part) => isObject(part) && part.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('\n')
}

/** Adds what one transcript line says to `facts`. */
function take(facts, value) {
  if (!isObject(value)) return
  const time = typeof value.timestamp === 'string' ? Date.parse(value.timestamp) : Number.NaN
  if (Number.isFinite(time)) {
    if (facts.first === null) facts.first = time
    facts.last = time
  }
  if (typeof value.gitBranch === 'string' && value.gitBranch !== '') facts.branch = value.gitBranch
  if (typeof value.cwd === 'string' && value.cwd !== '') facts.cwd = value.cwd
  const message = isObject(value.message) ? value.message : null
  if (value.type === 'user' && facts.brief === null) facts.brief = message === null ? '' : textOf(message.content)
  if (value.type !== 'assistant' || message === null) return
  if (typeof message.model === 'string' && message.model !== '' && message.model !== '<synthetic>') facts.model = message.model
  const usage = isObject(message.usage) ? message.usage : {}
  const tokens = [usage.input_tokens, usage.output_tokens, usage.cache_read_input_tokens, usage.cache_creation_input_tokens].map(count)
  if (typeof message.id === 'string' && message.id !== '') {
    const seen = facts.byId.get(message.id) // the largest figure of each kind among the lines of one message
    facts.byId.set(message.id, seen === undefined ? tokens : tokens.map((n, i) => Math.max(n, seen[i])))
  }
  else tokens.forEach((n, i) => (facts.loose[i] += n))
}

/** The facts of the transcript at `path` (a plain file), or null when it cannot be read; `cut` when it was too long. */
function readTranscript(path, limits) {
  let fd
  try {
    const info = lstatSync(path)
    if (!info.isFile()) return null
    fd = openSync(path, 'r')
    const facts = newFacts()
    const decoder = new StringDecoder('utf8')
    const buffer = Buffer.alloc(MIB)
    const total = Math.min(info.size, limits.transcript)
    const feed = (line) => {
      if (line === '' || line.length > limits.line) return
      let value
      try {
        value = JSON.parse(line)
      } catch {
        return // not JSON, or a line still being written
      }
      take(facts, value)
    }
    let position = 0
    let rest = ''
    let skipping = false // inside a line over the limit, up to its end
    while (position < total) {
      const read = readSync(fd, buffer, 0, Math.min(buffer.length, total - position), position)
      if (read === 0) break
      position += read
      let chunk = decoder.write(buffer.subarray(0, read))
      if (skipping) {
        const at = chunk.indexOf('\n')
        if (at === -1) continue
        chunk = chunk.slice(at + 1)
        skipping = false
      }
      const parts = (rest + chunk).split('\n')
      rest = parts.pop()
      for (const line of parts) feed(line)
      if (rest.length > limits.line) {
        rest = ''
        skipping = true
      }
    }
    if (info.size <= limits.transcript) feed(rest + decoder.end())
    return { facts, cut: info.size > limits.transcript }
  } catch {
    return null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

// ── the line ──

/** The story id found in the branch, else the cwd, or null. */
function storyOf(branch, cwd) {
  return STORY.exec(branch ?? '')?.[1] ?? STORY.exec(cwd ?? '')?.[1] ?? STORY_PART.exec(cwd ?? '')?.[1] ?? null
}

/** The epic number from the story, else the branch, or null. */
function epicOf(story, branch) {
  if (story !== null) return story.split('.')[0]
  const found = EPIC_BRANCH.exec(branch ?? '')
  return found === null ? null : (found[1] ?? found[2])
}

/** The stage: the type's own (R26), else the first known `Stage:` line of the brief; sl-reviewer may be refined. */
function stageOf(agentType, brief) {
  let fromBrief = null
  for (const match of (brief ?? '').matchAll(STAGE_LINE)) {
    const stage = match[1].toLowerCase()
    if (STAGES.includes(stage)) {
      fromBrief = stage
      break
    }
  }
  if (agentType === 'sl-reviewer' && (fromBrief === 'security-review' || fromBrief === 'design-attack')) return fromBrief
  return TYPE_STAGE.get(agentType) ?? fromBrief
}

const isoOf = (time) => new Date(time).toISOString()

/** The line to write, from the facts of a transcript. */
function lineOf(facts, who, now) {
  const story = storyOf(facts.branch, facts.cwd)
  const sums = zeros()
  for (const tokens of [facts.loose, ...facts.byId.values()]) tokens.forEach((n, i) => (sums[i] += n))
  const minutes = facts.first === null ? 0 : Math.max(0, Math.round((facts.last - facts.first) / 6000) / 10)
  return {
    time: new Date(now).toISOString(),
    agentId: who.agentId,
    agentType: who.agentType,
    stage: who.main ? null : stageOf(who.agentType, facts.brief),
    ...(story === null ? {} : { story }),
    ...(facts.branch === null ? {} : { branch: text(facts.branch, null) }),
    model: facts.model === null ? null : text(facts.model, null),
    inTokens: sums[0],
    outTokens: sums[1],
    cacheRead: sums[2],
    cacheWrite: sums[3],
    minutes,
    ...(facts.first === null ? {} : { start: isoOf(facts.first), end: isoOf(facts.last) }),
    epic: epicOf(story, facts.branch), // taken out before the line is written
  }
}

// ── where it goes ──

/** The log file for `epic`: the epic folder's _evidence log, or the repo's own, as WHERE THE LINE GOES says. */
function logFor(root, epic) {
  const own = join(root, '.saen', 'agent-runs.jsonl')
  if (epic === null || kindOf(join(root, 'docs')) !== 'folder') return own
  const epics = join(root, 'docs', 'epics')
  if (kindOf(epics) !== 'folder') return own
  let names
  try {
    names = readdirSync(epics).filter((name) => name.startsWith(`${epic}-`) && kindOf(join(epics, name)) === 'folder')
  } catch {
    return own
  }
  if (names.length !== 1) return own
  const evidence = join(epics, names[0], '_evidence')
  const kind = kindOf(evidence)
  if (kind === 'absent') {
    try {
      mkdirSync(evidence, { mode: 0o755 })
      chmodSync(evidence, 0o755)
    } catch {
      return own
    }
  } else if (kind !== 'folder') return own
  return join(evidence, 'agent-runs.jsonl')
}

// ── the hook ──

/** Reads the hook JSON, the transcript, and appends the line. Throws on anything unexpected; main catches it. */
async function log(system) {
  const input = await system.readInput(system.limits)
  let payload = null
  try {
    payload = JSON.parse(input)
  } catch {
    // not JSON
  }
  if (!isObject(payload)) return say(system, 'the hook input cannot be read; nothing was logged')
  const sub = payload.hook_event_name === 'SubagentStop'
  if (!sub && payload.hook_event_name !== 'SessionEnd') return undefined
  const path = sub ? payload.agent_transcript_path : payload.transcript_path
  if (typeof path !== 'string' || path === '') return say(system, 'the transcript path is missing; nothing was logged')
  const read = readTranscript(path, system.limits)
  if (read === null) return say(system, 'the transcript cannot be read; nothing was logged')
  if (read.cut) {
    const size = system.limits.transcript
    say(system, `the transcript is over ${size % MIB === 0 ? `${size / MIB} MiB` : `${size} bytes`}; only the first part was read`)
  }
  const who = sub
    ? { agentId: text(payload.agent_id, 'unknown'), agentType: text(payload.agent_type, 'unknown'), main: false }
    : { agentId: text(payload.session_id, 'unknown'), agentType: 'main', main: true }
  const { epic, ...line } = lineOf(read.facts, who, system.now())
  const file = logFor(system.root, epic)
  const kind = kindOf(file)
  if (kind !== 'absent' && kind !== 'file') return say(system, 'the log is not a plain file; nothing was logged')
  system.appendFile(file, `${JSON.stringify(line)}\n`)
  return undefined
}

/** The hook. Always returns 0; a test passes its own system. */
export async function main(args, system = SYSTEM) {
  try {
    await log(system)
  } catch (error) {
    say(system, `${error?.code ?? error?.message ?? 'an error'}; nothing was logged`)
  }
  return 0
}

/** True when node started this file (the hook); false when it was imported. */
function startedHere() {
  if (process.execArgv.some((option) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(option))) return false // text given to node
  try {
    return typeof process.argv[1] === 'string' && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (startedHere()) {
  process.stderr.on('error', () => {})
  process.on('uncaughtException', () => process.exit(0))
  await main(process.argv.slice(2))
  process.exitCode = 0
}
