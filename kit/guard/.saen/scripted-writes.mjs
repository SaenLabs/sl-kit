#!/usr/bin/env node
// scripted-writes.mjs: in a story worktree, the files of guard.editToolOnly are written with the edit tools, never by a
// Bash text (kit 1.9.8, story 119.5).
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo. Node built-ins, opt-in.mjs
// (matchesPath), rules-198.mjs (readDefaultRelease) and checklist-guard.mjs (the reading of a text) beside it; importing
// this file runs nothing. The command guard's one call (checklist-guard.mjs guardWrites) loads it through
// approvals-guard.mjs kitModule (missing while the kit lock lists it: the internal refusal) and gives it the logs scan
// (logs-guard.mjs, its reader set) and the guard's reader.
//
// A MISTAKE GUARD, NOT A SECURITY BOUNDARY (design attack M3): a script file, a value no reader of the text can see or
// another tool gets past it.
//
// scriptedWrite({ command, cwd, logs, parser }) -> { key: 'edit-tool-only', text } or null. A Bash text is refused when
// a path it writes is in a story worktree and fits guard.editToolOnly there:
//   - THE PATHS: each write target logs-guard.mjs writeTargets finds (a redirect and a here-document into a file, tee,
//     cp, mv, rm, sed -i, perl -i, truncate, ln, dd, install, ...), each `git checkout` or `git restore` operand, and
//     each word of an interpreter's inline code (node -e, python -c, perl -e, ruby -e, deno eval, a here-document or
//     here-string into one) that holds a write call; with a target that cannot be known (a variable, an output, xargs, a
//     cd, a text the reader cannot read; not only a write word in the arguments of an interpreter that runs a script
//     file, which logs-guard.mjs counts as inline text), every word of the text. Each path as written and with its
//     links followed (checklist-guard.mjs realTarget; a chain too long to follow fits).
//   - A STORY WORKTREE: the work tree a path is in (its nearest folder with a .git) is a linked worktree (.git is a file)
//     whose HEAD is a branch story/*. A .git file or HEAD that cannot be read counts as one (doubt refuses); a detached
//     HEAD does not. The main work tree, on any branch, is not one: outside a story worktree nothing changes.
//   - THE PATTERNS: guard.editToolOnly as the default refs commit it (rules-198.mjs readDefaultRelease, the work tree's
//     value never), matched against the path from the work tree's top (opt-in.mjs matchesPath); its default
//     [".saen/**"] when the settings cannot be read (no default ref, settings in error).
// Reads (sed -n, cat, grep) pass: they have no write target.
import { lstatSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { commandsOf, gitPaths, inlineCodes, realTarget, resolvePath, runsScript, WRITE_CALL } from './checklist-guard.mjs'
import { matchesPath } from './opt-in.mjs'
import { readDefaultRelease } from './rules-198.mjs'

export const DEFAULTS = Object.freeze(['.saen/**'])
export const LINE = 'in a story worktree the files of guard.editToolOnly (.saen/** by default) are written with the Edit and Write tools, not by a Bash text (a redirect, a here-document, sed -i, perl -i, tee, cp, mv or an inline program). No override passes this refusal.'
const MAX_WORDS = 256
const PATH_MAX = 4096

const attempt = (fn) => {
  try {
    return fn()
  } catch {
    return null
  }
}

/** True when a linked worktree's HEAD names a story/* branch, or cannot be read (see the top of this file). */
function storyHead(top) {
  const gitdir = /^gitdir: (.+)$/m.exec(attempt(() => readFileSync(join(top, '.git'), 'utf8')) ?? '')?.[1]?.trim()
  if (!gitdir) return true
  const head = attempt(() => readFileSync(join(resolve(top, gitdir), 'HEAD'), 'utf8'))
  if (head === null) return true
  const branch = /^ref: refs\/heads\/(\S+)\s*$/.exec(head)?.[1]
  return branch !== undefined && branch.startsWith('story/')
}
/** The work tree an absolute path is in: { top, story }, or null when it is in none. */
export function worktreeOf(path) {
  for (let dir = path; ; dir = dirname(dir)) {
    const stat = attempt(() => lstatSync(join(dir, '.git')))
    if (stat) return { top: dir, story: !stat.isDirectory() && storyHead(dir) }
    if (dirname(dir) === dir) return null
  }
}

/** The script files the text's interpreters run (`node .saen/broker.mjs run ...`: .saen/broker.mjs), as a count of
 * each: run, not written. */
function scriptsOf(cmds) {
  const count = new Map()
  for (const c of (cmds ?? []).filter((one) => runsScript([one]))) {
    const script = c.args.find((w) => !w.value.startsWith('-'))?.value
    if (script) count.set(script, (count.get(script) ?? 0) + 1)
  }
  return count
}

/** Each word of a text that may be a path, absolute from cwd (no variable, glob or brace in it), but each time a word
 * is a script file an interpreter of the text runs (`skip`, F-M5): the same word once more still counts. */
function wordsOf(text, cwd, skip = new Map()) {
  const home = process.env.HOME ?? '/'
  const run = (w) => (skip.get(w) > 0 ? (skip.set(w, skip.get(w) - 1), true) : false)
  return text.split(/[\s'"`;|&<>()=,]+/).filter((w) => w !== '' && !run(w) && !/[$*?{}\\\x01\x02]/.test(w) && w.length <= PATH_MAX)
    .slice(0, MAX_WORDS).map((w) => resolvePath(cwd, w.replace(/^~(?=\/|$)/, home)))
}

/** The patterns of the work tree `top`, read once per call. */
function patternsOf(top, cache) {
  if (!cache.has(top)) {
    const read = readDefaultRelease(top)
    cache.set(top, read.error || !Array.isArray(read.editToolOnly) ? DEFAULTS : read.editToolOnly)
  }
  return cache.get(top)
}

/** The scripted-writes guard (see the top of this file). */
export function scriptedWrite({ command, cwd, logs, parser }) {
  if (typeof command !== 'string') return null
  const cmds = attempt(() => commandsOf(parser, command))
  const targets = (logs ? attempt(() => logs.writeTargets(command, cwd)) : null) ?? ['unknown']
  const paths = targets.filter((one) => one !== 'unknown')
  if (cmds !== null) {
    paths.push(...gitPaths(cmds, cwd).filter((path) => !/[\x01\x02]/.test(path)))
    for (const code of inlineCodes(cmds)) if (WRITE_CALL.test(code)) paths.push(...wordsOf(code, cwd))
  }
  const vague = targets.includes('unknown') && (cmds === null || !runsScript(cmds) || cmds.some((c) => c.unknown) || /[$`]|\b(xargs|cd|pushd|popd)\b/.test(command))
  if (vague) paths.push(...wordsOf(command, cwd, scriptsOf(cmds)))
  const cache = new Map()
  for (const path of new Set(paths)) {
    const real = realTarget(path)
    for (const one of real === null ? [path] : [path, real]) {
      const tree = worktreeOf(one)
      if (!tree?.story) continue
      const rel = relative(tree.top, one)
      if (rel === '' || rel.startsWith('..')) continue
      if (real === null || patternsOf(tree.top, cache).some((pattern) => matchesPath(pattern, rel))) return { key: 'edit-tool-only', text: LINE }
    }
  }
  return null
}
