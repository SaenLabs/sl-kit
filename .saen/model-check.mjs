#!/usr/bin/env node
// model-check.mjs: checks the model each agent ran on against the stage it ran, from the epic's token log.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Zero tokens: it uses Node
// built-ins only, reads files, writes none and starts no process.
//
//   node .saen/model-check.mjs --epic <folder>
//
// WHAT IT READS, each read only, under the top folder (the folder that holds this script's .saen):
//   - docs/epics/<folder>/_evidence/agent-runs.jsonl: a regular file of at most 5 MiB, not a link, in real folders
//     (docs, docs/epics, the epic folder and _evidence are never links). Two kinds of line, as release-report.mjs
//     reads them:
//       a hook line (agent-runs.mjs; it has `agentId`): {time, agentId, agentType, stage, story?, branch?, model,
//         inTokens, outTokens, cacheRead, cacheWrite, minutes}. stage is null or text; a text that is not a known
//         stage counts as `other`. model is text or null.
//       a 1.7.0 line of exactly the 8 keys date, story, stage, model, tokens, minutes, kind, note; its stage must be
//         a known stage and its model 1 to 64 of a-z 0-9 . -. It has no agent id: it is shown as `line-<n>`.
//     A line longer than 64 KiB, not JSON, or of neither shape is skipped and named by its line number; a blank line
//     is passed over. A skipped line is not a failure.
//   - the story files: docs/epics/<folder>/stories/STORY-<id>.md or STORY-<id>-<anything>.md (one regular file, at
//     most 1 MiB), for the stories that `build` and `fix` lines name. Its model is the first word of its first
//     `**Model**:` line, when that word is fable, opus, sonnet or haiku; otherwise the story model is unknown.
//
// THE TIER of a model is the first of fable, opus, sonnet, haiku (in that order) that its lower-case name holds, so a
// name holding two gives the same answer every run; none, or no model: `unknown`, printed, never a failure.
//
// THE STAGE TABLE (WORKFLOW's "Which model runs each stage", and ruling R32 of kit 1.8.0), frozen below as STAGE_TABLE:
//   research, tests, walk, checks: sonnet       stories: opus
//   build: the story's tier                    merge: sonnet or opus
//   fix: the story's tier or opus              fix-review: fable (a fix-diff pass is logged as fix-review, on Fable)
//   final-review: opus or fable                security-review, design-attack: fable
//   other: any but fable
//
// WHAT IT PRINTS (stdout). First one line `model-check: <n> lines read, <s> skipped, <f> findings, <u> stage
// unknown, <x> on fable outside its stages`; then one line per finding, those that fail first, at most 199 of them,
// then `… and <k> more` when there are more:
//   model-check: <agentId> ran <stage> on fable: fable runs only the design attack, the security review and the final review
//   model-check: <agentId> <stage> on <tier>: <why>
// with <why> one of: `off the stage table (wants <tiers>)`, `escalated` (a build on opus for a story whose line says
// sonnet: the escalation rule), `story model unknown` (a build or fix whose story has no readable model), `model
// unknown` (the tier is unknown), `stage unknown` (the line's stage is null; <stage> is shown as `-`; on fable it
// fails). A skipped line
// is `model-check: line <n>: <reason>: skipped`. Every printed value is cut and has anything but a-z A-Z 0-9 . _ : -
// replaced by `?`.
//
// Exit codes: 0 nothing fails (every finding above but the first is printed for the lead, not a failure); 1 a line on
// fable has a stage other than design-attack, security-review, final-review and fix-review, or no token log for the
// epic (`model-check: no token log for <folder>`), or the log cannot be read (a link, not a regular file, over 5 MiB:
// named, not read); 2 bad arguments, or the script was not started from its file but as a folder, through stdin or
// with -e; 3 a system that is neither Linux nor macOS. A line on fable whose stage is null is `stage unknown` and fails
// too (exit 1, R56 M9; counted in both <u> and <x>), so release-report.mjs check, which prints model-check's lines
// when it exits non-zero, shows the count; on another tier a null stage is printed, never a failure.
//
// Importing this file runs nothing. It exports SYSTEM, main, tierOf and STAGE_TABLE, for its tests; a test passes its
// own system to main.
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const NAME = 'model-check'
const USAGE = 'usage: node .saen/model-check.mjs --epic <folder>'
const KIB = 1024
const MIB = 1024 * KIB
const MAX_LOG = 5 * MIB
const MAX_LOG_LINE = 64 * KIB
const MAX_STORY = MIB
const MAX_PRINTED = 199
const MAX_SHOWN = 64
const EPIC = /^\d{1,4}-[a-z0-9][a-z0-9.-]{0,79}$/
const STORY_ID = /^\d{1,4}\.\d{1,4}$/
const LOG_MODEL = /^[a-z0-9][a-z0-9.-]{0,63}$/
const LOG_STORY = /^(?:\d{1,4}\.\d{1,4}|-)$/
const MODEL_LINE = /^\*\*Model\*\*:[ \t]*([A-Za-z]+)/m
const OLD_KEYS = ['date', 'story', 'stage', 'model', 'tokens', 'minutes', 'kind', 'note']

/** The tiers, in the order a model name is searched for them. */
export const TIERS = Object.freeze(['fable', 'opus', 'sonnet', 'haiku'])
/** The stages Fable may run. */
const FABLE_STAGES = Object.freeze(['design-attack', 'security-review', 'final-review', 'fix-review'])
/** Stage -> the tiers it may run on; `story: true` adds the story's own tier. */
export const STAGE_TABLE = Object.freeze({
  research: Object.freeze({ tiers: Object.freeze(['sonnet']), story: false }),
  tests: Object.freeze({ tiers: Object.freeze(['sonnet']), story: false }),
  walk: Object.freeze({ tiers: Object.freeze(['sonnet']), story: false }),
  checks: Object.freeze({ tiers: Object.freeze(['sonnet']), story: false }),
  stories: Object.freeze({ tiers: Object.freeze(['opus']), story: false }),
  build: Object.freeze({ tiers: Object.freeze([]), story: true }),
  merge: Object.freeze({ tiers: Object.freeze(['sonnet', 'opus']), story: false }),
  fix: Object.freeze({ tiers: Object.freeze(['opus']), story: true }),
  'fix-review': Object.freeze({ tiers: Object.freeze(['fable']), story: false }),
  'final-review': Object.freeze({ tiers: Object.freeze(['opus', 'fable']), story: false }),
  'security-review': Object.freeze({ tiers: Object.freeze(['fable']), story: false }),
  'design-attack': Object.freeze({ tiers: Object.freeze(['fable']), story: false }),
  other: Object.freeze({ tiers: Object.freeze(['opus', 'sonnet', 'haiku']), story: false }),
})
const STAGES = Object.keys(STAGE_TABLE)
const FABLE_WHY = 'fable runs only the design attack, the security review and the final review'

/** Everything this script asks of the system besides its files. A test passes its own to main. */
export const SYSTEM = Object.freeze({
  platform: process.platform,
  root: resolve(fileURLToPath(new URL('..', import.meta.url))),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
})

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
/** A value as it may be printed: cut, and anything outside a-z A-Z 0-9 . _ : - as `?`. */
const shown = (value) => String(value).slice(0, MAX_SHOWN).replace(/[^A-Za-z0-9._:-]/g, '?')

/** The tier of a model name: the first of TIERS its lower-case name holds, else 'unknown'. */
export function tierOf(model) {
  if (typeof model !== 'string') return 'unknown'
  const name = model.toLowerCase()
  return TIERS.find((tier) => name.includes(tier)) ?? 'unknown'
}

// ── reading files ────────────────────────────────────────────────────────────

/** 'folder', 'file', 'link', 'other' or 'missing' for a path; a link is never followed. */
function kindOf(path) {
  try {
    const info = lstatSync(path)
    return info.isSymbolicLink() ? 'link' : info.isDirectory() ? 'folder' : info.isFile() ? 'file' : 'other'
  } catch {
    return 'missing'
  }
}

/** { bytes } of a regular file of at most `max` bytes, opened without following a link, or { why }. */
function readRegular(path, max) {
  const kind = kindOf(path)
  if (kind === 'missing') return { why: 'missing' }
  if (kind === 'link') return { why: 'is a symbolic link' }
  if (kind !== 'file') return { why: 'is not a regular file' }
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    const info = fstatSync(fd)
    if (!info.isFile()) return { why: 'is not a regular file' }
    if (info.size > max) return { why: `is over ${max / MIB} MiB` }
    const bytes = Buffer.alloc(info.size)
    let done = 0
    while (done < info.size) {
      const read = readSync(fd, bytes, done, info.size - done, done)
      if (read === 0) break
      done += read
    }
    return { bytes: bytes.subarray(0, done) }
  } catch {
    return { why: 'cannot be read' }
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** The tier of a story's `**Model**:` line, or 'unknown'. Cached per story id. */
function storyTier(storiesDir, id, cache) {
  if (cache.has(id)) return cache.get(id)
  let tier = 'unknown'
  if (STORY_ID.test(id) && kindOf(storiesDir) === 'folder') {
    let names = []
    try {
      names = readdirSync(storiesDir).filter((name) => name === `STORY-${id}.md` || (name.startsWith(`STORY-${id}-`) && name.endsWith('.md')))
    } catch {
      names = []
    }
    if (names.length === 1) {
      const read = readRegular(join(storiesDir, names[0]), MAX_STORY)
      const word = read.bytes === undefined ? null : MODEL_LINE.exec(read.bytes.toString('utf8'))?.[1]?.toLowerCase()
      if (word !== undefined && word !== null && TIERS.includes(word)) tier = word
    }
  }
  cache.set(id, tier)
  return tier
}

// ── the log ──────────────────────────────────────────────────────────────────

/** A log line as { agentId, stage, model, story }, or the reason it is skipped. */
function entryOf(bytes, number) {
  if (bytes.length > MAX_LOG_LINE) return `longer than ${MAX_LOG_LINE} bytes`
  let value
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return 'not UTF-8 JSON'
  }
  if (!isObject(value)) return 'not a JSON object'
  if (Object.hasOwn(value, 'agentId')) {
    if (typeof value.agentId !== 'string') return 'agentId is not text'
    if (value.stage !== null && typeof value.stage !== 'string') return 'stage is not text or null'
    if (value.model !== null && typeof value.model !== 'string') return 'model is not text or null'
    if (value.story !== undefined && typeof value.story !== 'string') return 'story is not text'
    const stage = value.stage === null ? null : STAGES.includes(value.stage) ? value.stage : 'other'
    return { agentId: value.agentId, stage, model: value.model, story: value.story ?? null }
  }
  const keys = Object.keys(value)
  if (keys.length !== OLD_KEYS.length || !OLD_KEYS.every((key) => Object.hasOwn(value, key))) return 'neither a hook line nor a 1.7.0 line'
  if (typeof value.story !== 'string' || !LOG_STORY.test(value.story)) return 'story is not XX.N or -'
  if (!STAGES.includes(value.stage)) return 'stage is not one of the known stages'
  if (typeof value.model !== 'string' || !LOG_MODEL.test(value.model)) return 'model is not 1 to 64 of a-z 0-9 . -'
  return { agentId: `line-${number}`, stage: value.stage, model: value.model, story: value.story }
}

/** The log's lines, split at newlines: [{ number, bytes }], blank lines left out. */
function linesOf(bytes) {
  const lines = []
  let start = 0
  let number = 0
  while (start < bytes.length) {
    let end = bytes.indexOf(0x0a, start)
    if (end === -1) end = bytes.length
    number += 1
    let piece = bytes.subarray(start, end)
    if (piece.length > 0 && piece[piece.length - 1] === 0x0d) piece = piece.subarray(0, piece.length - 1)
    start = end + 1
    if (piece.length === 0 || /^\s*$/.test(piece.toString('latin1'))) continue
    lines.push({ number, bytes: piece })
  }
  return lines
}

// ── the check ────────────────────────────────────────────────────────────────

/** The finding of one entry: null, or { fails, text, stageUnknown }. */
function judge(entry, storyTierOf) {
  const tier = tierOf(entry.model)
  const id = shown(entry.agentId)
  if (entry.stage === null) return { fails: tier === 'fable', stageUnknown: true, text: `${NAME}: ${id} - on ${tier}: stage unknown` } // Fable unseen by stage fails (R56 M9)
  const stage = entry.stage
  if (tier === 'fable' && !FABLE_STAGES.includes(stage)) return { fails: true, text: `${NAME}: ${id} ran ${stage} on fable: ${FABLE_WHY}` }
  const line = (why) => ({ fails: false, text: `${NAME}: ${id} ${stage} on ${tier}: ${why}` })
  if (tier === 'unknown') return line('model unknown')
  const row = STAGE_TABLE[stage]
  const allowed = [...row.tiers]
  let story = null
  if (row.story) {
    story = entry.story !== null && STORY_ID.test(entry.story) ? storyTierOf(entry.story) : 'unknown'
    if (story !== 'unknown' && !allowed.includes(story)) allowed.push(story)
  }
  if (allowed.includes(tier)) return null
  if (stage === 'build' && story === 'sonnet' && tier === 'opus') return line('escalated')
  if (row.story && story === 'unknown') return line('story model unknown')
  return line(`off the stage table (wants ${allowed.join(' or ')})`)
}

function check(system, folder) {
  const root = system.root
  const parts = ['docs', join('docs', 'epics'), join('docs', 'epics', folder), join('docs', 'epics', folder, '_evidence')]
  for (const part of parts) {
    const kind = kindOf(join(root, part))
    if (kind === 'missing') {
      system.out(`${NAME}: no token log for ${folder}\n`)
      return 1
    }
    if (kind !== 'folder') {
      system.out(`${NAME}: ${part.split('\\').join('/')} is ${kind === 'link' ? 'a symbolic link' : 'not a folder'}: not read\n`)
      return 1
    }
  }
  const where = `docs/epics/${folder}/_evidence/agent-runs.jsonl`
  const read = readRegular(join(root, 'docs', 'epics', folder, '_evidence', 'agent-runs.jsonl'), MAX_LOG)
  if (read.bytes === undefined) {
    system.out(read.why === 'missing' ? `${NAME}: no token log for ${folder}\n` : `${NAME}: ${where} ${read.why}: not read\n`)
    return 1
  }
  const storiesDir = join(root, 'docs', 'epics', folder, 'stories')
  const cache = new Map()
  const storyTierOf = (id) => storyTier(storiesDir, id, cache)
  const failing = []
  const others = []
  let total = 0
  let skipped = 0
  let stageUnknown = 0
  for (const { number, bytes } of linesOf(read.bytes)) {
    total += 1
    const entry = entryOf(bytes, number)
    if (typeof entry === 'string') {
      skipped += 1
      others.push(`${NAME}: line ${number}: ${entry}: skipped`)
      continue
    }
    const found = judge(entry, storyTierOf)
    if (found === null) continue
    if (found.stageUnknown) stageUnknown += 1
    ;(found.fails ? failing : others).push(found.text)
  }
  const findings = failing.length + others.length - skipped
  system.out(`${NAME}: ${total} lines read, ${skipped} skipped, ${findings} findings, ${stageUnknown} stage unknown, ${failing.length} on fable outside its stages\n`)
  const all = [...failing, ...others]
  for (const text of all.slice(0, MAX_PRINTED)) system.out(`${text}\n`)
  if (all.length > MAX_PRINTED) system.out(`… and ${all.length - MAX_PRINTED} more\n`)
  return failing.length > 0 ? 1 : 0
}

/** The epic folder from the arguments, or null when they are bad. */
function parse(args) {
  if (args.length !== 2 || args[0] !== '--epic' || !EPIC.test(args[1])) return null
  return args[1]
}

/** Returns the exit code. A test passes its own system; the command line cannot. */
export async function main(args, system = SYSTEM) {
  if (system.platform !== 'linux' && system.platform !== 'darwin') {
    system.err(`${NAME}: not supported on ${shown(system.platform)}\n`)
    return 3
  }
  const folder = parse(args)
  if (folder === null) {
    system.err(`${NAME}: the arguments are missing, unknown or badly shaped\n${USAGE}\n`)
    return 2
  }
  try {
    return check(system, folder)
  } catch (error) {
    system.err(`${NAME}: an error: ${shown(error instanceof Error ? error.message : String(error))}\n`)
    return 1
  }
}

/**
 * How node started this script: 'file' from its file, also through a symbolic link; 'text' when node was given
 * its text, through stdin or with -e; 'search' when node had to look for it (`node <folder>`, or `node x` for
 * x.js); null when it was not started but imported. (As in story-ready.mjs.)
 */
function startedFrom() {
  try {
    const own = fileURLToPath(import.meta.url)
    if (/^\[eval\d+\]$/.test(basename(own))) return 'text'
    const [, arg] = process.argv
    if (process.execArgv.some((option) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(option))) return null
    const script = realpathSync(own)
    if (existsSync(arg) && realpathSync(arg) === script) return 'file'
    if (!isAbsolute(arg)) return null
    return realpathSync(createRequire(own).resolve(arg)) === script ? 'search' : null
  } catch {
    return null
  }
}

const started = startedFrom()
if (started === 'file') {
  process.exitCode = await main(process.argv.slice(2))
} else if (started !== null) {
  process.stderr.write(`${NAME}: start this script from its file, by its full name, not from a folder, through stdin or with -e\n${USAGE}\n`)
  process.exitCode = 2
}
