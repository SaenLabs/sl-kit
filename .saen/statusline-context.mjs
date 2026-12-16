#!/usr/bin/env node
// statusline-context.mjs: writes how much context the session uses to a small file, for the compaction reminder.
//
// Part of the process kit (checkpoint layer): identical in every repo, not edited in a repo. It uses Node built-ins
// only and starts no process. Importing it runs nothing; a test imports main and parseInput.
//
// A hook input carries no context size, but the status line input does (`context_window.used_percentage` and
// `context_window.total_input_tokens`). Claude Code runs the status line command often and gives it that JSON on
// stdin. This script reads it and writes <state dir>/context/<session id>.json, `{ time, tokens, percent }`, which
// context-watch.mjs reads. The state dir is $SAEN_STATE_DIR, else ~/.saen-kit (the home of the user record).
//
//   node .saen/statusline-context.mjs            prints one short line, `context 412k (41%)`, for the status line
//   node .saen/statusline-context.mjs --quiet    prints nothing: for an owner whose own status line script pipes the
//                                                JSON to this one, e.g. `tee >(node .saen/statusline-context.mjs --quiet)`
//
// The file is mode 0600 in a 0700 folder, written to a temporary file and renamed. A folder or file that is a link is
// refused (nothing written). The session id must be 1 to 128 letters, digits, `-` or `_`; tokens a whole number from
// 0 to 100,000,000; percent a number from 0 to 100 (missing: null). Anything else writes nothing. It never fails: the
// exit is 0 whatever happens, and the status line text is printed even when the file could not be written.
import { chmodSync, lstatSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

const MAX_INPUT = 1024 * 1024
const MAX_TOKENS = 100_000_000
const SESSION = /^[A-Za-z0-9_-]{1,128}$/

/** { session, tokens, percent } from the status line JSON text, or null when it is not usable. */
export function parseInput(text) {
  let value
  try { value = JSON.parse(text) } catch { return null }
  const window = value?.context_window
  const session = value?.session_id
  if (typeof session !== 'string' || !SESSION.test(session) || window === null || typeof window !== 'object') return null
  const tokens = window.total_input_tokens
  if (!Number.isInteger(tokens) || tokens < 0 || tokens > MAX_TOKENS) return null
  const given = window.used_percentage
  const percent = typeof given === 'number' && Number.isFinite(given) && given >= 0 && given <= 100 ? given : null
  return { session, tokens, percent }
}

/** The status line text for a parsed input. */
export const lineOf = ({ tokens, percent }) =>
  `context ${tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : tokens}${percent === null ? '' : ` (${Math.round(percent)}%)`}`

/** The state folder: $SAEN_STATE_DIR (a full path), else .saen-kit in the home of the user record. */
export function stateDir(env = process.env) {
  const given = env.SAEN_STATE_DIR
  return given !== undefined && given.startsWith('/') ? given : join(userInfo().homedir, '.saen-kit')
}

const isLink = (path) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true

/** Writes the context file; true when written, false when refused or failed. */
export function writeContext(base, parsed, nowMs = Date.now()) {
  const dir = join(base, 'context')
  let temp
  try {
    if (isLink(base) || isLink(dir)) return false
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
    const target = join(dir, `${parsed.session}.json`)
    if (isLink(target)) return false
    temp = join(dir, `.${parsed.session}.${randomBytes(6).toString('hex')}.tmp`)
    writeFileSync(temp, JSON.stringify({ time: nowMs, tokens: parsed.tokens, percent: parsed.percent }), { mode: 0o600, flag: 'wx' })
    renameSync(temp, target)
    return true
  } catch {
    try { if (temp) unlinkSync(temp) } catch { /* nothing to remove */ }
    return false
  }
}

async function readStdin() {
  const chunks = []
  let size = 0
  for await (const chunk of process.stdin) {
    size += chunk.length
    if (size > MAX_INPUT) return ''
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** The whole script: reads stdin, writes the file, prints the line unless quiet. Always returns 0. */
export async function main(argv, input = readStdin, out = (text) => process.stdout.write(text), env = process.env) {
  try {
    const parsed = parseInput(await input())
    if (parsed === null) return 0
    writeContext(stateDir(env), parsed)
    if (!argv.includes('--quiet')) out(`${lineOf(parsed)}\n`)
  } catch { /* never block the status line */ }
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2))
}
