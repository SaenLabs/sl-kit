// release-speed.mjs: the release report's speed table and its brief changes (kit 1.9.0, story 112.24). Every figure
// comes from a log a script wrote; a figure with no such log is "not measured" and counts as a miss.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, git from a list of arguments and the kit's readers beside it. It changes nothing. Importing
// it runs nothing.
//
// THE WINDOW. --since and --until, else from the oldest commit of any story branch merged into HEAD (read from the
// merge's second parent, so a deleted branch is read too) to the report's run. Every measure reads only that window.
// THE BASELINES AND TARGETS are lines `<measure> | <baseline> | <target>` of the report template's `speed-targets`
// comment. A target ending `or more` is a floor, `no worse` is compared with the baseline, any other is a ceiling.
// THE FIX TIME, per batch (its stories' `**Batch**` line at HEAD): from its last story's merge (first merge of each) to
// the first check record, there or later and before a later batch's merges, with every part green on one commit. Code
// (outside docs/) changed after it and before the next batch (the last: HEAD), or owed checks no full run covers: none.
// THE SOURCES. git's merges; the full-run and batch check records; the broker's event log (read as a stream, this
// repo and the window only); the watchman's `queue-idle` attention lines; the guards' refusal and timing lines; the
// token lines token-collect.mjs wrote (a line with `branch` or `note` is a hook's or a hand's, and is not read).
// THE LINES TIED TO NO EPIC (R100): <git common dir>/saen/agent-runs.jsonl, `epic: null`, listed with their totals.
// THE BRIEF (R76): the lines of BRIEF.md changed since the Plan answer that needed no new yes. THE STORIES (M5,
// R107): approvals-after-ready.mjs storySection, under `## Stories changed after Ready`. THE OWNER-ONLY OVERRIDES
// (R111): each guard-overrides.jsonl line of this repo in the window with `ownerOnly: true` (its time, pattern and the
// owner's words quoted), under `## Owner-only overrides`. A heading the template lacks is added at the end.
// Exports: MEASURES, OWNER_HEADING, speedTable, waitsByName, loadSources, speedParts, withSpeed, briefSection, prMockups.
import { spawnSync } from 'node:child_process'
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { answerTime, briefAfterPlan, NOT_TRACKED, prMockupCheck, STORIES_HEADING, storySection } from './approvals-after-ready.mjs'
import { git as runGit, textsAt } from './approvals-mockups.mjs'
import { briefHash, parseRecords } from './approvals-records.mjs'
import { commandsAt, partsOf, readBatches } from './batch-records.mjs'
import { repoOf } from './broker-log.mjs'
import { read as readRecords, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { gitEnv, SAFE_GIT } from './opt-in.mjs'

export const MEASURES = Object.freeze([
  'Calendar hours per story', 'Full-run starts per green', 'Mean broker wait per run', 'Minutes queued with 8+ CPUs idle',
  'Fix time after the batch merge', 'Building stopped by a guard', 'Build share of agent minutes', 'Cache read per build story',
])
export const BRIEF_HEADING = '## Brief changes after the plan'
export const SPEED_HEADING = '## Speed'
export const OWNER_HEADING = '## Owner-only overrides'
const SOURCES = ['git merges', 'full-run records', 'broker event log', 'queue-idle attention lines',
  'batch-check records', 'guard refusal and timing lines', 'token-collect lines', 'token-collect lines']
const NOT_IN_TEMPLATE = 'not in template'
const MAX_LINE = 64 * 1024
const MAX_LISTED = 50
const STORY_MERGE = /(?:\bmerge\(|story\/|\bSTORY-)(\d{1,4}\.\d{1,3}[a-z]?)/i
const PASS = ['pass', 'cached', 'override']
const num = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0)
const round = (value) => Math.round(value * 10) / 10
const sum = (list, of) => list.reduce((total, one) => total + of(one), 0)
const clean = (text) => String(text).replace(/[^\x20-\x7e]/g, '?').replace(/[`|\\[\]<>]/g, '?').slice(0, 100)
const holds = (what, id) => new RegExp(`(?<![0-9.])${String(id).replaceAll('.', '\\.')}(?![0-9])`).test(String(what))
const epicNumber = (folder) => Number(/^\d+/.exec(folder)?.[0])
const attempt = (run, otherwise = null) => { try { return run() } catch { return otherwise } }

// ── the measures ─────────────────────────────────────────────────────────────

/** { <measure>: { baseline, target } } from the template's `speed-targets` comment. */
function targetsOf(template) {
  const block = /<!--\s*speed-targets\b([\s\S]*?)-->/.exec(template ?? '')?.[1] ?? ''
  const out = {}
  for (const line of block.split('\n')) {
    const [measure, baseline, target] = line.split('|').map((part) => part.trim())
    if (target) out[measure] = { baseline, target }
  }
  return out
}

/** Broker wait per resource name in the window's events: [{ name, waitedS, runs }], the longest first. */
export function waitsByName(events) {
  const reasons = new Map(events.filter((one) => one.type === 'wait').map((one) => [one.lease, String(one.reason)]))
  const out = new Map()
  for (const grant of events.filter((one) => one.type === 'grant' && num(one.waitedS) > 0)) {
    const reason = reasons.get(grant.lease) ?? ''
    const short = /^(\d+(?:\.\d+)?) CPUs \/ (\d+(?:\.\d+)?) GB short/.exec(reason)
    const name = short ? (Number(short[1]) > 0 ? 'CPUs' : 'memory') : /^memory pressure/.test(reason) ? 'memory'
      : /^stack\b/.test(reason) ? 'stack' : /^(\S+) held by /.exec(reason)?.[1] ?? 'other'
    const row = out.get(name) ?? { name, waitedS: 0, runs: 0 }
    out.set(name, { name, waitedS: row.waitedS + grant.waitedS, runs: row.runs + 1 })
  }
  return [...out.values()].sort((a, b) => b.waitedS - a.waitedS || a.name.localeCompare(b.name))
}

/** Grants of this list, one a lease. */
const grantsOf = (events) => [...new Map(events.filter((e) => e.type === 'grant').map((e, i) => [e.lease ?? i, e])).values()]

function calendar({ window, merged }) {
  if (!merged?.length) return { why: 'no story merged in the window' }
  if (!Number.isFinite(window?.since) || !(window.until > window.since)) return { why: 'the window has no length' }
  return { value: round((window.until - window.since) / 3_600_000 / merged.length) }
}

function fullRuns({ fullRuns: runs }) {
  if (!runs?.length) return { why: 'no full-run record' }
  const green = runs.filter((run) => run.what === 'pass' && run.clean !== false).length
  if (green === 0) return { value: `${runs.length} starts, no green`, missed: true }
  return { value: round(runs.length / green) }
}

function brokerWait({ events }) {
  const grants = grantsOf(events ?? [])
  if (grants.length === 0) return { why: 'no broker grant in the window' }
  return { value: round(sum(grants, (g) => num(g.waitedS)) / grants.length) }
}

function queueIdle({ queueIdle: lines, watched }) {
  if (!watched) return { why: 'no watchman pass in the window' }
  return { value: round(sum((lines ?? []).filter((l) => l.reason === 'queue-idle'), (l) => num(l.minutes))) }
}

/** `batchMerges`: what batchMerges() gives. */
function fixTime({ batchMerges: batches }) {
  if (typeof batches === 'string') return { why: batches }
  if (!batches?.length) return { why: 'no batch of merged stories could be read' }
  const timed = batches.map(({ name, at, parts, lines, why, changedAfter, owes }) => {
    if (why) return { name, why }
    if (lines.length === 0) return { name, why: 'no batch check after its last merge: the gate ran outside it' }
    const latest = new Map()
    for (const line of lines) {
      latest.set(`${line.commit} ${line.part}`, line.exit === 0 && line.clean && !line.signal)
      if (!parts.every((part) => latest.get(`${line.commit} ${part}`))) continue
      if (owes || changedAfter?.(line.commit)) return { name, why: owes ? 'not green yet: owed checks no full run covers' : 'code changed after its first green batch check: a gate ran outside it' }
      const took = (Date.parse(line.time) - at) / 60_000
      return took > 0 ? { name, took: round(took) } : { name, why: 'the green record is not after the merge: a clock moved' }
    }
    return { name, why: 'not green yet: no green batch check of every part after its last merge' }
  })
  const times = timed.filter((one) => one.took !== undefined)
  const detail = timed.map((one) => `${one.name}: ${one.took ?? `not measured, ${one.why}`}`).join('; ')
  if (times.length === 0) return { why: detail }
  return { value: round(sum(times, (one) => one.took) / times.length), detail, missed: times.length < timed.length }
}

/** A stop: 2 or more refusals of one guard and key with no pass of that guard between, up to that pass. */
function guardStops({ refusals, timings }, notes) {
  if (!refusals?.length && !timings?.length) return { why: 'no guard refusal or timing line' }
  const events = [
    ...(refusals ?? []).map((r) => ({ at: Date.parse(r.time), guard: r.guard, key: r.key })),
    ...(timings ?? []).filter((t) => PASS.includes(t.verdict)).map((t) => ({ at: Date.parse(t.time), guard: t.guard, pass: true })),
  ].sort((a, b) => a.at - b.at)
  const open = new Map()
  let ms = 0
  const close = (id, at) => {
    const run = open.get(id)
    if (run.count >= 2) ms += at - run.first
    open.delete(id)
  }
  for (const event of events) {
    if (event.pass) {
      for (const [id, run] of [...open]) if (run.guard === event.guard) close(id, event.at)
      continue
    }
    const id = `${event.guard}\0${event.key}`
    const run = open.get(id) ?? { guard: event.guard, first: event.at, last: event.at, count: 0 }
    open.set(id, { ...run, last: event.at, count: run.count + 1 })
  }
  for (const [id, run] of [...open]) {
    if (run.count >= 2) notes.push(`a ${clean(run.guard)} stop has no later pass: counted up to its last refusal`)
    close(id, run.last)
  }
  return { value: round(ms / 60_000) }
}

const agentLines = (tokens) => (tokens ?? []).filter((line) => line.agentType !== 'main')

function buildShare({ tokens }) {
  const lines = agentLines(tokens)
  const all = sum(lines, (l) => num(l.minutes))
  if (all === 0) return { why: 'no token-collect line with minutes' }
  const build = sum(lines.filter((l) => l.stage === 'build' || l.stage === 'fix'), (l) => num(l.minutes))
  return { value: round((100 * build) / all) }
}

function cacheRead({ tokens }) {
  const lines = agentLines(tokens).filter((l) => l.stage === 'build' && l.story)
  if (lines.length === 0) return { why: 'no token-collect build line with a story' }
  const models = new Map()
  for (const line of lines) {
    const model = /sonnet|opus|haiku|fable/.exec(String(line.model))?.[0] ?? 'other'
    const row = models.get(model) ?? { read: 0, stories: new Set() }
    row.stories.add(line.story)
    models.set(model, { read: row.read + num(line.cacheRead), stories: row.stories })
  }
  const per = [...models].sort().map(([model, row]) => [model, round(row.read / row.stories.size / 1e6)])
  return { value: per.map(([model, millions]) => `${millions}M ${model}`).join(', '), per }
}

const COMPUTE = [calendar, fullRuns, brokerWait, queueIdle, fixTime, guardStops, buildShare, cacheRead]

function isMet(found, row) {
  if (found.value === undefined || found.missed || row.target === NOT_IN_TEMPLATE) return false
  if (found.per) {
    const limits = new Map([...row.baseline.matchAll(/([\d.]+)M\s+(\w+)/g)].map((m) => [m[2].toLowerCase(), Number(m[1])]))
    return found.per.every(([model, millions]) => limits.has(model) && millions <= limits.get(model))
  }
  const limit = Number(/[\d.]+/.exec(row.target)?.[0] ?? NaN)
  return /or more/.test(row.target) ? found.value >= limit : found.value <= limit
}

/** The sources with only the stories `keep(id)` takes, where a source names a story. */
function only(sources, keep) {
  const ids = sources.ids ?? []
  return {
    ...sources,
    merged: sources.merged?.filter(keep),
    events: sources.events?.filter((e) => {
      const named = ids.filter((id) => holds(e.what, id))
      return named.length > 0 ? named.some(keep) : keep(null)
    }),
    tokens: sources.tokens?.filter((line) => keep(line.story ?? null)),
  }
}

/**
 * One row per measure: { measure, baseline, target, value, met, source, why? }. `sources`: what loadSources gives, or
 * a part of it; `value` is null with `why` when a source is missing or empty.
 */
export function speedTable(sources, notes = []) {
  const targets = targetsOf(sources.template)
  return MEASURES.map((measure, i) => {
    const found = COMPUTE[i](sources, notes)
    const row = { measure, baseline: targets[measure]?.baseline ?? NOT_IN_TEMPLATE, target: targets[measure]?.target ?? NOT_IN_TEMPLATE }
    const extra = { ...(found.why ? { why: found.why } : {}), ...(found.detail ? { detail: found.detail } : {}) }
    return { ...row, value: found.value ?? null, met: isMet(found, row), source: SOURCES[i], ...extra }
  })
}

// ── reading ──────────────────────────────────────────────────────────────────

/** Each JSON object line of a regular file (no link), read in pieces; false when there is no such file. */
function eachLine(path, take) {
  const fd = attempt(() => openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK))
  if (fd === null) return false
  try {
    if (!fstatSync(fd).isFile()) return false
    const buffer = Buffer.alloc(1 << 16)
    let [rest, long] = ['', false]
    for (let n; (n = readSync(fd, buffer, 0, buffer.length, null)) > 0;) {
      const parts = (rest + buffer.toString('latin1', 0, n)).split('\n')
      rest = parts.pop()
      for (const part of parts) {
        if (!long && part.length <= MAX_LINE) {
          const value = attempt(() => JSON.parse(Buffer.from(part, 'latin1').toString('utf8')))
          if (value !== null && typeof value === 'object' && !Array.isArray(value)) take(value)
        }
        long = false
      }
      if (rest.length > MAX_LINE) [rest, long] = ['', true]
    }
    const last = long ? null : attempt(() => JSON.parse(Buffer.from(rest, 'latin1').toString('utf8')))
    if (last !== null && typeof last === 'object') take(last)
    return true
  } finally {
    closeSync(fd)
  }
}

function git(top, args) {
  const env = gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0' })
  const ran = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], { cwd: top, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return ran.status === 0 ? ran.stdout : null
}

/** The story merges of the epics in HEAD: [{ id, sha, at (ms), parents }]; null when git cannot say. */
function storyMerges(top, numbers) {
  const log = git(top, ['log', '--merges', '--format=%H%x09%ct%x09%P%x09%s', 'HEAD'])
  if (log === null) return null
  return log.split('\n').flatMap((row) => {
    const [sha, time, parents, subject] = row.split('\t')
    const id = STORY_MERGE.exec(subject ?? '')?.[1]
    return id && numbers.includes(Number(id.split('.')[0])) ? [{ id, sha, at: Number(time) * 1000, parents: parents.split(' ') }] : []
  })
}

/** The oldest commit time (ms) on the merged story branches, or null. */
function firstCommit(top, merges) {
  const times = merges.flatMap((m) => (git(top, ['log', '--format=%ct', `${m.parents[0]}..${m.parents[1]}`]) ?? '')
    .split('\n').filter(Boolean).map((t) => Number(t) * 1000))
  return times.length === 0 ? null : times.reduce((a, b) => Math.min(a, b))
}

/** The batch a story's file at HEAD names, or null. */
function batchOf(top, folder, id) {
  const path = (git(top, ['ls-tree', '--name-only', 'HEAD', `docs/epics/${folder}/stories/`]) ?? '').split('\n')
    .find((name) => [`STORY-${id}.md`, `STORY-${id}-`].some((start) => name.split('/').pop().startsWith(start)))
  const text = path ? git(top, ['cat-file', 'blob', `HEAD:${path}`]) : null
  return /^\*\*Batch(?:es)?\*\*:\s*([0-9]+[a-z]?)\b/m.exec(text ?? '')?.[1] ?? null
}

/** Per batch merged in the window: { name, at, parts, lines (its check lines, oldest first), changedAfter } or { name, why }; else why. */
function batchMerges(top, epics, { merges, lines, inside, records, runs }) {
  if (merges === null) return 'the merges could not be read from git'
  if (lines === null) return 'the batch check records could not be read'
  const holds = (merge, commit) => git(top, ['merge-base', '--is-ancestor', merge.sha, commit]) !== null
  // the log is newest first, so the last one set per story is its first merge: a later one is a fix
  const firsts = [...new Map(merges.map((merge) => [merge.id, merge])).values()]
  const out = epics.flatMap((folder) => {
    const batches = Map.groupBy(firsts.filter((m) => Number(m.id.split('.')[0]) === epicNumber(folder)), (m) => batchOf(top, folder, m.id))
    const spans = [...batches].map(([batch, own]) => ({ batch, own,
      first: own.reduce((a, b) => (b.at < a.at ? b : a)), last: own.reduce((a, b) => (b.at > a.at ? b : a)) }))
    return spans.filter(({ last }) => inside(last.at)).sort((a, b) => a.last.at - b.last.at).map(({ batch, own, last }) => {
      if (batch === null) return { name: own.map((m) => m.id).join(', '), why: 'no **Batch** line in the story file' }
      const later = spans.filter((one) => one.batch !== null && one.first.at > last.at)
      const after = lines.filter((l) => l.epic === folder && holds(last, l.commit) && !later.some((one) => holds(one.first, l.commit)))
        .sort((a, b) => Date.parse(a.time) - Date.parse(b.time))
      const set = attempt(() => partsOf(commandsAt(top, last.sha, records).commands), [])
      const name = `${epics.length > 1 ? `${clean(folder)} ` : ''}batch ${batch}`
      const to = later.map((one) => one.first).sort((a, b) => a.at - b.at)[0]?.parents[0] ?? 'HEAD'
      const changedAfter = (commit) => (git(top, ['log', '--first-parent', '--format=%H %P', `${commit}..${to}`, '--', '.', ':(exclude)docs']) ?? '')
        .split('\n').some((row) => row.split(' ').length === 2 || merges.some((merge) => row.startsWith(merge.sha)))
      const owes = after.some((l) => l.owed > 0 && !runs?.some((r) => r.what === 'pass' && r.clean && holds({ sha: l.commit }, r.commit)))
      return { name, at: last.at, parts: [...new Set([...set, ...after.map((l) => l.part)])], lines: after, changedAfter, owes }
    })
  })
  return out.length === 0 ? 'no story merged in the window' : out
}

/** True for a guard line's work tree of this repo: a worktree, or a removed one that sat beside the others. */
function ownTree(top) {
  const trees = (git(top, ['worktree', 'list', '--porcelain']) ?? '').split('\n')
    .filter((l) => l.startsWith('worktree ')).map((l) => attempt(() => realpathSync(l.slice(9)), l.slice(9)))
  const holders = new Set(trees.slice(1).map((tree) => dirname(tree)))
  const mine = new Set([...trees, attempt(() => realpathSync(top), top)])
  return (repo) => mine.has(repo) || (typeof repo === 'string' && holders.has(dirname(repo)) && !existsSync(repo))
}

function stateFolder(system) {
  const given = system.stateDir?.()
  return given !== undefined && isAbsolute(given) ? resolve(given) : join(system.home?.() ?? homedir(), '.saen-kit')
}

/** Everything speedTable reads, for the epic folders `epics` of the repo at `top`. */
export function loadSources(top, epics, { since, until, template, system }, notes = []) {
  const state = stateFolder(system)
  const merges = storyMerges(top, epics.map(epicNumber))
  if (merges === null) notes.push('the merges could not be read from git')
  const window = { since: since ?? firstCommit(top, merges ?? []) ?? -Infinity, until }
  const inside = (value) => {
    const at = typeof value === 'number' ? value : Date.parse(value)
    return at >= window.since && at <= window.until
  }
  const lines = (names, keep) => {
    const out = []
    let found = false
    for (const name of names) found = eachLine(join(state, name), (value) => keep(value) && out.push(value)) || found
    return found ? out : null
  }
  const repo = repoOf(top).repo
  const records = { ...RECORDS_SYSTEM, cwd: () => top, stateDir: () => state }
  const fullRunRecords = attempt(() => epics.flatMap((epic) => readRecords({ kind: 'full-run', epic }, records)).filter((r) => inside(r.time)))
  const batches = attempt(() => readBatches({}, records).filter((l) => epics.includes(l.epic) && inside(l.time)))
  if (fullRunRecords === null) notes.push('the check records could not be read')
  if (batches === null) notes.push('the batch check records could not be read')
  const fixes = batchMerges(top, epics, { merges, lines: batches, inside, records, runs: fullRunRecords })

  const events = lines(['leases/events.jsonl.1', 'leases/events.jsonl'], (e) => ['wait', 'grant'].includes(e.type) && e.repo === repo && inside(e.time))

  const attention = []
  let watched = false
  for (const epic of epics) {
    eachLine(join(state, 'check-records', 'attention', repo, `${epic}.jsonl`), (line) => {
      if (inside(line.time)) (watched = true, attention.push(line))
    })
  }
  const lastPass = attempt(() => readFileSync(join(state, 'watchman', 'last-pass'), 'utf8').trim())
  watched ||= inside(lastPass)

  const mine = ownTree(top)
  const guard = (name) => lines([`${name}.1`, name], (l) => inside(l.time) && mine(l.repo))

  const tokens = []
  for (const epic of epics) {
    eachLine(join(top, 'docs', 'epics', epic, '_evidence', 'agent-runs.jsonl'), (l) => {
      const collected = typeof l.agentId === 'string' && typeof l.agentType === 'string' && !['note', 'branch', 'epic'].some((k) => k in l)
      if (collected && inside(l.time)) tokens.push(l)
    })
  }
  const common = git(top, ['rev-parse', '--git-common-dir'])?.trim()
  const untied = []
  if (common) eachLine(join(resolve(top, common), 'saen', 'agent-runs.jsonl'), (l) => l.epic === null && inside(l.time) && untied.push(l))
  const merged = [...new Set((merges ?? []).filter((m) => inside(m.at)).map((m) => m.id))]
  return {
    template, window, merged, fullRuns: fullRunRecords, batchMerges: fixes, events, queueIdle: attention, watched,
    refusals: guard('guard-refusals.jsonl'), timings: guard('guard-timing.jsonl'), tokens, untied,
    owners: lines(['guard-overrides.jsonl'], (l) => l.ownerOnly === true && l.repo === repo && inside(l.time)) ?? [],
    ids: [...new Set([...merged, ...tokens.map((l) => l.story).filter(Boolean)])],
  }
}

// ── the report ───────────────────────────────────────────────────────────────

const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`,
  ...rows.map((row) => `| ${row.join(' | ')} |`)].join('\n')

function tableText(sources, notes) {
  const rows = speedTable(sources, notes)
  const shown = rows.map((r) => [r.measure, clean(r.baseline), clean(r.target),
    r.value === null ? `not measured (${r.why})` : `${r.value}${r.detail ? ` (${r.detail})` : ''}`, r.met ? 'yes' : 'no', r.source])
  const waits = waitsByName(sources.events ?? [])
  return [
    table(['Measure', 'Baseline', 'Target', 'This release', 'Met', 'Source'], shown), '',
    `${rows.filter((r) => r.met).length} of ${rows.length} met`, '',
    waits.length === 0 ? 'No broker wait by resource name.'
      : table(['Waited for', 'Seconds', 'Runs that waited'], waits.map((w) => [clean(w.name), w.waitedS, w.runs])),
  ].join('\n')
}

function untiedText(lines) {
  if (lines.length === 0) return 'No agent-run line outside an epic.'
  const tokens = (l) => num(l.inTokens) + num(l.outTokens) + num(l.cacheWrite)
  const row = (l) => [clean(l.branch ?? '-'), clean(l.agentType), clean(l.model ?? '-'), tokens(l), num(l.cacheRead), num(l.minutes)]
  const total = ['**Total**', `${lines.length} lines`, '', sum(lines, tokens), sum(lines, (l) => num(l.cacheRead)), round(sum(lines, (l) => num(l.minutes)))]
  const note = lines.length > MAX_LISTED ? `\n\n${lines.length - MAX_LISTED} more lines are in the totals only.` : ''
  return table(['Branch', 'Agent', 'Model', 'Tokens', 'Cache read', 'Minutes'], [...lines.slice(0, MAX_LISTED).map(row), total]) + note
}

/** The lines of `a` that `b` holds fewer times. */
function without(a, b) {
  const left = new Map()
  for (const line of b) left.set(line, (left.get(line) ?? 0) + 1)
  return a.filter((line) => {
    const n = left.get(line) ?? 0
    left.set(line, n - 1)
    return n <= 0
  })
}

/** The brief changes that needed no new yes, for the epic folders at HEAD (R76). */
export function briefSection(top, epics, system) {
  const head = git(top, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])?.trim()
  const out = []
  for (const epic of epics) {
    const own = (...lines) => out.push(...(epics.length > 1 ? [`**${clean(epic)}**`] : []), ...lines)
    if (answerTime(top, head, epic, system).off) {
      own(NOT_TRACKED)
      continue
    }
    const path = `docs/epics/${epic}/BRIEF.md`
    const [readme, now] = [`docs/epics/${epic}/README.md`, path].map((p) => git(top, ['cat-file', 'blob', `${head}:${p}`]))
    const plan = readme === null ? null : parseRecords(readme).plan
    if (!plan?.brief || now === null || briefHash(now) === plan.brief) continue
    const found = { folder: epic, copy: { commit: head } }
    if (briefAfterPlan(found, plan, now, top, 'refused') !== null) {
      own('BRIEF.md needs a new Plan answer, or the approved text cannot be found.')
      continue
    }
    const shas = (runGit(top, ['log', '--full-history', '--format=%H', '-n', '300', head, '--', path]).out ?? '').split('\n').filter(Boolean)
    const approved = (textsAt(top, shas, path) ?? []).find((t) => t !== null && briefHash(t) === plan.brief)
    const linesOf = (text) => text.split('\n').map((l) => l.trimEnd()).filter(Boolean)
    const [was, is] = [linesOf(approved), linesOf(now)]
    own(...without(was, is).map((l) => `- before: ${clean(l)}`), ...without(is, was).map((l) => `- after: ${clean(l)}`))
  }
  return out.length === 0 ? 'No BRIEF.md change after the plan answer.' : out.join('\n')
}

/** The text of the brief and speed sections. `asked`: { epics, since, until, split }, times in ms or null. */
export function speedParts(top, asked, system, template, notes) {
  const until = asked.until ?? system.now()
  const sources = loadSources(top, asked.epics, { since: asked.since, until, template, system }, notes)
  const iso = (at) => (Number.isFinite(at) ? new Date(at).toISOString() : 'the start')
  const head = `Window: ${iso(sources.window.since)} to ${iso(sources.window.until)}.`
  const listed = new Set(asked.split ?? [])
  const tables = listed.size === 0 ? [tableText(sources, notes)] : [
    `### Listed stories (${[...listed].map(clean).join(', ')})\n\n${tableText(only(sources, (id) => listed.has(id)), notes)}`,
    `### The rest\n\n${tableText(only(sources, (id) => !listed.has(id)), [])}`,
  ]
  const speed = [head, ...tables, '### Not tied to an epic', untiedText(sources.untied)].join('\n\n')
  return { brief: briefSection(top, asked.epics, system.approvals), stories: storySection(top, asked.epics, system.approvals), owners: ownerText(sources.owners), speed }
}

/** R111: each override that passed an owner-only refusal by quoting the owner, named apart from the count. */
function ownerText(owners) {
  if (owners.length === 0) return 'No owner-only override in the window.'
  return owners.slice(-MAX_LISTED).map((l) => `- ${clean(l.time)} \`${clean(l.pattern)}\`: "${clean(l.reason)}"`).join('\n')
}

/** `report` with each section under its heading line; one the template lacks goes before `## Speed`, else at the end. */
export function withSpeed(report, { brief, stories, owners, speed }) {
  const parts = [[BRIEF_HEADING, brief], [STORIES_HEADING, stories], [OWNER_HEADING, owners], [SPEED_HEADING, speed]]
  return parts.filter(([, body]) => body !== undefined).reduce((text, [heading, body]) => {
    const [line, speedLine] = [heading, SPEED_HEADING].map((one) => new RegExp(`^${one}[ \\t]*$`, 'm'))
    if (line.test(text)) return text.replace(line, () => `${heading}\n\n${body}`)
    // a heading the template lacks goes before the speed heading (still bare: it is filled last), else at the end
    if (heading !== SPEED_HEADING && speedLine.test(text)) return text.replace(speedLine, () => `${heading}\n\n${body}\n\n${SPEED_HEADING}`)
    return `${text.replace(/\n*$/, '')}\n\n${heading}\n\n${body}\n`
  }, report)
}

/** For `check-gate.mjs pr`: prMockupCheck of the newest report committed at the head that names the epic. With no such
 * report it passes only when no mockup changed after approval (M8). */
export function prMockups(repo, folder, branch) {
  const head = branch === undefined ? 'HEAD' : `refs/heads/${branch}`
  const names = (git(repo, ['ls-tree', '--name-only', head, 'docs/releases/']) ?? '').split('\n').filter((n) => n.endsWith('.md'))
  const reports = names.sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).map((name) => git(repo, ['cat-file', 'blob', `${head}:${name}`]))
  const report = reports.find((one) => /^\*\*Epics in this release:\*\*(.*)$/m.exec(one ?? '')?.[1]?.includes(`\`${folder}\``)) ?? null
  return prMockupCheck({ repo, folder, head, report })
}
