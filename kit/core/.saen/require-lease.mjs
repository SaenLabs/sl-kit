#!/usr/bin/env node
// require-lease.mjs: refuses a run that no broker lease holds (R22), and the broker part of command-guard.mjs.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins and the
// kit's own files beside it (opt-in.mjs, broker.mjs, broker-names.mjs, broker-log.mjs, run-ledger.mjs), each loaded
// only when it is needed. It starts nothing itself; through opt-in.mjs and broker-log.mjs it starts git.
//
//   node .saen/require-lease.mjs [--needs <name>[,<name>]]
//       for a repo's browser setup and its commands.stackUp: a guard that the words of a command cannot get past
//       (`npm run e2e` passes command-guard.mjs; the setup it runs calls this). In this order:
//         SAEN_BROKER=off                exit 0 and `require-lease: SAEN_BROKER=off; not checked` on stderr
//         SAEN_LEASE names a live lease of this user (broker.mjs grantOf: run-ledger.mjs's identity, the user's own
//         state file, never a link) that holds every --needs name (broker-names.mjs outerMissing)      exit 0
//         SAEN_GUARD_OVERRIDE=<reason>   3 to 200 printable characters: exit 0, logged as command-guard.mjs logs an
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
//   brokerTable(holds, system)   a promise of HEAD's broker.commands as [{ text, words, names }] (names as flagsOf
//                                takes them), or null: null unless the settings file on disk names a pattern whose
//                                first word `holds(word)` (lower case, no *) finds in the command, so that git is read
//                                only then; null when HEAD's settings are in error or its table is empty
//   leaseHolds(names, system)    a promise: true when SAEN_LEASE (this process's) names a live lease of this user
//                                holding every name
//   overrideReason(value)        the reason when value is 3 to 200 printable characters, else null
//   logOverride(pattern, reason, system)  a promise: true once the line is written, false when it cannot be
//   flagsOf(names)               `--needs a,b --quiet c` (needs, quiet, changes), or `--class builder` with none
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const NAME = 'require-lease'
const USAGE = 'usage: node .saen/require-lease.mjs [--needs <name>[,<name>]]'
const KINDS = ['needs', 'quiet', 'changes']
const NAME_SHAPE = /^[a-z0-9-]{1,32}$/
const MAX_NAMES = 8
const MAX_SETTINGS_BYTES = 1024 * 1024
const LOG = 'guard-overrides.jsonl'
/** Printable: no control, format or unassigned character, and no line or paragraph separator. */
const REASON = /^[^\p{C}\p{Zl}\p{Zp}]{3,200}$/u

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
  headSettings: async (top) => (await kit('./opt-in.mjs')).readCommitSettings('HEAD', top),
  grantOf: async (id) => (await kit('./broker.mjs')).grantOf(id),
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

/** The first word of each pattern of a settings text, in lower case and without its *; [] when it cannot be read. */
function firstWords(text) {
  const commands = attempt(() => JSON.parse(text)?.broker?.commands)
  if (!Array.isArray(commands)) return []
  return commands.flatMap((entry) => (typeof entry?.pattern === 'string' ? [entry.pattern.split(' ')[0].replace(/\*$/, '').toLowerCase()] : []))
}

/** HEAD's broker.commands, or null. See the top of this file. */
export async function brokerTable(holds, system = SYSTEM) {
  const top = attempt(() => system.top(system.cwd()))
  if (top === null) return null
  const near = firstWords(attempt(() => system.settingsText(top)))
  if (!near.some((word) => word !== '' && holds(word))) return null
  const read = await system.headSettings(top).catch(() => null)
  const commands = read?.ok === true ? read.settings?.broker?.commands : null
  if (!Array.isArray(commands) || commands.length === 0) return null
  const table = commands.map((entry) => ({ text: entry.pattern, words: entry.pattern.split(' '), names: namesOf(entry) }))
  return table.some((entry) => holds(entry.words[0].replace(/\*$/, '').toLowerCase())) ? table : null
}

/** True when SAEN_LEASE names a live lease of this user holding every name. See the top of this file. */
export async function leaseHolds(names, system = SYSTEM) {
  const id = system.env().SAEN_LEASE
  if (typeof id !== 'string' || id === '') return false
  try {
    if ((await system.grantOf(id)) === null) return false
    return (await system.missing(id, namesOf(names))) === null
  } catch {
    return false
  }
}

/** Writes one line of the override log; false when it cannot. See the top of this file. */
export async function logOverride(pattern, reason, system = SYSTEM) {
  try {
    const repo = await system.repo(system.cwd()).catch(() => null)
    await system.append({ time: new Date(system.now()).toISOString(), repo, pattern, reason })
    return true
  } catch {
    return false
  }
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
  if (env.SAEN_BROKER === 'off') return system.err(`${NAME}: SAEN_BROKER=off; not checked\n`), 0
  if (await leaseHolds(asked, system)) return 0
  const reason = overrideReason(env.SAEN_GUARD_OVERRIDE)
  const pattern = asked.needs ? `${NAME} --needs ${asked.needs.join(',')}` : NAME
  if (reason !== null && (await logOverride(pattern, reason, system))) return 0
  return system.err(`${refusal(NAME, asked)}\n`), 2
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
