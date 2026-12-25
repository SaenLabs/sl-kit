#!/usr/bin/env node
/**
 * agent-runs.mjs — a Claude Code hook that appends one line to the token log when a subagent stops (SubagentStop) and when the main
 * session ends (SessionEnd): the model, the tokens, the minutes, the story and the stage, read from the transcript. The release report
 * (release-report.mjs) reads the log; model-check.mjs reads the models in it.
 *
 * Part of the process kit (guard layer): identical in every repo, not edited in a repo. It uses Node built-ins (and the kit files it loads by
 * name), reads one transcript and appends one line to one log; it starts no process itself (in a linked worktree agent-runs-target.mjs's
 * session-roles.mjs runs git for the worktree list). It runs as the hook only when node starts it from its file; importing it runs nothing.
 *
 * IT NEVER FAILS THE AGENT. The hook exits 0 in every case and prints nothing on stdout: no stdin, bad JSON, no or an unreadable
 * transcript, a transcript with no assistant line, a field missing or of the wrong type, a write that fails, an error thrown anywhere.
 * When it could not log, it says so in one line on stderr, `agent-runs: <why>; nothing was logged`. It writes what it can read: a count it
 * cannot read is 0, a model it cannot read is null.
 *
 * THE INPUT (the hook JSON on stdin, at most 1 MiB, read for at most 5 s). SubagentStop: agent_id, agent_type, agent_transcript_path (the
 * subagent's own transcript, not transcript_path, which is the main session's). SessionEnd: session_id, transcript_path, reason (clear,
 * resume, logout, prompt_input_exit or other; not read). Any other hook_event_name: nothing, exit 0. An id or a type that is missing or
 * not a text is `unknown`; the type of one of Claude Code's own internal agents (prompt suggestions, side questions) may be the empty
 * text, and is kept.
 *
 * THE LINE (one JSON object, one line):
 *   {time, agentId, agentType, stage, story?, stories?, branch?, model, models, modelsMore?, inTokens, outTokens, cacheRead, cacheWrite,
 *   minutes, start?, end?}   time: the hook's own time, ISO. agentId: agent_id, or session_id for the main session. agentType: agent_type, or `main`.
 *   stage     SubagentStop: from the agent type: sl-builder build, sl-reviewer final-review, sl-walker walk, sl-merger merge; for another type
 *   from a `Stage: <stage>` line of the agent's first user message, when it is one of the release report's stages or design-attack (R46),
 *   or (kit 1.8.2) plan, batch-check, final or release; for sl-reviewer such a line also gives security-review (R26), design-attack (R46)
 *   or (kit 1.9.8, 119.20's review) fix-review. Otherwise null. SessionEnd: null.
 *   model     the last assistant message's `model` (a `<synthetic>` one, which Claude Code writes for an interrupted turn, is not a model),
 *   or null. models (kit 1.9.8): the distinct models of the assistant messages, first seen first, at most 8; `modelsMore: true` when a
 *   ninth was seen, so a review that switched model part way shows. branch: the last `gitBranch` of the transcript; left out when none.
 *   inTokens, outTokens, cacheRead, cacheWrite   the sums of the assistant messages' usage: input_tokens, output_tokens,
 *   cache_read_input_tokens, cache_creation_input_tokens. A message that Claude Code wrote on several lines (one per content block, the
 *   same id) counts once, with the largest figure of each kind among its lines, as release-report.mjs counts a session; a line with no id
 *   counts as is. minutes: the last minus the first `timestamp` of the transcript, one decimal, never below 0. start, end (kit 1.8.2):
 *   the first and the last `timestamp`, ISO; both left out when the transcript has none (usage.mjs prints them per stage and story).
 *   story     (kit 1.8.8) the agent's own brief first (outside code blocks): a `Story:` line, else a `STORY-<id>...md` name, else the
 *   first `story <id>`; only when it names none, the branch, the last `cwd`, or a path part of the cwd that is the id. An id is
 *   <digits>.<digits> and one optional letter. None: the key is left out. `stories` (only when over 1): how many ids the brief names.
 *
 * WHERE THE LINE GOES. <repo> is the folder that holds this script's `.saen` (as session-guard.mjs does). <main> is the main worktree: the
 * folder of the git common folder `.git`, read from the files (as `git rev-parse --git-common-dir` says). The epic is the part before the
 * dot of the story, else <n> of a branch `feature/epic-<n>-…` or `epic-<n>/…`; its folder is the one real folder (not a link)
 * `docs/epics/<n>-…` of <repo>, else of <main>. No epic named: <main>'s one open epic folder (no README.md or STATUS.md with a finished
 * `**Status**:`, as session-handoff.mjs reads it). The line goes to that folder's `_evidence/agent-runs.jsonl` (`_evidence` is made 0755
 * when absent; a link there is not used). Anything else, two or more open epics too: <git common folder>/saen/agent-runs.jsonl, with
 * `epic: null` and `branch` (null when none); never a file in a worktree. (1.9.8) <repo> a linked worktree off the epic tree (a story, fix
 * or driver worktree): the epic tree's log, else the git common folder's (agent-runs-target.mjs; without it, the git common folder's).
 * Only with no git repo: <repo>/.saen/agent-runs.jsonl. One appendFileSync call writes the line; the file is created 0600. A log that is a
 * link or not a plain file is not written. The transcript is read line by line, the first 512 MiB, a line of at most 64 MiB; a line that is
 * not JSON is skipped; a link is not read. (1.9.5) A session drive.mjs started: <SAEN_STATE_DIR>/drive/session-lines.jsonl, never a worktree.
 *
 * TURNING IT ON. The kit never edits Claude settings. The owner adds these two entries to `hooks` in the user-level Claude settings
 * (`~/.claude/settings.json`), keeping what is there. They run the hook only where the session's project has `.saen/agent-runs.mjs`, and do
 * nothing (exit 0, no output) elsewhere. Until they are added the hook never runs; release-report.mjs check fails while they are missing (R18).
 *   "SubagentStop": [{ "hooks": [{ "type": "command", "command": RUNS, "timeout": 30 }] }],
 *   "SessionEnd":   [{ "hooks": [{ "type": "command", "command": RUNS, "timeout": 30 }] }]
 *   where RUNS is the text
 *   "d=\"${CLAUDE_PROJECT_DIR:-$PWD}\"; test -f \"$d/.saen/agent-runs.mjs\" || exit 0; exec node \"$d/.saen/agent-runs.mjs\""
 *   built as the GUARD text of session-guard.mjs is: $CLAUDE_PROJECT_DIR, or the hook's working directory when that is unset or empty. The
 *   timeout matters for SessionEnd: its default budget is 1.5 s, and a per-hook timeout raises it (to the highest in the settings files, up
 *   to 60 s). `watchman.mjs hooks --print` prints them.
 *
 * THE USAGE SO FAR (kit 1.8.4). `node .saen/agent-runs.mjs so-far --epic <folder> [--session <id>]` writes a main line of a running
 * session to docs/epics/<folder>/_evidence/agent-runs.jsonl (a real folder). The session is --session, else CLAUDE_CODE_SESSION_ID;
 * neither, or no session id: usage, exit 2. Its log is found by session-roles findSessionLog; another repo's, a link or none: exit 1, the
 * reason, nothing written. A session's first main line has the keys above; a later one (so-far's or the session end's) also has `after`,
 * the `end` of the line before (the later of usage-lines.mjs's mark and the session's last line in the repo's token logs), and counts only
 * messages whose first transcript line is later. so-far leaves out the last message when no user line follows it (still being written);
 * its `end` is then just before it. Nothing new: no line, `nothing new since <end>`, exit 0. A transcript ending before that `end`: no
 * line, the reason, exit 1. A session end on a branch that names no epic goes to the mark's epic. Without usage-lines.mjs beside it the
 * hook writes as 1.8.3 did, and so-far exits 1.
 *
 * WHAT IS CHECKED, AND WHAT IS NOT. The hook input fields above were checked against the Claude Code hooks reference
 * (code.claude.com/docs/en/hooks) on 2026-12-08; SessionEnd has no decision control. The transcript format is Claude Code's own, read on
 * this machine (2026-12-08, Claude Code 2.1.332), not a documented contract: the fields used (type, timestamp, cwd, gitBranch, message.id,
 * message.model, message.usage) can change with any release, and a change reads as zeros and null, never as a failure. It is written
 * asynchronously, so a hook may miss its last lines. Nothing here knows what a token costs.
 */
import { appendFileSync, chmodSync, closeSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { StringDecoder } from 'node:string_decoder'
import { fileURLToPath } from 'node:url'

const MIB = 1024 * 1024
const LIMITS = Object.freeze({ input: MIB, inputMs: 5000, transcript: 512 * MIB, line: 64 * MIB })
const [MAX_TEXT, MAX_MODELS] = [200, 8]
const STAGES = ['research', 'stories', 'design-attack', 'tests', 'build', 'merge', 'checks', 'walk', 'security-review', 'final-review', 'fix',
  'fix-review', 'other', 'plan', 'batch-check', 'final', 'release', 'diff-review']
const TYPE_STAGE = new Map([['sl-builder', 'build'], ['sl-reviewer', 'final-review'], ['sl-walker', 'walk'], ['sl-merger', 'merge']])
// A story id is `\d+\.\d+[a-z]?` (token-sessions.mjs STORY_ID; this layer cannot import it); idOf drops a second letter.
const re = (source, flags) => new RegExp(source.replace('ID', '(\\d+\\.\\d+[a-z]*)'), flags)
const STORY = re('(?<![A-Za-z])story[-/ ]?ID', 'gi')
const STORY_LINE = re('^[ \\t]*Story:[ \\t]*(?:story[-/ ]?)?ID', 'im')
const STORY_FILE = re('(?<![A-Za-z])STORY-ID[A-Za-z0-9._-]*\\.md(?![A-Za-z0-9])', 'gi')
const STORY_PART = re('(?:^|[\\\\/])ID(?:-[^\\\\/]*)?(?:[\\\\/]|$)')
const EPIC_BRANCH = /^(?:feature\/epic-(\d+)-|epic-(\d+)\/)/
const STAGE_LINE = /^[ \t]*Stage:[ \t]*([A-Za-z][A-Za-z-]*)[ \t]*\r?$/gim
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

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
        process.stdin.removeAllListeners().on('error', () => {}).destroy()
        done(value)
      }
      const timer = setTimeout(() => end(null), limits.inputMs)
      process.stdin.on('error', () => end(null))
      process.stdin.on('data', (chunk) => {
        size += chunk.length
        over ||= size > limits.input
        if (!over) chunks.push(chunk)
      })
      process.stdin.on('end', () => end(over ? null : Buffer.concat(chunks).toString('utf8')))
    }),
  err: (text) => process.stderr.write(text),
  out: (text) => process.stdout.write(text),
  env: process.env,
  appendFile: (path, text) => appendFileSync(path, text, { mode: 0o600 }),
  /** A kit script beside this one, imported, or null when it cannot be (a repo with the guard layer and no core). */
  load: (name) => import(new URL(`./${name}`, import.meta.url).href).catch(() => null),
})

// ── small helpers ──
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 0)
const text = (value, fallback) => (typeof value === 'string' ? value.slice(0, MAX_TEXT) : fallback)
/** Text for one line on stderr: control and direction characters replaced. */
const printable = (value) => String(value).replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, '?').slice(0, 200)

/** What `fn` returns, or `otherwise` when it throws. */
function attempt(fn, otherwise = null) { try { return fn() } catch { return otherwise } }

/** 'folder', 'file', 'link', 'other' or 'absent' for a path (lstat: a link is never followed). */
const kindOf = (path) => attempt(() => {
  const info = lstatSync(path)
  return info.isSymbolicLink() ? 'link' : info.isDirectory() ? 'folder' : info.isFile() ? 'file' : 'other'
}, 'absent')

/** Says why nothing was logged, in one line on stderr; never throws. */
const say = (system, why) => attempt(() => system.err(`agent-runs: ${printable(why)}\n`)) // stderr gone: nothing more to do

// ── the transcript ──
const zeros = () => [0, 0, 0, 0]
/** `after`: only messages whose first line is later count (ms, or null for all). `open`: the last message tracked. */
function newFacts(after = null) {
  const none = { model: null, branch: null, cwd: null, first: null, last: null, brief: null, open: null, cut: null }
  return { ...none, byId: new Map(), models: [], modelsMore: false, loose: zeros(), counted: 0, after, userAfter: false }
}

/** The text of a message's content: the text, or the text parts joined by a newline. */
function textOf(content) {
  if (!Array.isArray(content)) return typeof content === 'string' ? content : ''
  return content.filter((part) => isObject(part) && part.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('\n')
}

/** Adds what one transcript line says to `facts`. */
function take(facts, value) {
  if (!isObject(value)) return
  const time = typeof value.timestamp === 'string' ? Date.parse(value.timestamp) : Number.NaN
  const fresh = facts.after === null || time > facts.after // a line with no time is not after anything
  if (Number.isFinite(time) && facts.first === null && fresh) facts.first = time
  if (Number.isFinite(time)) facts.last = time
  if (value.type === 'user') facts.userAfter = true
  if (typeof value.gitBranch === 'string' && value.gitBranch !== '') facts.branch = value.gitBranch
  if (typeof value.cwd === 'string' && value.cwd !== '') facts.cwd = value.cwd
  const message = isObject(value.message) ? value.message : null
  if (value.type === 'user' && facts.brief === null) facts.brief = message === null ? '' : textOf(message.content)
  if (value.type !== 'assistant' || message === null) return
  if (typeof message.model === 'string' && message.model !== '' && message.model !== '<synthetic>') facts.model = message.model
  if (facts.model !== null && !facts.models.includes(facts.model)) facts.models.length < MAX_MODELS ? facts.models.push(facts.model) : (facts.modelsMore = true)
  const usage = isObject(message.usage) ? message.usage : {}
  const tokens = [usage.input_tokens, usage.output_tokens, usage.cache_read_input_tokens, usage.cache_creation_input_tokens].map(count)
  if (typeof message.id === 'string' && message.id !== '') {
    const seen = facts.byId.get(message.id) // the largest figure of each kind among the lines of one message
    if (seen === undefined) facts.byId.set(message.id, { tokens, first: time, skip: !fresh })
    else seen.tokens = tokens.map((n, i) => Math.max(n, seen.tokens[i]))
    if (seen === undefined && fresh) facts.counted += 1
    if (facts.open !== message.id) [facts.open, facts.userAfter] = [message.id, false]
  } else if (fresh) {
    tokens.forEach((n, i) => (facts.loose[i] += n))
    facts.counted += 1
  }
}

/** Leaves out the last message when no user line follows it: it is still being written, and the next line has it. */
function leaveOpen(facts) {
  const message = facts.open === null || facts.userAfter ? undefined : facts.byId.get(facts.open)
  if (message === undefined || message.skip) return
  message.skip = true
  facts.counted -= 1
  if (Number.isFinite(message.first)) facts.cut = message.first
}

/** The facts of the transcript at `path` (a plain file), or null when it cannot be read; `cut` when it was too long. */
function readTranscript(path, limits, after = null, open = false) {
  let fd
  try {
    const info = lstatSync(path)
    if (!info.isFile()) return null
    fd = openSync(path, 'r')
    const facts = newFacts(after)
    const [decoder, buffer] = [new StringDecoder('utf8'), Buffer.alloc(MIB)]
    const total = Math.min(info.size, limits.transcript)
    const feed = (line) => { // not JSON, or a line still being written: skipped
      if (line !== '' && line.length <= limits.line) take(facts, attempt(() => JSON.parse(line)))
    }
    let [position, rest] = [0, '']
    let skipping = false // inside a line over the limit, up to its end
    while (position < total) {
      const read = readSync(fd, buffer, 0, Math.min(buffer.length, total - position), position)
      if (read === 0) break
      position += read
      let chunk = decoder.write(buffer.subarray(0, read))
      if (skipping) {
        const at = chunk.indexOf('\n')
        if (at === -1) continue
        ;[chunk, skipping] = [chunk.slice(at + 1), false]
      }
      const parts = (rest + chunk).split('\n')
      rest = parts.pop()
      for (const line of parts) feed(line)
      if (rest.length > limits.line) [rest, skipping] = ['', true]
    }
    if (info.size <= limits.transcript) feed(rest + decoder.end())
    if (open) leaveOpen(facts)
    return { facts, cut: info.size > limits.transcript }
  } catch {
    return null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

// ── the line ──
const idOf = (id) => (id === undefined ? undefined : /[a-z]{2}$/i.test(id) ? id.replace(/[a-z]+$/i, '') : id.toLowerCase())
/** The story of an agent: { story, stories }: its brief first (outside code blocks, up to 200,000 characters), else the branch and cwd. */
function storyOf(brief, branch, cwd) {
  let open = false
  const keep = (line) => (/^[ \t]*(```|~~~)/.test(line) ? ((open = !open), false) : !open)
  const text = typeof brief === 'string' && brief.length <= 200_000 ? brief.split('\n').filter(keep).join('\n') : ''
  const ids = (pattern, from) => [...from.matchAll(pattern)].map((m) => idOf(m[1]))
  const loose = ids(STORY, text)
  const own = ids(STORY, branch ?? '')[0] ?? ids(STORY, cwd ?? '')[0] ?? idOf(STORY_PART.exec(cwd ?? '')?.[1])
  return { story: idOf(STORY_LINE.exec(text)?.[1]) ?? ids(STORY_FILE, text)[0] ?? loose[0] ?? own ?? null, stories: new Set(loose).size }
}

/** The epic number from the story, else the branch, or null. */
function epicOf(story, branch) {
  const found = EPIC_BRANCH.exec(branch ?? '')
  return story?.split('.')[0] ?? found?.[1] ?? found?.[2] ?? null
}

/** The stage: the type's own (R26), else the first known `Stage:` line of the brief; sl-reviewer may be refined. */
function stageOf(agentType, brief) {
  const fromBrief = [...(brief ?? '').matchAll(STAGE_LINE)].map((m) => m[1].toLowerCase()).find((word) => STAGES.includes(word)) ?? null
  if (agentType === 'sl-reviewer' && ['security-review', 'design-attack', 'fix-review'].includes(fromBrief)) return fromBrief
  return TYPE_STAGE.get(agentType) ?? fromBrief
}
const isoOf = (time) => new Date(time).toISOString()

/** The line to write, from the facts of a transcript. */
function lineOf(facts, who, now) {
  const { story, stories } = storyOf(facts.brief, facts.branch, facts.cwd)
  const sums = zeros()
  const counted = [...facts.byId.values()].filter((message) => !message.skip).map((message) => message.tokens)
  for (const tokens of [facts.loose, ...counted]) tokens.forEach((n, i) => (sums[i] += n))
  const last = facts.cut === null ? facts.last : facts.cut - 1 // just before a message still being written
  const first = facts.first === null ? null : Math.min(facts.first, last)
  const minutes = first === null ? 0 : Math.max(0, Math.round((last - first) / 6000) / 10)
  return {
    time: isoOf(now),
    agentId: who.agentId, agentType: who.agentType,
    stage: who.main ? null : stageOf(who.agentType, facts.brief),
    ...(story === null ? {} : { story }),
    ...(stories > 1 ? { stories } : {}),
    ...(facts.branch === null ? {} : { branch: text(facts.branch, null) }),
    model: text(facts.model, null), models: facts.models.map((one) => text(one, null)), ...(facts.modelsMore ? { modelsMore: true } : {}),
    inTokens: sums[0], outTokens: sums[1], cacheRead: sums[2], cacheWrite: sums[3],
    minutes, ...(first === null ? {} : { start: isoOf(first), end: isoOf(last) }),
    ...(who.after ? { after: who.after } : {}),
    epic: epicOf(story, facts.branch), // taken out before the line is written
  }
}

// ── where it goes ──
// a finished epic's status: session-handoff.mjs's words (the same guard layer; inlined, a test copies this file alone)
const STATUS = /^[ \t>-]*\*\*Status\*\*:[ \t]*(.*)$/m
const DONE = /^(?:done|merged|released|completed?|closed)(?:[\s,;:.]*(?:\d{4}-\d{2}-\d{2}(?:[T ][\d:]{5,8}Z?)?|\([^()]*\)|\[[^\]]*\]))*[\s.]*$/i

/** The first 64 KiB of a plain file, or null. */
function head(path) {
  const fd = kindOf(path) === 'file' ? attempt(() => openSync(path, 'r')) : null
  if (fd === null) return null
  const buffer = Buffer.alloc(64 * 1024)
  const read = attempt(() => readSync(fd, buffer, 0, buffer.length, 0), 0)
  closeSync(fd)
  return buffer.toString('utf8', 0, read)
}

/** The git common folder of the checkout at `top`, read from its files (no git is started), or null: no git repo. */
function gitCommon(top) {
  const dotGit = join(top, '.git')
  let dir = kindOf(dotGit) === 'folder' ? dotGit : null
  const found = dir === null ? /^gitdir: (.+?)\r?\n?$/.exec(head(dotGit) ?? '') : null
  if (found !== null) {
    const own = resolve(top, found[1])
    dir = resolve(own, head(join(own, 'commondir'))?.trim() || '.')
  }
  return dir !== null && kindOf(join(dir, 'HEAD')) === 'file' ? dir : null
}

/** The real folders docs/epics/<name> of `root` (no part of the way a link). */
function epicNames(root) {
  const epics = join(root, 'docs', 'epics')
  if (kindOf(join(root, 'docs')) !== 'folder' || kindOf(epics) !== 'folder') return []
  return attempt(() => readdirSync(epics).filter((name) => /^\d+-/.test(name) && kindOf(join(epics, name)) === 'folder'), [])
}
const finished = (root, name) => ['README.md', 'STATUS.md'].some((file) => {
  const value = STATUS.exec(head(join(root, 'docs', 'epics', name, file)) ?? '')?.[1]
  return value !== undefined && DONE.test(value.replace(/^[\s*_`]+|[\s*_`]+$/g, ''))
})

/** <common>/saen/agent-runs.jsonl, `saen` made when absent; null when it is not a real folder. */
function fallbackLog(common) {
  const folder = join(common, 'saen')
  if (kindOf(folder) === 'absent') attempt(() => mkdirSync(folder, { mode: 0o700 })) // another writer's is fine too
  return kindOf(folder) === 'folder' ? join(folder, 'agent-runs.jsonl') : null
}

/** Where a line goes (WHERE THE LINE GOES): { file, folder?, fallback? }. `marked`: a session mark's epic folder, for no epic named. */
function logFor(root, epic, marked = null) {
  const common = gitCommon(root)
  const main = common !== null && basename(common) === '.git' ? dirname(common) : null
  const roots = main === null || main === root ? [root] : [root, main]
  const at = (top, folder, file = evidenceLog(top, folder)) => (file === null ? null : { file, folder })
  if (epic !== null) {
    for (const top of roots) {
      const fits = epicNames(top).filter((name) => name.startsWith(`${epic}-`))
      const found = fits.length === 1 ? at(top, fits[0]) : null
      if (found !== null) return found
      if (fits.length > 0) break
    }
  } else {
    for (const top of marked === null ? [] : roots) {
      const found = at(top, marked)
      if (found !== null) return found
    }
    const open = main === null ? [] : epicNames(main).filter((name) => !finished(main, name))
    const found = open.length === 1 ? at(main, open[0]) : null
    if (found !== null) return found
  }
  return common === null ? { file: join(root, '.saen', 'agent-runs.jsonl') } : { file: fallbackLog(common), fallback: true }
}

/** Where a hook line goes (kit 1.9.8): agent-runs-target.mjs first; without it, a linked worktree's line goes to the git common folder. */
async function placeOf(system, epic) {
  const [target, common] = [await system.load('agent-runs-target.mjs'), gitCommon(system.root)]
  const lost = () => (common !== null && kindOf(join(system.root, '.git')) === 'file' ? { file: fallbackLog(common), fallback: true } : null)
  return (target === null ? lost() : await target.targetLog(system.root, { ...system, epic, paths: { gitCommon, epicNames, evidenceLog, fallbackLog, kindOf } })) ?? logFor(system.root, epic)
}

/** Appends the line at `place`; returns null, or why it could not. */
function append(system, place, line) {
  const kind = place.file === null ? 'other' : kindOf(place.file)
  if (kind !== 'absent' && kind !== 'file') return 'the log is not a plain file'
  const whole = place.fallback ? { ...line, branch: line.branch ?? null, epic: null } : line
  system.appendFile(place.file, `${JSON.stringify(whole)}\n`)
  return null
}

/** docs/epics/<name>/_evidence/agent-runs.jsonl, `_evidence` made when absent; null when a part is not a real folder. */
function evidenceLog(root, name) {
  if (![['docs'], ['docs', 'epics'], ['docs', 'epics', name]].every((parts) => kindOf(join(root, ...parts)) === 'folder')) return null
  const evidence = join(root, 'docs', 'epics', name, '_evidence')
  const kind = kindOf(evidence)
  if (kind !== 'absent' && kind !== 'folder') return null
  const made = () => (mkdirSync(evidence, { mode: 0o755 }), chmodSync(evidence, 0o755), true)
  if (kind === 'absent' && !attempt(made, false)) return null
  return join(evidence, 'agent-runs.jsonl')
}

/**
 * The main line of `session` from the transcript at `path`, after the mark (THE USAGE SO FAR), appended to the epic
 * `folder`'s log, else where WHERE THE LINE GOES says. { file, after, cut } when written, { none } when nothing is new,
 * { why } when nothing was written.
 */
function sessionLine(system, lines, session, path, folder, open) {
  const common = lines.commonDir(system.root)
  return lines.withLock(common, session, () => {
    const mark = [lines.readMark(common, session), lines.lastLine(system.root, session)].filter(Boolean).sort((a, b) => Date.parse(b.end) - Date.parse(a.end))[0] ?? null
    const after = mark?.end ?? null
    const read = readTranscript(path, system.limits, after && Date.parse(after), open)
    if (read === null) return { why: 'the transcript cannot be read' }
    if (after !== null && (read.facts.last === null || read.facts.last < Date.parse(after))) {
      return { why: `the transcript ends before the last line's end (${after}): it shrank, or the mark is wrong` }
    }
    if (after !== null && read.facts.counted === 0) return { none: after }
    const { epic, ...line } = lineOf(read.facts, { agentId: session, agentType: 'main', main: true, after }, system.now())
    const place = folder !== null ? { file: evidenceLog(system.root, folder), folder } : logFor(system.root, epic, mark?.epic ?? null)
    if (folder !== null && place.file === null) return { why: `docs/epics/${folder} is not a real folder` }
    const why = append(system, place, line)
    if (why !== null) return { why }
    if (line.end !== undefined) lines.writeMark(common, session, line.end, place.folder ?? mark?.epic ?? null)
    return { after, cut: read.cut }
  }, { sleep: system.sleep, now: system.now })
}

// ── the hook ──
function sayCut(system) {
  const size = system.limits.transcript
  say(system, `the transcript is over ${size % MIB === 0 ? `${size / MIB} MiB` : `${size} bytes`}; only the first part was read`)
}

/** The so-far command (THE USAGE SO FAR); returns the exit code. */
async function soFar(args, system) {
  const refuse = (why) => (system.err(`agent-runs: ${printable(why)}; nothing was written\n`), 1)
  const [lines, roles] = [await system.load('usage-lines.mjs'), await system.load('session-roles.mjs')]
  if (lines === null || roles === null) return refuse('usage-lines.mjs or session-roles.mjs is not beside this script')
  const { folder, session, problem } = lines.soFarArgs(args, system.env, roles.ID)
  if (problem !== undefined) return (system.err(`agent-runs: ${problem}\n${lines.SO_FAR}\n`), 2)
  const found = roles.findSessionLog(session, system.root, system.roles)
  if (found.why !== undefined) return refuse(`the session's log: ${found.why}`)
  const done = sessionLine(system, lines, session, found.path, folder, true)
  if (done.cut) sayCut(system)
  if (done.why !== undefined) return refuse(done.why)
  if (done.none !== undefined) return (system.out(`agent-runs: nothing new since ${done.none}; no line was written\n`), 0)
  const after = done.after === null ? 'the session\'s first line' : `after ${done.after}`
  system.out(`agent-runs: wrote the usage so far (${after}) to docs/epics/${folder}/_evidence/agent-runs.jsonl\n`)
  return 0
}

/** Reads the hook JSON, the transcript, and appends the line. Throws on anything unexpected; main catches it. */
async function log(system) {
  const input = await system.readInput(system.limits)
  const payload = attempt(() => JSON.parse(input))
  if (!isObject(payload)) return say(system, 'the hook input cannot be read; nothing was logged')
  const sub = payload.hook_event_name === 'SubagentStop'
  const [driven, states] = [String(system.env?.SAEN_DRIVE_SESSION ?? '') !== '', String(system.env?.SAEN_STATE_DIR ?? '')]
  if ((!sub && payload.hook_event_name !== 'SessionEnd') || (driven && !states.startsWith('/'))) return undefined
  const path = sub ? payload.agent_transcript_path : payload.transcript_path
  if (typeof path !== 'string' || path === '') return say(system, 'the transcript path is missing; nothing was logged')
  const lines = driven || sub || typeof payload.session_id !== 'string' || !SAFE_ID.test(payload.session_id) ? null : await system.load('usage-lines.mjs')
  if (lines !== null) {
    const done = sessionLine(system, lines, payload.session_id, path, null, false)
    if (done.cut) sayCut(system)
    if (done.none !== undefined) say(system, `nothing new since ${done.none}; nothing was logged`)
    if (done.why !== undefined) say(system, `${done.why}; nothing was logged`)
    return undefined
  }
  const read = readTranscript(path, system.limits)
  if (read === null) return say(system, 'the transcript cannot be read; nothing was logged')
  if (read.cut) sayCut(system)
  const who = sub
    ? { agentId: text(payload.agent_id, 'unknown'), agentType: text(payload.agent_type, 'unknown'), main: false }
    : { agentId: text(payload.session_id, 'unknown'), agentType: 'main', main: true }
  const { epic, ...line } = lineOf(read.facts, who, system.now())
  const why = append(system, driven ? { file: join(states, 'drive', 'session-lines.jsonl') } : await placeOf(system, epic), line)
  return why === null ? undefined : say(system, `${why}; nothing was logged`)
}

/** The hook (always 0), or the so-far command; a test passes its own system. */
export async function main(args, system = SYSTEM) {
  if (args[0] === 'so-far') {
    try {
      return await soFar(args.slice(1), system)
    } catch (error) {
      say(system, `${error?.code ?? error?.message ?? 'an error'}; nothing was written`)
      return 1
    }
  }
  await log(system).catch((error) => say(system, `${error?.code ?? error?.message ?? 'an error'}; nothing was logged`))
  return 0
}

/** True when node started this file (the hook); false when it was imported. */
function startedHere() {
  if (process.execArgv.some((option) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(option))) return false // text given to node
  const same = () => realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  return typeof process.argv[1] === 'string' && attempt(same, false)
}

if (startedHere()) {
  process.stderr.on('error', () => {})
  process.on('uncaughtException', () => process.exit(0))
  process.exitCode = await main(process.argv.slice(2))
}
