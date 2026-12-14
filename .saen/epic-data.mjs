#!/usr/bin/env node
// epic-data.mjs: one data file for an epic, written from records that already exist (kit 1.8.4).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Node built-ins and sibling kit
// scripts only; it starts no process. Importing it runs nothing; a test passes its own system to main.
//   node .saen/epic-data.mjs <epic folder>
// <epic folder> is a folder name under docs/epics/ (also `docs/epics/<name>`). It first runs token-collect.mjs for the
// epic (when that fails it says so on stderr and goes on), then writes docs/epics/<folder>/_evidence/epic-data.json
// (v 1, at most 1 MiB; keys and parts: the kit 1.8.4 batch plan, "The epic data file"): tokens by stage and model, runs
// and waits, failures and loops per stage, questions to the owner, the retro's lessons, and from kit 1.8.5 `batches`
// (runs, failures, seconds run and waited, by part) and `failures` (the failure log, by cause).
// MISSING AND ZERO. A part, or one figure, is { "missing": "<why>" } when nothing measured it: its source is absent,
// is a link, is too large or cannot be read. 0 means a source that is there held none. A source that is read but has
// lines it cannot use gives { "rows": [...], "skipped": <lines> }. Broker events carry no epic: a wait counts only when
// the run's label names a story of the epic or the epic folder; a batch part's wait is the grant labelled
// `batch <part>` that began that run. The file holds counts and short names only: no transcript text, command,
// question, user name or absolute path (`~/...` in the home folder, else `[path]`). Run twice on the same sources, it
// differs only in `made`. It is written to a temporary file and renamed over the old one, never through a link.
//
// Exit codes: 0 written; 1 refused (too large, cannot be written); 2 usage or a bad folder, nothing written.
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync,
  unlinkSync, writeFileSync,
} from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseRecords } from './approvals-records.mjs'
import { EPIC_FOLDER, afterProblem, isTime, mergeRuns, plus } from './usage-lines.mjs'
import { batchRows, collectTokens, failureRows, GROUPS } from './usage.mjs'

const USAGE = 'usage: node .saen/epic-data.mjs <epic folder>'
const MAX_FILE = 5 * 1024 * 1024
const MAX_OUT = 1024 * 1024
const MAX_LINE = 64 * 1024
const MAX_TEXT = 300
const FIGURES = ['inTokens', 'outTokens', 'cacheRead', 'cacheWrite']
const OLD_KEYS = ['date', 'story', 'stage', 'model', 'tokens', 'minutes', 'kind', 'note']
const STAGE_LINE = /^- \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z ([a-z0-9.-]{1,40}) (started|done|blocked|failed) .+$/
const HERE = dirname(fileURLToPath(import.meta.url))
const HIDDEN = new RegExp(
  '[\\u0000-\\u001f\\u007f-\\u009f\\u061c\\u200e\\u200f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]',
  'gu',
)
const PATH = /(?<![\w./~-])(?:~\/|\/[^/\s"'`)\]|]+\/)[^\s"'`)\]|]*/g

const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const isCount = (v) => Number.isSafeInteger(v) && v >= 0
const round1 = (v) => Math.round(v * 10) / 10
const miss = (why) => ({ missing: why })
const part = (rows, skipped) => (skipped > 0 ? { rows, skipped } : rows)
const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0)
const text = (v) => (typeof v === 'string' ? v : '')

/** Everything this script asks of the system. A test passes its own to main. */
export const SYSTEM = Object.freeze({
  root: resolve(HERE, '..'),
  now: () => new Date().toISOString(),
  user: () => attempt(() => userInfo().username, ''),
  home: () => attempt(() => homedir(), ''),
  out: (t) => process.stdout.write(t),
  err: (t) => process.stderr.write(t),
  /** This repo's check records (all epics), oldest first; [] when there is no store; throws when unreadable. */
  checks: async (root) => {
    const m = await import('./check-records.mjs')
    return m.read({}, { ...m.SYSTEM, cwd: () => root })
  },
  /** This repo's re-run records, as `checks`. */
  reruns: async (root) => {
    const m = await import('./rerun-records.mjs')
    return m.readReruns({}, { ...m.SYSTEM, cwd: () => root })
  },
  /** The broker's event lines as text (`.1` then the file), or null when there is no log; throws when unreadable. */
  events: async () => {
    const m = await import('./run-ledger.mjs')
    const state = m.openState(m.SYSTEM)
    const names = ['leases/events.jsonl.1', 'leases/events.jsonl']
    const found = names.map((name) => state.read(name)?.toString('utf8') ?? null)
    return found.every((one) => one === null) ? null : found.filter((one) => one !== null).join('\n')
  },
  collect: (root, folder) => collectTokens(root, folder),
  batches: async (root) => {
    const m = await import('./batch-records.mjs')
    return m.readBatches({}, { ...m.SYSTEM, cwd: () => root })
  },
  failures: async (root, folder) => {
    const m = await import('./failure-log.mjs')
    let text = ''
    const code = await m.main(['list', '--epic', folder], { ...m.SYSTEM, cwd: () => root, out: (t) => { text += t }, err: () => {} })
    return { code, text }
  },
})

/** Text of one source with names, paths and long lines cut: no user name, no path outside the repo. A path in the
 * home folder is `~/...`; any other path outside the repo is `[path]`. */
function scrubber(system) {
  const user = text(system.user())
  const home = text(system.home?.()).replace(/\/+$/, '')
  const place = (p) => (p.startsWith(`${system.root}/`) ? p.slice(system.root.length + 1)
    : home.length > 1 && p.startsWith(`${home}/`) ? `~/${p.slice(home.length + 1)}` : '[path]')
  const name = user.length >= 3 ? new RegExp(`\\b${user.replace(/[$()*+.?[\\\]^{|}]/g, '\\$&')}\\b`, 'gi') : null
  return (value) => {
    let out = String(value ?? '').replace(HIDDEN, ' ')
    out = out.replace(PATH, (p) => (p.startsWith('~/') ? p : place(p)))
    if (name !== null) out = out.replace(name, '[user]')
    const chars = [...out.trim()]
    return chars.length > MAX_TEXT ? `${chars.slice(0, MAX_TEXT).join('')}…` : chars.join('')
  }
}

/** 'folder', 'file', 'link', 'missing' or 'other', without following a link. */
function kindOf(path) {
  try {
    const s = lstatSync(path)
    return s.isSymbolicLink() ? 'link' : s.isDirectory() ? 'folder' : s.isFile() ? 'file' : 'other'
  } catch (error) {
    return error.code === 'ENOENT' ? 'missing' : 'other'
  }
}

/** One plain file's text: { text }, or { why } when it is absent, a link, not a file, too large or unreadable. */
function readText(path, name) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = fstatSync(fd)
    if (!info.isFile()) return { why: `${name} is not a regular file` }
    if (info.size > MAX_FILE) return { why: `${name} is larger than 5 MiB` }
    return { text: readFileSync(fd, 'utf8') }
  } catch (error) {
    if (error.code === 'ENOENT') return { why: `${name} is not there` }
    return { why: error.code === 'ELOOP' ? `${name} is a link` : `${name} cannot be read` }
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

// ── tokens ──

const groupOf = (stage) => GROUPS.find(([, stages]) => stages.includes(stage))?.[0] ?? 'other'

/** A token log line as an entry, 'old' for a 1.7.0 line (in no row), or null when it cannot be used. */
function entryOf(line, scrub) {
  if (Buffer.byteLength(line) > MAX_LINE) return null
  const v = attempt(() => JSON.parse(line))
  if (!isObject(v)) return null
  if (!Object.hasOwn(v, 'agentId')) return OLD_KEYS.every((key) => Object.hasOwn(v, key)) ? 'old' : null
  const okText = (x) => x === null || typeof x === 'string'
  const timed = ['start', 'end'].every((key) => v[key] === undefined || isTime(v[key]))
  const minutes = v.minutes === null || (typeof v.minutes === 'number' && Number.isFinite(v.minutes) && v.minutes >= 0)
  const ids = typeof v.agentId === 'string' && typeof v.agentType === 'string'
  if (!ids || !okText(v.stage) || !okText(v.model)) return null
  if (!FIGURES.every((key) => isCount(v[key])) || !minutes || !timed || afterProblem(v) !== null) return null
  const main = v.agentType === 'main'
  return {
    run: `${v.agentType}\0${v.agentId}`, after: v.after, group: main ? 'lead' : groupOf(v.stage),
    model: v.model === null ? 'unknown' : scrub(v.model), in: v.inTokens, out: v.outTokens, cacheWrite: v.cacheWrite,
    cacheRead: v.cacheRead, minutes: v.minutes,
  }
}

const addEntry = (a, b) => ({ ...b, in: a.in + b.in, out: a.out + b.out, cacheWrite: a.cacheWrite + b.cacheWrite,
  cacheRead: a.cacheRead + b.cacheRead, minutes: plus(a.minutes, b.minutes) })

/** The tokens part: rows by stage and model, read as THE READER of usage-lines.mjs says (as usage.mjs does). */
function tokensOf(root, folder, scrub) {
  const log = readText(join(root, 'docs', 'epics', folder, '_evidence', 'agent-runs.jsonl'), 'the token log')
  if (log.why !== undefined) return miss(log.why)
  const entries = []
  let skipped = 0
  let total = 0
  for (const line of log.text.split('\n')) {
    if (line.trim() === '') continue
    const entry = entryOf(line, scrub)
    const add = entry === null || entry === 'old' ? 0 : entry.in + entry.out + entry.cacheWrite + entry.cacheRead
    if (entry === null || !Number.isSafeInteger(total + add)) skipped += 1
    else if (entry !== 'old') {
      total += add
      entries.push(entry)
    }
  }
  const groups = new Map()
  for (const entry of mergeRuns(entries, addEntry)) {
    const key = `${entry.group}\0${entry.model}`
    const one = groups.get(key) ?? { stage: entry.group, model: entry.model, runs: new Set(), parts: [] }
    one.runs.add(entry.run)
    one.parts.push(entry)
    groups.set(key, one)
  }
  const order = (stage) => GROUPS.findIndex(([name]) => name === stage)
  const rows = [...groups.values()].sort((a, b) => order(a.stage) - order(b.stage) || (a.model < b.model ? -1 : 1))
    .map(({ stage, model, runs, parts }) => {
      const timed = parts.filter((p) => p.minutes !== null)
      return {
        stage, model, agents: runs.size, in: sum(parts, 'in'), out: sum(parts, 'out'),
        cacheWrite: sum(parts, 'cacheWrite'), cacheRead: sum(parts, 'cacheRead'),
        minutes: timed.length === 0 ? miss('no minutes reported') : round1(sum(timed, 'minutes')),
      }
    })
  return part(rows, skipped)
}

// ── runs and stages ──

const failedRun = (r) => r.exit !== 0 || r.signal !== null
const sourceOf = async (load, root, none) => {
  try {
    const list = await load(root)
    return list.length === 0 ? { why: none } : { list }
  } catch (error) {
    return { why: String(error?.message ?? error).split('\n')[0].slice(0, 200) }
  }
}

/** Loops of one record list: a run of the same kind (and story) after a failed one. */
function loopsOf(records, failed, kindOfRecord) {
  const out = new Map()
  const down = new Set()
  for (const r of records) {
    const key = `${kindOfRecord(r)}\0${r.story ?? r.epic}`
    if (down.has(key)) out.set(kindOfRecord(r), (out.get(kindOfRecord(r)) ?? 0) + 1)
    if (failed(r)) down.add(key)
    else down.delete(key)
  }
  return out
}

/** The broker events that name a story of the epic or the epic: { grants, stops, waitedS, skipped }, or { why }. */
async function brokerOf(system, folder) {
  let raw
  try {
    raw = await system.events(system.root)
  } catch (error) {
    return { why: String(error?.message ?? error).split('\n')[0].slice(0, 200) }
  }
  if (raw === null || raw === undefined) return { why: 'no broker event log' }
  const story = new RegExp(`(?<![0-9.])${folder.match(/^\d+/)[0]}\\.\\d+[a-z]?(?![0-9])`)
  const found = { grants: 0, stops: 0, waitedS: 0, skipped: 0 }
  const seen = new Set()
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue
    const v = attempt(() => JSON.parse(line))
    if (!isObject(v) || typeof v.type !== 'string') {
      found.skipped += 1
      continue
    }
    if (!['grant', 'stop'].includes(v.type) || typeof v.what !== 'string') continue
    if (!story.test(v.what) && !v.what.includes(folder)) continue
    const key = typeof v.lease === 'string' ? `${v.type}\0${v.lease}` : null
    if (key !== null && seen.has(key)) continue
    if (key !== null) seen.add(key)
    if (v.type === 'stop') found.stops += 1
    else {
      found.grants += 1
      if (typeof v.waitedS === 'number' && Number.isFinite(v.waitedS) && v.waitedS >= 0) found.waitedS += v.waitedS
    }
  }
  return found
}

/** The runs and stages parts, from the check records, the re-run records, the broker events and STATUS.md. */
async function runsAndStages(system, folder) {
  const { root } = system
  const scrub = scrubber(system)
  const clean = (source) => (source.why === undefined ? source : { ...source, why: scrub(source.why) })
  const checks = clean(await sourceOf(system.checks, root, 'no check records in this repo'))
  const reruns = clean(await sourceOf(system.reruns, root, 'no re-run records in this repo'))
  const broker = clean(await brokerOf(system, folder))
  const status = readText(join(root, 'docs', 'epics', folder, 'STATUS.md'), 'STATUS.md')
  const mine = (list) => list?.filter((r) => r.epic === folder)
  const runs = []
  const stages = []
  const gone = (kind, why) => {
    runs.push({ kind, runs: miss(why), failed: miss(why), ranS: miss(why), waitedS: miss(why) })
  }
  const goneStage = (stage, why) => stages.push({ stage, failures: miss(why), loops: miss(why) })
  if (checks.why !== undefined) {
    gone('check-records', checks.why)
    goneStage('check-records', checks.why)
  } else {
    const records = mine(checks.list)
    const loops = loopsOf(records, failedRun, (r) => r.kind)
    for (const kind of [...new Set(records.map((r) => r.kind))].sort()) {
      const of = records.filter((r) => r.kind === kind)
      const wait = miss('broker events do not name the check kind')
      const failed = of.filter(failedRun).length
      runs.push({ kind, runs: of.length, failed, ranS: round1(sum(of, 'ranS')), waitedS: wait })
      stages.push({ stage: `check-${kind}`, failures: of.filter(failedRun).length, loops: loops.get(kind) ?? 0 })
    }
  }
  if (reruns.why !== undefined) { gone('rerun', reruns.why); goneStage('check-rerun', reruns.why) } else {
    const ran = mine(reruns.list).filter((r) => r.verdict === 'pass' || r.verdict === 'fail')
    const loops = loopsOf(ran, (r) => r.verdict === 'fail', () => 'rerun')
    const wait = miss('broker events do not name the check kind')
    runs.push({ kind: 'rerun', runs: ran.length, failed: ran.filter((r) => r.verdict === 'fail').length,
      ranS: round1(sum(ran, 'ranS')), waitedS: wait })
    const failed = ran.filter((r) => r.verdict === 'fail').length
    stages.push({ stage: 'check-rerun', failures: failed, loops: loops.get('rerun') ?? 0 })
  }
  if (broker.why !== undefined) gone('broker', broker.why)
  else {
    const noSeconds = miss('broker events carry no run seconds')
    runs.push({ kind: 'broker', runs: broker.grants, failed: broker.stops, ranS: noSeconds, waitedS: broker.waitedS })
  }
  let skipped = 0
  if (status.why !== undefined) goneStage('worker-stages', status.why)
  else {
    const lines = status.text.split(/\r?\n/)
    const head = lines.findLastIndex((l) => /^## Worker stages\s*$/.test(l))
    const next = lines.findIndex((l, i) => i > head && /^#{1,2} /.test(l))
    const base = new Map()
    const down = new Set()
    for (const line of head < 0 ? [] : lines.slice(head + 1, next < 0 ? lines.length : next)) {
      const m = STAGE_LINE.exec(line)
      if (m === null) {
        skipped += line.startsWith('- ') ? 1 : 0
        continue
      }
      const name = m[1].replace(/-\d[\d.]*$/, '')
      const row = base.get(name) ?? { stage: name, failures: 0, loops: 0 }
      base.set(name, row)
      if (m[2] === 'failed') {
        row.failures += 1
        down.add(m[1])
      } else if (m[2] === 'started' && down.delete(m[1])) row.loops += 1
    }
    stages.push(...[...base.values()].sort((a, b) => (a.stage < b.stage ? -1 : 1)))
  }
  const dead = [checks, reruns, broker].every((s) => s.why !== undefined) && status.why !== undefined
  const why = [...new Set([checks, reruns, broker, status].map((s) => s.why))].join('; ')
  return [dead ? miss(why) : part(runs, broker.skipped ?? 0), dead ? miss(why) : part(stages, skipped)]
}

/** The batches part: the batch runs by part, with the time waited from the broker's events. */
async function batchesOf(system, folder, scrub) {
  const mine = (all) => all.filter((r) => r.epic === folder)
  const got = await sourceOf((root) => system.batches(root).then(mine), system.root, 'no batch records for this epic')
  return got.why !== undefined ? miss(scrub(got.why)) : batchRows(got.list, await system.events(system.root).catch(() => null))
}

/** The failures part: counts, and by cause from failures.md, which `failure-log.mjs report` writes. */
async function failuresOf(system, folder, scrub) {
  const got = await system.failures?.(system.root, folder).catch(() => ({ code: -1 }))
  if (got?.code !== 0) return miss(`failure-log.mjs list ended with ${got?.code ?? 'no reader'}`)
  const rows = failureRows(got.text)
  const file = readText(join(system.root, 'docs', 'epics', folder, '_evidence', 'failures.md'), 'failures.md')
  const groups = [...(file.text ?? '').matchAll(/^## Cause \((\d+)\): (.*)$/gm)].map((m) => ({ cause: scrub(m[2]), count: +m[1] }))
  const explained = rows.filter((r) => !r.open).length
  const byCause = explained === 0 ? [] : sum(groups, 'count') === explained ? groups
    : miss('failures.md is not there or old: run failure-log.mjs report --epic')
  return { total: rows.length, open: rows.length - explained, kit: rows.filter((r) => r.kit).length, byCause }
}

// ── questions and lessons ──

/** The questions part: dated approval records, and the escalations the owner and the lead answered, and the open. */
function questionsOf(root, folder) {
  const readme = readText(join(root, 'docs', 'epics', folder, 'README.md'), 'README.md')
  const esc = readText(join(root, 'docs', 'epics', folder, 'ESCALATIONS.md'), 'ESCALATIONS.md')
  if (readme.why !== undefined && esc.why !== undefined) return miss(`${readme.why}; ${esc.why}`)
  const out = {
    approvals: readme.why !== undefined ? miss(readme.why)
      : ['plan', 'ui', 'ready'].filter((key) => Boolean(parseRecords(readme.text)[key]?.words)).length,
  }
  let skipped = 0
  let status = null
  let [owner, lead, open] = [0, 0, 0]
  for (const line of esc.why !== undefined ? [] : esc.text.split(/\r?\n/)) {
    const head = /^## E[1-9]\d{0,5}: (open|answered|withdrawn)$/.exec(line)
    if (head !== null) {
      status = head[1]
      open += status === 'open' ? 1 : 0
    } else if (/^## /.test(line)) skipped += 1
    else if (status === 'answered' && /^- Answer: \d{4}-\d{2}-\d{2}, the owner: ".+"$/.test(line)) owner += 1
    else if (status === 'answered' && /^- Answer: \d{4}-\d{2}-\d{2}, the lead: .+$/.test(line)) lead += 1
    else if (line.trim() !== '' && !/^(#|- [A-Z][A-Za-z ]*\d*:)/.test(line)) skipped += 1
  }
  const from = esc.why === undefined ? (n) => n : () => miss(esc.why)
  Object.assign(out, { escalationsOwner: from(owner), escalationsLead: from(lead), open: from(open) })
  if (skipped > 0) out.skipped = skipped
  return out
}

/** The lessons part: the rows of the retro's lesson tables (kit 1.8.5: `### For this project` and `### For the kit`). */
function lessonsOf(root, folder, scrub) {
  const retro = readText(join(root, 'docs', 'epics', folder, 'RETRO.md'), 'RETRO.md')
  if (retro.why !== undefined) return miss(retro.why)
  const lines = retro.text.split(/\r?\n/)
  const heads = lines.flatMap((l, i) => (/^\|\s*Lesson\s*\|/.test(l) ? [i] : []))
  const [rows, parts] = [[], { 'For this project': 'project', 'For the kit': 'kit' }]
  let skipped = 0
  for (const head of heads) {
    const kind = parts[lines.slice(0, head).findLast((l) => l.startsWith('### '))?.slice(4).trim()]
    for (const line of lines.slice(head + 1)) {
      if (!line.startsWith('|')) break
      const cells = line.replace(/^\||\|\s*$/g, '').split(/(?<!\\)\|/).map((c) => c.trim())
      if (cells.every((c) => /^:?-+:?$/.test(c)) || cells.every((c) => c === '')) continue
      if (cells.length < 5 || cells[0] === '') { skipped += 1; continue }
      if (/^\[.*\]$/.test(cells[0])) continue // the template's own row
      const row = { lesson: scrub(cells[0]), source: scrub(cells[1]), action: scrub(cells[2]), answer: scrub(cells[4]) }
      rows.push(kind ? { ...row, part: kind } : row)
    }
  }
  if (rows.length === 0 && skipped === 0 && !/^No repeat problems found\.\s*$/m.test(retro.text) && heads.length === 0) {
    return miss('RETRO.md has no lesson table and no "No repeat problems found." line')
  }
  return part(rows, skipped)
}

// ── the file ──

/** The epic folder name from the argument, or null. */
const folderOf = (arg) => {
  const name = arg.replace(/^(?:\.\/)?docs\/epics\//, '').replace(/\/$/, '')
  return EPIC_FOLDER.test(name) ? name : null
}

/** The data of one epic: an object in the order of the contract. */
export async function epicData(root, folder, system = SYSTEM) {
  const scrub = scrubber({ ...system, root })
  const got = system.collect?.(root, folder) ?? { ok: true }
  if (!got.ok) system.err(`epic-data: tokens not collected (${scrub(got.why)}); the token log is read as it is\n`)
  const lock = readText(join(root, '.saen', 'process-kit.lock.json'), 'the kit lock')
  const version = lock.why === undefined ? attempt(() => JSON.parse(lock.text).kitVersion) : null
  const [runs, stages] = await runsAndStages({ ...system, root }, folder)
  return {
    v: 1,
    kit: typeof version === 'string' ? scrub(version) : miss(lock.why ?? 'the kit lock has no version'),
    repo: scrub(basename(root)),
    epic: folder,
    made: system.now(),
    tokens: tokensOf(root, folder, scrub),
    runs,
    stages,
    questions: questionsOf(root, folder),
    lessons: lessonsOf(root, folder, scrub),
    batches: await batchesOf({ ...system, root }, folder, scrub),
    failures: await failuresOf({ ...system, root }, folder, scrub),
  }
}

/** Writes `body` over `path` through a new file and a rename; throws a message. */
function writeOver(path, body) {
  if (!['file', 'missing'].includes(kindOf(path))) throw new Error('epic-data.json is a link or not a file')
  const tmp = `${path}.${process.pid}.tmp`
  let fd
  try {
    fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644)
    writeFileSync(fd, body)
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    renameSync(tmp, path)
  } catch (error) {
    if (fd !== undefined) closeSync(fd)
    attempt(() => unlinkSync(tmp))
    throw new Error(`epic-data.json cannot be written: ${error.code ?? error.message}`)
  }
}

/** Writes the epic's data file; returns the exit code. */
export async function main(args, system = SYSTEM) {
  const folder = args.length === 1 && typeof args[0] === 'string' ? folderOf(args[0]) : null
  const bad = (why) => { system.err(`epic-data: ${why}\n${USAGE}\n`); return 2 }
  if (folder === null) return bad('the epic folder is missing or not a folder name under docs/epics/')
  const { root } = system
  for (const parts of [['docs'], ['docs', 'epics'], ['docs', 'epics', folder]]) {
    if (kindOf(join(root, ...parts)) !== 'folder') return bad(`${parts.join('/')} is not a folder here`)
  }
  const evidence = join(root, 'docs', 'epics', folder, '_evidence')
  if (!['folder', 'missing'].includes(kindOf(evidence))) return bad('_evidence is a link or not a folder')
  const body = `${JSON.stringify(await epicData(root, folder, system), null, 2)}\n`
  if (Buffer.byteLength(body) > MAX_OUT) {
    system.err('epic-data: the data file would be over 1 MiB: not written\n')
    return 1
  }
  try {
    if (kindOf(evidence) === 'missing') mkdirSync(evidence)
    writeOver(join(evidence, 'epic-data.json'), body)
  } catch (error) {
    system.err(`epic-data: ${error.message}\n`)
    return 1
  }
  system.out(`epic-data: wrote docs/epics/${folder}/_evidence/epic-data.json\n`)
  return 0
}

/** True when node started this file; false when it was imported. */
function startedHere() {
  try {
    const own = realpathSync(fileURLToPath(import.meta.url))
    return typeof process.argv[1] === 'string' && realpathSync(process.argv[1]) === own
  } catch {
    return false
  }
}

if (startedHere()) process.exitCode = await main(process.argv.slice(2))
