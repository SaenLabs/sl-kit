#!/usr/bin/env node
// escalate.mjs: a worker's question for the owner, written as one entry of an epic's ESCALATIONS.md.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins and
// opt-in.mjs (the repo). In pair mode the worker does not ask the owner: it writes the question here and sends the
// lead the one line `add` prints; the lead answers in the same file. Nothing here talks to a session or the owner.
//
//   node .saen/escalate.mjs add --epic <folder> --session <id> --stage <stage> --question <text> --option <text>
//        [--option <text> ...] [--recommended <n>] [--blocks <story ids, comma separated>|none]
//       Writes the next entry E<n> and prints only `escalation E<n> in docs/epics/<folder>/ESCALATIONS.md`.
//   node .saen/escalate.mjs answer --epic <folder> --id E<n> (--owner "<words>" | --lead "<text>" [--set <key>=<n>])
//   node .saen/escalate.mjs withdraw --epic <folder> --id E<n> [--lead "<reason>"]   (not `open`, unreadable: exit 1)
//   node .saen/escalate.mjs list --epic <folder> [--open]
//       One line an entry: `E<n> <status> <stage> blocks <ids> <question, 80 characters>`; an entry that is not of
//       the shape prints `E? unreadable at line <n>` and the exit is 1.
//
// THE FILE, docs/epics/<folder>/ESCALATIONS.md in the epic's tree (session-roles.mjs epicTree when that file is
// beside this one, else the top of the work tree of the current folder), at most 1 MiB and 200 entries:
//   # Escalations
//
//   ## E<n>: <open|answered|withdrawn>
//   - Time: <YYYY-MM-DDTHH:MM:SSZ>
//   - From: worker <id>
//   - Stage: <stage>
//   - Blocks: <story ids, comma and space> | none
//   - Question: <one line, 1 to 500 characters>
//   - Option 1: <text, at most 200 characters> (Recommended)     1 to 6 options, the mark on at most one
//   - Answer: <empty, until it is answered> | <YYYY-MM-DD>, the owner: "<words>" | <YYYY-MM-DD>, the lead: <text>
// A driver cap (stage drive: budget, hours) and --set: escalate-caps.mjs (the owner's before Ready, the lead's after).
// No text holds a line break, a control or a direction character. The file is never read or written through a link;
// each write holds ESCALATIONS.md.lock, writes a temporary file, renames it and reads the result again.
//
// Exit codes: 0 done; 1 refused (a full, busy, linked or missing file, an entry that is not open) or a finding of
// `list`; 2 usage, nothing written; 3 no repo, a sibling that cannot be loaded, or a system other than Linux and
// macOS. Importing this file runs nothing. It exports SYSTEM, main and readEscalations(text) -> the readable entries
// [{ id, status, stage, blocks, question }] in file order, with `problems` [{ line, why }] as a property of the array.
import { randomBytes } from 'node:crypto'
import { closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync } from 'node:fs'
import { realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { openRepo } from './opt-in.mjs'

const [NAME, FILE] = ['escalate', 'ESCALATIONS.md']
const USAGE = [
  'usage: node .saen/escalate.mjs add --epic <folder> --session <id> --stage <stage> --question <text>',
  '           --option <text> [--option <text> ...] [--recommended <n>] [--blocks <ids>|none]',
  '       node .saen/escalate.mjs answer --epic <folder> --id E<n> (--owner "<words>" | --lead "<text>" [--set k=v])',
  '       node .saen/escalate.mjs withdraw --epic <folder> --id E<n> [--lead "<reason>"]',
  '       node .saen/escalate.mjs list --epic <folder> [--open]',
].join('\n')
const COMMANDS = {
  add: { values: ['--epic', '--session', '--stage', '--question', '--option', '--recommended', '--blocks'], flags: [] },
  answer: { values: ['--epic', '--id', '--owner', '--lead', '--set'], flags: [] },
  withdraw: { values: ['--epic', '--id', '--lead'], flags: [] },
  list: { values: ['--epic'], flags: ['--open'] },
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/
const STAGE = /^[a-z0-9.-]{1,40}$/
const STORY = /^\d+\.\d+[a-z]?$/
const ENTRY_ID = /^E([1-9]\d{0,5})$/
const HEAD = /^## E([1-9]\d{0,5}): (open|answered|withdrawn)$/
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/
const DONE = /^\d{4}-\d{2}-\d{2}, the (?:owner: ".+"|lead: .+)$/
const CAP = /^The driver ended: stopped: the (?:budget of|limit of [\d.]+ h)/
// control characters, and the Unicode marks that reorder the text around them or break a line
const HIDDEN = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u061c\\u200e\\u200f\\u2028-\\u202e\\u2066-\\u2069]')
const RECOMMENDED = ' (Recommended)'
const MAX = { bytes: 1024 * 1024, entries: 200, question: 500, option: 200, options: 6, answer: 500, blocks: 20 }
const [LOCK_STALE_MS, LOCK_TRIES] = [60_000, 100]
const FULL = `${FILE} is full; the lead closes answered entries`

// session-roles.mjs and escalate-caps.mjs, when they are beside this file (a repo may not have them yet)
const BESIDE = (name) => existsSync(fileURLToPath(new URL(`./${name}`, import.meta.url)))
let [ROLES, ROLES_ERROR] = [null, null]
if (BESIDE('session-roles.mjs')) {
  // prettier-ignore
  try { ROLES = await import('./session-roles.mjs') } catch (e) { ROLES_ERROR = String(e?.message ?? e) }
}
const CAPS = BESIDE('escalate-caps.mjs') ? await import('./escalate-caps.mjs').catch(() => null) : null
function epicTreeOf(top, folder) {
  if (ROLES_ERROR !== null) throw new Error(`session-roles.mjs cannot be loaded: ${ROLES_ERROR}`)
  return ROLES.epicTree(top, folder)
}

/** Everything this script asks of the system. A test passes its own to main. */
export const SYSTEM = Object.freeze({
  platform: process.platform,
  cwd: () => process.cwd(), now: () => Date.now(), repo: (cwd) => openRepo(cwd),
  /** The worktree of an epic's files: null when session-roles.mjs is not beside this file. */
  epicTree: ROLES === null && ROLES_ERROR === null ? null : epicTreeOf,
  /** Ready, the lead role and the owner's ceilings (escalate-caps.mjs SYSTEM); null without that file. */
  limits: CAPS?.SYSTEM ?? null,
  sleep: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
})

class Refused extends Error { constructor(code, message) { super(message); this.code = code } } // prettier-ignore
const bad = (message) => new Refused(2, `${NAME}: ${message}`)
const stop = (message) => new Refused(1, `${NAME}: ${message}`)

/** A text as it may be printed: a control or direction character as \xNN or \uNNNN. */
const show = (text) => String(text).replace(new RegExp(HIDDEN.source, 'g'), (c) => ((code) => code <= 0xff
  ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`)(c.charCodeAt(0)))
const chars = (text) => [...text].length
const stamp = (ms) => `${new Date(ms).toISOString().slice(0, 19)}Z`

/** The label's value of a line `- <label>: <value>` (empty for `- <label>:`), else null. */
function field(line, label) {
  if (line === undefined) return null
  if (line === `- ${label}:`) return ''
  return line.startsWith(`- ${label}: `) ? line.slice(label.length + 4) : null
}
const text1 = (value, max) => value !== null && value.length > 0 && !HIDDEN.test(value) && chars(value) <= max

/** One entry from its heading and the lines below it: the entry, or why it is not of the shape. */
function readEntry(head, body) {
  const found = HEAD.exec(head)
  if (found === null) return 'the heading is not "## E<n>: <open|answered|withdrawn>"'
  const rows = [...body]
  while (rows.length > 0 && rows.at(-1).trim() === '') rows.pop()
  const e = { n: Number(found[1]), status: found[2], options: [], recommended: 0 }
  let k = 0
  const next = (label) => field(rows[k++], label)
  e.time = next('Time')
  if (!TIME.test(e.time ?? '')) return 'the Time line is missing or wrong'
  const from = /^worker (\S+)$/.exec(next('From') ?? '')
  if (from === null || !UUID.test(from[1])) return 'the From line is missing or wrong'
  e.session = from[1]
  e.stage = next('Stage')
  if (!STAGE.test(e.stage ?? '')) return 'the Stage line is missing or wrong'
  const blocks = next('Blocks')
  const ids = blocks === 'none' ? [] : (blocks ?? '').split(', ')
  if (blocks === null || ids.length > MAX.blocks || !ids.every((id) => STORY.test(id))) return 'the Blocks line is bad'
  e.blocks = ids
  e.question = next('Question')
  if (!text1(e.question, MAX.question)) return 'the Question line is missing or wrong'
  while (/^- Option \d+:/.test(rows[k] ?? '')) {
    let option = field(rows[k], `Option ${e.options.length + 1}`)
    if (option === null || e.options.length === MAX.options) return 'an Option line is wrong'
    k += 1
    if (option.endsWith(RECOMMENDED)) {
      if (e.recommended !== 0) return 'more than one option is recommended'
      e.recommended = e.options.length + 1
      option = option.slice(0, -RECOMMENDED.length)
    }
    if (!text1(option, MAX.option)) return 'an Option line is wrong'
    e.options.push(option)
  }
  if (e.options.length === 0) return 'there is no Option line'
  e.answer = next('Answer')
  const open = e.answer === ''
  if (e.answer === null || (!open && (!DONE.test(e.answer) || HIDDEN.test(e.answer)))) return 'the Answer line is wrong'
  if (e.status === (open ? 'answered' : 'open')) return 'the status and the Answer line do not agree'
  if (k !== rows.length) return 'a line is not of the shape'
  e.answerAt = 6 + e.options.length // lines below the heading
  return e
}

/** The entries of `text` in order (items: an entry or { bad, named, line }), the problems, the count, the top id. */
function scan(text) {
  const lines = text.split(/\r?\n/)
  const items = []
  const problems = []
  const seen = new Set()
  let count = 0
  let maxId = 0
  for (let i = 0; i < lines.length; ) {
    if (!/^## E\d/.test(lines[i])) {
      i += 1
      continue
    }
    let end = i + 1
    while (end < lines.length && !/^#{1,2} /.test(lines[end])) end += 1
    count += 1
    const named = Number(/^## E(\d+)/.exec(lines[i])[1])
    maxId = Math.max(maxId, named)
    let got = count > MAX.entries ? 'there are more than 200 entries' : readEntry(lines[i], lines.slice(i + 1, end))
    if (typeof got !== 'string' && seen.has(got.n)) got = `E${got.n} is there twice`
    if (typeof got === 'string') {
      problems.push({ line: i + 1, why: got })
      items.push({ bad: true, named, line: i + 1 })
    } else {
      seen.add(got.n)
      items.push({ ...got, at: i, line: i + 1 })
    }
    i = end
  }
  return { lines, items, problems, count, maxId }
}

/** The readable entries of an ESCALATIONS.md text; `problems` (the others, by line) is a property of the array. */
export function readEscalations(text) {
  const { items, problems } = scan(typeof text === 'string' ? text : '')
  const list = items.filter((e) => !e.bad)
    .map((e) => ({ id: `E${e.n}`, status: e.status, stage: e.stage, blocks: [...e.blocks], question: e.question }))
  Object.defineProperty(list, 'problems', { value: problems })
  return list
}

/** The file's { text, mode }, null when it is not there, { big } when over `max`; a link or a folder is exit 1. */
function readFile(path, rel, max) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw stop(error.code === 'ELOOP' ? `${rel} is a link` : `${rel} cannot be read: ${error.code}`)
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) throw stop(`${rel} is not a regular file`)
    if (stat.size > max) return { big: true }
    return { text: readFileSync(fd).toString('utf8'), mode: stat.mode & 0o777 }
  } finally {
    closeSync(fd)
  }
}

/** Writes `text` over `path` through a temporary file and a rename; the rename never follows a link at `path`. */
function writeFile(path, rel, text, mode) {
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`)
  let fd
  try {
    fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode ?? 0o644)
    writeFileSync(fd, text)
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    renameSync(tmp, path)
  } catch (error) {
    if (fd !== undefined) closeSync(fd)
    try { unlinkSync(tmp) } catch { /* not there */ } // prettier-ignore
    throw stop(`${rel} cannot be written: ${error.code ?? error.message}`)
  }
}

/** Runs `run` holding `<path>.lock` (made with O_EXCL; one more than a minute old is a dead run's and is removed). */
function locked(path, rel, system, run) {
  const lock = `${path}.lock`
  let held = false
  for (let tries = 0; tries < LOCK_TRIES && !held; tries += 1) {
    try {
      closeSync(openSync(lock, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600))
      held = true
    } catch (error) {
      if (error.code !== 'EEXIST') throw stop(`${rel} cannot be locked: ${error.code}`)
      try {
        if (lstatSync(lock).mtimeMs < system.now() - LOCK_STALE_MS) unlinkSync(lock)
      } catch { /* gone already */ } // prettier-ignore
      system.sleep(50)
    }
  }
  if (!held) throw stop(`${rel} is busy; run the command again`)
  try {
    return run()
  } finally {
    try { unlinkSync(lock) } catch { /* gone already */ } // prettier-ignore
  }
}

/** The epic's folder: { rel, dir } in the epic's tree. Refuses a folder that is missing or behind a link. */
function locate(folder, system) {
  const opened = system.repo(system.cwd())
  if (!opened.ok) throw new Refused(3, `${NAME}: ${show(opened.error)}`)
  let root = opened.top
  try {
    const got = system.epicTree ? system.epicTree(opened.top, folder) : null
    root = (typeof got === 'string' ? got : got?.top) || root
  } catch (error) {
    throw new Refused(3, `${NAME}: ${show(error instanceof Error ? error.message : error)}`)
  }
  const rel = `docs/epics/${folder}`
  if (!isAbsolute(root)) throw new Refused(3, `${NAME}: the epic's tree is not an absolute path`)
  let dir
  try {
    dir = realpathSync(join(root, 'docs', 'epics', folder))
    if (!statSync(dir).isDirectory()) throw new Error('not a folder')
  } catch {
    throw stop(`${rel} is not a folder`)
  }
  if (dir !== join(realpathSync(root), 'docs', 'epics', folder)) throw stop(`${rel} is behind a link`)
  return { rel, dir, top: opened.top }
}

/** A text: no control or direction character, 1 to `max` characters. */
function text(value, what, max) {
  if (value === undefined) throw bad(`${what} is needed`)
  if (HIDDEN.test(value)) throw bad(`${what} holds a line break, a control or a direction character`)
  const clean = value.trim()
  if (clean === '') throw bad(`${what} is empty`)
  if (chars(clean) > max) throw bad(`${what} is longer than ${max} characters`)
  return clean
}

function entryId(got) {
  const found = ENTRY_ID.exec(got['--id'] ?? '')
  if (found === null) throw bad('--id is an entry, such as E3')
  return Number(found[1])
}

function addInput(got, options) {
  if (!UUID.test(got['--session'] ?? '')) throw bad('--session is the session id (a lower-case UUID)')
  if (!STAGE.test(got['--stage'] ?? '')) throw bad('--stage is 1 to 40 characters of a-z, 0-9, . and -')
  const question = text(got['--question'], '--question', MAX.question)
  if (options.length < 1 || options.length > MAX.options) throw bad(`1 to ${MAX.options} --option are needed`)
  const list = options.map((option) => text(option, '--option', MAX.option))
  if (list.some((option) => option.endsWith(RECOMMENDED))) throw bad(`an --option ends with "${RECOMMENDED.trim()}"`)
  let recommended = 0
  const asked = got['--recommended']
  if (asked !== undefined) {
    if (!/^[1-9]$/.test(asked) || asked > list.length) throw bad(`--recommended is a number from 1 to ${list.length}`)
    recommended = Number(asked)
  }
  const given = got['--blocks']
  const ids = [...new Set(given === undefined || given === 'none' ? [] : given.split(',').map((id) => id.trim()))]
  if (!ids.every((id) => STORY.test(id)) || ids.length > MAX.blocks) {
    throw bad('--blocks is story ids such as 109.3 or 109.4a, comma separated, or none')
  }
  return { session: got['--session'], stage: got['--stage'], question, options: list, recommended, blocks: ids }
}

function answerInput(got) {
  const { '--owner': owner, '--lead': lead } = got
  if ((owner === undefined) === (lead === undefined)) throw bad('give one of --owner "<words>" or --lead "<text>"')
  const words = text(owner ?? lead, owner === undefined ? '--lead' : '--owner', MAX.answer)
  const said = owner === undefined ? `the lead: ${words}` : `the owner: "${words}"`
  if (got['--set'] !== undefined && lead === undefined) throw bad('--set goes with --lead "<reason>"')
  return { n: entryId(got), said, lead: owner === undefined ? words : undefined, set: got['--set'] }
}

/** The command, its epic folder and its checked input; every usage error is here, before any file is touched. */
function parseArgs(args) {
  if (!Object.hasOwn(COMMANDS, args[0] ?? '')) throw bad(`unknown command ${show(args[0] ?? '')}`)
  const spec = COMMANDS[args[0]]
  const got = {}
  const options = []
  for (let i = 1; i < args.length; i += 1) {
    const flag = args[i]
    if (!spec.values.includes(flag) && !spec.flags.includes(flag)) throw bad(`unknown option ${show(flag)}`)
    if (got[flag] !== undefined && flag !== '--option') throw bad(`${flag} is given twice`)
    if (spec.flags.includes(flag)) got[flag] = true
    else if (i + 1 >= args.length) throw bad(`${flag} needs a value`)
    else if (flag === '--option') options.push(args[++i])
    else got[flag] = args[++i]
  }
  const epic = got['--epic']
  if (epic === undefined) throw bad('--epic is needed')
  if (!FOLDER.test(epic) || epic.includes('..')) throw bad('--epic is a folder name under docs/epics, as 109-kit-1.8.3')
  const make = { add: () => addInput(got, options), answer: () => answerInput(got),
    list: () => ({ open: got['--open'] === true }), withdraw: () => ({ n: entryId(got),
      lead: got['--lead'] === undefined ? undefined : text(got['--lead'], '--lead', MAX.answer) }) }
  return { name: args[0], epic, input: make[args[0]]() }
}

/** The lines of a text again, in the text's own line break, with one at the end. */
function render(lines, was) {
  const eol = was.includes('\r\n') ? '\r\n' : '\n'
  return `${(lines.at(-1) === '' ? lines.slice(0, -1) : lines).join(eol)}${eol}`
}

/**
 * Reads, changes and writes the file under the lock, then reads it again. `change(text | null)` returns { n, text }
 * or throws; `verify(scan of the new file, result)` is true when the change is in it (another writer may have won);
 * `tooBig` is the refusal for a file over 1 MiB.
 */
function update(where, system, change, verify, tooBig = `${FILE} is larger than 1 MiB`) {
  const path = join(where.dir, FILE)
  const rel = `${where.rel}/${FILE}`
  return locked(path, rel, system, () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const now = readFile(path, rel, MAX.bytes)
      if (now?.big) throw stop(tooBig)
      const result = change(now?.text ?? null)
      writeFile(path, rel, result.text, now?.mode)
      const after = readFile(path, rel, MAX.bytes)
      if (after?.text !== undefined && verify(scan(after.text), result)) return result
    }
    throw stop(`${rel} was changed while it was written; run the command again`)
  })
}

function add(input, where, system) {
  const time = stamp(system.now())
  const done = update(where, system, (was) => {
    const old = was ?? ''
    const { lines, count, maxId } = scan(old)
    if (count >= MAX.entries || maxId >= 999999) throw stop(FULL)
    const rows = old.trim() === '' ? ['# Escalations'] : lines.slice(0, lines.at(-1) === '' ? -1 : undefined)
    while (rows.at(-1).trim() === '') rows.pop()
    const n = maxId + 1
    rows.push('', `## E${n}: open`, `- Time: ${time}`, `- From: worker ${input.session}`, `- Stage: ${input.stage}`)
    rows.push(`- Blocks: ${input.blocks.join(', ') || 'none'}`, `- Question: ${input.question}`)
    const mark = (i) => (input.recommended === i + 1 ? RECOMMENDED : '')
    input.options.forEach((o, i) => rows.push(`- Option ${i + 1}: ${o}${mark(i)}`))
    rows.push('- Answer:')
    const next = render(rows, old)
    if (Buffer.byteLength(next) > MAX.bytes) throw stop(FULL)
    return { n, text: next }
  }, (seen, result) => seen.items.some((e) => e.n === result.n && e.question === input.question), FULL)
  return { out: [`escalation E${done.n} in ${where.rel}/${FILE}`], code: 0 }
}

/** How entry f.entry may close (escalate-caps.mjs ruleOf): { said, ruling } or { refused }. Without that file a driver
 * cap takes only the owner's answer and --set is refused. */
function limitRule(f, where, system) {
  const [folder, n] = [basename(where.rel), f.entry.n]
  const command = `node .saen/escalate.mjs answer --epic ${folder} --id E${n} --owner "<words>"`
  const facts = { ...f, folder, top: where.top, cap: f.entry.stage === 'drive' && CAP.test(f.entry.question),
    ownerOnly: `E${n} is a driver cap: only the owner answers it: ${command}` }
  if (CAPS) return CAPS.ruleOf(facts, system.limits ?? CAPS.NONE)
  if (f.set !== undefined) return { refused: 'escalate-caps.mjs is not beside this script: --set is refused' }
  return facts.cap && !f.said?.startsWith('the owner: ') ? { refused: facts.ownerOnly } : { said: f.said }
}

/** `answer` and `withdraw`: the open entry E<n> gets `status` (and the `Answer:` line, when there is one); a lead's
 * ruling on a limit is appended to _evidence/rulings.md once the entry is written. */
function close(input, where, system, status, said) {
  const { n } = input
  const day = stamp(system.now()).slice(0, 10)
  let rule = null
  update(where, system, (was) => {
    const { lines, items } = scan(was ?? '')
    const entry = items.find((e) => e.n === n)
    const at = items.find((e) => e.bad && e.named === n)?.line
    if (entry === undefined) throw stop(`E${n} is ${at ? `unreadable, line ${at} of` : 'not in'} ${where.rel}/${FILE}`)
    if (entry.status !== 'open') throw stop(`E${n} is ${entry.status}`)
    if ((rule ??= limitRule({ ...input, entry, status, said, day }, where, system)).refused) throw stop(rule.refused)
    lines[entry.at] = `## E${n}: ${status}`
    if (rule.said !== null) lines[entry.at + entry.answerAt] = `- Answer: ${day}, ${rule.said}`
    return { n, text: render(lines, was) }
  }, (seen, result) => seen.items.some((e) => e.n === result.n && e.status === status))
  const why = rule.ruling ? CAPS.appendRuling(where.dir, rule.ruling) : null
  if (why) throw stop(`E${n} is ${status}, but its ruling is not in _evidence/rulings.md: ${why}`)
  return { out: [`escalation E${n} ${status} in ${where.rel}/${FILE}`], code: 0 }
}

function list(input, where) {
  const now = readFile(join(where.dir, FILE), `${where.rel}/${FILE}`, MAX.bytes)
  if (now?.big) throw stop(`${FILE} is larger than 1 MiB`)
  const out = []
  let code = 0
  for (const e of scan(now?.text ?? '').items) {
    if (e.bad) {
      out.push(`E? unreadable at line ${e.line}`)
      code = 1
    } else if (!input.open || e.status === 'open') {
      const blocks = e.blocks.length > 0 ? e.blocks.join(', ') : 'none'
      out.push(`E${e.n} ${e.status} ${e.stage} blocks ${blocks} ${[...e.question].slice(0, 80).join('')}`)
    }
  }
  return { out, code }
}

const RUN = { add, list, answer: (input, where, system) => close(input, where, system, 'answered', input.said),
  withdraw: (input, where, system) => close(input, where, system, 'withdrawn', null) }

/** Runs the command `args` names and returns the exit code (see the top of the file). */
export function main(args, system = SYSTEM) {
  try {
    const unix = ['linux', 'darwin'].includes(system.platform)
    if (!unix) throw new Refused(3, `${NAME}: this script runs on Linux and macOS only`)
    const cmd = parseArgs(args)
    const { out, code } = RUN[cmd.name](cmd.input, locate(cmd.epic, system), system)
    for (const line of out) system.out(`${line}\n`)
    return code
  } catch (error) {
    const known = error instanceof Refused
    system.err(`${known ? error.message : `${NAME}: ${error instanceof Error ? error.message : error}`}\n`)
    if (known && error.code === 2) system.err(`${USAGE}\n`)
    return known ? error.code : 1
  }
}

/** How node started this script: 'file' from its file (also through a link), null when imported, else 'other'. */
function startedFrom() {
  try {
    const own = fileURLToPath(import.meta.url)
    if (/^\[eval\d+\]$/.test(basename(own))) return 'other'
    const [, arg] = process.argv
    if (process.execArgv.some((option) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(option))) return null
    const script = realpathSync(own)
    if (existsSync(arg) && realpathSync(arg) === script) return 'file'
    if (!isAbsolute(arg)) return null
    return realpathSync(createRequire(own).resolve(arg)) === script ? 'other' : null
  } catch { return null } // prettier-ignore
}

const started = startedFrom()
if (started === 'file') {
  process.exitCode = main(process.argv.slice(2))
} else if (started !== null) {
  process.stderr.write(`${NAME}: start this script from its file, by its full name, not with -e\n${USAGE}\n`)
  process.exitCode = 2
}
