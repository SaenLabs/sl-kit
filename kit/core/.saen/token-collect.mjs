#!/usr/bin/env node
/**
 * token-collect.mjs — writes the token lines of one epic from Claude Code's own session logs (kit 1.8.5).
 *
 *   node .saen/token-collect.mjs --epic <folder> [--out <file>]
 *
 * Part of the process kit (core layer): identical in every repo, not edited in a repo. Node built-ins and git only (git
 * from an argument list, no shell). Importing it runs nothing: a test imports main and passes its own system.
 * Exit 0 ok, 1 refused (nothing written), 2 usage.
 *
 * WHERE IT READS. Every folder of ~/.claude/projects (whatever the folder name): `<session>.jsonl` and, beside it,
 * `<session>/subagents/agent-<id>.jsonl` with `agent-<id>.meta.json` (only its agentType is read). A log is read only when
 * a `cwd` in its first 256 KiB belongs to THIS repo: the cwd is inside a worktree `git worktree list` names, or
 * inside a folder whose `.git` has this repo's common folder. A folder that is merely beside the repo or its
 * worktrees is not. A cwd that is gone and was in no other repo (a removed worktree) counts when this repo's token
 * logs name the log's id already (the hook's line), and for an agent also when it was beside the repo's other
 * worktrees and its session counts. An agent with no cwd there takes its session's answer. A log of another repo is
 * not opened beyond that prefix. A link is never read. A log is read as a stream, line by line, at most 2 GiB of it,
 * a line of at most 64 MiB; a line that is not JSON is skipped.
 *
 * THE LINES (the format of agent-runs.mjs, whose counting rules it copies: a message on several lines counts once with
 * the largest figure of each kind). One line per agent id, written to docs/epics/<folder>/_evidence/agent-runs.jsonl
 * (or --out): {time, agentId, agentType, stage, story?, stories?, model, inTokens, outTokens, cacheRead,
 * cacheWrite, minutes, start?, end?, after?}. `time` is the log's last time, so a second run writes the same bytes.
 * `stories` (only when over 1) is the number of different story ids the brief names.
 *   story  the brief's `Story:` line, else a `STORY-<id>...md` file it names, else the log's last branch, else its last
 *          cwd, else the first loose id in the brief (`story` or `STORY`, then `-`, `/`, a space or nothing, then
 *          <digits>.<digits>); a loose id of another epic does not count where the brief names an epic folder. An agent
 *          belongs to its story's epic; with no story, to the epic whose `epics/<n>-` folder its brief names, and its
 *          line has no `story` (token-sessions.mjs placeOf). An agent belongs to one epic only.
 *   stage  as the token hook has it, else `other` (token-sessions.mjs stageOf).
 *   A main session (agentType `main`) belongs to the epic when its last branch or its cwd names it (`epic-<n>`,
 *   `epic/<n>`), or when one of its agents does. It is `plan` up to the owner's Ready answer (a typed message, or an
 *   AskUserQuestion answer, whose text or question holds `ready to implement` and does not start with a refusal) and
 *   `lead` after it: the lead line has `after`, the plan line's `end`, which usage-lines.mjs adds on to the plan line.
 *   An answer given on the epic in another session of this repo counts too (a session after /clear has none of its
 *   own): the earliest one. With no answer yet all of it is `plan`.
 *
 * THE FILE. Lines with the agent id of a collected line are replaced (the hook's, a so-far line, a line of an earlier
 * run), and so are those of an agent or a session that belongs to another epic with a folder here: its collection has
 * them, and they would count twice. Every other line stays as it is, in its place: a hand-written line (no agentId,
 * or a `note`), a line of another agent, a line that is no JSON. Collected lines come last, by start time. A log file
 * that is a link or not a plain file, or over 16 MiB, is refused. The file is written whole to a new name and renamed
 * over the old one.
 *
 * WHAT IS WRITTEN AND PRINTED. Ids, counts, a model name of a safe shape, times, a story id, a stage: never a text of a log. The brief is
 * read for its few patterns only; the lines it matches are not kept. Output: the unreadable logs (their ids and a
 * reason), then one last line with the counts: collected, left out, of other repos, unreadable.
 */
import { spawnSync } from 'node:child_process'
import {
  closeSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import process from 'node:process'
import { StringDecoder } from 'node:string_decoder'
import { fileURLToPath } from 'node:url'
import { activeMinutes, branchEpic, markOf, partsFor, placeOf, stageOf } from './token-sessions.mjs'
import { commonDir, EPIC_FOLDER, loggedIds } from './usage-lines.mjs'

const MIB = 1024 * 1024
export const SYSTEM = Object.freeze({
  root: resolve(fileURLToPath(new URL('..', import.meta.url))),
  projects: join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects'),
  limits: Object.freeze({ log: 2048 * MIB, line: 64 * MIB, prefix: 256 * 1024, brief: MIB, file: 16 * MIB, folders: 2000, logs: 20000 }),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
})

export const USAGE = 'usage: node .saen/token-collect.mjs --epic <folder> [--out <file>]'
const READY = /ready to implement/
const REFUSAL = /^(?:no|not|nope|don't|dont|do not|wait|stop|change|hold)(?![\p{L}\p{N}])/u
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 0)
const norm = (text) => String(text).normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()
const plain = (value) => String(value).replace(/[^\x20-\x7e]/g, '?').slice(0, 120)

/** 'folder', 'file', 'link', 'other' or 'absent', without following a link. */
function kindOf(path) {
  try {
    const info = lstatSync(path)
    return info.isSymbolicLink() ? 'link' : info.isDirectory() ? 'folder' : info.isFile() ? 'file' : 'other'
  } catch {
    return 'absent'
  }
}

const textOf = (content) => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter((p) => isObject(p) && p.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n') : '')

// ── which logs are this repo's ──

/** The repo's worktree paths from git, main first; [] when git fails. */
function worktrees(root) {
  const ran = spawnSync('git', ['-C', root, 'worktree', 'list', '--porcelain'], { encoding: 'utf8', timeout: 10000 })
  if (ran.status !== 0) return []
  return ran.stdout.split('\n').filter((line) => line.startsWith('worktree ')).map((line) => resolve(line.slice(9)))
}

const real = (path) => {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

/** A function: is a cwd this repo's? true, false, or for a folder that is gone and in no repo: 'beside' (the repo's
 *  other worktrees) or 'gone'. */
function ownership(root) {
  const trees = worktrees(root)
  const ours = commonDir(root)
  const mine = ours === null ? null : real(ours)
  const containers = new Set(trees.slice(1).map((tree) => dirname(tree)))
  const inside = (path, base) => path === base || path.startsWith(base + sep)
  return (cwd) => {
    if (typeof cwd !== 'string' || !cwd.startsWith('/')) return false
    const start = resolve(cwd)
    if (trees.some((tree) => inside(start, tree))) return true
    let beside = false
    for (let dir = start; ; dir = dirname(dir)) {
      if (kindOf(join(dir, '.git')) !== 'absent') {
        const theirs = commonDir(dir)
        return theirs !== null && mine !== null && real(theirs) === mine
      }
      if (containers.has(dir)) beside = true
      if (dirname(dir) === dir) return kindOf(start) !== 'absent' ? false : beside ? 'beside' : 'gone'
    }
  }
}

// ── one log ──

/** The first cwds in the first bytes of a log (at most 5), or null when it cannot be read. */
function prefixCwds(path, size) {
  let fd
  try {
    fd = openSync(path, 'r')
    const buffer = Buffer.alloc(Math.min(size, SYSTEM.limits.prefix))
    const read = readSync(fd, buffer, 0, buffer.length, 0)
    const found = []
    for (const m of buffer.subarray(0, read).toString('utf8').matchAll(/"cwd":("(?:[^"\\]|\\.)*")/g)) {
      try {
        const value = JSON.parse(m[1])
        if (!found.includes(value)) found.push(value)
      } catch {
        // a cut or odd value
      }
      if (found.length >= 5) break
    }
    return found
  } catch {
    return null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** Adds one parsed line to the facts. */
function take(facts, value) {
  if (!isObject(value)) return
  const time = typeof value.timestamp === 'string' ? Date.parse(value.timestamp) : Number.NaN
  if (Number.isFinite(time)) {
    if (facts.first === null) facts.first = time
    facts.last = time
  }
  if (typeof value.gitBranch === 'string' && value.gitBranch !== '') {
    facts.branch = value.gitBranch
    if (!facts.marked) facts.epic = branchEpic(value.gitBranch)
  }
  if (typeof value.cwd === 'string' && value.cwd !== '') facts.cwd = value.cwd
  const message = isObject(value.message) ? value.message : null
  if (value.type === 'user' && message !== null) {
    const typed = isObject(value.origin) && value.origin.kind === 'human'
    const owner = value.isSidechain !== true && value.agentId === undefined && value.isMeta !== true && value.isCompactSummary !== true
    if (facts.brief === null) facts.brief = textOf(message.content).slice(0, SYSTEM.limits.brief)
    if (facts.main && owner && typed) mark(facts, markOf(textOf(message.content)))
    if (facts.main && owner && facts.epic !== null && !facts.ready.has(facts.epic) && Number.isFinite(time)) {
      const answers = isObject(value.toolUseResult) && isObject(value.toolUseResult.answers) ? Object.entries(value.toolUseResult.answers) : []
      const said = typed ? [[textOf(message.content), textOf(message.content)]] : answers.filter(([, a]) => typeof a === 'string').map(([q, a]) => [q, a])
      for (const [question, answer] of said) {
        if (READY.test(norm(question)) && !REFUSAL.test(norm(answer).replace(/^[^\p{L}\p{N}]+/u, ''))) facts.ready.set(facts.epic, time)
      }
    }
  }
  if (value.type !== 'assistant' || message === null) return
  const usage = isObject(message.usage) ? message.usage : {}
  const tokens = [usage.input_tokens, usage.output_tokens, usage.cache_read_input_tokens, usage.cache_creation_input_tokens].map(count)
  const model = typeof message.model === 'string' && message.model !== '' && message.model !== '<synthetic>' ? message.model.slice(0, 200) : null
  const safeModel = model !== null && /^[A-Za-z0-9._:\/\[\]-]{1,100}$/.test(model) ? model : null
  const seen = typeof message.id === 'string' && message.id !== '' ? facts.ids.get(message.id) : undefined
  if (seen !== undefined) {
    seen.tokens = tokens.map((n, i) => Math.max(n, seen.tokens[i]))
    if (safeModel !== null) seen.model = safeModel
  } else {
    const entry = { tokens, time: Number.isFinite(time) ? time : null, model: safeModel, epic: facts.epic }
    if (typeof message.id === 'string' && message.id !== '') facts.ids.set(message.id, entry)
    facts.messages.push(entry)
  }
  if (facts.main && Array.isArray(message.content)) {
    for (const part of message.content) if (isObject(part) && part.type === 'tool_use') mark(facts, markOf(JSON.stringify(part.input ?? '')))
  }
}

/** A mark of an epic: the epic the session is on from the next message. */
function mark(facts, epic) {
  if (epic === null) return
  facts.epic = epic
  facts.marked = true
}

/** The facts of the log at `path`, or { why }. Streams it; never keeps a line's text beyond the brief's patterns. */
function readLog(path, main) {
  let fd
  try {
    const info = lstatSync(path)
    if (!info.isFile()) return { why: info.isSymbolicLink() ? 'a link' : 'not a plain file' }
    fd = openSync(path, 'r')
    const { limits } = SYSTEM
    const facts = { main, first: null, last: null, branch: null, cwd: null, brief: null, ready: new Map(), epic: null, marked: false, ids: new Map(), messages: [] }
    const decoder = new StringDecoder('utf8')
    const buffer = Buffer.alloc(MIB)
    const total = Math.min(info.size, limits.log)
    const feed = (line) => {
      if (line === '' || line.length > limits.line) return
      try {
        take(facts, JSON.parse(line))
      } catch {
        // not JSON, or a line still being written
      }
    }
    let [position, rest, skipping] = [0, '', false]
    while (position < total) {
      const read = readSync(fd, buffer, 0, Math.min(buffer.length, total - position), position)
      if (read === 0) break
      position += read
      let chunk = decoder.write(buffer.subarray(0, read))
      if (skipping) {
        const at = chunk.indexOf('\n')
        if (at === -1) continue
        chunk = chunk.slice(at + 1)
        skipping = false
      }
      const parts = (rest + chunk).split('\n')
      rest = parts.pop()
      for (const line of parts) feed(line)
      if (rest.length > limits.line) [rest, skipping] = ['', true]
    }
    if (info.size <= limits.log) feed(rest + decoder.end())
    return { facts }
  } catch (error) {
    return { why: plain(error?.code ?? 'cannot be read') }
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

// ── what a log says ──

const iso = (time) => new Date(time).toISOString()

/** The line of `messages` (a part of a log), or null when there are none. */
function lineOf(facts, who, messages, span, extra) {
  if (messages.length === 0 && !extra.keep) return null
  const sums = [0, 0, 0, 0]
  for (const m of messages) m.tokens.forEach((n, i) => (sums[i] += n))
  const [first, last] = span
  const model = [...messages].reverse().find((m) => m.model !== null)?.model ?? null
  return {
    time: iso(facts.last ?? Date.now()),
    agentId: who.id,
    agentType: who.type,
    stage: extra.stage,
    ...(extra.story ? { story: extra.story } : {}),
    ...(extra.stories > 1 ? { stories: extra.stories } : {}),
    model,
    inTokens: sums[0],
    outTokens: sums[1],
    cacheRead: sums[2],
    cacheWrite: sums[3],
    minutes: extra.minutes ?? (first === null ? 0 : Math.max(0, Math.round((Math.max(last, first) - first) / 6000) / 10)),
    ...(first === null ? {} : { start: iso(first), end: iso(Math.max(last, first)) }),
    ...(extra.after ? { after: extra.after } : {}),
  }
}

/** The lines of a main session for one epic: plan up to the Ready answer given on it, lead after it. */
function mainLines(facts, id, epic) {
  const { plan, lead } = partsFor(facts.messages, facts.ready, epic)
  const who = { id, type: 'main' }
  const make = (messages, extra) => {
    const times = messages.map((m) => m.time).filter((t) => t !== null).sort((x, y) => x - y)
    return lineOf(facts, who, messages, [times[0] ?? null, times.at(-1) ?? null], { ...extra, minutes: activeMinutes(times) })
  }
  const first = make(plan, { stage: 'plan' })
  return [first, make(lead, { stage: 'lead', after: first?.end })].filter((line) => line !== null)
}

// ── the run ──

function parseArgs(args) {
  const given = {}
  for (let i = 0; i < args.length; i += 2) {
    const [name, value] = [args[i], args[i + 1]]
    if (!['--epic', '--out'].includes(name) || Object.hasOwn(given, name) || typeof value !== 'string' || value === '') return null
    given[name] = value
  }
  const folder = String(given['--epic'] ?? '').replace(/^(?:\.\/)?docs\/epics\//, '').replace(/\/$/, '')
  return EPIC_FOLDER.test(folder) ? { folder, out: given['--out'] ?? null } : null
}

/** The logs of the projects folder: [{ session, path, main, agents: [{ id, path, type }] }], and how many folders. */
function listLogs(system) {
  const found = []
  let names = []
  try {
    names = readdirSync(system.projects).slice(0, system.limits.folders)
  } catch {
    return found
  }
  for (const name of names) {
    const dir = join(system.projects, name)
    if (kindOf(dir) !== 'folder') continue
    let entries = []
    try {
      entries = readdirSync(dir)
    } catch {
      continue
    }
    for (const entry of entries.filter((e) => e.endsWith('.jsonl')).slice(0, system.limits.logs)) {
      const session = entry.slice(0, -6)
      if (!SAFE_ID.test(session)) continue
      const agents = []
      const sub = join(dir, session, 'subagents')
      if (kindOf(sub) === 'folder') {
        for (const file of readdirSync(sub).filter((f) => /^agent-[A-Za-z0-9._-]+\.jsonl$/.test(f))) {
          const meta = join(sub, file.replace(/\.jsonl$/, '.meta.json'))
          let type = 'unknown'
          try {
            if (kindOf(meta) === 'file') type = String(JSON.parse(readFileSync(meta, 'utf8')).agentType ?? '')
            if (!/^[A-Za-z0-9._:-]{1,100}$/.test(type)) type = 'unknown'
          } catch {
            // no type
          }
          agents.push({ id: file.slice(6, -6), path: join(sub, file), type })
        }
      }
      found.push({ session, path: join(dir, entry), agents })
    }
  }
  return found
}

/** The numbers of the epic folders of the repo at `root`. */
const epicsOf = (root) => new Set(readdirSync(join(root, 'docs', 'epics')).filter((name) => EPIC_FOLDER.test(name))
  .map((name) => Number(name.split('-')[0])))

/** Keeps the old lines the new ones do not replace, without those of the runs in `gone`, then the new ones. */
function merged(old, fresh, gone) {
  const ids = new Set([...gone, ...fresh.map((line) => line.agentId)])
  const kept = old.split('\n').filter((text) => {
    if (text === '') return false
    try {
      const value = JSON.parse(text)
      return !(isObject(value) && typeof value.agentId === 'string' && typeof value.agentType === 'string' && !('note' in value) && ids.has(value.agentId))
    } catch {
      return true
    }
  })
  const sorted = [...fresh].sort((a, b) => (a.start ?? '').localeCompare(b.start ?? '') || a.agentId.localeCompare(b.agentId) || (a.after ? 1 : 0) - (b.after ? 1 : 0))
  return [...kept, ...sorted.map((line) => JSON.stringify(line))].join('\n') + '\n'
}

export function main(args, system = SYSTEM) {
  const parsed = parseArgs(args)
  if (parsed === null) return (system.err(`${USAGE}\n`), 2)
  const refuse = (why) => (system.err(`token-collect: ${plain(why)}; nothing was written\n`), 1)
  const epicDir = join(system.root, 'docs', 'epics', parsed.folder)
  if (!['docs', 'docs/epics', `docs/epics/${parsed.folder}`].every((p) => kindOf(join(system.root, p)) === 'folder')) return refuse('the epic folder is not a real folder')
  const evidence = join(epicDir, '_evidence')
  const target = parsed.out === null ? join(evidence, 'agent-runs.jsonl') : resolve(parsed.out)
  if (kindOf(evidence) === 'link' || (kindOf(evidence) !== 'absent' && kindOf(evidence) !== 'folder')) return refuse('_evidence is not a real folder')
  const existing = join(evidence, 'agent-runs.jsonl')
  const kind = kindOf(existing)
  if (kind !== 'absent' && kind !== 'file') return refuse('the log is not a plain file')
  if (parsed.out !== null && !['absent', 'file'].includes(kindOf(target))) return refuse('--out is not a plain file')
  let old = ''
  if (kind === 'file') {
    old = readFileSync(existing, 'utf8')
    if (Buffer.byteLength(old) > system.limits.file) return refuse('the log is over 16 MiB')
  }
  const epicNumber = Number(parsed.folder.split('-')[0])
  const owns = ownership(system.root)
  const logged = loggedIds(system.root)
  /** Is the log of `id` with these cwds this repo's? `session`: is its session (false for a main log). */
  const isOurs = (id, cwds, session) => {
    const said = cwds.map(owns)
    if (said.includes(true)) return true
    if (said.includes(false)) return false
    return (session && said.every((one) => one === 'beside')) || (said.length > 0 && logged.has(id))
  }
  const stats = { collected: 0, left: 0, other: 0, noEpic: 0, unreadable: [] }
  const fresh = []
  const mains = []
  const gone = []
  const epics = epicsOf(system.root)
  const elsewhere = (epic) => epic !== null && epic !== epicNumber && epics.has(epic)
  const note = (id, why) => (stats.unreadable.push(id), system.out(`token-collect: cannot read ${plain(id)}: ${why}\n`))

  for (const log of listLogs(system)) {
    const size = (() => { try { return lstatSync(log.path).size } catch { return 0 } })()
    const cwds = kindOf(log.path) === 'file' ? prefixCwds(log.path, size) : null
    const sessionOurs = cwds !== null && isOurs(log.session, cwds, false)
    for (const agent of log.agents) {
      const cwd = kindOf(agent.path) === 'file' ? prefixCwds(agent.path, lstatSync(agent.path).size) : null
      if (cwd === null) { note(agent.id, 'cannot be read'); continue }
      if (!isOurs(agent.id, cwd, sessionOurs)) { stats.other += 1; continue }
      const read = readLog(agent.path, false)
      if (read.why !== undefined) { note(agent.id, read.why); continue }
      const { facts } = read
      const { epic, story, stories } = placeOf(facts)
      if (elsewhere(epic)) gone.push(agent.id)
      if (epic !== epicNumber) { stats.left += 1; continue }
      fresh.push(lineOf(facts, { id: agent.id, type: agent.type }, facts.messages, [facts.first, facts.last ?? facts.first], { stage: stageOf(agent.type, facts.brief), story, stories, keep: true }))
    }
    if (cwds === null) note(log.session, 'cannot be read')
    else if (!sessionOurs) stats.other += 1
    else {
      const read = readLog(log.path, true)
      if (read.why !== undefined) note(log.session, read.why)
      else {
        const { last, ready, messages } = read.facts
        mains.push({ id: log.session, last, ready: ready.get(epicNumber), messages: messages.filter((m) => m.epic === epicNumber) })
        stats.noEpic += messages.filter((m) => m.epic === null).length
        if (messages.some((m) => elsewhere(m.epic))) gone.push(log.session)
      }
    }
  }
  const answers = mains.map((one) => one.ready).filter((time) => time !== undefined)
  const ready = new Map(answers.length === 0 ? [] : [[epicNumber, Math.min(...answers)]])
  for (const one of mains) fresh.push(...mainLines({ ...one, ready }, one.id, epicNumber))
  stats.collected = fresh.length
  try {
    if (parsed.out === null && kindOf(evidence) === 'absent') mkdirSync(evidence, { mode: 0o755 })
    const next = `${target}.${process.pid}.new`
    writeFileSync(next, merged(old, fresh, gone), { mode: 0o600, flag: 'wx' })
    renameSync(next, target)
  } catch (error) {
    return refuse(`cannot write (${error?.code ?? 'error'})`)
  }
  system.out(`token-collect: ${stats.collected} lines collected, ${stats.left} left out, ${stats.other} logs of other repos not read, ${stats.unreadable.length} unreadable, ${stats.noEpic} main messages with no epic\n`)
  return 0
}

if (process.argv[1] && process.execArgv.every((o) => !/^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(o))) {
  try {
    if (realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) process.exitCode = main(process.argv.slice(2))
  } catch {
    // imported
  }
}
