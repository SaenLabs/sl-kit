#!/usr/bin/env node
/**
 * brief-warning.mjs — a Claude Code hook (PostToolUse) that tells a session to start an epic with /sl-epic-new
 * when it writes a story file into an epic folder that has no BRIEF.md. A session that skipped the skill learns it
 * at once.
 *
 * Part of the process kit (core layer): identical in every repo, not edited in a repo. It is a warning only: it
 * decides nothing, refuses nothing and always exits 0. It uses Node built-ins only (no other script of the kit), and
 * starts git from a list of arguments, never through a shell. It changes nothing in the repo. It runs as the hook only
 * when node starts it from its file; importing it runs nothing (a test imports main).
 *
 *   node .saen/brief-warning.mjs      the hook: reads the hook JSON on stdin (see THE EVENT)
 *
 * THE EVENT. PostToolUse, after a Write, Edit or MultiEdit. It reads `tool_name`, `tool_input.file_path` and `cwd`
 * from the input and nothing else of it. A relative file_path is made absolute from `cwd`. The path is then resolved
 * to the real file (every link followed, as the write itself did), and the hook says something only when the real
 * path fits all of these:
 *   - it is a plain file named `STORY-<id>.md` (letters, digits, `.`, `_`, `-`) in a folder named `stories`;
 *   - that folder is directly in an epic folder `docs/epics/<folder>/` of the git work tree the file is in, and the
 *     path from the top of the work tree has exactly those five parts. `<folder>` is 1 to 100 letters, digits, `.`,
 *     `_` or `-`, starting with a letter or digit, so a template folder (`_…`) is not an epic;
 *   - the epic folder holds no BRIEF.md.
 * A link is judged where it lands: a link out of the work tree, into a file that is not in `docs/epics/<folder>/
 * stories/`, or a path with `..` in it is looked at by its real place, so only a real epic folder is named. The
 * work tree is the file's own (git rev-parse --show-toplevel from the file's folder); outside any git repo the hook
 * says nothing.
 *
 * WHAT IT SAYS. When all of the above hold, exactly one line, as the extra context of the event:
 *
 *   brief-warning: docs/epics/<folder>/ has no BRIEF.md; start an epic with /sl-epic-new (the brief, then the stories,
 *   then the plan approval)
 *
 * (one line). Anything else, and any failure: no output, exit 0.
 *
 * INPUT LIMITS. The input is read for at most 5 seconds (INPUT_MS) and 4 MiB (MAX_INPUT). It must be a JSON object
 * with a `hook_event_name` of PostToolUse and a `session_id` of 1 to 128 letters, digits, `-` or `_`, one that can name
 * a file; with any other, a missing or a bad field, or text that is not JSON, the hook says nothing. A crash of any
 * kind (a throw, a rejected promise, git that cannot start or takes over 3 seconds) is exit 0 with no output too.
 *
 * TURNING IT ON. The kit never edits Claude settings. A repo's `.claude/settings.json` gets this entry in
 * `hooks.PostToolUse`, where GUARD is the text session-guard.mjs takes, with this script's name in place of its own:
 *
 *   { "matcher": "Write|Edit|MultiEdit", "hooks": [{ "type": "command", "command": GUARD, "timeout": 10 }] }
 *   GUARD = "d=\"${CLAUDE_PROJECT_DIR:-$PWD}\"; test -f \"$d/.saen/brief-warning.mjs\" || exit 0;
 *            exec node \"$d/.saen/brief-warning.mjs\""   (one line, a space where it is broken here)
 *
 * Checked against the Claude Code hooks reference (https://code.claude.com/docs/en/hooks, the page titled "Hooks
 * reference", read on 2026-12-08; the page shows no date of its own):
 *   - PostToolUse input: the common fields session_id, cwd, hook_event_name, and tool_name, tool_input (the
 *     arguments sent to the tool), tool_response and tool_use_id. Write's tool_input is file_path and content;
 *     Edit's is file_path, old_string, new_string and replace_all. The page does not list MultiEdit's tool_input: this
 *     hook reads only file_path from it, and a MultiEdit without one says nothing here (untested against a live one).
 *   - Output: on exit 0 the hook writes JSON on stdout, `{"hookSpecificOutput": {"hookEventName": "PostToolUse",
 *     "additionalContext": "<text>"}}`; additionalContext is "String added to Claude's context alongside the tool
 *     result". Plain stdout is added as context only for UserPromptSubmit, UserPromptExpansion, SessionStart and
 *     PostModelSwitch, and PostToolUse is not among them, so this hook uses the JSON field and never plain stdout.
 *   - matcher: letters, digits, `_`, `-`, `,` and `|` only is a list of exact tool names, so `Write|Edit|MultiEdit`
 *     matches those three tools. timeout: in seconds.
 */
import { spawnSync } from 'node:child_process'
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const GIT_MS = 3000
const INPUT_MS = 5000
const MAX_INPUT = 4 * 1024 * 1024
const TOOLS = ['Write', 'Edit', 'MultiEdit']
const SESSION = /^[A-Za-z0-9_-]{1,128}$/
const FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const STORY_FILE = /^STORY-[A-Za-z0-9._-]{1,100}\.md$/

const WARNING = (folder) =>
  `brief-warning: docs/epics/${folder}/ has no BRIEF.md; start an epic with /sl-epic-new ` +
  '(the brief, then the stories, then the plan approval)'

// ── the file that was written ──

/** git's answer for `args` in `cwd` as text, or null. The caller's GIT_* variables can name another repo: dropped. */
function git(cwd, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  const result = spawnSync('git', ['-c', 'safe.bareRepository=explicit', ...args], {
    cwd,
    env: { ...env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 64 * 1024,
    timeout: GIT_MS,
    encoding: 'utf8',
  })
  return result.status === 0 && !result.error ? result.stdout : null
}

/** { top, folder, file } of the story file the payload wrote, from the real path; null when it is not one. */
function storyOf(payload) {
  const input = payload.tool_input
  if (!TOOLS.includes(payload.tool_name) || input === null || typeof input !== 'object') return null
  const given = input.file_path
  if (typeof given !== 'string' || given === '' || given.length > 4096 || given.includes('\0')) return null
  let absolute = given
  if (!isAbsolute(given)) {
    if (typeof payload.cwd !== 'string' || !isAbsolute(payload.cwd)) return null
    // not path.resolve: it would take `..` out before the links are followed
    absolute = `${payload.cwd}${sep}${given}`
  }
  const real = realpathSync.native(absolute)
  const parts = real.split(sep).slice(-5)
  if (!STORY_FILE.test(basename(real))) return null
  if (parts[0] !== 'docs' || parts[1] !== 'epics' || parts[3] !== 'stories') return null
  if (!FOLDER.test(parts[2]) || !lstatSync(real).isFile()) return null
  const answer = git(dirname(real), ['rev-parse', '--show-toplevel'])?.split('\n')
  if (answer === undefined || answer.length !== 2 || answer[1] !== '' || answer[0] === '') return null
  const top = realpathSync.native(answer[0])
  if (relative(top, real).split(sep).join('/') !== `docs/epics/${parts[2]}/stories/${basename(real)}`) return null
  return { top, folder: parts[2], file: real }
}

/** true when the epic folder holds a BRIEF.md (a file, or a link to one); an error other than "absent" counts too. */
function hasBrief(top, folder) {
  try {
    return statSync(`${top}/docs/epics/${folder}/BRIEF.md`).isFile()
  } catch (error) {
    return error.code !== 'ENOENT' && error.code !== 'ENOTDIR'
  }
}

/** The line to say for the payload, or null. */
function warning(payload) {
  if (payload.hook_event_name !== 'PostToolUse') return null
  if (typeof payload.session_id !== 'string' || !SESSION.test(payload.session_id)) return null
  const story = storyOf(payload)
  if (story === null || hasBrief(story.top, story.folder)) return null
  return WARNING(story.folder)
}

// ── the hook's input and output ──

function readPayload() {
  return new Promise((done) => {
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
    const timer = setTimeout(() => end(null), INPUT_MS)
    process.stdin.on('error', () => end(null))
    process.stdin.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_INPUT) over = true
      else chunks.push(chunk)
    })
    process.stdin.on('end', () => {
      if (over) return end(null)
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        end(value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null)
      } catch {
        end(null)
      }
    })
  })
}

/** What a test replaces. */
export const SYSTEM = Object.freeze({
  readPayload,
  write: (text) => process.stdout.write(text),
})

/** Runs the hook once; the exit code is always 0. */
export async function main(_args, system = SYSTEM) {
  try {
    const payload = await system.readPayload()
    const line = payload === null ? null : warning(payload)
    if (line !== null) {
      const output = { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: line } }
      system.write(`${JSON.stringify(output)}\n`)
    }
  } catch {
    // a warning that cannot be worked out is not given
  }
  return 0
}

/** True when node started this file; false when it was imported. */
function startedHere() {
  // text given to node
  if (process.execArgv.some((option) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(option))) return false
  try {
    const here = realpathSync(fileURLToPath(import.meta.url))
    return typeof process.argv[1] === 'string' && realpathSync(process.argv[1]) === here
  } catch {
    return false
  }
}

if (startedHere()) {
  // a hook that crashes must not look like a failed tool call: whatever is thrown, it ends with exit 0 and no output
  process.on('uncaughtException', () => process.exit(0))
  process.on('unhandledRejection', () => process.exit(0))
  process.exitCode = await main(process.argv.slice(2))
}
