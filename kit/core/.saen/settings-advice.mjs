#!/usr/bin/env node
// settings-advice.mjs: says which optional settings of .saen/process.json a repo has not set, and what each costs.
// Reads the file only; never writes it. Importing it runs nothing. Exit 0 always (advice), 3 settings in error.
//
// A setting the repo does not need is silenced in the same file:
//   "settingsSilenced": { "commands.failureList": "why the repo does not need it (10 to 300 characters)" }
// A silenced setting is said once, in short form. An entry whose reason is not 10 to 300 characters silences nothing.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const SILENCE_KEY = 'settingsSilenced'
const MAX_BYTES = 1048576

export const ADVICE = Object.freeze([
  ['commands.unitAll', 'a batch is checked with the tests someone picks, not with every unit test'],
  ['commands.unitShared', 'the unit tests that need the shared stack are not run apart from the others'],
  ['commands.checksForChange', 'the browser tests a change touches are not known, so each batch needs all of them'],
  ['commands.runChecks', 'the picked screen checks have no command to run them'],
  ['commands.failureList', 'one failed check costs a whole new full run'],
  ['commands.keyChecks', 'a change every screen uses has no short list of key journeys to run'],
  ['commands.skipList', 'a run that skipped tests still counts as passed, and nothing names them'],
  ['fullCheck.only', 'nothing stops the full browser run from being started outside full-check.mjs'],
])

function isSet(value) {
  if (value === undefined || value === null) return false
  if (typeof value === 'string') return value.trim() !== ''
  if (Array.isArray(value)) return value.length > 0
  return true
}

function valueOf(file, key) {
  const [group, name] = key.split('.')
  const g = file[group]
  return g !== null && typeof g === 'object' && !Array.isArray(g) ? g[name] : undefined
}

/**
 * The advice lines for the repo at `root`: [] when the settings file is missing, is in error, or everything is set.
 */
export function settingsAdvice(root) {
  const path = join(root, '.saen', 'process.json')
  let file
  try {
    if (!existsSync(path) || statSync(path).size > MAX_BYTES) return []
    file = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return []
  }
  if (file === null || typeof file !== 'object' || Array.isArray(file)) return []
  const silenced = file[SILENCE_KEY]
  const silences =
    silenced !== null && typeof silenced === 'object' && !Array.isArray(silenced) ? silenced : {}
  const lines = []
  const quiet = []
  for (const [key, cost] of ADVICE) {
    if (isSet(valueOf(file, key))) continue
    const why = silences[key]
    if (typeof why === 'string' && why.length >= 10 && why.length <= 300) quiet.push(key)
    else lines.push(`${key} is not set: ${cost}`)
  }
  const key = 'commands.storyDbUp'
  if ((isSet(valueOf(file, 'commands.unitAll')) || isSet(valueOf(file, 'commands.unitShared'))) && !isSet(valueOf(file, key))) {
    const why = silences[key]
    if (typeof why === 'string' && why.length >= 10 && why.length <= 300) quiet.push(key)
    else lines.push(`${key} is not set, so the unit checks of all worktrees share one test database and queue for it; set it and run them under node .saen/test-db.mjs run`)
  }
  const rules = 'commands.ruleUnits'
  if (!isSet(valueOf(file, rules))) {
    const why = silences[rules]
    if (typeof why === 'string' && why.length >= 10 && why.length <= 300) quiet.push(rules)
    else lines.push(`${rules} is not set, so a story that adds a check file or a package is merged without the repo's rule tests (rule-units.mjs units)`)
  }
  if (isSet(valueOf(file, key)) && valueOf(file, 'optIn.runLedger') !== true) {
    lines.push('optIn.runLedger is off, so commands.storyDbUp makes no database: test-db.mjs runs every unit command on the shared one; set "optIn": { "runLedger": true }')
  }
  if (valueOf(file, 'watchman.enabled') !== true) {
    lines.push('watchman.enabled is not true: nothing watches for stuck runs, slow or repeated guard refusals, or runs killed by a reboot; set "watchman": { "enabled": true } in .saen/process.json, then run node .saen/watchman.mjs install')
  }
  if (quiet.length > 0) lines.push(`settings silenced: ${quiet.join(', ')}`)
  return lines
}

export const SYSTEM = Object.freeze({ cwd: () => process.cwd(), out: (l) => console.log(l) })

export function main(args, system = SYSTEM) {
  for (const l of settingsAdvice(system.cwd())) system.out(l)
  return 0
}

function startedFrom() {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (startedFrom()) process.exitCode = main(process.argv.slice(2))
