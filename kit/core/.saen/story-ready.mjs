#!/usr/bin/env node
// story-ready.mjs: two checks with no agent. The READY check of a story's `## Done When` finds the boxes still
// unticked, the ticked boxes that carry no evidence, and the evidence that names a file or folder that is not there.
// The open-questions check of an epic finds a question that one story leaves to another with no ruling.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and opt-in.mjs's openRepo only, and it changes nothing.
//
//   node .saen/story-ready.mjs --story <story file> [--base <ref>] [--transcript <session log>] [--driven <epic folder>]
//   node .saen/story-ready.mjs open-questions --epic <epic folder>
// --driven: drive.mjs's READY call passes it; it counts only while the drive register lists the epic
// (story-ready-records.mjs TOKEN LINE: the driver's retro adds the line)
//
// The first prints one line per finding, in the order of the items, then nothing else; or, when there is none and the
// approvals verdict (APPROVALS below) allows, `story-ready: ready (<n> items)`:
//   story-ready: unticked: <ID>            an item with `- [ ]`
//   story-ready: no evidence: <ID>         an item with `- [x]` and no indented `- →` line beneath it
//   story-ready: missing: <path> (<ID>)    a path in an evidence line that is no file or folder under the top folder
// <ID> is the item's ID (`DW-1`, bold or plain, at the start of its text), or the first 60 characters of its text
// (its lines joined by single spaces) when it has none.
//
// A FINAL-GATE ITEM is one whose text starts `**Final gate:**` (the story template's box for the epic's lean checks and
// the release run, which only the final gate can tick). It is not checked at READY: it prints
// `story-ready: final gate, not checked at READY: <the first 60 characters after the mark>`, first, is never a
// finding, and is not counted in `ready (<n> items)`. The coordinator ticks it, with its evidence, at the final gate.
//
// Exit codes: 0 ready; 1 at least one finding (every one is listed), or the epic is not approved; 2 bad arguments, a
// story file that cannot be read (a regular file of at most 1 MiB, UTF-8) or has no `## Done When` section or no check
// box in it, a folder that is no repo, or the script was not started from its file but as a folder, through stdin or
// with -e; 3 the approvals settings are in error (approvals.mjs's own exit 3: the gate then refuses, it is not off).
//
// THE ITEMS. The section runs from the line `## Done When` to the next line that starts `## `. An item is a line at
// the left edge that starts `- [ ]`, `- [x]` or `- [X]`, with the indented lines under it (a blank line between them
// does not end it); a line at the left edge that is no box ends it. Its EVIDENCE is each indented line that starts
// `- →`, with the lines under it that are indented deeper (a sibling note at the same depth is no evidence, and an
// evidence line at the left edge is no evidence of any item). A path named in the item's own text is not read: a
// story names the files it will create. A section with no item at all is exit 2, never `ready (0 items)`. A story
// with more than one `## Done When` section is a finding, `story-ready: more than one ## Done When section (<n>): a
// story has one`, and never ready (kit 1.8.2, R14 M4): only the first is read here.
//
// THE PATHS. Each code span (`like this`) of an evidence line that holds a `/`, no whitespace and no `<`, `>`, `*` or
// `://` is a path, with a trailing `:N` or `:N-M` dropped; a span that starts with `@` (a package name, `@scope/name`)
// is not one. It is read from the top folder (the working folder's repo, by opt-in.mjs's openRepo); it holds when,
// after following links, it is a file or a folder inside that folder. A path outside it, also an absolute one, is
// missing, whatever is there. A path named twice by one item is listed once.
//
// --base <ref> is read and checked for its shape (a branch, tag or commit name); only the records rules use it.
//
// RECORDS (kit 1.8.2), with `checks.ready` on in the default branch's committed settings (R18: opt-in.mjs's
// reader, never HEAD's; by default with the guard layer):
// story-ready-records.mjs's rules (see its top) add their findings after the ones above: an `own-tests` record of
// the story's tip holding its new or changed test files, a `live-call` record for a `**Live service**:` story, and
// each `DW-n` item's requirement text unchanged since --base, and a green record of the whole unit suite covering the
// tip (1.9.0, unless the default branch's unitsBeforeReady is false). The committed story at HEAD is then the one judged.
// Off, no record is read. Settings in error print `story-ready: settings in error: ...` (unless the approvals
// lines say so) and exit 3, never ready.
//
// APPROVALS (kit 1.8.1), for repos without the guard layer. After the lines above it prints approvals.mjs's verdict
// for the epic of the story (the story id from the file's name, STORY-<epic>.<n>-*.md): nothing when the gate is
// off; `approvals: approved` (or the exempt line, `bug lane`); or the `approvals: <record>: <state>`
// lines and the `story-ready: epic <folder> is not approved for building. ...` line, with no `ready` line before
// them, and the exit code is 1. Those lines do not offer SAEN_GUARD_OVERRIDE. Kit 1.9.0: an
// approvals refusal is owner-only. It ends with the owner-away words, and passes only when SAEN_GUARD_OVERRIDE quotes
// the owner's own words (require-lease.mjs ownerPass; guard-records.mjs's first refusal line of the epic; the session
// log), logged with ownerOnly. Settings in error print `approvals: settings in error: ...` and exit 3. Without --transcript
// (kit 1.8.4) the words are read as `approvals.mjs check` reads them by hand: from the log of the session each record
// names, else the caller's (CLAUDE_CODE_SESSION_ID), so invented words are refused. With no log to read it prints that
// the owner's words were not checked; that alone is exit 0 when every default ref's kit lock lists the guard layer
// (the guard reads the words at the build's start), else exit 1 with no ready line.
//
// OPEN QUESTIONS. `open-questions --epic <folder>` reads the story files `<folder>/stories/STORY-<x>.<y>*.md` and the
// epic's `<folder>/BATCHES.md`; it needs no repo, and the folder may be anywhere. In each story, the sections
// `## Issues` and `## Open questions` hold rows: a table row (its status is the cell under the `Status` heading, or the
// second cell) or a list item (its status is the word after `Status:`, and the lines indented under it belong to it).
// A row whose status is `Open` (the unfilled `Open / Fixed / Blocked` is not) and whose text names another story of
// the epic, as `STORY-<x>.<y>` or `<x>.<y>` of a story file that is there (another epic's story, a story that is not
// there and the story's own number do not count), is an open question between the two. It is ruled when the row says
// `Ruled: R<n>` and the BATCHES.md has a table row that starts `| R<n> |`. Each other one prints, for each story it
// names, `story-ready: open question between STORY-<a> and STORY-<b>: <the issue, at most 200 characters>` and the exit
// code is 1; none: `story-ready: no open questions between stories`, exit 0. Exit 2: no such folder, no `stories` folder
// or story file in it, or a file that cannot be read (a regular file of at most 1 MiB, UTF-8).
//
// Every printed value has its control characters and direction marks escaped. Importing this file runs nothing. It
// exports SYSTEM, main, doneWhenItems and openQuestions (which local-gate.mjs's pr-check runs), for its tests; a test
// passes its own system to main.
import { closeSync, constants, existsSync, fstatSync, openSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { openRepo } from './opt-in.mjs'
import { gate, verdictLines } from './approvals.mjs'
import { byHand, guardListed, onlyNotChecked } from './approvals-mockups.mjs'
import { readyFindings, readySettings, SYSTEM as RECORDS_SYSTEM } from './story-ready-records.mjs'
import { storyReadyLines } from './plan-spec.mjs'; import { attackOwed } from './rereview-gate.mjs' // kit 1.9.8, under rules198: the story's spec check and its ticked break-it items; an added story's design attack (119.20)
const lease = await import('./require-lease.mjs').catch(() => null) // beside this file, but a lab may not copy it

const NAME = 'story-ready'
const USAGE = ['usage: node .saen/story-ready.mjs --story <story file> [--base <ref>] [--transcript <session log>] [--driven <epic folder>]', '       node .saen/story-ready.mjs open-questions --epic <epic folder>'].join('\n')
const MAX_STORY = 1024 * 1024
const LABEL_LENGTH = 60
const QUESTION_LENGTH = 200
// a branch, tag or commit name, and ~ ^ @ for a relative one: nothing a shell or git would read as an option
const BASE = /^[A-Za-z0-9._/~^@-]{1,256}$/
// an item's ID: `**DW-1**` (bold, any prefix of 1 to 6 capitals) or a plain `DW-1`, at the start of its text
const ID = /^(?:\*\*([A-Z]{1,6}-\d+[a-z]?(?:\.\d+)*)[:.)]?\*\*|(DW-\d+[a-z]?(?:\.\d+)*)(?![\w-]))/
// the guard's override offer at the end of a refusal line: this script reads no override, so it is cut (APPROVALS)
const OVERRIDE = / Override: SAEN_GUARD_OVERRIDE=.*$/
// the mark of a final-gate item, at the start of its text
const FINAL_GATE = /^\*\*Final gate:\*\*\s*/
// control characters, and the Unicode marks that reorder the text around them or break a line
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g // eslint-disable-line no-control-regex

/** Everything this script asks of the system besides its files and git. A test passes its own to main. */
export const SYSTEM = Object.freeze({
  cwd: () => process.cwd(),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  records: RECORDS_SYSTEM, // story-ready-records.mjs's system: git, the state folder, the record reader
  env: (name) => process.env[name], // CLAUDE_CODE_SESSION_ID, for the approvals' words read by hand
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
  const gate = FINAL_GATE.exec(joined)
  if (gate !== null) return { ticked: item.ticked, label: [...joined.slice(gate[0].length)].slice(0, LABEL_LENGTH).join(''), evidence, finalGate: true }
  return { ticked: item.ticked, label: id ? (id[1] ?? id[2]) : [...joined].slice(0, LABEL_LENGTH).join(''), evidence, finalGate: false }
}

/** The paths the code spans of `lines` name, once each (THE PATHS at the top of this file). */
function pathsOf(lines) {
  const paths = []
  for (const line of lines) {
    for (const m of line.matchAll(/`([^`]+)`/g)) {
      const span = m[1]
      if (!span.includes('/') || span.startsWith('@') || /[\s<>*]|:\/\//.test(span)) continue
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

function readStory(path, what = 'the story file') {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > MAX_STORY) cannot(`${what} is not a regular file of at most ${MAX_STORY} bytes`)
    return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(fd))
  } catch (error) {
    if (error instanceof CannotCheck) throw error
    cannot(`${what} cannot be read as UTF-8 text`)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

// ── open questions between stories ───────────────────────────────────────────

const STORY_FILE = /^STORY-(\d+)\.(\d+[a-z]?)(?:-.*)?\.md$/
const SECTION = /^## (?:issues|open questions?)\b/i
const RULED = /\bRuled:\s*R(\d+)\b/g
const ONE_LINE = (text) => text.replace(/\s+/g, ' ').trim()
const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim())

/** The rows of `## Issues` and `## Open questions`: `{ issue, text, open }` (the issue's words, the whole row, Open). */
function issueRows(text) {
  const rows = []
  let inside = false
  let table = null // the index of the status cell of the table being read, or null between tables
  let bullet = null
  for (const line of text.split(/\r?\n/)) {
    if (/^## /.test(line)) {
      inside = SECTION.test(line)
      table = bullet = null
    } else if (!inside) {
      continue
    } else if (/^\s*\|/.test(line)) {
      bullet = null
      const row = cells(line)
      if (table === null) {
        const status = row.findIndex((cell) => /^status$/i.test(cell))
        table = status === -1 ? 1 : status // the header row
      } else if (!row.every((cell) => /^:?-+:?$/.test(cell))) {
        rows.push({ issue: ONE_LINE(row[table === 0 ? 1 : 0] ?? ''), text: ONE_LINE(row.join(' | ')), open: /^open\b(?!\s*\/)/i.test(row[table] ?? '') })
      }
    } else if (/^(?:[-*]|\d+[.)])\s/.test(line)) {
      table = null
      bullet = { lines: [line.replace(/^(?:[-*]|\d+[.)])\s+/, '')] }
      rows.push(bullet)
    } else if (bullet !== null && /^\s+\S/.test(line)) {
      bullet.lines.push(line)
    } else if (line.trim() !== '') {
      table = bullet = null
    }
  }
  return rows.map((row) => {
    if (row.lines === undefined) return row
    const joined = ONE_LINE(row.lines.join(' '))
    return { issue: joined, text: joined, open: /\bStatus:\s*open\b/i.test(joined) }
  })
}

/** The stories of an epic folder, in order: { prefix, id, name, text }; refuses a folder with none. */
function readStories(folder) {
  let names
  try {
    names = readdirSync(join(folder, 'stories'))
  } catch {
    cannot('the epic folder has no stories folder')
  }
  const found = names.map((name) => ({ name, match: STORY_FILE.exec(name) })).filter((one) => one.match !== null)
  if (found.length === 0) cannot('the epic folder has no story files')
  return found
    .map(({ name, match }) => ({ prefix: match[1], tail: match[2], id: `${match[1]}.${match[2]}`, name }))
    .sort((a, b) => Number(a.prefix) - Number(b.prefix) || parseInt(a.tail, 10) - parseInt(b.tail, 10) || (a.tail < b.tail ? -1 : a.tail > b.tail ? 1 : 0))
    .map((story) => ({ ...story, text: readStory(join(folder, 'stories', story.name), `the story file ${show(story.name)}`) }))
}

/** The numbers of the rulings the epic's BATCHES.md has a table row for (`| R<n> |`); none without the file. */
function rulings(folder) {
  const file = join(folder, 'BATCHES.md')
  if (!existsSync(file)) return new Set()
  return new Set([...readStory(file, 'BATCHES.md').matchAll(/^\|\s*R(\d+)\s*\|/gm)].map((m) => m[1]))
}

/**
 * The open questions between the stories of an epic folder (OPEN QUESTIONS at the top of this file): { code, lines }
 * (0 or 1, the lines to print), or { code: 2, error } when the folder cannot be read.
 */
export function openQuestions(folder) {
  try {
    const stories = readStories(folder)
    const ruled = rulings(folder)
    const prefixes = [...new Set(stories.map((story) => story.prefix))].join('|')
    const names = new RegExp(`(?<![\\w.-])(?:STORY-)?(${prefixes})\\.(\\d+[a-z]?)(?!\\w|\\.\\d)`, 'g')
    const lines = []
    for (const story of stories) {
      for (const row of issueRows(story.text).filter((one) => one.open)) {
        if ([...row.text.matchAll(RULED)].some((m) => ruled.has(m[1]))) continue
        const named = new Set([...row.text.matchAll(names)].map((m) => `${m[1]}.${m[2]}`))
        const shown = [...row.issue].length > QUESTION_LENGTH ? `${[...row.issue].slice(0, QUESTION_LENGTH).join('')}…` : row.issue
        for (const other of stories.filter((one) => one.id !== story.id && named.has(one.id))) {
          lines.push(`${NAME}: open question between STORY-${story.id} and STORY-${other.id}: ${show(shown)}`)
        }
      }
    }
    return lines.length === 0 ? { code: 0, lines: [`${NAME}: no open questions between stories`] } : { code: 1, lines }
  } catch (error) {
    if (error instanceof CannotCheck) return { code: 2, error: error.message }
    return { code: 2, error: `an error: ${show(error instanceof Error ? error.message : String(error))}` }
  }
}

// ── the command line ─────────────────────────────────────────────────────────

/**
 * { story, base } from the arguments, or null when they are not --story <file> and at most one --base <ref>; or
 * { epic } for `open-questions --epic <folder>`.
 */
function parse(args) {
  if (args[0] === 'open-questions') return args.length === 3 && args[1] === '--epic' && args[2] !== '' && !args[2].includes('\0') ? { epic: args[2] } : null
  const found = { story: null, base: null, transcript: null, driven: null }
  for (let i = 0; i < args.length; i += 2) {
    const key = { '--story': 'story', '--base': 'base', '--transcript': 'transcript', '--driven': 'driven' }[args[i]]
    if (key === undefined || found[key] !== null || i + 1 >= args.length || typeof args[i + 1] !== 'string') return null
    found[key] = args[i + 1]
  }
  if (found.story === null || found.story === '' || found.transcript === '' || found.transcript?.includes('\0') || found.driven === '') return null
  if (found.base !== null && (!BASE.test(found.base) || found.base.startsWith('-'))) return null
  return found
}

/** Prints the findings or the ready line. Returns the exit code. */
async function check(system, asked) {
  const { ok, error, top } = openRepo(system.cwd())
  if (ok !== true || typeof top !== 'string') cannot(error || 'the repo cannot be read')
  const storyPath = resolve(system.cwd(), asked.story)
  let text = readStory(storyPath)
  const root = realpathSync(top)
  const records = { ...(system.records ?? RECORDS_SYSTEM), cwd: () => root }
  const settings = readySettings(root, records) // in error: exit 3 below, after the approvals lines
  const asks = { top: root, storyPath, base: asked.base, testFiles: settings.testFiles, driven: asked.driven }
  const found = settings.on ? readyFindings(asks, records) : null
  if (found?.usage !== undefined) cannot(found.usage)
  text = found?.text ?? text
  const items = doneWhenItems(text)
  if (items === null) cannot('the story file has no ## Done When section')
  if (items.length === 0) cannot('the ## Done When section has no check boxes')
  for (const line of found?.notes ?? []) system.out(`${line}\n`)
  for (const line of found?.said ?? []) system.err(`${line}\n`)
  const findings = []
  // R14 M4: one section only, so no second `## Done When` can stand in for the planned one
  const sections = text.split(/\r?\n/).filter((line) => /^## Done When\s*$/.test(line)).length
  if (sections > 1) findings.push(`${NAME}: more than one ## Done When section (${sections}): a story has one`)
  let counted = 0
  for (const item of items) {
    const label = show(item.label)
    if (item.finalGate) {
      system.out(`${NAME}: final gate, not checked at READY: ${label}\n`)
      continue
    }
    counted += 1
    if (!item.ticked) findings.push(`${NAME}: unticked: ${label}`)
    else if (item.evidence.length === 0) findings.push(`${NAME}: no evidence: ${label}`)
    for (const path of pathsOf(item.evidence.flat())) {
      if (!isUnder(root, path)) findings.push(`${NAME}: missing: ${show(path)} (${label})`)
    }
  }
  findings.push(...(found?.lines ?? []))
  findings.push(...storyReadyLines(root, storyPath, text), ...attackOwed(root, null, storyPath, 'HEAD'))
  const approved = await approvals(system, asked, root)
  const blocked = settings.error !== undefined
  if (findings.length === 0 && approved.allowed && !blocked) system.out(`${NAME}: ready (${counted} items)\n`)
  for (const line of findings) system.out(`${line}\n`)
  for (const line of approved.lines) system.out(`${line}\n`)
  // the approvals lines already say when its settings are in error (the same file)
  if (blocked && !approved.settingsError) system.out(`${NAME}: settings in error: ${show(settings.error)}\n`)
  if (approved.settingsError || blocked) return 3
  return findings.length === 0 && approved.allowed ? 0 : 1
}

/** approvals.mjs's verdict for the story's epic, as lines (APPROVALS above); none when the gate is off. */
async function approvals(system, asked, root) {
  const id = /^STORY-(\d{1,4}\.\d{1,3}[a-z]?)-/.exec(basename(asked.story))?.[1] ?? null
  const transcriptPath = asked.transcript !== null ? resolve(system.cwd(), asked.transcript) : null
  const lookup = transcriptPath === null ? byHand({ env: system.env, home: system.home }) : {}
  const result = gate({ repo: root, story: id, transcriptPath }, lookup)
  if (result.allowed && result.why === 'off') return { allowed: true, lines: [] }
  const lines = verdictLines(result, NAME, true).map((line) => line.replace(OVERRIDE, ''))
  const allowed = result.allowed || (onlyNotChecked(result) && guardListed(root))
  if (!allowed && !result.settingsError && lease !== null) {
    const value = system.env?.('SAEN_GUARD_OVERRIDE') ?? null
    if (result.epic && (await ownerOverride(system, asked, root, result.epic, value))) return { allowed: true, lines: [`${NAME}: approvals passed by the owner's words in SAEN_GUARD_OVERRIDE, logged`] }
    if (!onlyNotChecked(result)) lines.push(...[lease.rangeLine(value), lease.ownerPush(root), lease.OWNER_AWAY].filter(Boolean))
  }
  return { allowed, settingsError: result.settingsError === true, lines }
}

/** True when SAEN_GUARD_OVERRIDE quotes the owner (require-lease.mjs ownerPass, over the guard's refusal lines) and is
 * logged: the only override an approvals refusal takes. Without guard-records.mjs or a session log, false. */
async function ownerOverride(system, asked, root, epic, value) {
  const reason = lease.overrideReason(value)
  const records = reason === null ? null : await import(new URL('./guard-records.mjs', import.meta.url).href).catch(() => null) // guard layer: may be absent
  if (records === null) return false
  const hand = byHand({ env: system.env, home: system.home })
  const path = asked.transcript !== null ? resolve(system.cwd(), asked.transcript) : hand.find(hand.caller, root).path
  const found = path ? await lease.ownerPass(records, root, `approvals ${epic}`, reason, path) : null
  return found !== null && (await lease.logOverride(`approvals ${epic}`, reason, undefined, { ownerOnly: true, offset: found.offset }))
}

/** Returns the exit code. A test passes its own system; the command line cannot. */
export async function main(args, system = SYSTEM) {
  const asked = parse(args)
  if (asked === null) {
    system.err(`${NAME}: the arguments are missing, unknown or badly shaped\n${USAGE}\n`)
    return 2
  }
  if (asked.epic !== undefined) {
    const found = openQuestions(resolve(system.cwd(), asked.epic))
    if (found.code === 2) system.err(`${NAME}: ${found.error}\n`)
    else for (const line of found.lines) system.out(`${line}\n`)
    return found.code
  }
  try {
    return await check(system, asked)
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
