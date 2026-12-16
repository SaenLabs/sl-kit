#!/usr/bin/env node
// usage.mjs: the real usage of one epic, per stage and per story, from the token log that the agent-runs.mjs hook
// writes, and the epic's check runs from the broker's record store.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Node built-ins only; reads
// only. Importing it runs nothing; collectTokens, batchRows and failureRows serve the other reports (kit 1.8.5).
//
//   node .saen/usage.mjs <epic folder> [--json]
//
// <epic folder> is a folder name under docs/epics/ (digits, `-`, then a-z 0-9 . -), also written
// `docs/epics/<name>` or with a `/` at the end. Exit codes: 0 the tables are printed; 1 the epic has no token log
// (`usage: no token log for <folder> (turn the hook on: node .saen/watchman.mjs hooks --print)`) or it cannot be
// read; 2 bad arguments, a bad folder name, a folder that is missing or a link (docs, docs/epics, the epic folder,
// _evidence), or a log that is a link, not a regular file or over 5 MiB.
//
// WHAT IT READS.
//   - docs/epics/<folder>/_evidence/agent-runs.jsonl, the top folder being the one that holds this script's .saen.
//     Two kinds of line. A hook line (it holds agentId; agent-runs.mjs): agentId and agentType text, stage text or
//     null, story text or absent, model text or null, inTokens, outTokens, cacheRead and cacheWrite whole numbers from
//     0 (a safe integer: -5, a text or 1e30 is not one), minutes a number from 0 or null, start and end ISO times or
//     absent (kit 1.8.2), after an ISO time or absent (kit 1.8.4). A 1.7.0 line (no agentId; the keys date, story,
//     stage, model, tokens, minutes, kind, note): tokens a whole number from 0 or null. Any other line, a line over 64
//     KiB, or a line whose tokens would take a sum past a safe integer, is skipped and named by its line number; a
//     blank line is passed over.
//   - the epic's check records, through check-records.mjs's read({ epic }), only when that file is beside this one.
//     When it is not there, or it throws: `Check runs: not read (<why>)`; the other tables still print.
//
// WHAT IT PRINTS. Table "By stage", one row a group, in this order, each row always shown:
//   plan (stories, plan, design-attack), research, build (build, tests), merge, checks (checks, batch-check), final,
//   walk, review (security-review, final-review, fix-review), fix, release, other (any other stage, or none), lead
//   (agentType `main`), total: planning, research, merges, checks, reviews and the walk have a row each (kit 1.8.5).
//   | Stage | Agents | Minutes | First start | Last end | Output | New input | Cache read | Models |
//   Each agent run counts once (kit 1.8.2, R13 M2): the lines are read by usage-lines.mjs's reader, so a line with no
//   `after` replaces the run's earlier lines and one with `after` (kit 1.8.4) adds to them; Agents counts runs. New
//   input is inTokens + cacheWrite. Times are UTC `YYYY-MM-DD HH:MM`; unknown is `-`. A 1.7.0 line has no split by
//   token type: its tokens go to a note under the first table, in no row. Then "By story", one row an agent run:
//   | Story | Stage | Model | Start | End | Minutes | Output | New input | Cache read |
//   and "Check runs": | Kind | Story or epic | Commit | Exit | Minutes | Time |. Then the skipped lines, by number.
//   "Not tied to an epic" (when there are any): the runs of the repo's fallback log (usage-lines.mjs fallbackLog),
//   as "By story" rows and their total; they are in no table above.
//   Every text from the log or a record is printed with control characters escaped (\xNN, \uNNNN), `\`, `|`, a
//   backquote, `[` and `]` with a `\` before them, `<` and `>` as `&lt;` and `&gt;`, and cut at 100 characters. No
//   agent id, branch, transcript text or path is printed. --json prints one JSON object with the same figures.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterProblem, fallbackLog, mergeRuns, plus, span } from './usage-lines.mjs'

const NAME = 'usage'
const USAGE = 'usage: node .saen/usage.mjs <epic folder> [--json]'
const EPIC = /^\d{1,4}-[a-z0-9][a-z0-9.-]{0,79}$/
const MAX_LOG = 5 * 1024 * 1024
const MAX_LINE = 64 * 1024
const MAX_CELL = 100
const LOG = ['_evidence', 'agent-runs.jsonl']
const FIGURES = ['inTokens', 'outTokens', 'cacheRead', 'cacheWrite']
const OLD_KEYS = ['date', 'story', 'stage', 'model', 'tokens', 'minutes', 'kind', 'note']
/** The groups of the "By stage" table, in order, and the stages each holds. */
export const GROUPS = Object.freeze([
  ['plan', ['stories', 'plan', 'design-attack']], ['research', ['research']], ['build', ['build', 'tests']],
  ['merge', ['merge']], ['checks', ['checks', 'batch-check']], ['final', ['final']], ['walk', ['walk']],
  ['review', ['security-review', 'final-review', 'fix-review']], ['fix', ['fix']], ['release', ['release']],
  ['other', []], ['lead', []],
])
const STAGE_HEAD =
  ['Stage', 'Agents', 'Minutes', 'First start', 'Last end', 'Output', 'New input', 'Cache read', 'Models']
const STORY_HEAD = ['Story', 'Stage', 'Model', 'Start', 'End', 'Minutes', 'Output', 'New input', 'Cache read']
const CHECK_HEAD = ['Kind', 'Story or epic', 'Commit', 'Exit', 'Minutes', 'Time']
// a control character, or one that changes how text is shown
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu
const HERE = dirname(fileURLToPath(import.meta.url))
const COLLECT = await import('./token-collect.mjs').catch(() => null)
const FAILURE = /^([a-z]-[0-9a-f]{8}) \S+ (\S+) (\S+) (open|explained)( kit)? (.*)$/

// ── the system ──
/** Everything this script asks of the system. A test passes its own to main. */
export const SYSTEM = Object.freeze({
  root: resolve(HERE, '..'),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  /** check-records.mjs beside this file, imported, or { missing: true } when it is not there as a regular file. */
  loadRecords: async () => {
    const path = join(HERE, 'check-records.mjs')
    try {
      if (!lstatSync(path).isFile()) return { missing: true }
    } catch {
      return { missing: true }
    }
    return import(pathToFileURL(path).href)
  },
})

// ── small helpers ──
class Stop extends Error {
  constructor(code, why) {
    super(why)
    this.code = code
  }
}
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isCount = (value) => Number.isSafeInteger(value) && value >= 0
const isMinutes = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0
const isTime = (value) => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value))
const round1 = (value) => Math.round(value * 10) / 10

/** Text safe to print on one line: control and hidden characters as \xNN or \uNNNN. */
function escapeText(text) {
  return String(text).replace(HIDDEN, (c) => {
    const code = c.charCodeAt(0)
    return code <= 0xff ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`
  })
}

/** Text from the log or a record, for a table cell: cut at MAX_CELL characters, then escaped. */
export function cell(text) {
  const chars = [...String(text)]
  const cut = chars.length > MAX_CELL ? `${chars.slice(0, MAX_CELL).join('')}…` : chars.join('')
  return escapeText(cut.replace(/[\\|`[\]]/g, '\\$&')).replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** An ISO time as UTC `YYYY-MM-DD HH:MM`, or `-`. */
function utc(time) {
  if (time === null || time === undefined || !Number.isFinite(Date.parse(time))) return '-'
  return new Date(Date.parse(time)).toISOString().slice(0, 16).replace('T', ' ')
}

const row = (cells) => `| ${cells.join(' | ')} |`
const table = (head, rows) => [row(head), `|${head.map(() => '---').join('|')}|`, ...rows.map(row)].join('\n')
const noLog = (folder) => `no token log for ${folder} (turn the hook on: node .saen/watchman.mjs hooks --print)`

/** 'folder', 'file', 'link', 'missing' or 'other' for a path, without following a link. */
function kindOf(path) {
  try {
    const stat = lstatSync(path)
    return stat.isSymbolicLink() ? 'link' : stat.isDirectory() ? 'folder' : stat.isFile() ? 'file' : 'other'
  } catch (error) {
    return error.code === 'ENOENT' ? 'missing' : 'other'
  }
}

/** The log's bytes, opened without following a link and without waiting on a pipe; throws Stop. */
function readLog(path, where, folder) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (error.code === 'ENOENT') throw new Stop(1, noLog(folder))
    if (error.code === 'ELOOP') throw new Stop(2, `${where} is a symbolic link: not read`)
    throw new Stop(1, `${where} cannot be opened`)
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) throw new Stop(2, `${where} is not a regular file: not read`)
    if (stat.size > MAX_LOG) throw new Stop(2, `${where} is larger than 5 MiB: not read`)
    const bytes = Buffer.alloc(stat.size)
    let done = 0
    while (done < bytes.length) {
      const read = readSync(fd, bytes, done, bytes.length - done, null)
      if (read === 0) break
      done += read
    }
    return bytes.subarray(0, done)
  } finally {
    closeSync(fd)
  }
}

// ── the log ──
/** A line's entry: { hook: true, ... } or { hook: false, tokens, minutes }, or the reason it is skipped. */
function entryOf(bytes) {
  if (bytes.length > MAX_LINE) return `longer than ${MAX_LINE} bytes`
  let value
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return 'not UTF-8 JSON'
  }
  if (!isObject(value)) return 'not a JSON object'
  if (!Object.hasOwn(value, 'agentId')) {
    if (!OLD_KEYS.every((key) => Object.hasOwn(value, key))) return 'neither a hook line nor a 1.7.0 line'
    if (value.tokens !== null && !isCount(value.tokens)) return 'tokens is not a whole number from 0, or null'
    if (value.minutes !== null && !isMinutes(value.minutes)) return 'minutes is not a number from 0, or null'
    return { hook: false, tokens: value.tokens, minutes: value.minutes }
  }
  if (![value.agentId, value.agentType].every((t) => typeof t === 'string')) return 'agentId or agentType is not text'
  if (value.stage !== null && typeof value.stage !== 'string') return 'stage is not text or null'
  if (value.story !== undefined && typeof value.story !== 'string') return 'story is not text'
  if (value.model !== null && typeof value.model !== 'string') return 'model is not text or null'
  for (const key of FIGURES) if (!isCount(value[key])) return `${key} is not a whole number from 0`
  if (value.minutes !== null && !isMinutes(value.minutes)) return 'minutes is not a number from 0, or null'
  for (const key of ['start', 'end']) {
    if (value[key] !== undefined && !isTime(value[key])) return `${key} is not an ISO time`
  }
  if (afterProblem(value) !== null) return afterProblem(value)
  const newInput = value.inTokens + value.cacheWrite
  if (!Number.isSafeInteger(newInput)) return 'the tokens are too large'
  const main = value.agentType === 'main'
  return {
    hook: true,
    run: `${value.agentType}\0${value.agentId}`,
    main,
    stage: value.stage,
    group: main ? 'lead' : groupOf(value.stage),
    story: value.story ?? null,
    model: value.model,
    output: value.outTokens,
    newInput,
    cacheRead: value.cacheRead,
    minutes: value.minutes,
    start: value.start ?? null,
    end: value.end ?? null,
    after: value.after,
  }
}

/** Two entries of one run and one model, the later `b` adding to `a`. */
function addEntry(a, b) {
  const sum = (key) => a[key] + b[key]
  const [{ start }, { end }] = [span(a.start, b.start), span(a.end, b.end)]
  const minutes = plus(a.minutes, b.minutes)
  return { ...b, output: sum('output'), newInput: sum('newInput'), cacheRead: sum('cacheRead'), minutes, start, end }
}

/** The group of a stage: its row of GROUPS, else other. */
function groupOf(stage) {
  return GROUPS.find(([, stages]) => stages.includes(stage))?.[0] ?? 'other'
}

/** Every line of the log: { entries, old, skipped }. A line that would take a sum past a safe integer is skipped. */
function readLines(bytes) {
  const [entries, skipped] = [[], []]
  const old = { lines: 0, tokens: 0, notReported: 0, minutes: 0 }
  const sums = { output: 0, newInput: 0, cacheRead: 0, old: 0 }
  let [start, line] = [0, 0]
  while (start < bytes.length) {
    let end = bytes.indexOf(0x0a, start)
    if (end === -1) end = bytes.length
    line += 1
    let piece = bytes.subarray(start, end)
    if (piece.length > 0 && piece[piece.length - 1] === 0x0d) piece = piece.subarray(0, piece.length - 1)
    start = end + 1
    if (piece.length === 0 || /^\s*$/.test(piece.toString('latin1'))) continue
    const entry = entryOf(piece)
    if (typeof entry === 'string') {
      skipped.push({ line, why: entry })
      continue
    }
    const { output, newInput, cacheRead } = entry
    const adds = entry.hook ? { output, newInput, cacheRead } : { old: entry.tokens ?? 0 }
    if (!Object.entries(adds).every(([key, n]) => Number.isSafeInteger(sums[key] + n))) {
      skipped.push({ line, why: 'the tokens are too large' })
      continue
    }
    for (const [key, n] of Object.entries(adds)) sums[key] += n
    if (entry.hook) entries.push({ line, ...entry })
    else {
      old.lines += 1
      if (entry.tokens === null) old.notReported += 1
      else old.tokens += entry.tokens
      if (entry.minutes !== null) old.minutes += entry.minutes
    }
  }
  // R13 M2: one agent run once (THE READER of usage-lines.mjs)
  return { entries: mergeRuns(entries, addEntry), old, skipped }
}

// ── the figures ──
/** The figures of a set of hook entries: one row of "By stage". */
function rowOf(stage, entries) {
  const starts = entries.map((e) => e.start).filter((t) => t !== null).sort((a, b) => Date.parse(a) - Date.parse(b))
  const ends = entries.map((e) => e.end).filter((t) => t !== null).sort((a, b) => Date.parse(a) - Date.parse(b))
  const timed = entries.filter((e) => e.minutes !== null)
  return {
    stage,
    agents: new Set(entries.map((e) => e.run)).size,
    minutes: timed.length === 0 ? null : round1(timed.reduce((sum, e) => sum + e.minutes, 0)),
    firstStart: starts[0] ?? null,
    lastEnd: ends.at(-1) ?? null,
    output: entries.reduce((sum, e) => sum + e.output, 0),
    newInput: entries.reduce((sum, e) => sum + e.newInput, 0),
    cacheRead: entries.reduce((sum, e) => sum + e.cacheRead, 0),
    models: [...new Set(entries.map((e) => e.model).filter((m) => m !== null))].sort(),
  }
}

/** Story ids in order: digits.digits and a letter by number, then letter; other texts; none. */
function storyOrder(a, b) {
  const id = (s) => s?.match(/^(\d+)\.(\d+)([a-z]?)$/)
  const key = (s) => (s === null ? [2] : id(s) ? [0, ...id(s).slice(1).map((v, i) => (i < 2 ? +v : v))] : [1, s])
  const [x, y] = [key(a.story), key(b.story)]
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === y[i]) continue
    if (x[i] === undefined || y[i] === undefined) return x[i] === undefined ? -1 : 1
    return x[i] < y[i] ? -1 : 1
  }
  const time = (e) => (e.start === null ? Number.POSITIVE_INFINITY : Date.parse(e.start))
  return time(a) - time(b) || a.line - b.line
}

/** The epic's check records through check-records.mjs: { records } or { notRead: <why> }. */
async function checkRuns(epic, system) {
  try {
    const module = await system.loadRecords()
    if (module?.missing === true) return { notRead: 'check-records.mjs not here' }
    if (typeof module?.read !== 'function') return { notRead: 'check-records.mjs has no read()' }
    const found = await module.read({ epic })
    if (!Array.isArray(found)) return { notRead: 'check-records.mjs read() gave no list' }
    return { records: found.filter(isObject).map(recordRow) }
  } catch (error) {
    return { notRead: escapeText(String(error?.message ?? error).slice(0, 200)) }
  }
}

/** One record's figures for "Check runs". */
function recordRow(record) {
  const text = (value) => (typeof value === 'string' && value !== '' ? value : null)
  const exit = Number.isSafeInteger(record.exit) ? record.exit : null
  return {
    kind: text(record.kind),
    storyOrEpic: text(record.story) ?? text(record.epic),
    commit: text(record.commit)?.slice(0, 12) ?? null,
    exit,
    signal: exit === null ? text(record.signal) : null,
    minutes: isMinutes(record.ranS) ? round1(record.ranS / 60) : null,
    time: isTime(record.time) ? record.time : null,
  }
}

/** One run's row of "By story". */
const storyRow = (e) => ({
  story: e.story, stage: e.main ? 'lead' : e.stage, model: e.model, start: e.start, end: e.end,
  minutes: e.minutes === null ? null : round1(e.minutes), output: e.output, newInput: e.newInput,
  cacheRead: e.cacheRead,
})

/** The fallback log's runs: { total, stories, skipped }, or { notRead }, or null when there are none. */
function untiedOf(top) {
  const path = fallbackLog(top)
  if (path === null || kindOf(path) === 'missing') return null
  try {
    const { entries, skipped } = readLines(readLog(path, 'the fallback log', ''))
    if (entries.length === 0 && skipped.length === 0) return null
    const stories = [...entries].sort(storyOrder).map(storyRow)
    return { total: rowOf('total', entries), stories, skipped: skipped.length }
  } catch (error) {
    if (!(error instanceof Stop)) throw error
    return { notRead: error.message }
  }
}

/**
 * The usage of one epic of the repo at `top`: { epic, stages, total, old, stories, checks, skipped }.
 * Throws Stop (code 1 or 2) when the log is missing or refused.
 */
export async function usageOf(top, folder, system = SYSTEM) {
  const where = `docs/epics/${folder}/${LOG.join('/')}`
  const parts = ['docs', 'epics', folder, LOG[0]]
  for (let i = 1; i <= parts.length; i++) {
    const kind = kindOf(join(top, ...parts.slice(0, i)))
    const name = parts.slice(0, i).join('/')
    if (kind === 'link') throw new Stop(2, `${name} is a symbolic link: not read`)
    if (kind === 'missing' && i === parts.length) throw new Stop(1, noLog(folder))
    if (kind !== 'folder') throw new Stop(2, `${name} is not a folder`)
  }
  const { entries, old, skipped } = readLines(readLog(join(top, 'docs', 'epics', folder, ...LOG), where, folder))
  const stages = GROUPS.map(([group]) => rowOf(group, entries.filter((e) => e.group === group)))
  const stories = [...entries].sort(storyOrder).map(storyRow)
  old.minutes = round1(old.minutes)
  const checks = await checkRuns(folder, system)
  const untied = untiedOf(top)
  const total = rowOf('total', entries)
  return { epic: folder, stages, total, old, stories, checks, skipped, ...(untied && { untied }) }
}

// ── the text ──
const n = (value) => (value === null ? '-' : String(value))

/** The tables of one epic's usage as Markdown; headings at `level` (2: `##`). */
export function usageMarkdown(usage, level = 2) {
  const h = `${'#'.repeat(level)} `
  const or = (value, show = cell) => (value === null ? '-' : show(value))
  const stageRow = (r) => [r.stage, r.agents, n(r.minutes), utc(r.firstStart), utc(r.lastEnd), r.output, r.newInput,
    r.cacheRead, r.models.length === 0 ? '-' : r.models.map(cell).join(', ')].map(String)
  const out = [`${h}By stage`, '', table(STAGE_HEAD, [...usage.stages, usage.total].map(stageRow))]
  const { old } = usage
  if (old.lines > 0) {
    const not = old.notReported > 0 ? `, ${old.notReported} with tokens not reported` : ''
    const figures = `${old.tokens} tokens${not}, ${old.minutes} minutes`
    out.push('', `Note: 1.7.0 lines: ${old.lines} (${figures}). They have no split into output, new input and cache` +
      ' read, so they are in no row above.')
  }
  out.push('', `${h}By story`, '')
  const byStory = (rows) => table(STORY_HEAD, rows.map((s) => [or(s.story), or(s.stage), or(s.model), utc(s.start),
    utc(s.end), n(s.minutes), String(s.output), String(s.newInput), String(s.cacheRead)]))
  out.push(usage.stories.length === 0 ? 'No agent lines.' : byStory(usage.stories))
  out.push('', `${h}Check runs`, '')
  const { checks } = usage
  if (checks.notRead !== undefined) out.push(`Check runs: not read (${checks.notRead})`)
  else if (checks.records.length === 0) out.push(`Check runs: no records for ${usage.epic}.`)
  else {
    out.push(table(CHECK_HEAD, checks.records.map((r) => [or(r.kind), or(r.storyOrEpic), or(r.commit),
      r.exit !== null ? String(r.exit) : or(r.signal), n(r.minutes), utc(r.time)])))
  }
  if (usage.skipped.length > 0) {
    out.push('', `${h}Skipped lines`, '', ...usage.skipped.map((s) => `- line ${s.line}: ${s.why}: skipped`))
  }
  const { untied } = usage
  if (untied !== undefined) {
    out.push('', `${h}Not tied to an epic`, '')
    if (untied.notRead !== undefined) out.push(`Not tied to an epic: not read (${untied.notRead})`)
    else out.push(byStory(untied.stories), '', table(STAGE_HEAD, [stageRow(untied.total)]))
    if (untied.skipped > 0) out.push('', `Lines skipped: ${untied.skipped}.`)
  }
  return out.join('\n')
}

// ── for epic-data.mjs, release-report.mjs and story-ready-records.mjs (kit 1.8.5) ──
/** Runs token-collect.mjs for an epic of the repo at `top`: { ok: true }, or { ok: false, why }. Never throws. */
export function collectTokens(top, folder) {
  if (COLLECT === null) return { ok: false, why: 'token-collect.mjs is not there' }
  let said = ''
  try {
    const take = (text) => { said += text }
    const code = COLLECT.main(['--epic', folder], { ...COLLECT.SYSTEM, root: top, out: take, err: take })
    return code === 0 ? { ok: true } : { ok: false, why: `exit ${code}: ${cell(said.trim().split('\n')[0])}` }
  } catch (error) {
    return { ok: false, why: cell(error?.message ?? error) }
  }
}

/** The batch runs by part: [{ part, runs, failed, ranS, waitedS }]. `raw`: the broker's events text, or null. */
export function batchRows(records, raw) {
  const parse = (line) => { try { return JSON.parse(line) } catch { return null } }
  const grants = (raw ?? '').split('\n').map(parse)
    .filter((v) => v?.type === 'grant' && typeof v.what === 'string' && Number.isFinite(v.waitedS))
  const used = new Set()
  const add = (rows, key) => rows.reduce((total, row) => total + row[key], 0)
  return ['units', 'units-shared', 'screens'].flatMap((part) => {
    const mine = records.filter((r) => r.part === part)
    const found = mine.flatMap((r) => { // the grant labelled `batch <part>` that began this run
      const end = Date.parse(r.time)
      const g = grants.find((e) => !used.has(e) && e.what === `batch ${part}` && Date.parse(e.time) <= end &&
        Date.parse(e.time) >= end - (r.ranS + 60) * 1000)
      return g === undefined ? [] : (used.add(g), [g])
    })
    const gap = mine.length - found.length
    const why = raw === null ? 'no broker event log' : `no broker grant for ${gap} of ${mine.length} runs`
    const failed = mine.filter((r) => r.exit !== 0 || r.signal !== null || !r.clean).length
    const waitedS = gap === 0 ? add(found, 'waitedS') : { missing: why }
    return mine.length === 0 ? [] : [{ part, runs: mine.length, failed, ranS: round1(add(mine, 'ranS')), waitedS }]
  })
}

/** The failures of `failure-log.mjs list` output: [{ id, source, story, open, kit, what }]. */
export const failureRows = (text) => String(text).split('\n').map((line) => FAILURE.exec(line)).filter(Boolean)
  .map((m) => ({ id: m[1], source: m[2], story: m[3] === '-' ? null : m[3], open: m[4] === 'open',
    kit: m[5] !== undefined, what: m[6] }))

// ── the command ──
/** The epic folder name from the argument, or null. */
function folderOf(arg) {
  const name = arg.replace(/^(?:\.\/)?docs\/epics\//, '').replace(/\/$/, '')
  return EPIC.test(name) ? name : null
}

/** Prints the usage of one epic; returns the exit code. */
export async function main(args, system = SYSTEM) {
  const [json, rest] = [args.filter((a) => a === '--json').length, args.filter((a) => a !== '--json')]
  const folder = rest.length === 1 && typeof rest[0] === 'string' ? folderOf(rest[0]) : null
  if (json > 1 || folder === null) {
    system.err(`${NAME}: the epic folder is missing or not a folder name under docs/epics/\n${USAGE}\n`)
    return 2
  }
  try {
    const usage = await usageOf(system.root, folder, system)
    if (json === 1) system.out(`${JSON.stringify(usage)}\n`)
    else system.out(`Usage of ${folder}, from docs/epics/${folder}/${LOG.join('/')}\n\n${usageMarkdown(usage, 2)}\n`)
    return 0
  } catch (error) {
    if (!(error instanceof Stop)) throw error
    system.err(`${NAME}: ${error.message}\n`)
    return error.code
  }
}

/** True when node started this file; false when it was imported or given as text. */
function startedHere() {
  if (process.execArgv.some((option) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(option))) return false
  try {
    const own = realpathSync(fileURLToPath(import.meta.url))
    return typeof process.argv[1] === 'string' && realpathSync(process.argv[1]) === own
  } catch {
    return false
  }
}

if (startedHere()) process.exitCode = await main(process.argv.slice(2))
