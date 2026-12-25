#!/usr/bin/env node
// ask-guard.mjs: a Claude Code PreToolUse hook (matcher `AskUserQuestion`) that lets only the lead session ask the
// owner in pair mode (kit 1.8.3), and in every mode refuses a question the owner already answered in the session
// (kit 1.8.4).
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the core layer's session-roles.mjs, approvals-transcript.mjs and opt-in.mjs beside it
// (and, for THE READY QUESTION, rules-198.mjs, plan-gate.mjs and require-lease.mjs), loaded only for an
// AskUserQuestion call. It runs git only to read its common folder, from a list of arguments.
//
// It reads the hook JSON on stdin. Exit 0 with no output: no decision. Exit 2 with its lines on stderr: refused. It
// never prints the question, and no override passes a refusal (THE READY QUESTION's owner pass is no override).
//
// WHO MAY ASK, in pair mode (session-roles.mjs THE MODE), read from the repo whose `.saen/` holds this file, whatever
// the payload's `cwd`. A subagent counts as its main session:
//   - a session opened outside the main worktree never asks, whatever docs/epics/SESSION-ACTIVE.md says, and also when
//     it is missing or in error: the lead is always opened in the main worktree;
//   - the `Worker:` of that file never asks: it writes an escalation and tells the lead;
//   - while a `Lead:` is named, only that lead asks. A session with no role, a former lead or a call whose session is
//     not known is refused, so a worker that releases its role gains nothing;
//   - while no `Lead:` is named, every session of the main worktree but the worker asks.
// ANY DOUBT PASSES, so that a broken file never blocks the owner's questions in the lead (the other pair guards refuse
// on doubt): single mode, a mode that cannot be read, in the main worktree a role file that is missing or in error, a
// repo with no main worktree to open (bare) or whose worktrees cannot be read, session-roles.mjs missing, a payload
// that is not JSON or not PreToolUse, stdin over 1 MiB or not ended within 5 s, a failure here.
//
// ASKED ONCE (kit 1.8.4), in every mode and after the pair rules above (a refusal of theirs comes first). The main
// session's log (approvals-transcript.mjs mainTranscript of the payload's `transcript_path`, so a subagent's call reads
// its main session's) is read with ownerMessages, with the cache approvals.mjs keeps (`<git common folder>/
// saen-approvals`, offsets only, never text), so a later call reads only what the log gained. A question of
// `tool_input.questions` whose normalise()d text equals the question of an owner's `answer` there is refused:
//   ask-guard: question <k> was answered earlier in this session (<time>); use that answer, or ask what is still open
//   in other words
// k counts from 1, the first answered question of the call; time is the answer's, in UTC. A question asked and not
// answered (dismissed), a typed message, a peer's or a subagent's text, and another session's log are no answer.
// ANY DOUBT PASSES here too: no transcript_path, a log that ownerMessages cannot read (missing, a link, another
// user's), more than MAX_READ (64 MiB) of it not yet read (no cache, or a cache that holds less),
// approvals-transcript.mjs missing or failing, no `questions`. It writes nothing of its own; the cache is
// ownerMessages'.
//
// THE READY QUESTION (kit 1.9.8, story 119.8), after the pair rules and before ASKED ONCE. A question of the call whose
// text, header or options hold `ready to implement` (case and spaces ignored) is judged under rules-198.mjs rules198 of
// the epic it names (with no epic named: of no epic, so the repo's own adoption decides); under the 1.9.7 rules it
// passes here. Under rules198 it is refused:
//   - when a subagent asks it (the payload has an agent_id, or its transcript_path is a subagent's log);
//   - when it names no epic, or more than one: an epic is named by its folder name (`<NN>-<name>`, a folder of the
//     repo's docs/epics/ or of the epic tree's: session-roles.mjs integrationTree of each epic number the text names,
//     PR fix F-H4) or by `epic <NN>` with one such folder; the epic named is then judged (rules198, readyLines) in its
//     epic tree, at that tree's HEAD, else in the repo;
//   - while plan-gate.mjs readyLines prints a line for the epic (the first 5 lines and their count are printed);
//   - when readyLines throws (its error is printed), unless an owner's own message of the session (ownerMessages of the
//     main session's log: a typed message or an answer) within the last hour holds `ask ready anyway` and names the
//     epic; that pass is logged (require-lease.mjs logOverride, `ask ready anyway <epic>`, ownerOnly, its offset), and
//     a pass that cannot be logged is refused.
// THIS CHECK FAILS CLOSED, unlike the guard's other checks: a module that cannot be loaded, or any failure in it, is a
// refusal with its reason. The real gate is approvals.mjs (a Ready answer typed without the question box never meets
// this hook): a Ready record counts only on a plan readyLines passes.
//
// The hook entry is printed by `node .saen/watchman.mjs hooks --print`.
//
// Exports SYSTEM, askLine(folder), NO_ROLE, askedLine(k, time), readyQuestion(questions), namedEpics(repo, text) and
// main(args, system), which returns the exit code.
// Importing this file runs nothing.
import { spawnSync } from 'node:child_process'
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const MAX_INPUT = 1024 * 1024
const INPUT_MS = 5000
const MAX_FOLDER = 120
const MAX_READ = 64 * 1024 * 1024
const MAX_CACHE = 16 * 1024 * 1024
// control characters, and the marks that hide or reorder text
const UNSAFE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu

/** The worker's line. The folder is escaped, then cut to 120 characters. */
export function askLine(folder) {
  const shown = String(folder).replace(UNSAFE, (c) => `\\u{${c.codePointAt(0).toString(16)}}`).slice(0, MAX_FOLDER)
  return 'ask-guard: in pair mode the worker does not ask the owner. Write the question with node .saen/escalate.mjs ' +
    `add --epic ${shown} ... and send the lead the line it prints.`
}
/** The line of a session with no role while a lead is named. */
export const NO_ROLE =
  'ask-guard: in pair mode only the lead asks the owner; this session has no role. If this is the lead after a ' +
  'clear, claim the lead first (docs/workflow/sessions.md).'

/** The line of a question the owner answered earlier in the session. */
export const askedLine = (k, time) =>
  `ask-guard: question ${k} was answered earlier in this session (${new Date(time).toISOString().slice(0, 19)}Z); ` +
  'use that answer, or ask what is still open in other words'

/** Everything this script asks of the system. A test passes its own. */
export const SYSTEM = Object.freeze({
  /** The hook input: a promise of its bytes, or null when stdin is over 1 MiB, fails or does not end within 5 s. */
  stdin: () =>
    new Promise((done) => {
      const chunks = []
      let size = 0
      const timer = setTimeout(() => done(null), INPUT_MS)
      process.stdin.on('error', () => done(null))
      process.stdin.on('data', (chunk) => {
        size += chunk.length
        if (size > MAX_INPUT) done(null)
        else chunks.push(chunk)
      })
      process.stdin.on('end', () => {
        clearTimeout(timer)
        done(Buffer.concat(chunks))
      })
    }),
  err: (text) => process.stderr.write(text),
  /** The repo whose `.saen/` holds this file. */
  repo: () => fileURLToPath(new URL('..', import.meta.url)),
  roles: () => import(new URL('session-roles.mjs', import.meta.url).href),
  transcript: () => import(new URL('approvals-transcript.mjs', import.meta.url).href),
  /** `<git common folder>/saen-approvals` of the repo, or null. */
  cacheDir: async (repo) => {
    const { SAFE_GIT, gitEnv } = await import(new URL('opt-in.mjs', import.meta.url).href)
    const ran = spawnSync('git', [...SAFE_GIT, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd: repo, env: gitEnv({ LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' }), stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8', timeout: 3000, shell: false,
    })
    const folder = ran.status === 0 && !ran.error ? ran.stdout.replace(/\n$/, '') : ''
    return folder.startsWith('/') ? join(folder, 'saen-approvals') : null
  },
  uid: () => (typeof process.getuid === 'function' ? process.getuid() : null),
  maxRead: MAX_READ,
  now: () => Date.now(),
  /** rules-198.mjs's rules198(top, epic), and plan-gate.mjs's readyLines(top, epic) (THE READY QUESTION). */
  rules198: async (repo, epic) => (await core('rules-198.mjs')).rules198(repo, epic),
  readyLines: async (repo, epic) => (await core('plan-gate.mjs')).readyLines(repo, epic),
  /** Logs the owner's `ask ready anyway` pass; true when it is logged. */
  logPass: async (epic, message) => (await core('require-lease.mjs'))
    .logOverride(`ask ready anyway ${epic}`, message.text.slice(0, 300), undefined,
      { ownerOnly: true, offset: message.n }),
})
/** A core module beside this file. */
function core(name) {
  return import(new URL(name, import.meta.url).href)
}

const READY_ASK = /ready\s+to\s+implement/i
const ESCAPE = /ask\s+ready\s+anyway/i
const HOUR = 60 * 60 * 1000
const SHOWN = 5
const EPIC_FOLDER = /^(\d{1,4})-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const shown = (text) => String(text).replace(UNSAFE, (c) => `\\u{${c.codePointAt(0).toString(16)}}`).slice(0, 300)

/** The texts of a call's questions (question, header, option labels and descriptions), when one asks "Ready to
 * implement?" (THE READY QUESTION), else null. */
export function readyQuestion(questions) {
  if (!Array.isArray(questions)) return null
  const texts = []
  const add = (value) => { if (typeof value === 'string') texts.push(value) }
  for (const one of questions) {
    add(one?.question)
    add(one?.header)
    for (const option of Array.isArray(one?.options) ? one.options : []) (add(option?.label), add(option?.description))
  }
  return texts.some((text) => READY_ASK.test(text)) ? texts.join('\n') : null
}

/** The epic folders of `repo`'s docs/epics/ and each tree of `trees` (F-H4) that `text` names (THE READY QUESTION). */
export function namedEpics(repo, text, trees = []) {
  const folders = [...new Set([repo, ...trees].flatMap((top) => {
    try {
      return readdirSync(join(top, 'docs', 'epics'), { withFileTypes: true })
        .filter((d) => d.isDirectory() && EPIC_FOLDER.test(d.name)).map((d) => d.name)
    } catch {
      return []
    }
  }))]
  const named = new Set()
  for (const folder of folders) {
    const escaped = folder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (new RegExp(`(?<![\\w.-])${escaped}(?![\\w-])`, 'i').test(text)) named.add(folder)
  }
  for (const m of text.matchAll(/\bepic\s+0*(\d{1,4})(?![\w.-])/gi)) {
    const fits = folders.filter((folder) => Number(EPIC_FOLDER.exec(folder)[1]) === Number(m[1]))
    if (fits.length === 1) named.add(fits[0])
  }
  return [...named].sort()
}

/** THE READY QUESTION (see the top of this file): the refusal, or null. Fails closed. */
async function readyRefusal(payload, system) {
  const text = readyQuestion(payload.tool_input?.questions)
  if (text === null) return null
  const repo = system.repo()
  try {
    // F-H4: an epic lives on its integration branch, often in a linked worktree: each epic number the text names is
    // looked up there too, and the one epic named is judged at its epic tree's HEAD (this repo's when it has none)
    const named = text.matchAll(/(?<![\w.-])0*(\d{1,4})-[A-Za-z0-9]|\bepic\s+0*(\d{1,4})(?![\w.-])/gi)
    const numbers = [...new Set([...named].map((m) => Number(m[1] ?? m[2])))].slice(0, 8)
    const trees = new Map()
    // session-roles.mjs integrationTree(repo, <n>); a roles file that cannot load or has none: this repo only (the
    // 1.9.7 rules pass here, and under 1.9.8 an epic not found is refused below: no epic named)
    const roles = numbers.length > 0 ? await Promise.resolve().then(() => system.roles()).catch(() => null) : null
    for (const n of typeof roles?.integrationTree === 'function' ? numbers : []) {
      const tree = roles.integrationTree(repo, String(n))
      if (typeof tree === 'string' && tree !== '') trees.set(n, tree)
    }
    const epics = namedEpics(repo, text, [...trees.values()])
    const top = epics.length === 1 ? (trees.get(Number(EPIC_FOLDER.exec(epics[0])[1])) ?? repo) : repo
    if (!(await system.rules198(top, epics.length === 1 ? epics[0] : '0-no-epic-named'))) return null
    const subagent = (typeof payload.agent_id === 'string' && payload.agent_id !== '') ||
      (typeof payload.transcript_path === 'string' && /\/subagents\/[^/]+$/.test(payload.transcript_path))
    if (subagent) {
      return 'ask-guard: only the main session asks the owner "Ready to implement?" (kit 1.9.8); ' +
        'a subagent reports to it'
    }
    if (epics.length !== 1) {
      const found = epics.length === 0 ? 'it names none' : `it names ${epics.length}: ${epics.map(shown).join(', ')}`
      return 'ask-guard: a "Ready to implement?" question names its one epic (its folder under docs/epics/, or ' +
        `"Epic <NN>"); ${found}. Name the epic and ask again`
    }
    const epic = epics[0]
    let lines
    try {
      lines = await system.readyLines(top, epic)
    } catch (error) {
      return await ownerPass(payload, system, epic, error, [...trees.values()])
    }
    if (!Array.isArray(lines)) throw new Error('the Ready gate gave no lines')
    if (lines.length === 0) return null
    const first = lines.length > SHOWN ? `, the first ${SHOWN}` : ''
    const head = `ask-guard: epic ${shown(epic)} is not ready for "Ready to implement?" (kit 1.9.8): ` +
      `${lines.length} problem(s)`
    return [`${head}${first}:`, ...lines.slice(0, SHOWN).map((line) => `  ${shown(line)}`),
      'Fix the plan (or start its design attack), then ask again'].join('\n')
  } catch (error) {
    return `ask-guard: the Ready question cannot be judged (${shown(error?.message ?? error)}); it is refused ` +
      '(kit 1.9.8: this check fails closed)'
  }
}

/** When readyLines throws: null when an owner message passes it and the pass is logged, else the refusal. */
async function ownerPass(payload, system, epic, error, trees = []) {
  const refused = `ask-guard: the Ready gate cannot be judged for epic ${shown(epic)} ` +
    `(${shown(error?.message ?? error)}); ` +
    'the question is refused. A message of the owner that holds "ask ready anyway" and names the epic passes it for ' +
    'an hour'
  const t = await system.transcript()
  const path = t.mainTranscript(payload.transcript_path)
  if (path === null) return refused
  const read = t.ownerMessages(path, { ...t.SYSTEM, uid: system.uid, cacheDir: await system.cacheDir(system.repo()) })
  if (read?.ok !== true || !Array.isArray(read.messages)) return refused
  const now = system.now()
  const fits = (m) => Number.isFinite(m.time) && m.time <= now && now - m.time <= HOUR && typeof m.text === 'string' &&
    ESCAPE.test(m.text) && namedEpics(system.repo(), m.text, trees).includes(epic)
  const pass = read.messages.filter(fits).at(-1)
  if (pass === undefined) return refused
  const logged = (await system.logPass(epic, pass).catch(() => false)) === true
  return logged ? null : `${refused}; an owner pass was found, but it cannot be logged`
}

/** The refusal line of a hook call, or null when it passes. Each check passes on any doubt of its own. */
async function refusal(payload, system) {
  if (payload?.hook_event_name !== 'PreToolUse' || payload.tool_name !== 'AskUserQuestion') return null
  const pair = await pairRefusal(payload, system).catch(() => null)
  return pair ?? (await readyRefusal(payload, system)) ?? (await askedBefore(payload, system).catch(() => null))
}

/** The bytes of the log at `path` that a read would still have to read: its size less the cache's, when it fits. */
function unread(path, file) {
  const log = lstatSync(path)
  try {
    const info = lstatSync(file)
    const held = info.isFile() && info.size <= MAX_CACHE ? JSON.parse(readFileSync(file, 'utf8')) : {}
    const fits = held?.dev === log.dev && held.ino === log.ino && Number.isSafeInteger(held.size)
    return fits && held.size <= log.size ? log.size - held.size : log.size
  } catch {
    return log.size
  }
}

/** ASKED ONCE (see the top of this file): the line, or null. */
async function askedBefore(payload, system) {
  const questions = payload.tool_input?.questions
  if (!Array.isArray(questions) || questions.length === 0) return null
  const t = await system.transcript()
  const path = t.mainTranscript(payload.transcript_path)
  if (path === null) return null
  const cacheDir = await system.cacheDir(system.repo())
  const id = t.sessionOf(path)
  const file = cacheDir === null ? null : join(cacheDir, `${id}.json`)
  if (unread(path, file ?? '') > system.maxRead) return null
  const read = t.ownerMessages(path, { ...t.SYSTEM, uid: system.uid, cacheDir })
  if (read?.ok !== true || !Array.isArray(read.messages)) return null
  const answered = new Map()
  for (const m of read.messages) if (m.kind === 'answer') answered.set(t.normalise(m.question), m.time)
  for (const [i, one] of questions.entries()) {
    const time = typeof one?.question === 'string' ? answered.get(t.normalise(one.question)) : undefined
    if (Number.isFinite(time)) return askedLine(i + 1, time)
  }
  return null
}

/** The pair rules (see the top of this file): the line, or null. */
async function pairRefusal(payload, system) {
  const roles = await system.roles()
  const repo = system.repo()
  if (roles.pairMode(repo) !== 'pair') return null
  const { active, why } = roles.activeRoles(repo)
  const role = roles.roleOf(active, roles.sessionOfHook(payload))
  if (role === 'worker') return askLine(active.worker.epic)
  const main = roles.mainTree(repo)
  if (main.why || main.bare) return null
  if (realpathSync(main.path) !== realpathSync(repo)) return NO_ROLE
  if (why !== null) return null
  return role === 'lead' || active.lead === null ? null : NO_ROLE
}

/** Returns the exit code. A test passes its own system. */
export async function main(args, given = SYSTEM) {
  const system = { ...SYSTEM, ...given }
  try {
    const bytes = await system.stdin()
    if (bytes === null) return 0
    const line = await refusal(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), system)
    if (line === null) return 0
    system.err(`${line}\n`)
    return 2
  } catch {
    return 0 // any doubt passes (see the top of this file)
  }
}

function startedFromFile() {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (startedFromFile()) {
  const code = await main(process.argv.slice(2))
  process.stderr.write('', () => process.exit(code))
}
