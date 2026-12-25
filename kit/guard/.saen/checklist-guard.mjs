#!/usr/bin/env node
// checklist-guard.mjs: the release checklist folder is written only by its command (kit 1.9.8, story 119.5).
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo. Node built-ins only; importing
// this file runs nothing. command-guard.mjs loads it through approvals-guard.mjs kitModule (missing while the kit lock
// lists it: the internal refusal) and makes one call, guardWrites({ command, input, logs, parser, helper }): logs is
// logs-guard.mjs (its reader set), parser the guard's reader, helper approvals-guard.mjs (kitModule, kitListed). It
// runs, in order, checklistWrite here, scripted-writes.mjs scriptedWrite and push-rules.mjs wipPush (each loaded
// through helper.kitModule, one load and one call each; missing while the kit lock beside this file lists it, or that
// lock cannot be read: { key: 'internal' }; read with no git, as command-guard.mjs reads it for this file), and
// gives the first refusal, { key, text }, or null. (The guard's line caps leave command-guard.mjs room for one line.)
//
// A MISTAKE GUARD, NOT A SECURITY BOUNDARY (design attack M3): a script file, a value no reader of the text can see or
// another tool gets past it, and the checklist's chain holds no secret, so a slip is refused or found, not made
// impossible.
//
// THE FOLDER (design attack H1): `docs/releases/checks/` of any repo (release-checks-file.mjs ROOT), and nothing else
// under docs/releases/: the release report docs/releases/<v>.md and a docs/releases/<slug>/HANDOFF.md are not this
// guard's. A path is judged as written and with its links followed (a link to a file not there yet too, a linked
// folder above it too); a chain of more than MAX_LINKS links is judged in the folder.
//
// checklistWrite({ command, input, cwd, logs, parser }) -> { key: 'checklist', text } or null:
//   - Write, Edit, MultiEdit or NotebookEdit (no command): its file_path or notebook_path in the folder.
//   - A Bash text whose every simple command is `node <...>/.saen/release-checks.mjs <args>` with no redirect: null.
//   - Else refused: a Bash text with a write target (logs-guard.mjs writeTargets: a redirect, tee, cp, mv, rm, sed -i,
//     perl -i, truncate, ln, dd, install, ...) or a `git checkout` or `git restore` operand in the folder; an rm, rmdir,
//     unlink, shred or mv of a folder above an existing checklist folder; and, when the text names `releases` and
//     `checks` (in any case, quotes and backslashes taken out): a target or git operand that cannot be known (a variable,
//     a cd that cannot be followed, a text the reader cannot read), `ln`, or an interpreter's inline code (node -e,
//     python -c, perl -e, ruby -e, deno eval, a here-document or here-string into one) that holds a write call. A read
//     (cat, grep, git add, git log) passes. No logs scan given: every Bash text that names the folder is refused.
//
// THE CARRIED APPROVALS (kit 1.9.8, story 119.19; A2-H1, A2-M21): `docs/epics/<folder>/_evidence/approvals-carried.jsonl`
// is judged the same way, with key `carried` (no override passes it) and its own line: a write tool on that file, a Bash
// write target or git checkout or restore operand on it, and, when the text names `approvals-carried`, a target that
// cannot be known, `ln`, or inline code with a write call. `node .saen/approvals-carry.mjs write --epic <folder>` passes
// because its text names no carried path: the script writes the file itself. A folder above it removed is not refused
// (that removes approvals, it adds none). Any Bash text that holds both `approvals-carry` and `accept` (quotes and
// backslashes taken out, any case) is refused with key `carried` and ACCEPT_LINE (PR fix S-H1): accept is the owner's,
// typed in a terminal outside Claude, and `script -qec '... accept ...' <<< yes` would type it for them.
//
// THE OWN COMMAND AND GIT (PR fix F-M8), for both rules: a text whose every simple command is the rule's own command
// (`node <...>/.saen/release-checks.mjs ...`; `node <...>/.saen/approvals-carry.mjs write ...`), a `git add` of paths
// in the rule's own paths only, or a `git commit`, none with a redirect or an unknown part, passes (after the accept
// refusal). `git restore --staged <path>` with no `--worktree` and no `--source` changes only the index and is not a
// restore operand (PR fix F-L6).
//
// Shared with scripted-writes.mjs: commandsOf, inlineCodes, gitPaths, realTarget, resolvePath, runsScript, WRITE_CALL
// (gitPaths itself is unchanged: the F-L6 exemption is this guard's).
import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export const ROOT = 'docs/releases/checks' // release-checks-file.mjs ROOT
export const LINE = 'the release checklist (docs/releases/checks/) is written only by its command: node .saen/release-checks.mjs (add, none, correct, start, tick, close). No override passes this refusal.'
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const MAX_LINKS = 40
const MAX_DEPTH = 8
const caseless = () => process.platform === 'darwin' || process.platform === 'win32'
const fold = (text) => (caseless() ? text.toLowerCase() : text)
const IN_ROOT = /(?:^|\/)docs\/releases\/checks(?:\/|$)/
const IN_CARRIED = /(?:^|\/)docs\/epics\/[^/]+\/_evidence\/approvals-carried\.jsonl$/
export const CARRIED_LINE = 'the carried approvals file (docs/epics/<folder>/_evidence/approvals-carried.jsonl) is written only by its command: node .saen/approvals-carry.mjs write --epic <folder>. No override passes this refusal.'
export const ACCEPT_LINE = 'approvals-carry.mjs accept is for the owner, typed in a terminal outside Claude; a Claude command that holds approvals-carry and accept is refused. No override passes this refusal.'
/** What each write rule guards: its key, its line, its paths, the words that make a text name it, and its own command
 * (the script, and the verbs that write, for THE OWN COMMAND AND GIT). */
const GUARDED = Object.freeze({
  checklist: { key: 'checklist', text: LINE, root: IN_ROOT, named: (t) => t.includes('releases') && t.includes('checks'), script: /(?:^|\/)\.saen\/release-checks\.mjs$/, verbs: null },
  carried: { key: 'carried', text: CARRIED_LINE, root: IN_CARRIED, named: (t) => t.includes('approvals-carried'), script: /(?:^|\/)\.saen\/approvals-carry\.mjs$/, verbs: ['write'] },
})
/** True when an absolute path, as written, is in a checklist folder (or the rule's own paths). */
const inRoot = (path, root = IN_ROOT) => root.test(fold(path))
/** The text as the trigger step reads it: no quote, backslash or line continuation, in lower case. */
const plainOf = (text) => text.replaceAll('\\\n', '').replace(/['"\\]/g, '').toLowerCase()

/** A path made absolute from `from` with `.` and `..` read by its text alone (as logs-guard.mjs resolvePath). */
export const resolvePath = (from, path) => {
  let out = path.startsWith('/') || from === '/' ? '' : from
  for (const s of path.split('/')) {
    if (s === '..') out = out.slice(0, Math.max(0, out.lastIndexOf('/')))
    else if (s !== '' && s !== '.') out += `/${s}`
  }
  return out || '/'
}

const attempt = (fn) => {
  try {
    return fn()
  } catch {
    return null
  }
}
/** The path with its folders' links followed as far as they exist (the rest kept as written). */
function realUp(path) {
  for (let head = path, tail = ''; ; tail = tail ? join(basename(head), tail) : basename(head), head = dirname(head)) {
    const real = attempt(() => realpathSync(head))
    if (real !== null) return tail ? join(real, tail) : real
    if (dirname(head) === head) return path
  }
}
/** Where a path leads: its own links followed (a link to a file not there yet too), then its folders'. null: a chain of
 * links too long to follow. */
export function realTarget(path) {
  for (let n = 0; n < MAX_LINKS; n++) {
    const up = realUp(dirname(path))
    const here = join(up, basename(path))
    const stat = attempt(() => lstatSync(here))
    if (!stat?.isSymbolicLink()) return here
    const to = attempt(() => readlinkSync(here))
    if (to === null) return null
    path = resolve(dirname(here), to)
  }
  return null
}
/** True when the path, as written or with its links followed, is in a checklist folder (or the rule's own paths). */
const lands = (path, root = IN_ROOT) => {
  if (inRoot(path, root)) return true
  const real = realTarget(path)
  return real === null || inRoot(real, root)
}

// ── the commands of a text, read with command-guard.mjs's reader ────────────────

/** Each simple command of a text, the texts a shell runs inside it too: [{ program, args, redirects }]. Throws the
 * reader's Refusal when the text cannot be read. */
export function commandsOf(P, text, depth = 0, budget = { work: 0 }, out = []) {
  if (depth > MAX_DEPTH) throw new P.Refusal('unreadable')
  walk(P, new P.Reader(text, depth, budget).list(), depth, budget, out)
  return out
}
function walk(P, list, depth, budget, out) {
  const inner = (text) => (text.includes(P.VAR) || text.includes(P.OUT) ? out.push({ program: '', args: [], redirects: [], unknown: true }) : commandsOf(P, text, depth + 1, budget, out))
  for (const cmd of P.cutCommands(list)) {
    for (const n of P.allNested(cmd)) walk(P, n, depth, budget, out)
    if (cmd.words.length === 0 && cmd.redirects.length === 0) continue
    const { at } = P.findProgram(cmd.words)
    const program = cmd.words[at] ? P.programName(cmd.words[at]) : ''
    const args = cmd.words.slice(at + 1)
    out.push({ program, args, redirects: cmd.redirects })
    if (P.SHELLS.has(program)) {
      const found = new Set()
      P.findShellText(cmd.words, at, found, { flag: -1, seen: new Set() })
      for (const j of found) inner(cmd.words[j].value)
    }
    if (program === 'eval') inner(args.map((w) => w.value).join(' '))
    for (const r of cmd.redirects) if (r.heredoc && P.HEREDOC_SHELLS.has(program)) inner(r.heredoc.body)
  }
}

const INLINE = [
  [/^(node|nodejs|bun)$/, /^(-e|-p|-pe|--eval|--print)$/, /^--(eval|print)=/],
  [/^(python|pypy)[0-9.]*$/, /^-[bBdEiIOPqsSuvx]*c$/, /^-[bBdEiIOPqsSuvx]*c./],
  [/^(perl|ruby)[0-9.]*$/, /^-[nplaws0-9i]*[eE]$/, /^-[nplaws0-9i]*[eE]./],
]
const INTERPRETER = /^(node|nodejs|bun|deno|(python|pypy|perl|ruby)[0-9.]*)$/
/** A write call in an inline program's code. */
export const WRITE_CALL = /write|append|copy|rename|unlink|\brm|truncate|symlink|\blink|mkdir|chmod|\bcp|open\s*\(|shutil|remove|replace|move|>/i
/** The code an interpreter runs inline: after -e, -c, --eval or deno eval, or fed by a here-document or here-string. */
export function inlineCodes(cmds) {
  const codes = []
  for (const { program, args, redirects } of cmds) {
    if (!INTERPRETER.test(program)) continue
    for (const r of redirects) if (r.heredoc) codes.push(r.heredoc.body)
    for (const r of redirects) if (r.op === '<<<' && r.target) codes.push(r.target.value)
    if (program === 'deno') {
      if (args[0]?.value === 'eval') codes.push(...args.slice(1).filter((w) => !w.value.startsWith('-')).map((w) => w.value).slice(0, 1))
      continue
    }
    const [, flag, glued] = INLINE.find(([name]) => name.test(program)) ?? []
    if (!flag) continue
    for (let j = 0; j < args.length; j++) {
      const v = args[j].value
      if (flag.test(v) && args[j + 1]) codes.push(args[++j].value)
      else if (glued.test(v)) codes.push(v.replace(/^--(eval|print)=|^-[a-zA-Z0-9]*[ceE]/, ''))
    }
  }
  return codes
}
/** True for an interpreter that runs a script file (no inline code): logs-guard.mjs counts its arguments as inline
 * text, so a write word in a file name makes a target it cannot know. */
export const runsScript = (cmds) => cmds.some((c) => INTERPRETER.test(c.program) && inlineCodes([c]).length === 0)

/** The operands of each `git checkout` or `git restore` ([] when none), absolute from the folder `-C` names, else cwd. */
export function gitPaths(cmds, cwd) {
  const paths = []
  for (const { program, args } of cmds) {
    if (program !== 'git') continue
    let dir = cwd
    let j = 0
    for (; j < args.length && args[j].value.startsWith('-'); j++) {
      if (args[j].value === '-C' && args[j + 1]) dir = resolvePath(dir, args[++j].value)
      else if (/^(-c|--git-dir|--work-tree|--namespace)$/.test(args[j].value)) j++
    }
    if (!['checkout', 'restore'].includes(args[j]?.value)) continue
    paths.push(...args.slice(j + 1).filter((w) => !w.value.startsWith('-')).map((w) => resolvePath(dir, w.value)))
  }
  return paths
}

// ── the guard ────────────────────────────────────────────────────────────────

const RELEASE_CHECKS = /(?:^|\/)\.saen\/release-checks\.mjs$/
const REMOVERS = new Set(['rm', 'rmdir', 'unlink', 'shred', 'mv'])
const BELOW = [['', ROOT], ['/docs', 'releases/checks'], ['/docs/releases', 'checks']]
/** True when a removed folder holds an existing checklist folder below it. */
const above = (path) => BELOW.some(([end, rest]) => fold(path).endsWith(end) && existsSync(join(path, rest)))
const unknownIn = (P, path) => path.includes(P.VAR) || path.includes(P.OUT)

/** The git subcommand of a git command and the words after it: { sub, rest }, or null for another program. */
function gitSub({ program, args }) {
  if (program !== 'git') return null
  let j = 0
  for (; j < args.length && args[j].value.startsWith('-'); j++) if (/^(-C|-c|--git-dir|--work-tree|--namespace)$/.test(args[j].value)) j++
  return { sub: args[j]?.value, rest: args.slice(j + 1).map((w) => w.value) }
}
/** True for `git restore --staged <paths>` that leaves the work tree as it is: no --worktree, no --source (F-L6). */
function unstages(cmd) {
  const git = gitSub(cmd)
  if (git?.sub !== 'restore') return false
  const end = git.rest.indexOf('--')
  const flags = (end === -1 ? git.rest : git.rest.slice(0, end)).filter((v) => v.startsWith('-'))
  return flags.some((v) => v === '--staged' || /^-[A-Za-z]*S[A-Za-z]*$/.test(v)) && !flags.some((v) => /^--(worktree|source)/.test(v) || /^-[A-Za-z]*[Ws]/.test(v))
}
/**
 * THE OWN COMMAND AND GIT (F-M8): true when every simple command, none with a redirect or a part the reader cannot
 * know, is the rule's own command (`node <...>/.saen/<script> <verb> ...`, a writing verb where the rule names them), a
 * `git add` whose every operand (at least one, no option but `--`) is in the rule's paths, or a `git commit`; and the
 * own command is there at least once.
 */
function ownWithGit(cmds, rule, cwd) {
  const own = (c) => c.program === 'node' && rule.script.test(c.args[0]?.value ?? '') && (rule.verbs === null || rule.verbs.includes(c.args[1]?.value))
  const added = (c) => {
    const git = gitSub(c)
    if (git?.sub !== 'add') return false
    const operands = git.rest.filter((v) => v !== '--')
    return operands.length > 0 && operands.every((v) => !v.startsWith('-') && inRoot(resolvePath(cwd, v), rule.root))
  }
  return cmds.some(own) && cmds.every((c) => !c.unknown && c.redirects.length === 0 && (own(c) || added(c) || gitSub(c)?.sub === 'commit'))
}

/** The checklist guard (see the top of this file); `rule` GUARDED.carried judges the carried approvals file. */
export function checklistWrite({ command, input, cwd, logs, parser }, rule = GUARDED.checklist) {
  const refusal = () => ({ key: rule.key, text: rule.text })
  const checklist = rule === GUARDED.checklist
  if (command === undefined) {
    if (!WRITE_TOOLS.has(input?.tool_name)) return null
    const path = input?.tool_input?.file_path ?? input?.tool_input?.notebook_path
    return typeof path === 'string' && lands(resolvePath(cwd, path), rule.root) ? refusal() : null
  }
  if (typeof command !== 'string') return null
  const t = plainOf(command)
  if (!checklist && t.includes('approvals-carry') && t.includes('accept')) return { key: rule.key, text: ACCEPT_LINE } // S-H1: accept is the owner's
  const named = rule.named(t)
  let cmds = null
  try {
    cmds = commandsOf(parser, command)
  } catch {
    return named ? refusal() : null // a text the reader cannot read: doubt refuses when it names the folder
  }
  if (checklist && cmds.length > 0 && cmds.every((c) => c.program === 'node' && RELEASE_CHECKS.test(c.args[0]?.value ?? '') && c.redirects.length === 0 && !c.unknown)) return null
  if (ownWithGit(cmds, rule, cwd)) return null
  if (!logs) return named ? refusal() : null
  const targets = attempt(() => logs.writeTargets(command, cwd)) ?? ['unknown']
  if (targets.some((one) => one !== 'unknown' && lands(one, rule.root))) return refusal()
  const removed = cmds.filter((c) => REMOVERS.has(c.program)).flatMap((c) => c.args.filter((w) => !w.value.startsWith('-')).map((w) => resolvePath(cwd, w.value)))
  if (checklist && removed.some((path) => above(realTarget(path) ?? path))) return refusal()
  const restored = gitPaths(cmds.filter((c) => !unstages(c)), cwd)
  if (restored.some((path) => !unknownIn(parser, path) && lands(path, rule.root))) return refusal()
  if (!named) return null
  if (targets.includes('unknown') || cmds.some((c) => c.unknown || c.program === 'ln') || restored.some((path) => unknownIn(parser, path))) return refusal()
  if (inlineCodes(cmds).some((code) => WRITE_CALL.test(code))) return refusal()
  return null
}

const RULES = [['scripted-writes', 'scriptedWrite'], ['push-rules', 'wipPush']]
/** True when the kit lock beside this file lists `name` (no git, so a call that needs none runs none); a lock that
 * cannot be read lists every file (doubt refuses); no lock lists none. */
function lockLists(name) {
  const path = fileURLToPath(new URL('process-kit.lock.json', import.meta.url))
  if (!existsSync(path)) return false
  const lock = attempt(() => JSON.parse(readFileSync(path, 'utf8')))
  return lock === null || Object.hasOwn(lock?.files ?? {}, name)
}
/** The command guard's one call (see the top of this file). */
export async function guardWrites({ command, input, logs, parser, helper }) {
  const cwd = typeof input?.cwd === 'string' && input.cwd.startsWith('/') ? input.cwd : process.cwd()
  const ctx = { command, input, cwd, logs, parser, helper }
  const own = checklistWrite(ctx) ?? checklistWrite(ctx, GUARDED.carried) // 1.9.8 (119.19): the carried approvals file
  if (own) return own
  for (const [file, rule] of RULES) {
    const module = await helper.kitModule(`./${file}.mjs`)
    if (module === null && lockLists(`.saen/${file}.mjs`)) return { key: 'internal' }
    const found = await module?.[rule](ctx)
    if (found) return found
  }
  return null
}
