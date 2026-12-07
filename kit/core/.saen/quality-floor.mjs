#!/usr/bin/env node
// quality-floor.mjs: says whether the repo meets the quality floor: a lint, a type-check, a secret scan and a
// dependency scan command, each set or excused by an exception the owner approved.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins. It starts git through opt-in.mjs, which reads the settings, and itself only to find the
// default branch's merge base (below), the way opt-in.mjs says a script that runs git must. It changes nothing, and
// it never runs the commands it checks: it proves that each is set, not that it runs or means anything.
//
//   node .saen/quality-floor.mjs check [--commit <commit>] [--base <commit>]
//
// Exit codes: 0 the floor is met; 1 a finding (one line each on stdout, each starting `quality floor: `); 2 bad
// arguments; 3 the settings are in error (each error on stderr), at the commit checked or at the base. A notice
// (AN EXCEPTION ON A BRANCH, below) also starts `quality floor: ` and never changes the exit code.
//
// THE FLOOR has no switch: a repo whose lock lists this file (kit 1.5.0 on) is checked by process-kit-check.mjs
// and `saenlabs-kit check`, which run `check` with no option. For each of commands.lint, commands.typecheck,
// commands.secrets and commands.deps (read through opt-in.mjs, never from the file directly):
//   - set, and not doing nothing: passes;
//   - not set, with an exception in qualityFloor.exceptions under its key (lint, typecheck, secrets or deps;
//     { reason, approvedBy, date, reviewBy }, its shape checked by opt-in.mjs): passes;
//   - not set and no exception: a finding, which says where to fix it (set the command in .saen/process.json, or
//     record an exception with its four fields);
//   - a command that does nothing: a finding. Doing nothing is a command made only of `true`, `:`, `exit`,
//     `exit 0`, `echo …` or `printf …` (with no `$`, backquote, parenthesis or redirection), alone or joined by
//     `;`, `&&`, `||` or `|`. A command that looks real but does nothing (`node -e 0`, a script that exits 0) passes:
//     this check is not a proof that the command means it. A blank command is refused by opt-in.mjs, so it is a
//     settings error (exit 3), which fails the floor too;
//   - a command and an exception for the same key: a finding (a stale exception), because the exception would
//     start to count without anyone seeing it if the command were later removed.
// A reviewBy date in the past is not a finding here; the release report names it.
//
// WHERE IT READS. Without --commit, the settings on disk; with --commit, that commit's copy (opt-in.mjs's
// readCommitSettings). With --base, it also reads the base commit's copy and names every exception that is new or
// changed against it (any of reason, approvedBy, date, reviewBy): a finding, so the PR shows it. An exception that
// was removed is not a finding. This script cannot tell who wrote an exception: the commit history and the owner's
// review of the merge are the record.
//
// AN EXCEPTION ON A BRANCH counts here as soon as it is on disk: the owner's merge is the approval, and the agent
// lock stops agents merging. So that the owner sees it, `check` with neither --commit nor --base (the way both kit
// checks run it) also finds the default branch's merge base, when it can: the merge base of HEAD and
// refs/remotes/origin/HEAD, or refs/remotes/origin/main when that is missing. Nothing is fetched. It then prints one
// notice line per exception on disk that the merge base's settings do not have or have with another field:
//   quality floor: exception <key> added on this branch: it counts once the owner merges
//   quality floor: exception <key> changed on this branch: it counts once the owner merges
// A notice is not a finding: it never changes the exit code, and it is printed before the `ok:` line when the floor
// is met. With no origin, no merge base, or settings at the merge base that are in error, there is no notice and no
// error. Settings missing at the merge base count as having no exception.
import process from 'node:process'
import { spawnSync } from 'node:child_process'
import { gitEnv, isCommitName, openRepo, readCommitSettings, readWorkTreeSettings, SAFE_GIT } from './opt-in.mjs'

const USAGE = 'usage: node .saen/quality-floor.mjs check [--commit <commit>] [--base <commit>]'
const FLOOR = ['lint', 'typecheck', 'secrets', 'deps']
const FIELDS = ['reason', 'approvedBy', 'date', 'reviewBy']
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key)
const GIT_TIMEOUT_MS = 30_000
/** Where the default branch's tip is looked for, in order. */
const DEFAULT_REFS = ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main']
/** A commit's name as these scripts take it: what git takes, with no shell character such as $ ( ) ` ; | & < >. */
const COMMIT_NAME = /^[A-Za-z0-9_][A-Za-z0-9_./@{}~^-]{0,254}$/

// Control characters (C0, DEL, C1) and the Unicode marks that reorder the text around them or break a line: the
// set the process kit check escapes, printed the same way.
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g
const safeText = (text) =>
  String(text).replace(HIDDEN, (c) => {
    const code = c.charCodeAt(0)
    return code <= 0xff ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`
  })
const shown = (value) => {
  const text = JSON.stringify(value)
  return safeText(text.length > 120 ? `${text.slice(0, 120)}..."` : text)
}

/** One simple command that does nothing: true, :, exit, exit 0, or echo/printf with plain words. */
const NO_OP = /^(?:true|:|exit|exit\s+0|(?:echo|printf)(?:\s[^$`()<>]*)?)$/

/** True when the command is made only of commands that do nothing, joined by ; && || or |. */
function doesNothing(command) {
  if (typeof command !== 'string') return false
  if (/[$`()<>]/.test(command)) return false
  return command
    .split(/&&|\|\||;|\||\n/)
    .map((part) => part.trim())
    .every((part) => part === '' || NO_OP.test(part))
}

/** The floor's findings for one copy of the settings. */
function floorFindings(settings) {
  const lines = []
  const { commands, qualityFloor } = settings
  for (const key of FLOOR) {
    const command = commands[key]
    const excused = has(qualityFloor.exceptions, key)
    if (command === null) {
      if (!excused) {
        lines.push(
          `quality floor: commands.${key} is not set, and qualityFloor.exceptions has no ${key} exception: set it in ` +
            `.saen/process.json, or record an exception (qualityFloor.exceptions.${key}: reason, approvedBy, date, reviewBy)`,
        )
      }
      continue
    }
    if (doesNothing(command)) lines.push(`quality floor: commands.${key} does nothing (${shown(command)})`)
    if (excused) {
      lines.push(
        `quality floor: qualityFloor.exceptions.${key} is a stale exception: commands.${key} is set; remove the exception`,
      )
    }
  }
  return lines
}

/** The exceptions that are new or changed against the base's copy. */
function exceptionChanges(exceptions, baseExceptions, base) {
  const lines = []
  for (const key of FLOOR) {
    if (!has(exceptions, key)) continue
    if (!has(baseExceptions, key)) {
      lines.push(`quality floor: qualityFloor.exceptions.${key} is new against ${safeText(base)}; the owner approves it at the merge`)
      continue
    }
    const changed = changedFields(exceptions[key], baseExceptions[key])
    if (changed.length > 0) {
      lines.push(
        `quality floor: qualityFloor.exceptions.${key} changed against ${safeText(base)} (${changed.join(', ')}); the owner approves it at the merge`,
      )
    }
  }
  return lines
}

/** The changed fields of an exception against the base's copy of it. */
const changedFields = (exception, baseException) => FIELDS.filter((field) => exception[field] !== baseException[field])

/** One git command in the repo's top folder, as opt-in.mjs says: nothing is fetched. Null when it fails. */
function gitOut(top, args) {
  const r = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], {
    cwd: top,
    encoding: 'utf8',
    env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0' }),
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: GIT_TIMEOUT_MS,
  })
  return r.error || r.status !== 0 ? null : r.stdout.trim()
}

/** The full id of the merge base of HEAD and the default branch, or null when it cannot be found. */
function defaultMergeBase() {
  const { ok, top } = openRepo()
  if (!ok) return null
  for (const ref of DEFAULT_REFS) {
    const tip = gitOut(top, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
    if (tip === null || !/^[0-9a-f]{40,64}$/.test(tip)) continue
    const base = gitOut(top, ['merge-base', 'HEAD', tip])
    return base !== null && /^[0-9a-f]{40,64}$/.test(base) ? base : null
  }
  return null
}

/** The notice lines for the exceptions this branch adds or changes against the default branch's merge base. */
function branchNotices(exceptions) {
  if (FLOOR.every((key) => !has(exceptions, key))) return []
  const base = defaultMergeBase()
  if (base === null) return []
  const read = readCommitSettings(base)
  let baseExceptions = read.settings.qualityFloor.exceptions
  if (!read.ok) {
    if (!read.errors.every((error) => /^\.saen\/process\.json is missing in /.test(error))) return []
    baseExceptions = {}
  }
  const lines = []
  for (const key of FLOOR) {
    if (!has(exceptions, key)) continue
    const how = !has(baseExceptions, key) ? 'added' : changedFields(exceptions[key], baseExceptions[key]).length > 0 ? 'changed' : null
    if (how !== null) lines.push(`quality floor: exception ${key} ${how} on this branch: it counts once the owner merges`)
  }
  return lines
}

function usage(message) {
  process.stderr.write(`quality-floor: ${safeText(message)}\n${USAGE}\n`)
  return 2
}

/** Writes a reader's errors and returns 3. */
function inError(errors, where) {
  for (const error of errors) process.stderr.write(`quality-floor: ${error}\n`)
  process.stderr.write(`quality-floor: the settings ${where} are in error, so the floor is not checked\n`)
  return 3
}

// Returns the exit code. Output is written before returning, and the process ends on its own, so nothing written to
// a pipe is cut short by an early exit.
function main(args) {
  const [command, ...rest] = args
  if (command !== 'check') return usage('the command must be check')
  const options = {}
  for (let i = 0; i < rest.length; i += 2) {
    const [option, value] = [rest[i], rest[i + 1]]
    if (option !== '--commit' && option !== '--base') return usage(`unknown option ${JSON.stringify(option)}`)
    const name = option.slice(2)
    if (has(options, name)) return usage(`${option} is given twice`)
    if (value === undefined) return usage(`${option} needs a commit`)
    if (!isCommitName(value) || !COMMIT_NAME.test(value)) {
      return usage(`${option} must name a commit: letters, digits and _ . / @ { } ~ ^ -, not starting with - or .`)
    }
    options[name] = value
  }

  const read = options.commit === undefined ? readWorkTreeSettings() : readCommitSettings(options.commit)
  if (!read.ok) return inError(read.errors, options.commit === undefined ? 'on disk' : `at ${safeText(options.commit)}`)
  const lines = floorFindings(read.settings)

  if (options.base !== undefined) {
    const base = readCommitSettings(options.base)
    if (!base.ok) return inError(base.errors, `at the base ${safeText(options.base)}`)
    lines.push(...exceptionChanges(read.settings.qualityFloor.exceptions, base.settings.qualityFloor.exceptions, options.base))
  }

  const notices =
    options.commit === undefined && options.base === undefined ? branchNotices(read.settings.qualityFloor.exceptions) : []
  if (lines.length > 0) {
    process.stdout.write(`${[...lines, ...notices].join('\n')}\n`)
    return 1
  }
  process.stdout.write(`${[...notices, `ok: the quality floor is met (${FLOOR.join(', ')})`].join('\n')}\n`)
  return 0
}

process.exitCode = main(process.argv.slice(2))
