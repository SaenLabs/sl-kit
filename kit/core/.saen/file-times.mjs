#!/usr/bin/env node
// file-times.mjs: what each test file takes in real full runs on this machine, a shard plan from those times, and the
// end report of a full run: each shard's plan against its real time, the files that ran long, and the files to split.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's scripts beside it. It starts only git (through run-ledger.mjs repoPath). It
// writes only the times store in the state folder. Importing it runs nothing; the system argument of each function is
// for tests.
//
//   node .saen/file-times.mjs plan --shards <n> [--files <list>] [--json]
//       each file's time and a longest-first balanced split into n shards (1 to 64). --files: a file that holds the
//       paths, one a line (else every file the store knows). It prints a head line, one line per shard and one per
//       file, `<shard> <seconds> s (<how>) <path>`; --json: one JSON object { from, note, shards } instead
//   node .saen/file-times.mjs export                 prints this machine's times of the repo, one JSON object
//   node .saen/file-times.mjs import <file>          adds the times another machine exported, marked as from it
// Exit codes: 0 done; 1 the store or a file cannot be read, or an import is refused; 2 bad arguments, or not started
// from its file.
//
// THE RUNNER'S FILE. full-check.mjs gives the command SAEN_TIMES_FILE (<run folder>/times.jsonl, made empty, 0600). A
// runner writes one JSON line for each file when it ends: { file, seconds, result, shard, plannedSeconds } and,
// optionally, cpuSeconds. file: a safe relative path (as a cut line, full-check-time.mjs isCutLine; no group line);
// seconds, plannedSeconds and cpuSeconds: numbers from 0 (plannedSeconds may be null); result: `passed`, `failed` or
// another word; shard: a whole number from 0 or a name of 1 to 64 characters. A line that is not that is skipped and
// counted; the file is read at most 16 MiB and 20,000 lines, never through a link, only when it is this user's own.
//
// THE STORE: `file-times/<repo id>/<machine id>.jsonl` in run-ledger.mjs's state folder; the repo id is the sha256 of
// run-ledger.mjs repoPath (as full-check.mjs has it), the machine id the first 16 hex digits of the sha256 of the CPU
// model and count. A line is one run: { v: 1, time, run, commit, machine: { model, cpus }, scale, load, loaded, from,
// files: { <path>: [seconds, cpuSeconds or null] }, split } (from: `own`, or `import` with `origin`, the machine it
// came from). After a full run (saveRun, called by full-check-results.mjs closeRun) only the files whose line says
// `passed` or `failed`, and that are not in the run's cut list, are saved: a cut or killed file saves nothing. A loaded
// run (SAEN_LOADED=1) saves its times with `loaded: true` and its scale; a check map still saves nothing from a loaded or
// cut run (full-check-results.mjs). Over 16 MiB the file becomes `<machine id>.old.jsonl` (one kept) and both are read.
//
// A FILE'S TIME: the median of its last 3 saved results, each its seconds divided by its run's time scale (`median of
// 3`); with 1 or 2 results, their median (`1 run`, `2 runs`); with none, the median of the listed files that have a
// time, else 60 s (`default`). Each is said. The times are this machine's own; while it has fewer than 3 own runs the
// imported ones count too, and the plan says `from another machine (<model>, <n> CPUs) until 3 own runs exist`.
// THE SPLIT: the files, longest first, each to the shard with the least time so far (the lowest number on a tie).
//
// THE END REPORT (reportOf): one line per shard, `times: shard <s>: planned <m> min, real <m> min` (planned: the sum
// of its files' plannedSeconds; real: the sum of their seconds), `times: over 1.5x the plan: <file> ...` for a file whose
// seconds are over 1.5 x its plannedSeconds, `times: plan stale: ...` when the shards' spread (longest less shortest
// real) is over 20% of the longest, and `times: split this: <file> ...` for each file whose time (its seconds over the
// scale) is over the limit: half its shard's planned time or fullCheck.splitMinutes (10 when not set), the lower, and
// never under 1 min.
// The split files are saved with the run (`split`); splitWarnings gives batch-check.mjs and check-gate.mjs pr one
// warning line for each one of the newest run that is still a file in the work tree.
//
// Exports: SYSTEM, TIMES_FILE, machineOf, machineId, timesEnv, readTimes, saveRun, afterRun, linesOf, reportOf,
// timesOf, planOf, splitWarnings, main.
import { createHash } from 'node:crypto'
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, readSync, renameSync } from 'node:fs'
import { cpus as osCpus } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { machineCpus } from './broker-caps.mjs'
import { startedFrom } from './broker-run.mjs'
import { isCutLine } from './full-check-time.mjs'
import { openRepo, readCommitSettings } from './opt-in.mjs'
import { appendLine, openState, repoPath, safeText, SYSTEM as LEDGER_SYSTEM } from './run-ledger.mjs'

const NAME = 'file-times'
const USAGE = ['usage: node .saen/file-times.mjs plan --shards <n> [--files <list>] [--json]',
  '       node .saen/file-times.mjs export', '       node .saen/file-times.mjs import <file>'].join('\n')
export const TIMES_FILE = 'times.jsonl'
const MAX_BYTES = 16 * 1024 * 1024
const MAX_LINES = 20_000
const MAX_STORE = 16 * 1024 * 1024
const MAX_SHARDS = 64
const DEFAULT_SECONDS = 60
const OWN_RUNS = 3
const SPLIT_MINUTES = 10
const SPLIT_FLOOR = 60 // a file of a minute or less is never "split this", however small the shard's plan
const OVER = 1.5
const STALE = 0.2
const MAX_NAMED = 10
const SHARD = /^[A-Za-z0-9._:-]{1,64}$/
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const isNumber = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0
const min = (seconds) => `${(seconds / 60).toFixed(1)} min`
const median = (list) => {
  const sorted = [...list].sort((a, b) => a - b)
  const half = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2
}

/** run-ledger.mjs's system and the CPU model and count. Tests pass their own. */
export const SYSTEM = Object.freeze({
  ...LEDGER_SYSTEM,
  cpuModel: () => String(attempt(() => osCpus()[0]?.model, '') ?? '').trim() || 'unknown',
  cpuCount: () => machineCpus(),
  wall: () => Date.now(),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
})

/** This machine: { model, cpus }. */
export const machineOf = (system = SYSTEM) => ({ model: safeText(system.cpuModel()).slice(0, 200), cpus: system.cpuCount() })
/** The machine's id: the first 16 hex digits of the sha256 of its CPU model and count. */
export const machineId = (machine) => sha256(`${machine.model}\n${machine.cpus}`).slice(0, 16)
const said = (machine) => `${machine.model}, ${machine.cpus} CPUs`

/** The command's SAEN_TIMES_FILE, made empty (0600) in the run's folder `dir`; {} when it cannot be made. */
export function timesEnv(dir) {
  const path = join(dir, TIMES_FILE)
  return attempt(() => {
    closeSync(openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600))
    return { SAEN_TIMES_FILE: path }
  }, {})
}

/** One line of THE RUNNER'S FILE as it is kept, or null when it is not of that shape. */
function lineOf(text) {
  const v = attempt(() => JSON.parse(text))
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return null
  const { file, seconds, result, shard, plannedSeconds = null, cpuSeconds } = v
  if (typeof file !== 'string' || file.startsWith('group:') || !isCutLine(file) || !isNumber(seconds)) return null
  if (typeof result !== 'string' || !/^[a-z-]{1,32}$/.test(result)) return null
  const shardOk = (Number.isSafeInteger(shard) && shard >= 0) || (typeof shard === 'string' && SHARD.test(shard))
  if (!shardOk || !(plannedSeconds === null || isNumber(plannedSeconds))) return null
  if (cpuSeconds !== undefined && !isNumber(cpuSeconds)) return null
  return { file, seconds, result, shard: String(shard), plannedSeconds, cpuSeconds: cpuSeconds ?? null }
}

/** Reads THE RUNNER'S FILE: { lines, skipped } or { bad: why }. `uid`: this user's id (undefined: not checked). */
export function readTimes(path, uid) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    return { bad: error?.code === 'ENOENT' ? 'the times file is gone' : `the times file cannot be read (${error?.code ?? 'error'})` }
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1) return { bad: 'the times file is not a regular file with one name' }
    if (uid !== undefined && stat.uid !== uid) return { bad: "the times file is not this user's" }
    if (stat.size > MAX_BYTES) return { bad: `the times file is over ${MAX_BYTES} bytes` }
    const bytes = Buffer.alloc(stat.size)
    let size = 0
    for (let got = 1; got > 0 && size < bytes.length; size += got) got = readSync(fd, bytes, size, bytes.length - size, null)
    const all = bytes.toString('utf8', 0, size).split('\n').filter((line) => line.trim() !== '')
    if (all.length > MAX_LINES) return { bad: `the times file has over ${MAX_LINES} lines` }
    const lines = all.map(lineOf)
    return { lines: lines.filter(Boolean), skipped: lines.filter((one) => one === null).length }
  } finally {
    closeSync(fd)
  }
}

// ── the store ────────────────────────────────────────────────────────────────
/** The store's file names for the repo at `top` on `machine`: { now, old }. Throws when the repo cannot be read. */
function namesOf(top, machine) {
  const repo = repoPath(top)
  if (repo.is !== 'read') throw new Error("the repo's path cannot be read")
  const folder = `${NAME}/${sha256(repo.path)}`
  return { now: `${folder}/${machineId(machine)}.jsonl`, old: `${folder}/${machineId(machine)}.old.jsonl` }
}

const isRun = (v) => v !== null && typeof v === 'object' && v.v === 1 && isNumber(v.scale) && v.scale > 0 &&
  v.files !== null && typeof v.files === 'object' && !Array.isArray(v.files) && ['own', 'import'].includes(v.from)

/** The runs of the store, oldest first (lines that are not runs are left out). Throws when it cannot be read. */
function runsOf(top, system, machine = machineOf(system)) {
  const state = openState(system)
  const names = namesOf(top, machine)
  return [names.old, names.now].flatMap((name) => (state.read(name)?.toString('utf8') ?? '').split('\n'))
    .map((line) => (line.trim() === '' ? null : attempt(() => JSON.parse(line)))).filter(isRun)
}

/** Adds one run to the store (rolled over at 16 MiB). */
function addRun(top, run, system) {
  const state = openState(system)
  const names = namesOf(top, run.from === 'own' ? run.machine : machineOf(system))
  const path = join(state.path, names.now)
  if (attempt(() => lstatSync(path).size, 0) > MAX_STORE) renameSync(path, join(state.path, names.old))
  appendLine(state, names.now, run)
}

/**
 * THE END REPORT, from the runner's lines: { lines, split } (split: the files over the limit, as { file, seconds,
 * limit }). scale: the run's time scale; splitMinutes: fullCheck.splitMinutes, or undefined.
 */
export function reportOf(lines, { scale = 1, splitMinutes } = {}) {
  const shards = new Map()
  for (const one of lines) {
    const shard = shards.get(one.shard) ?? { planned: 0, real: 0, files: [] }
    shard.planned += one.plannedSeconds ?? 0
    shard.real += one.seconds
    shard.files.push(one)
    shards.set(one.shard, shard)
  }
  const out = [...shards].sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
    .map(([name, s]) => `times: shard ${name}: planned ${s.planned > 0 ? min(s.planned) : 'none'}, real ${min(s.real)}`)
  const named = (list, text) => [...list.slice(0, MAX_NAMED).map(text), ...(list.length > MAX_NAMED ? [`and ${list.length - MAX_NAMED} more`] : [])]
  const over = lines.filter((one) => one.plannedSeconds > 0 && one.seconds > OVER * one.plannedSeconds)
  out.push(...named(over, (one) => `times: over 1.5x the plan: ${one.file} ${min(one.seconds)} (plan ${min(one.plannedSeconds)})`)
    .map((line) => (line.startsWith('and ') ? `times: over 1.5x the plan: ${line}` : line)))
  const reals = [...shards.values()].map((s) => s.real)
  const longest = Math.max(0, ...reals)
  const spread = reals.length < 2 ? 0 : longest - Math.min(...reals)
  if (spread > STALE * longest) out.push(`times: plan stale: the shards' spread is ${min(spread)}, over 20% of the longest shard (${min(longest)})`)
  const cap = (Number.isSafeInteger(splitMinutes) && splitMinutes > 0 ? splitMinutes : SPLIT_MINUTES) * 60
  const split = lines.map((one) => {
    const half = shards.get(one.shard).planned / 2
    const limit = half > 0 ? Math.max(SPLIT_FLOOR, Math.min(half, cap)) : cap
    return { file: one.file, seconds: one.seconds / scale, limit }
  }).filter((one) => one.seconds > one.limit)
  out.push(...named(split, (one) => `times: split this: ${one.file} ${min(one.seconds)} (limit ${min(one.limit)}: half the planned shard or fullCheck.splitMinutes, the lower)`)
    .map((line) => (line.startsWith('and ') ? `times: split this: ${line}` : line)))
  return { lines: out.map((line) => safeText(line)), split }
}

/**
 * After a full run (full-check-results.mjs closeRun): saves its times and gives the end report. facts: { top, commit,
 * runId, dir, cut, started (the run's `started`: scale, load), splitMinutes }. { lines, saved } or { lines: [why] };
 * nothing ({}) when the runner wrote no line.
 */
export function saveRun({ top, commit, runId, dir, cut, started, splitMinutes }, system = SYSTEM) {
  const read = readTimes(join(dir, TIMES_FILE), system.uid)
  if (read.bad !== undefined) return read.bad === 'the times file is gone' ? {} : { lines: [`times: not saved: ${safeText(read.bad)}`] }
  if (read.lines.length === 0) return {}
  const scale = isNumber(started?.scale) && started.scale > 0 ? started.scale : 1
  const loaded = scale > 1.2
  const cutSet = new Set(Array.isArray(cut) ? cut : [])
  const kept = new Map()
  for (const one of read.lines) if (['passed', 'failed'].includes(one.result) && !cutSet.has(one.file)) kept.set(one.file, one)
  const report = reportOf(read.lines.filter((one) => !cutSet.has(one.file)), { scale, splitMinutes })
  const machine = machineOf(system)
  const files = Object.fromEntries([...kept].map(([file, one]) => [file, [one.seconds, one.cpuSeconds]]))
  const run = { v: 1, time: new Date(system.wall()).toISOString(), run: runId, commit, machine, scale,
    load: isNumber(started?.load) ? started.load : null, loaded, from: 'own', files, split: report.split.map((one) => one.file) }
  const skipped = read.skipped > 0 ? `, ${read.skipped} lines skipped (not of the runner's shape)` : ''
  try {
    addRun(top, run, system)
  } catch (error) {
    return { lines: [`times: not saved: ${safeText(error?.message ?? String(error)).slice(0, 200)}`, ...report.lines] }
  }
  const head = `times: saved ${kept.size} files (scale ${scale}${loaded ? ', loaded: noted' : ''}; ${cutSet.size} cut, nothing saved for them)${skipped}`
  return { lines: [head, ...report.lines], saved: kept.size }
}

/**
 * full-check-results.mjs closeRun's part: saveRun with the run's `started` and the commit's fullCheck.splitMinutes.
 * facts: closeRun's ({ top, commit, runId, dir, cut }); system: full-check.mjs's (its stateDir and wall are used).
 * { times: [lines] }, or {} when the runner wrote no line. Never throws.
 */
export function afterRun({ top, commit, runId, dir, cut }, system) {
  const started = attempt(() => JSON.parse(readFileSync(join(dir, 'started'), 'utf8')))
  const splitMinutes = attempt(() => readCommitSettings(commit, top).settings.fullCheck.splitMinutes) ?? undefined
  const own = { ...SYSTEM, stateDir: system.stateDir ?? SYSTEM.stateDir, wall: system.wall ?? SYSTEM.wall }
  const saved = attempt(() => saveRun({ top, commit, runId, dir, cut, started, splitMinutes }, own), {})
  return saved?.lines === undefined ? {} : { times: saved.lines }
}

/** The lines wait and status print for a run's `times`. */
export const linesOf = (result) => (Array.isArray(result?.times) ? result.times.filter((line) => typeof line === 'string').map(safeText) : [])

// ── the plan ─────────────────────────────────────────────────────────────────
/**
 * Each file's time from the store: { times: Map(file -> { seconds, how }), from: 'own' | 'import' | 'none', note,
 * runs }. files: the paths to time, or undefined for every file the store knows.
 */
export function timesOf(top, files, system = SYSTEM) {
  const runs = runsOf(top, system)
  const own = runs.filter((one) => one.from === 'own')
  const used = own.length >= OWN_RUNS ? own : runs
  const others = used.filter((one) => one.from === 'import')
  const from = used.length === 0 ? 'none' : others.length > 0 ? 'import' : 'own'
  const note = from === 'import' ? `from another machine (${said(others.at(-1).origin ?? { model: 'unknown', cpus: '?' })}) until ${OWN_RUNS} own runs exist (${own.length} so far)`
    : from === 'own' ? `this machine (${said(machineOf(system))}), ${own.length} full runs` : 'none saved on this machine'
  const seen = new Map()
  for (const run of used) {
    for (const [file, value] of Object.entries(run.files)) {
      if (!Array.isArray(value) || !isNumber(value[0])) continue
      seen.set(file, [...(seen.get(file) ?? []), value[0] / run.scale])
    }
  }
  const list = files ?? [...seen.keys()].sort()
  const known = list.filter((file) => seen.has(file)).map((file) => median(seen.get(file).slice(-3)))
  const fallback = known.length > 0 ? median(known) : DEFAULT_SECONDS
  const times = new Map(list.map((file) => {
    const last = (seen.get(file) ?? []).slice(-3)
    if (last.length === 0) return [file, { seconds: fallback, how: 'default' }]
    return [file, { seconds: median(last), how: last.length === 3 ? 'median of 3' : `${last.length} run${last.length === 1 ? '' : 's'}` }]
  }))
  return { times, from, note, runs: own.length }
}

/** THE SPLIT: [{ shard (from 1), seconds, files: [{ file, seconds, how }] }]. */
export function planOf(times, shards) {
  const plan = Array.from({ length: shards }, (_, i) => ({ shard: i + 1, seconds: 0, files: [] }))
  const order = [...times].sort(([a, x], [b, y]) => y.seconds - x.seconds || a.localeCompare(b))
  for (const [file, { seconds, how }] of order) {
    const to = plan.reduce((best, one) => (one.seconds < best.seconds ? one : best))
    to.seconds += seconds
    to.files.push({ file, seconds, how })
  }
  return plan
}

/** The warning lines for each file of the newest run's `split` that is still in the work tree at `top`. */
export function splitWarnings(top, system = SYSTEM) {
  const newest = attempt(() => runsOf(top, { ...SYSTEM, ...system }).findLast((one) => Array.isArray(one.split)))
  if (newest === undefined || newest === null) return []
  return newest.split.filter((file) => typeof file === 'string' && isCutLine(file) && existsSync(join(top, file)))
    .map((file) => safeText(`warning: split this: ${file} ran over the split limit in the full run on ${String(newest.commit).slice(0, 12)} (file-times.mjs; fullCheck.splitMinutes)`))
}

// ── the command line ─────────────────────────────────────────────────────────
function parse(args) {
  const [command, ...rest] = args
  if (command === 'export' && rest.length === 0) return { command }
  if (command === 'import' && rest.length === 1 && !rest[0].startsWith('-')) return { command, file: rest[0] }
  if (command !== 'plan') return null
  const asked = { command }
  for (let at = 0; at < rest.length; at += 1) {
    const key = rest[at]
    if (key === '--json' && asked.json === undefined) asked.json = true
    else if (['--shards', '--files'].includes(key) && rest[at + 1] !== undefined && asked[key.slice(2)] === undefined) asked[key.slice(2)] = rest[(at += 1)]
    else return null
  }
  const shards = /^[1-9][0-9]?$/.test(asked.shards ?? '') ? Number(asked.shards) : 0
  return shards >= 1 && shards <= MAX_SHARDS ? { ...asked, shards } : null
}

/** A file this command reads: its text (at most 64 MiB, no link followed). */
const readText = (path) => {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!fstatSync(fd).isFile() || fstatSync(fd).size > 4 * MAX_BYTES) throw new Error('not a regular file of at most 64 MiB')
    return readFileSync(fd, 'utf8')
  } finally {
    closeSync(fd)
  }
}

function plan(asked, top, system) {
  const files = asked.files === undefined ? undefined
    : [...new Set(readText(join(system.cwd(), asked.files)).split('\n').map((line) => line.trim()).filter(Boolean))]
  const bad = files?.find((file) => !isCutLine(file) || file.startsWith('group:'))
  if (bad !== undefined) throw new Error(`not a safe relative path in --files: ${safeText(bad).slice(0, 200)}`)
  const found = timesOf(top, files, system)
  const shards = planOf(found.times, asked.shards)
  if (asked.json) return system.out(`${JSON.stringify({ from: found.from, note: found.note, shards })}\n`)
  const lines = [`${NAME}: ${found.times.size} files, ${asked.shards} shards; times: ${found.note}`,
    ...shards.map((one) => `${NAME}: shard ${one.shard}: ${one.seconds.toFixed(1)} s, ${one.files.length} files`),
    ...shards.flatMap((one) => one.files.map((f) => `${one.shard} ${f.seconds.toFixed(1)} s (${f.how}) ${f.file}`))]
  lines.forEach((line) => system.out(`${safeText(line)}\n`))
}

function exportTimes(top, system) {
  const machine = machineOf(system)
  const runs = runsOf(top, system, machine).filter((one) => one.from === 'own')
  system.out(`${JSON.stringify({ v: 1, kind: NAME, machine, runs })}\n`)
}

function importTimes(asked, top, system) {
  const given = JSON.parse(readText(join(system.cwd(), asked.file)))
  const shaped = given?.v === 1 && given.kind === NAME && Array.isArray(given.runs) && typeof given.machine?.model === 'string' && Number.isSafeInteger(given.machine?.cpus)
  if (!shaped) throw new Error(`${asked.file} is not a file-times export`)
  const here = machineOf(system)
  if (machineId(given.machine) === machineId(here)) throw new Error('these times are from this machine: nothing to import')
  const runs = given.runs.filter((one) => isRun(one) && one.from === 'own')
  for (const one of runs) addRun(top, { ...one, from: 'import', origin: { model: safeText(given.machine.model).slice(0, 200), cpus: given.machine.cpus } }, system)
  system.out(`${NAME}: imported ${runs.length} runs from ${safeText(said(given.machine))}; they count until ${OWN_RUNS} own runs exist\n`)
}

/** Returns the exit code. A test passes its own system. */
export async function main(args, system = SYSTEM) {
  const asked = parse(args)
  if (asked === null) return system.err(`${NAME}: the arguments are missing, unknown or badly shaped\n${USAGE}\n`), 2
  const opened = openRepo(system.cwd())
  if (!opened.ok) return system.err(`${NAME}: ${safeText(String(opened.error))}\n`), 1
  try {
    if (asked.command === 'plan') plan(asked, opened.top, system)
    else if (asked.command === 'export') exportTimes(opened.top, system)
    else importTimes(asked, opened.top, system)
    return 0
  } catch (error) {
    system.err(`${NAME}: ${safeText(error?.message ?? String(error)).slice(0, 300)}\n`)
    return 1
  }
}

const started = startedFrom(import.meta.url)
if (started === 'file') process.exitCode = await main(process.argv.slice(2))
else if (started !== null) process.exitCode = (process.stderr.write(`${NAME}: start this script from its file, by its full name, not from a folder, through stdin or with -e\n${USAGE}\n`), 2)
