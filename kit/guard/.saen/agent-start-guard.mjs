#!/usr/bin/env node
// agent-start-guard.mjs: a Claude Code PreToolUse hook (matcher `Agent|Task|Workflow|EnterWorktree`) that refuses a
// builder start for an epic the owner has not approved (kit 1.8.1).
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's approvals-guard.mjs beside it, which uses the core layer's approvals.mjs.
// Without approvals.mjs (when the kit lock does not list it), or with the gate off, it decides nothing.
//
// It reads the hook JSON on stdin. Exit 0 with no output: no decision. Exit 2 with lines on stderr: refused; the last
// line starts `agent-start-guard: `. It never prints the prompt. Any doubt is a refusal: a payload that is not
// PreToolUse or not JSON, stdin not ended within 5 s, a check that fails or takes over 8 s.
//
// WHAT IT CHECKS, with the gate on in the repo of the hook's `cwd`: an `Agent` or `Task` start whose input names a
// story: `subagent_type` `sl-builder` (any letter case, or `<plugin>:sl-builder`) with `STORY-<id>` in `prompt` or
// `description` (a builder that names none is refused with one fixed line); a story branch or story worktree path in
// `prompt` or `description` (a path is tested with each folder above it); `isolation: "worktree"`, or a prompt that
// says implement, with `STORY-<id>`. M9: a story is named as `STORY-<id>`, `Story-<id>` or `story <id>`. Each story's epic must pass approvals.mjs `gate()` against the session log (`transcript_path`; a
// subagent's log maps to its main session's). Other starts, research or a story drafter, pass.
// WORKFLOW AND ENTERWORKTREE (review A M9): every string in the tool's input (its script, its arguments, a worktree
// name), at most 6 levels deep, is read as the prompt; `EnterWorktree` counts as `isolation: "worktree"`, and a
// workflow script that names `sl-builder` counts as a builder start.
// THE PAIR RULES (kit 1.8.3), in pair mode, come first: outside the worker session a start passes only on the list in
// pair-guard.mjs beside this file. The mode and the role are those of the repo whose .saen/ holds this file.
// SAEN_GUARD_OVERRIDE=<reason> in the hook's environment (3 to 1000 characters) passes a `pair agent` refusal, and an
// `approvals <folder>` one only when it quotes the owner's own words (kit 1.9.0: owner-only, override-first.mjs); it is
// logged by require-lease.mjs, and one that cannot be logged is a refusal. A failed check, a fixed line and a check
// given up take no override.
// 1.8.8, with guard-records.mjs beside this file: a start named by its session writes a timing line for the check and
// a line for each refusal; a refusal for time names the slowest part; a start that passes after half the limit prints
// its time. A start never uses a stored verdict.
//
// The hook entry, in `.claude/settings.json` `hooks.PreToolUse`, beside the command guard's:
//   { "matcher": "Agent|Task|Workflow|EnterWorktree", "hooks": [{ "type": "command", "command": "node",
//     "args": ["${CLAUDE_PROJECT_DIR}/.saen/agent-start-guard.mjs"], "timeout": 10, "onFailure": "block" }] }
//
// Exports SYSTEM, asStart and main(args, system), which returns the exit code. Importing this file runs nothing.
import { realpathSync } from 'node:fs'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const NAME = 'agent-start-guard'
const MAX_INPUT = 1024 * 1024
const INPUT_MS = 5000
const TOOLS = new Set(['Agent', 'Task', 'Workflow', 'EnterWorktree'])
const MAX_DEPTH = 6
const OWNER_ONLY = 'Only the owner can pass this.'
const REASONS = {
  payload: `${NAME}: the hook input is not one this guard can check, so the start is refused.`,
  internal: `${NAME}: the check failed, so the start is refused.`,
  slow: `${NAME}: the approvals check took over 8 s, so the start is refused.`,
}

const helper = () => import(new URL('approvals-guard.mjs', import.meta.url).href)

/** Everything this script asks of the system. A test passes its own. */
export const SYSTEM = Object.freeze({
  /** The hook input: a promise of its bytes, or null when stdin is over 1 MiB, fails or does not end within 5 s. */
  stdin: () =>
    new Promise((done) => {
      const chunks = []
      let size = 0
      const timer = setTimeout(() => done(null), INPUT_MS)
      timer.unref()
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
  cwd: () => process.cwd(),
  env: () => process.env,
  limitMs: 8000,
  /** The verdict of approvals-guard.mjs, from a worker thread; `progress` follows its parts (1.8.8). */
  decide: async (request, progress) => (await helper()).runWorker(request, false, progress),
  /** guard-records.mjs, or null (1.8.8): null when imported, so a caller's own system records nothing by default. */
  records: () => null,
  settle: async (verdict, override) => (await helper()).settle(verdict, override),
})

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The hook input as { cwd, transcriptPath, sessionId, tool, toolInput }, null for a tool this guard leaves alone, or false. */
function readPayload(bytes, system) {
  let input
  try {
    input = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
  } catch {
    return false
  }
  if (!isObject(input) || input.hook_event_name !== 'PreToolUse') return false
  const { tool_name: tool, tool_input: toolInput } = input
  if (typeof tool !== 'string' || !tool || !isObject(toolInput)) return false
  if (!TOOLS.has(tool)) return null
  const cwd = typeof input.cwd === 'string' && input.cwd.startsWith('/') ? input.cwd : system.cwd()
  const transcriptPath = typeof input.transcript_path === 'string' ? input.transcript_path : null
  const sessionId = typeof input.session_id === 'string' ? input.session_id : null
  return { cwd, transcriptPath, sessionId, tool, toolInput: tool === 'Agent' || tool === 'Task' ? toolInput : asStart(tool, toolInput) }
}

/** A Workflow or EnterWorktree input read as an Agent start (M9): its strings as the prompt. */
export function asStart(tool, toolInput) {
  const texts = []
  const walk = (value, depth) => {
    if (typeof value === 'string') texts.push(value)
    else if (depth < MAX_DEPTH && (Array.isArray(value) || isObject(value))) for (const v of Object.values(value)) walk(v, depth + 1)
  }
  walk(toolInput, 0)
  const prompt = texts.join('\n')
  const start = { prompt, description: '' }
  if (tool === 'EnterWorktree') start.isolation = 'worktree'
  if (tool === 'Workflow' && /(^|[^\w-])([\w-]+:)?sl-builder(?![\w-])/i.test(prompt)) start.subagent_type = 'sl-builder'
  return start
}

/** A promise of the value, or { slow: true } after ms. */
function withLimit(promise, ms) {
  let timer
  const late = new Promise((done) => {
    timer = setTimeout(() => done({ slow: true }), ms)
  })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

/** The refusal lines of a verdict's refusals, or null to pass. An approvals refusal is owner-only (kit 1.9.0): it
 * passes only when SAEN_GUARD_OVERRIDE quotes the owner (override-first.mjs ownerBar), and ends with the owner-away words. */
async function judge(system, v, request) {
  const env = system.env().SAEN_GUARD_OVERRIDE
  const guard = await helper().catch(() => null)
  const F = await guard?.kitModule('./override-first.mjs')
  const input = { cwd: request.cwd, session_id: request.sessionId, transcript_path: request.transcriptPath }
  const bar = await F?.ownerBar(guard, v, input, env)
  if (bar?.pass) return null
  if (bar) return [...bar.before, bar.text]
  const lines = await system.settle(v, env)
  const refused = F && lines ? v.refusals.find((r) => r.lines === lines) : null
  if (!refused || !F.ownerOnlyPattern(refused.pattern)) return lines
  const lease = await guard.kitModule('./require-lease.mjs')
  return lease ? [...lines.slice(0, -1), lease.ownerAway(lines.at(-1))] : lines
}

/** Returns the exit code. A test passes its own system. */
export async function main(args, given = SYSTEM) {
  const system = { ...SYSTEM, ...given }
  const started = Date.now()
  let [R, request] = [null, null]
  const named = () => R && typeof request?.sessionId === 'string' && request.sessionId !== ''
  const refuse = (lines, key) => {
    if (named()) R.refusal({ repo: R.repoOf(request.cwd), guard: NAME, key, ms: Date.now() - started, line: lines.at(-1), ownerOnly: lines.at(-1).includes(OWNER_ONLY) })
    system.err(`${lines.join('\n')}\n`)
    return 2
  }
  try {
    const bytes = await system.stdin()
    if (bytes === null) return refuse([REASONS.payload], 'payload')
    request = readPayload(bytes, system)
    if (request === false) return refuse([REASONS.payload], 'payload')
    if (request === null) return 0
    R = await Promise.resolve(system.records?.()).catch(() => null)
    const progress = { started: Date.now(), parts: {}, part: 'start', at: Date.now(), seen: false }
    const verdict = await withLimit(
      Promise.resolve(system.decide({ kind: 'agent', ...request }, progress)).then(async (v) => ({ v, lines: v.refusals ? await judge(system, v, request) : null })),
      system.limitMs,
    )
    const t = R?.took(progress)
    const { v, lines } = verdict.slow ? {} : verdict
    const label = verdict.slow ? 'slow' : v.failed || v.key ? 'failed' : lines || v.line ? 'refused' : 'pass'
    if (named()) R.timing({ repo: R.repoOf(request.cwd), guard: NAME, part: t.part, ms: t.ms, limit: system.limitMs, verdict: label })
    if (verdict.slow) return refuse([R && progress.seen ? R.slowLine(REASONS.slow, t) : REASONS.slow], 'slow')
    if (v.failed || v.key) return refuse([REASONS.internal], 'internal')
    if (lines) return refuse(lines, 'approvals') // the pair line before the approvals gate's fixed line
    if (v.line) return refuse([v.line], 'line')
    const warn = R?.warnLine(NAME, t, system.limitMs)
    if (warn) system.err(`${warn}\n`)
    return 0
  } catch {
    return refuse([REASONS.internal], 'internal')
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
  const code = await main(process.argv.slice(2), { records: async () => (await helper()).kitModule('./guard-records.mjs') })
  process.stderr.write('', () => process.exit(code))
}
