#!/usr/bin/env node
// require-lease.mjs: refuses a run that no broker lease holds (R22), and the broker part of command-guard.mjs.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins and the
// kit's own files beside it (opt-in.mjs, broker.mjs, broker-names.mjs, broker-log.mjs, broker-stacks.mjs,
// run-ledger.mjs), each loaded only when it is needed. It starts only /bin/ps on macOS (a parent's PID), from a list of
// arguments; through opt-in.mjs and broker-log.mjs it starts git.
//
//   node .saen/require-lease.mjs [--needs <name>[,<name>]]
//       for a repo's browser setup and its commands.stackUp: a guard that the words of a command cannot get past
//       (`npm run e2e` passes command-guard.mjs; the setup it runs calls this). In this order:
//         SAEN_BROKER=off                an override (M8): exit 0 and `require-lease: SAEN_BROKER=off; not checked,
//                                        logged` once the override log has its line (pattern `require-lease [--needs
//                                        <names>] (SAEN_BROKER=off)`, reason SAEN_GUARD_OVERRIDE or `SAEN_BROKER=off`);
//                                        refused (as below) when the line cannot be written
//         SAEN_LEASE names a live lease of this user (broker.mjs grantOf: run-ledger.mjs's identity, the user's own
//         state file, never a link) that holds every --needs name (broker-names.mjs outerMissing), of the caller's
//         repo id (broker-log.mjs repoOf; none outside a repo), whose process is the caller or one of its parents
//         (M8)                                                                                       exit 0
//         SAEN_LEASE names a waiting run (`<id>.wait`, live, the caller's repo, holding the names) and the pool's start
//         record of stack SAEN_STACK_ID (broker-stacks.mjs startOf) names it and a process that is a parent of the
//         caller: the sweep's stackUp for that run (R49, M6)                                         exit 0
//         SAEN_GUARD_OVERRIDE=<reason>   3 to 1000 characters, no control characters: exit 0, logged as command-guard.mjs logs an
//                                        override (pattern `require-lease` and its flags); refused when the line
//                                        cannot be written
//         otherwise                      exit 2 and `require-lease: run it through the broker: node .saen/broker.mjs
//                                        run <flags> -- <command>`; <flags> is `--needs <names>`, or `--class builder`
//       Bad arguments: exit 2 and the usage line. Exit 3 on a system other than Linux and macOS.
//
// THE OVERRIDE LOG. `<stateDir>/guard-overrides.jsonl` (run-ledger.mjs's state folder, appendLine: mode 0600, this
// user's own file, never a link): one line `{ time (ISO), repo, pattern, reason }` per override used, never the
// command. `repo` is the repo id (broker-log.mjs repoOf), or null outside a repo. 106.17's drift check counts them.
//
// FOR command-guard.mjs. Importing this file runs nothing; the system argument of each function is for tests.
//   brokerTable(holds, system)   a promise of the broker.commands table as [{ text, words, names }] (names as flagsOf
//                                takes them), or null when none of its first words is one `holds(word)` (lower case,
//                                no *) finds in the command. The table is the union (R50) of HEAD's and the working
//                                tree's, so an uncommitted edit adds entries but never takes one away. HEAD's commit
//                                id is read from git's files (.git, a folder or a linked worktree's file; HEAD; the
//                                ref's file or packed-refs), with no process; HEAD's table is kept in
//                                <stateDir>/guard-cache/<commit>.only.json (0600, `{ "commands": [...], "only": [...]
//                                }`; a <commit>.json is an older kit's, without `only`; settings in error count as no
//                                table and are not kept), so git runs once per new commit. When the commit id or its
//                                table cannot be read, the working tree's table alone is used, and nothing is said.
//                                The working tree's table counts only when every entry is well shaped (opt-in.mjs's
//                                broker.commands rule); otherwise it is none
//                                The patterns of fullCheck.only are in it too, from the same two places, each as
//                                { text, words, names: {}, only: true, fits, script } (`npm run x` also as `npm x`):
//                                fits(pattern word, word, first) is broker-full-only.mjs's; script(words, at) lists
//                                where the file an interpreter runs is (`node scripts/x.mjs`)
//   unheld(found, system)        a promise: null when each run found ({ entry, held, override }) may start, else the
//                                text to refuse it with. A broker.commands entry needs its names held, by the broker
//                                run around it (held) or leaseHolds; a fullCheck.only one needs a full check that is
//                                going around this process. Without that: a reason, logged before the call passes
//   allLogged(pattern, overrides, system)  a promise: true when each override (undefined: the environment's) is a good reason and all are logged
//   leaseHolds(names, system)    a promise: true when SAEN_LEASE (this process's) passes as above: a live lease (or a
//                                waiting run with its start record) of this user and repo, holding every name
//   overrideReason(value)        the reason when value is 3 to 1000 characters with no control character, else null
//   rangeLine(...values)         the range line when a value is a text set out of that range, else null (kit 1.9.0)
//   overrideFirst(pattern, overrides, { ownerOnly }, system)  a promise: true when each override (undefined: the
//                                environment's) is a good reason and all are logged before any slow check, each line
//                                with `checked: false` (and `ownerOnly: true` when the caller says so); else false
//   OVERRIDABLE                  the patterns an override may pass (kit 1.9.0): `approvals <epic>`, `approvals slow
//                                check`, `checks batch`, `pair <rule>`, `require-lease` and `gh pr create`; overridable(
//                                pattern) tells whether a pattern begins with one of them; overrideFirst refuses others
//   OWNER_AWAY, ownerAway(text, cwd), ownerAwayIn(text)  the words that end an owner-only refusal; the text with them
//                                added, OWNER_PUSH on the line before; whether a text holds them
//   OWNER_PUSH, ownerPush(cwd)   the ask for one push to the owner (the kit sends nothing); null: alerts.ownerPush false
//   ownerQuote(reason, path, since)  a promise: { offset } when the reason quotes 6 words in a row (or a whole shorter
//                                sentence of 3 or more) of an owner message of the main session's log of `path` newer
//                                than `since` (ms; the log's last 8 MiB), else null
//   ownerPass(R, cwd, pattern, reason, path)  ownerQuote since the newest approvals refusal line of the pattern's epic
//   logOverride(pattern, reason, system, more)  a promise: true once the line is written (more: fields added to it),
//                                false when it cannot be
//   flagsOf(names)               `--needs a,b --quiet c` (needs, quiet, changes), or `--class builder` with none
//   scriptTexts(name, dir, wide)  a promise of the texts of package.json script `name` (and `pre<name>`, `post<name>`)
//                                in dir's package.json and, wide (a workspace flag), in each package.json up to
//                                3 folders below dir (no node_modules or dot folder; at most 300 files, each at most
//                                1 MiB): what `pnpm|npm|yarn|bun run <name>` runs (M7)
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const NAME = 'require-lease'
const USAGE = 'usage: node .saen/require-lease.mjs [--needs <name>[,<name>]]'
const KINDS = ['needs', 'quiet', 'changes']
const NAME_SHAPE = /^[a-z0-9-]{1,32}$/
const MAX_NAMES = 8
const MAX_SETTINGS_BYTES = 1024 * 1024
const LOG = 'guard-overrides.jsonl'
const CACHE = 'guard-cache'
const COMMIT = /^([0-9a-f]{40}|[0-9a-f]{64})$/
const REF = /^refs\/(?!.*\.\.)[A-Za-z0-9._/-]+$/
const ENTRY_KEYS = ['pattern', 'needs', 'quiet', 'changes']
const INTERPRETER = /^(?:.*\/)?(?:node|nodejs|deno|bun|tsx|ts-node|python3?|sh|bash|zsh|dash|ksh)$/
const NO_SCRIPT = /^(?:--check|-c|-n|-e|-p|--eval|--print|-m|-)$/ // it reads the file, or there is none
const FLAG_VALUE = /^(?:-r|--require|--import|--loader|--experimental-loader|--conditions|-C|-W|-X|-o)$/
const PATTERN = /^[A-Za-z0-9@%+=:,./_-]{1,64}\*?( [A-Za-z0-9@%+=:,./_-]{1,64}\*?){0,7}$/
/** Printable: no control, format or unassigned character, and no line or paragraph separator. */
const REASON = /^[^\p{C}\p{Zl}\p{Zp}]{3,1000}$/u
const RANGE_LINE = 'SAEN_GUARD_OVERRIDE was set, but the reason must be 3 to 1000 characters with no control characters.'

const attempt = (fn, otherwise = null) => {
  try {
    return fn()
  } catch {
    return otherwise
  }
}
const kit = (file) => import(new URL(file, import.meta.url).href)

/** Everything this script asks of the system. A test passes its own. */
export const SYSTEM = Object.freeze({
  platform: process.platform,
  env: () => process.env,
  cwd: () => process.cwd(),
  err: (text) => process.stderr.write(text),
  now: () => Date.now(),
  /** The work tree's top folder (the nearest folder up from cwd that holds .git), or null. */
  top: (cwd) => {
    for (let dir = cwd; ; dir = dirname(dir)) {
      if (existsSync(join(dir, '.git'))) return dir
      if (dirname(dir) === dir) return null
    }
  },
  /** The settings file on disk, as text, or null. Only its pattern words are read; HEAD's copy decides. */
  settingsText: (top) => {
    const path = join(top, '.saen', 'process.json')
    return statSync(path).size > MAX_SETTINGS_BYTES ? null : readFileSync(path, 'utf8')
  },
  /** HEAD's commit id, from git's own files (no process), or null. */
  headCommit: (top) => headCommit(top),
  commitSettings: async (commit, top) => (await kit('./opt-in.mjs')).readCommitSettings(commit, top),
  /** The cached table of a commit (its text), or null. */
  readCache: async (commit) => {
    const ledger = await kit('./run-ledger.mjs')
    return ledger.openState().read(`${CACHE}/${commit}.only.json`)?.toString() ?? null
  },
  writeCache: async (commit, text) => {
    const ledger = await kit('./run-ledger.mjs')
    ledger.saveOnce(ledger.openState(), `${CACHE}/${commit}.only.json`, text)
  },
  /** Whether this process runs in a full check that is going. */
  inFull: async (lease) => (await kit('./broker-full-only.mjs')).inFullCheck(lease, (await kit('./broker.mjs')).SYSTEM),
  grantOf: async (id) => (await kit('./broker.mjs')).grantOf(id),
  pid: process.pid,
  /** A lease file (`<id>.json`, or `<id>.wait` with wait) of this user's state folder, parsed, or null. */
  entry: async (id, wait) => JSON.parse((await kit('./run-ledger.mjs')).openState().read(`leases/${id}.${wait ? 'wait' : 'json'}`)?.toString() ?? 'null'),
  identity: async (pid) => (await kit('./run-ledger.mjs')).identity(pid),
  /** A process's parent PID (Linux /proc, macOS /bin/ps), or null. */
  parent: (pid) => {
    if (process.platform === 'darwin') return Number(spawnSync('/bin/ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8', shell: false, timeout: 5_000 }).stdout?.trim()) || null
    const text = readFileSync(`/proc/${pid}/stat`, 'latin1')
    return Number(text.slice(text.lastIndexOf(')') + 2).split(' ')[1]) || null
  },
  startOf: async (repo, n) => (await kit('./broker-stacks.mjs')).startOf(repo, n),
  missing: async (id, names) => (await kit('./broker-names.mjs')).outerMissing(id, names),
  repo: async (cwd) => (await kit('./broker-log.mjs')).repoOf(cwd).repo ?? null,
  append: async (value) => {
    const ledger = await kit('./run-ledger.mjs')
    ledger.appendLine(ledger.openState(), LOG, value)
  },
})

// ── names ────────────────────────────────────────────────────────────────────

/** A list of names as the settings or a flag give it (a comma list or a list): sorted, without repeats. */
const listOf = (value) => [...new Set(typeof value === 'string' ? value.split(',') : Array.isArray(value) ? value : [])].sort()
/** { needs, quiet, changes } of an entry or a run, each a list; {} when it names none. */
function namesOf(given) {
  const names = {}
  for (const kind of KINDS) {
    const list = listOf(given?.[kind])
    if (list.length > 0) names[kind] = list
  }
  return names
}

/** The flags of `broker.mjs run` that hold these names, or `--class builder`. */
export function flagsOf(names) {
  const parts = KINDS.filter((kind) => names?.[kind]?.length > 0).map((kind) => `--${kind} ${names[kind].join(',')}`)
  return parts.length > 0 ? parts.join(' ') : '--class builder'
}
const refusal = (who, names) => `${who}: run it through the broker: node .saen/broker.mjs run ${flagsOf(names)} -- <command>`

/** The reason, or null. See the top of this file. */
export function overrideReason(value) {
  return typeof value === 'string' && REASON.test(value) ? value : null
}

// ── for command-guard.mjs ────────────────────────────────────────────────────

/** A file's text, or null. */
const textOf = (path) => attempt(() => readFileSync(path, 'utf8'))

/** HEAD's commit id from git's files: .git (a folder, or a file naming one), HEAD, then the ref's file or packed-refs. */
export function headCommit(top) {
  const dotGit = join(top, '.git')
  const gitDir = attempt(() => statSync(dotGit).isDirectory()) ? dotGit : /^gitdir: (.+)$/m.exec(textOf(dotGit) ?? '')?.[1]
  if (!gitDir) return null
  const own = resolve(top, gitDir)
  const common = textOf(join(own, 'commondir'))
  const shared = common === null ? own : resolve(own, common.trim())
  const head = (textOf(join(own, 'HEAD')) ?? '').trim()
  if (COMMIT.test(head)) return head
  const ref = /^ref: (\S+)$/.exec(head)?.[1]
  if (!ref || !REF.test(ref)) return null
  for (const dir of [own, shared]) {
    const loose = (textOf(join(dir, ref)) ?? '').trim()
    if (COMMIT.test(loose)) return loose
  }
  for (const row of (textOf(join(shared, 'packed-refs')) ?? '').split('\n')) {
    const [id, name] = row.trim().split(' ')
    if (name === ref && COMMIT.test(id)) return id
  }
  return null
}

/** The entries of a broker.commands value when every one is well shaped, else []. */
function entriesOf(commands) {
  if (!Array.isArray(commands) || commands.length > 64) return []
  const good = (entry) =>
    entry !== null && typeof entry === 'object' && !Array.isArray(entry) && typeof entry.pattern === 'string' && PATTERN.test(entry.pattern) &&
    Object.keys(entry).every((key) => ENTRY_KEYS.includes(key)) &&
    KINDS.every((kind) => entry[kind] === undefined || listOf(entry[kind]).every((name) => NAME_SHAPE.test(name)))
  return commands.every(good) ? commands : []
}
const entryOf = (entry) => ({ text: entry.pattern, words: entry.pattern.split(' '), names: namesOf(entry) })

/** A fullCheck.only value when every pattern is well shaped, else []. */
const patternsOf = (only) => (Array.isArray(only) && only.length <= 64 &&
  only.every((one) => typeof one === 'string' && PATTERN.test(one)) ? only : [])
/** Where the file an interpreter runs is, as a list: [] for a check of its syntax, or a word that is not literal. */
function scriptAt(words, at) {
  if (!INTERPRETER.test(words[at]?.value ?? '')) return []
  let n = at + 1
  for (let flag; (flag = words[n]?.value ?? '').startsWith('-'); n += 1) {
    if (NO_SCRIPT.test(flag)) return []
    if (FLAG_VALUE.test(flag)) n += 1
  }
  return /^[A-Za-z0-9@%+=:,./_-]+$/.test(words[n]?.value ?? '') ? [n] : []
}
async function onlyEntries(patterns) {
  if (patterns.length === 0) return []
  const { fitsWord } = await kit('./broker-full-only.mjs')
  return [...new Set(patterns)].flatMap((text) => {
    const words = text.split(' ')
    const short = /^(?:npm|pnpm|yarn|bun)$/.test(words[0]) && words[1] === 'run' && words.length > 2
      ? [[words[0], ...words.slice(2)]] : []
    return [words, ...short].map((one) => ({ text, words: one, names: {}, only: true, fits: fitsWord, script: scriptAt }))
  })
}

/** HEAD's table: from the cache, else read once and cached; null when it cannot be read. */
async function headTable(commit, top, system) {
  const cached = await system.readCache(commit).catch(() => null)
  const kept = cached === null ? null : attempt(() => JSON.parse(cached))
  if (Array.isArray(kept?.commands) && Array.isArray(kept.only)) {
    return { commands: entriesOf(kept.commands), only: patternsOf(kept.only) }
  }
  const read = await system.commitSettings(commit, top).catch(() => null)
  if (read === null || typeof read.ok !== 'boolean') return null
  if (!read.ok) return { commands: [], only: [] } // in error: not cached, so a fixed git or file is read again
  const commands = entriesOf(read.settings?.broker?.commands)
  const only = patternsOf(read.settings?.fullCheck?.only)
  await system.writeCache(commit, JSON.stringify({ commands, only })).catch(() => {})
  return { commands, only }
}

/** The table of broker.commands and fullCheck.only, or null. See the top of this file. */
export async function brokerTable(holds, system = SYSTEM) {
  const top = attempt(() => system.top(system.cwd()))
  if (top === null) return null
  const here = attempt(() => JSON.parse(system.settingsText(top)))
  const near = entriesOf(here?.broker?.commands)
  const commit = attempt(() => system.headCommit(top))
  const head = commit === null ? null : await headTable(commit, top, system)
  const seen = new Set()
  const table = [...(head?.commands ?? []), ...near].map(entryOf).filter((entry) => {
    const key = JSON.stringify([entry.text, entry.names])
    return !seen.has(key) && seen.add(key)
  })
  table.push(...(await onlyEntries([...(head?.only ?? []), ...patternsOf(here?.fullCheck?.only)])))
  return table.some((entry) => holds(entry.words[0].replace(/\*$/, '').toLowerCase())) ? table : null
}
/** Whether pid is the caller or one of its parents (M8). */
function ancestor(pid, system) {
  for (let at = system.pid, n = 0; Number.isSafeInteger(at) && at > 1 && n < 256; n += 1) {
    if (at === pid) return true
    at = attempt(() => system.parent(at))
  }
  return false
}
/** Whether the process an entry or a start record names is that one still, and the caller or one of its parents. */
const ours = async (one, system) => {
  const now = await system.identity(one?.pid).catch(() => null)
  return now?.is === 'running' && now.bootId === one.bootId && now.start === one.start && ancestor(one.pid, system)
}
/** True when SAEN_LEASE names a live lease of this user holding every name. See the top of this file. */
export async function leaseHolds(names, system = SYSTEM) {
  const env = system.env()
  const id = env.SAEN_LEASE
  if (typeof id !== 'string' || id === '') return false
  try {
    const repo = await system.repo(system.cwd()).catch(() => null)
    const here = (entry) => (entry?.repo ?? null) === (repo ?? null) // the caller's repo only (M8)
    if ((await system.grantOf(id)) !== null) {
      const lease = await system.entry(id, false)
      return lease?.id === id && here(lease) && (await ours(lease, system)) && (await system.missing(id, namesOf(names))) === null
    }
    // a stack a sweep starts for a waiting run (R49, M6): its start record names that run, from a parent of the caller
    const n = /^[1-9]\d{0,5}$/.test(env.SAEN_STACK_ID ?? '') ? Number(env.SAEN_STACK_ID) : null
    const wait = n === null ? null : await system.entry(id, true)
    if (wait?.id !== id || !here(wait) || typeof wait.repo !== 'string') return false
    const live = await system.identity(wait.pid).catch(() => null)
    if (live?.is !== 'running' || live.start !== wait.start || live.bootId !== wait.bootId) return false
    const start = await system.startOf(wait.repo, n)
    const asked = namesOf(names)
    return start?.for === id && (await ours(start.by, system)) && KINDS.every((kind) => (asked[kind] ?? []).every((name) => listOf(wait[kind]).includes(name)))
  } catch {
    return false
  }
}
/** The package.json files of dir and, wide, below it. */
function packageFiles(dir, wide) {
  const found = []
  const walk = (folder, depth) => {
    if (found.length >= 300) return
    const file = join(folder, 'package.json')
    if (attempt(() => statSync(file).isFile() && statSync(file).size <= MAX_SETTINGS_BYTES)) found.push(file)
    if (!wide || depth >= 3) return
    for (const one of attempt(() => readdirSync(folder, { withFileTypes: true }), [])) {
      if (one.isDirectory() && !one.name.startsWith('.') && one.name !== 'node_modules') walk(join(folder, one.name), depth + 1)
    }
  }
  walk(resolve(dir), 0)
  return found
}
/** What a package manager runs for a script. See the top of this file. */
export async function scriptTexts(name, dir, wide = false) {
  if (typeof name !== 'string' || typeof dir !== 'string' || name === '' || name.length > 214) return []
  const texts = []
  for (const file of packageFiles(dir, wide)) {
    const scripts = attempt(() => JSON.parse(readFileSync(file, 'utf8'))?.scripts)
    for (const key of [`pre${name}`, name, `post${name}`]) if (typeof scripts?.[key] === 'string' && Object.hasOwn(scripts, key)) texts.push(scripts[key])
  }
  return texts
}

export const unlogged = [] // why the last logOverride wrote nothing, as one line for the refusal; else empty
export async function logOverride(pattern, reason, system = SYSTEM, more = {}) {
  unlogged.length = 0
  try {
    await system.append({ time: new Date(system.now()).toISOString(), repo: await system.repo(system.cwd()).catch(() => null), pattern, reason, ...more })
    return true
  } catch (error) {
    unlogged.push(`override not logged: ${await kit('./run-ledger.mjs').then((l) => join(l.openState().path, LOG)).catch(() => LOG)}: ${error?.message}`.replace(/[\r\n]+/g, ' '))
    return false
  }
}

/** Kit 1.9.0: the patterns an override may pass. See the top of this file. */
export const OVERRIDABLE = Object.freeze(['approvals <epic>', 'approvals slow check', 'checks batch', 'pair <rule>', 'require-lease', 'gh pr create'])
const STEMS = OVERRIDABLE.map((one) => one.replace(/ <.*$/, ''))
export const overridable = (pattern) => typeof pattern === 'string' && STEMS.some((stem) => pattern === stem || pattern.startsWith(`${stem} `))

export const OWNER_AWAY = 'Only the owner can pass this. Tell the owner in your next message with this line, then go on with the stories that are not blocked. Do not set SAEN_GUARD_OVERRIDE for the owner.'
export const OWNER_PUSH = 'Send the owner one push notification now if this session has a tool for it, naming what waits, once for each wait, with no private text.'
export const ownerPush = (cwd = process.cwd()) => (attempt(() => JSON.parse(textOf(join(SYSTEM.top(cwd), '.saen', 'process.json'))).alerts.ownerPush) === false ? null : OWNER_PUSH) // default: true
export const ownerAway = (text, cwd) => [String(text ?? '').replace(/ ?Override: SAEN_GUARD_OVERRIDE=<reason>, logged\.$/, ''), ownerPush(cwd), OWNER_AWAY].filter(Boolean).join('\n') // L1: no override line beside it
export const ownerAwayIn = (text) => typeof text === 'string' && text.includes(OWNER_AWAY)

const [OWNER_WINDOW, REFUSALS_MAX] = [8 * 1024 * 1024, 8 * 1024 * 1024]
const wordsOf = (text) => String(text).toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []
/** { offset } when the reason quotes an owner message (see the top of this file), else null. */
export async function ownerQuote(reason, path, since) {
  try {
    if (!Number.isFinite(since)) return null
    const T = await kit('./approvals-transcript.mjs')
    const main = T.mainTranscript(path) // a subagent's log is its main session's
    const read = T.ownerMessages(main, { ...T.SYSTEM, since }) // only the part from `since` is read
    if (!read.ok) return null
    const [mine, floor] = [` ${wordsOf(reason).join(' ')} `, Math.max(0, statSync(main).size - OWNER_WINDOW)]
    for (const m of read.messages) {
      if (!(m.time > since) || m.n < floor) continue
      for (const sentence of String(m.text).split(/[.!?\n]+/)) {
        const theirs = wordsOf(sentence)
        const need = Math.min(6, theirs.length) // 6 words in a row, or the whole sentence when it is shorter
        for (let n = 0; need >= 3 && n + need <= theirs.length; n++) if (mine.includes(` ${theirs.slice(n, n + need).join(' ')} `)) return { offset: m.n }
      }
    }
  } catch { /* no quote found */ }
  return null
}

/** The time (ms) of the newest approvals refusal line of epic `folder` for the repo (guard-records.mjs R), or null (R111).
 * For `epic <n>` (a refusal that could not name its folder) the lines are found by `epic <n> `. */
function newestRefusal(R, repo, folder) {
  const [file, word] = [join(R.stateDir(), R.FILES.refusals), `epic ${folder.replace(/^epic (?=\d+$|\?$)/, '')} `]
  if (!existsSync(file) || statSync(file).size > REFUSALS_MAX) return null
  let time = null
  for (const one of readFileSync(file, 'utf8').split('\n').map((line) => attempt(() => JSON.parse(line)))) {
    if (one?.key === 'approvals' && one.repo === repo && String(one.line).includes(word) && Date.parse(one.time) > (time ?? -Infinity)) time = Date.parse(one.time)
  }
  return time
}
/** { offset } when the reason quotes an owner message newer than the newest refusal of `approvals <folder>`, else null. */
export async function ownerPass(R, cwd, pattern, reason, path) {
  const since = attempt(() => newestRefusal(R, R.repoOf(cwd), pattern.replace(/^approvals /, '')))
  return since === null ? null : ownerQuote(reason, path, since)
}

/** The range line when one value is a text out of range (kit 1.9.0), else null. */
export const rangeLine = (...values) => (values.some((v) => typeof v === 'string' && v !== '' && overrideReason(v) === null) ? RANGE_LINE : null)

/** Override first (kit 1.9.0): the overrides are read and logged before the slow check. See the top of this file. */
export async function overrideFirst(pattern, overrides, { ownerOnly = false } = {}, system = SYSTEM) {
  if (!overridable(pattern)) return false // DW-9: a pattern on no list refuses
  const reasons = overrides.map((one) => overrideReason(one === undefined ? system.env().SAEN_GUARD_OVERRIDE : one))
  if (reasons.length === 0 || reasons.some((reason) => reason === null)) return false
  for (const reason of new Set(reasons)) if (!(await logOverride(pattern, reason, system, { checked: false, ...(ownerOnly ? { ownerOnly } : {}) }))) return false
  return true
}

/** Whether every override is a good reason and logged. See the top of this file. */
export async function allLogged(pattern, overrides, system = SYSTEM) {
  const reasons = overrides.map((one) => overrideReason(one === undefined ? system.env().SAEN_GUARD_OVERRIDE : one))
  if (reasons.some((reason) => reason === null)) return false
  const more = / \(unchecked\)$/.test(pattern) ? { checked: false } : {} // check-gate.mjs guardBatch: taken before the check
  for (const reason of reasons) if (!(await logOverride(pattern, reason, system, more))) return false
  return true
}
/** The text to refuse the runs found with, or null. See the top of this file. */
export async function unheld(found, system = SYSTEM) {
  const open = new Map()
  for (const { entry, held, override } of found) {
    const byRun = !entry.only && held !== null &&
      Object.entries(entry.names).every(([kind, list]) => list.every((name) => held[kind]?.includes(name)))
    if (byRun) continue
    const reason = overrideReason(override === undefined ? system.env().SAEN_GUARD_OVERRIDE : override) // null: none
    if ((reason === null || system.env().SAEN_LEASE) && (entry.only ? await system.inFull(system.env().SAEN_LEASE ?? null).catch(() => false)
      : await leaseHolds(entry.names, system))) continue // a good override with no SAEN_LEASE: no lease looked for; with one held, nothing logged (L4)
    const text = entry.only ? (await kit('./broker-full-only.mjs')).onlyLine(entry.text)
      : `run it through the broker: node .saen/broker.mjs run ${flagsOf(entry.names)} -- <command>`
    if (reason === null) return rangeLine(override === undefined ? system.env().SAEN_GUARD_OVERRIDE : override) ?? text
    open.set(JSON.stringify([text, entry.text, reason]), { text, pattern: entry.text, reason })
  }
  // Every override is logged before the call passes; one that can't be is a refusal.
  for (const { text, pattern, reason } of open.values()) if (!(await logOverride(pattern, reason, system, { checked: false }))) return text
  return null
}

// ── the command ──────────────────────────────────────────────────────────────

/** The names asked for, or null when the arguments are badly shaped. */
function parse(args) {
  if (args.length === 0) return {}
  if (args.length !== 2 || args[0] !== '--needs') return null
  const parts = args[1].split(',')
  if (!parts.every((name) => NAME_SHAPE.test(name)) || new Set(parts).size > MAX_NAMES) return null
  return namesOf({ needs: parts })
}

/** Returns the exit code. A test passes its own system. */
export async function main(args, system = SYSTEM) {
  const asked = parse(args)
  if (asked === null) return system.err(`${USAGE}\n`), 2
  if (system.platform !== 'linux' && system.platform !== 'darwin') return system.err(`${NAME}: this runs on Linux and macOS only\n`), 3
  const env = system.env()
  const reason = overrideReason(env.SAEN_GUARD_OVERRIDE)
  const pattern = asked.needs ? `${NAME} --needs ${asked.needs.join(',')}` : NAME
  if (env.SAEN_BROKER === 'off') { // an override like SAEN_GUARD_OVERRIDE: logged, or refused when it cannot be (M8)
    if (await logOverride(`${pattern} (SAEN_BROKER=off)`, reason ?? 'SAEN_BROKER=off', system)) return system.err(`${NAME}: SAEN_BROKER=off; not checked, logged\n`), 0
  } else if (await leaseHolds(asked, system)) return 0
  if (reason !== null && (await logOverride(pattern, reason, system))) return 0
  return system.err(`${rangeLine(env.SAEN_GUARD_OVERRIDE) ?? refusal(NAME, asked)}\n`), 2
}

/** How node started this script: 'file', 'text' (stdin, -e), 'search' (`node <folder>`), or null when imported. */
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
if (started === 'file') process.exitCode = await main(process.argv.slice(2))
else if (started !== null) process.exitCode = (process.stderr.write(`${NAME}: start this script from its file, by its full name\n${USAGE}\n`), 2)
