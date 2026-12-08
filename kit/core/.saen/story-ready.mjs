#!/usr/bin/env node
// story-ready.mjs: the READY check of a story's `## Done When`, with no agent. It finds the boxes still unticked,
// the ticked boxes that carry no evidence, and the evidence that names a file or folder that is not there.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and opt-in.mjs's openRepo only, and it changes nothing.
//
//   node .saen/story-ready.mjs --story <story file> [--base <ref>]
//
// It prints one line per finding, in the order of the items, then nothing else; or, when there is none,
// `story-ready: ready (<n> items)`:
//   story-ready: unticked: <ID>            an item with `- [ ]`
//   story-ready: no evidence: <ID>         an item with `- [x]` and no indented `- →` line beneath it
//   story-ready: missing: <path> (<ID>)    a path in an evidence line that is no file or folder under the top folder
// <ID> is the item's ID (`DW-1`, bold or plain, at the start of its text), or the first 60 characters of its text
// (its lines joined by single spaces) when it has none.
//
// Exit codes: 0 ready; 1 at least one finding (every one is listed); 2 bad arguments, a story file that cannot be
// read (a regular file of at most 1 MiB, UTF-8) or has no `## Done When` section, a folder that is no repo, or the
// script was not started from its file but as a folder, through stdin or with -e.
//
// THE ITEMS. The section runs from the line `## Done When` to the next line that starts `## `. An item is a line at
// the left edge that starts `- [ ]`, `- [x]` or `- [X]`, with the indented lines under it (a blank line between them
// does not end it); a line at the left edge that is no box ends it. Its EVIDENCE is each indented line that starts
// `- →`, with the lines under it that are indented deeper (a sibling note at the same depth is no evidence, and an
// evidence line at the left edge is no evidence of any item). A path named in the item's own text is not read: a
// story names the files it will create.
//
// THE PATHS. Each code span (`like this`) of an evidence line that holds a `/`, no whitespace and no `<`, `>`, `*` or
// `://` is a path, with a trailing `:N` or `:N-M` dropped. It is read from the top folder (the working folder's repo,
// by opt-in.mjs's openRepo); it holds when, after following links, it is a file or a folder inside that folder. A path
// outside it, also an absolute one, is missing, whatever is there. A path named twice by one item is listed once.
//
// --base <ref> is read and checked for its shape (a branch, tag or commit name); this check does not use it.
//
// Every printed value has its control characters and direction marks escaped. Importing this file runs nothing. It
// exports SYSTEM, main and doneWhenItems, for its tests; a test passes its own system to main.
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { openRepo } from './opt-in.mjs'

const NAME = 'story-ready'
const USAGE = 'usage: node .saen/story-ready.mjs --story <story file> [--base <ref>]'
const MAX_STORY = 1024 * 1024
const LABEL_LENGTH = 60
// a branch, tag or commit name, and ~ ^ @ for a relative one: nothing a shell or git would read as an option
const BASE = /^[A-Za-z0-9._/~^@-]{1,256}$/
// an item's ID: `**DW-1**` (bold, any prefix of 1 to 6 capitals) or a plain `DW-1`, at the start of its text
const ID = /^(?:\*\*([A-Z]{1,6}-\d+[a-z]?(?:\.\d+)*)[:.)]?\*\*|(DW-\d+[a-z]?(?:\.\d+)*)(?![\w-]))/
// control characters, and the Unicode marks that reorder the text around them or break a line
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g // eslint-disable-line no-control-regex

/** Everything this script asks of the system besides its files and git. A test passes its own to main. */
export const SYSTEM = Object.freeze({
  cwd: () => process.cwd(),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
})

class CannotCheck extends Error {}
const cannot = (why) => {
  throw new CannotCheck(why)
}

/** A text as it may be printed: a control or direction character as \xNN or \uNNNN. */
const show = (text) =>
  String(text).replace(HIDDEN, (c) => {
    const code = c.charCodeAt(0)
    return code <= 0xff ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`
  })

// ── reading the story's ## Done When ─────────────────────────────────────────

/**
 * The items of `## Done When`, in order: `{ ticked, label, evidence }`, where `evidence` is the lines of each
 * `- →` block. null when the story has no such section.
 */
export function doneWhenItems(text) {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((l) => /^## Done When\s*$/.test(l))
  if (start === -1) return null
  const raw = []
  let current = null
  for (const line of lines.slice(start + 1)) {
    if (/^## /.test(line)) break
    const box = /^- \[([ xX])\](?:\s+(.*))?$/.exec(line)
    if (box) {
      current = { ticked: box[1] !== ' ', lines: [box[2] ?? ''] }
      raw.push(current)
    } else if (current !== null) {
      if (line.trim() === '' || /^\s/.test(line)) current.lines.push(line)
      else current = null // a line at the left edge that is no box ends the item
    }
  }
  return raw.map(split)
}

/** One item: its text, and the evidence blocks beneath it. */
function split(item) {
  const text = [item.lines[0]]
  const evidence = []
  let block = null
  let depth = 0
  for (const line of item.lines.slice(1)) {
    const lead = /^\s*/.exec(line)[0].length
    if (block !== null && (line.trim() === '' || lead > depth)) {
      block.push(line)
      continue
    }
    block = null
    if (/^\s+- →/.test(line)) {
      block = [line]
      depth = lead
      evidence.push(block)
    } else text.push(line)
  }
  const joined = text.join(' ').replace(/\s+/g, ' ').trim()
  const id = ID.exec(joined)
  return { ticked: item.ticked, label: id ? (id[1] ?? id[2]) : [...joined].slice(0, LABEL_LENGTH).join(''), evidence }
}

/** The paths the code spans of `lines` name, once each (THE PATHS at the top of this file). */
function pathsOf(lines) {
  const paths = []
  for (const line of lines) {
    for (const m of line.matchAll(/`([^`]+)`/g)) {
      const span = m[1]
      if (!span.includes('/') || /[\s<>*]|:\/\//.test(span)) continue
      const path = span.replace(/:\d+(?:-\d+)?$/, '')
      if (!paths.includes(path)) paths.push(path)
    }
  }
  return paths
}

/** True when `path` is a file or a folder inside `top`, after following links. */
function isUnder(top, path) {
  try {
    const real = realpathSync(resolve(top, path))
    const rel = relative(top, real)
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false
    const stat = statSync(real)
    return stat.isFile() || stat.isDirectory()
  } catch {
    return false
  }
}

// ── the story file ───────────────────────────────────────────────────────────

function readStory(path) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > MAX_STORY) cannot(`the story file is not a regular file of at most ${MAX_STORY} bytes`)
    return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(fd))
  } catch (error) {
    if (error instanceof CannotCheck) throw error
    cannot('the story file cannot be read as UTF-8 text')
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

// ── the command line ─────────────────────────────────────────────────────────

/** { story, base } from the arguments, or null when they are not --story <file> and at most one --base <ref>. */
function parse(args) {
  const found = { story: null, base: null }
  for (let i = 0; i < args.length; i += 2) {
    const key = { '--story': 'story', '--base': 'base' }[args[i]]
    if (key === undefined || found[key] !== null || i + 1 >= args.length || typeof args[i + 1] !== 'string') return null
    found[key] = args[i + 1]
  }
  if (found.story === null || found.story === '') return null
  if (found.base !== null && (!BASE.test(found.base) || found.base.startsWith('-'))) return null
  return found
}

/** Prints the findings or the ready line. Returns the exit code. */
function check(system, asked) {
  const { ok, error, top } = openRepo(system.cwd())
  if (ok !== true || typeof top !== 'string') cannot(error || 'the repo cannot be read')
  const items = doneWhenItems(readStory(resolve(system.cwd(), asked.story)))
  if (items === null) cannot('the story file has no ## Done When section')
  const root = realpathSync(top)
  const findings = []
  for (const item of items) {
    const label = show(item.label)
    if (!item.ticked) findings.push(`${NAME}: unticked: ${label}`)
    else if (item.evidence.length === 0) findings.push(`${NAME}: no evidence: ${label}`)
    for (const path of pathsOf(item.evidence.flat())) {
      if (!isUnder(root, path)) findings.push(`${NAME}: missing: ${show(path)} (${label})`)
    }
  }
  if (findings.length === 0) {
    system.out(`${NAME}: ready (${items.length} items)\n`)
    return 0
  }
  for (const line of findings) system.out(`${line}\n`)
  return 1
}

/** Returns the exit code. A test passes its own system; the command line cannot. */
export async function main(args, system = SYSTEM) {
  const asked = parse(args)
  if (asked === null) {
    system.err(`${NAME}: the arguments are missing, unknown or badly shaped\n${USAGE}\n`)
    return 2
  }
  try {
    return check(system, asked)
  } catch (error) {
    if (error instanceof CannotCheck) system.err(`${NAME}: ${show(error.message)}\n`)
    else system.err(`${NAME}: an error: ${show(error instanceof Error ? error.message : String(error))}\n`)
    return 2
  }
}

/**
 * How node started this script: 'file' from its file, also through a symbolic link; 'text' when node was given
 * its text, through stdin or with -e; 'search' when node had to look for it (`node <folder>`, or `node x` for
 * x.js); null when it was not started but imported. (As in local-gate.mjs.)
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
