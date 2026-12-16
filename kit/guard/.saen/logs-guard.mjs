#!/usr/bin/env node
// logs-guard.mjs: the session-logs scan of the command guard, and the write targets of a Bash text (kit 1.8.2).
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo. Node built-ins only; importing
// this file runs nothing. The words come from command-guard.mjs's reader: the guard hands it over with
// useParser(parser); another caller runs loadParser() first, which imports the guard as a library.
//
// A MISTAKE GUARD, NOT A SECURITY BOUNDARY: a value no reader of the text can see (`A=~/.cla; B=ude; cp f $A$B/...`),
// a script file or another tool gets past it.
//
// Exports:
//   hints(command, input, cwd, system)  { folders, vague, strong, weak, any }: what the text says about the logs.
//   scanLogs(command, input, cwd, system)  { logs: [{ writes, paths }], unreadable }: each simple command's write into
//       the logs (writes), and the paths a link may turn into a log's (paths, tested by linkedIn). unreadable: a text
//       (or a text inside it) could not be read; its plain path words are then still given as paths (review C L7).
//   toolWrite(input, cwd, system)  { writes, paths } for the Write, Edit, MultiEdit and NotebookEdit tools, or null.
//   writeTargets(text, cwd, system)  each path a Bash text writes, absolute, or 'unknown' (also for a text that can't
//       be read).
//   linkedIn(paths, folders, system)  true when a path, its links followed as far as they exist, is in a logs folder.
//   repoPaths(command)  the plain absolute paths of a text, for the repos the gate may be on in (review C L11).
//   refFiles(targets)  true when a write target is under .git/refs/remotes or is .git/packed-refs (review D M1).
//   scanFolders(command, folders, cwd, system)  { writes, paths }: the same scan for other folders (check-gate.mjs, the
//       check records: 108 review A, M1). The logs' own marks do not count; a value that can't be known counts when
//       the text names a folder's parent; any program but a reader or a copy with an operand in a folder, or at or
//       above it, writes; a text that can't be read writes when it names a folder's parent.
//
// The rules (each a review finding of 1.8.1, closed as a mistake guard):
//   - only a write counts: a redirection, tee, cp, mv, install, rsync, scp, ln (the destination), rm, rmdir, unlink,
//     shred (a folder above the logs too), mkdir, touch, truncate, chmod, chown, chgrp, sed, perl or ruby -i, dd of=,
//     sort -o, uniq's output, find -delete or -exec, xargs fed a log path, an inline program whose text writes and
//     names the logs, and any program but a reader run with the folder inside the logs (R17);
//   - the folder follows cd, pushd and popd as the shell would: `cd -` goes back, a cd to a folder that is not there,
//     after `||`, or before `&` or `|` leaves it unknown, and `( )` gives it back (C L1);
//   - a value that can't be known counts when the text names the logs' parent: a word of it resolves to the parent or
//     below, a cd went there, or a `read` is fed by a command that names a log (C L3);
//   - the text given to `sh -c`, `eval` and a heredoc to a shell is read the same way (C L4);
//   - an `ln` in a text that names the logs' parent or a memory folder is a write (C L6);
//   - paths compare in one letter case on darwin and win32 (C L8).
import { realpathSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import process from 'node:process'

export const SYSTEM = Object.freeze({ platform: process.platform, env: process.env })

let P = null
/** The guard's reader: { Reader, Refusal, cutCommands, allNested, findProgram, findShellText, programName, plain,
 * withoutSubstitutions, SHELLS, HEREDOC_SHELLS, VAR, OUT }. */
export function useParser(parser) {
  P = parser
}
/** Imports command-guard.mjs beside this file as a library and takes its reader. process.commandGuardLibrary tells it
 * to read no stdin and decide nothing; it is a property of this process, not a variable a child process inherits. */
export async function loadParser() {
  if (P !== null) return P
  process.commandGuardLibrary = true
  useParser((await import(new URL('command-guard.mjs', import.meta.url).href)).parser)
  return P
}

const PATH_MAX = 4096 // a folder or path longer than this is unknown, so each word costs at most this much (M2)
const MAX_LINKS = 64
const MAX_PATHS = 256
const MAX_REPOS = 16
const MEMORY = /\/projects\/[^/]+\/memory(\/|$)/ // the auto-memory folder beside the logs is not a log
const MEMORY_AT = /^\/[^/]+\/memory(\/|$)/

const caseless = (system) => system.platform === 'darwin' || system.platform === 'win32'
/** C L8: a path in the case it is compared in. */
export const fold = (text, system = SYSTEM) => (caseless(system) ? text.toLowerCase() : text)
const at = (path, folder, system) => {
  const [p, f] = [fold(path, system), fold(folder, system)]
  return p === f || p.startsWith(f === '/' ? '/' : `${f}/`)
}

/** The session logs' folders: ~/.claude/projects, $CLAUDE_CONFIG_DIR/projects, and the `projects` folder the transcript
 * is in (`<config>/projects/<project>/<id>.jsonl`). A transcript elsewhere names no logs folder: its grandparent could be
 * any folder (/tmp), and every command under it would count as a write to the logs. */
export function logFolders(input, system = SYSTEM) {
  const env = system.env
  const main = typeof input.transcript_path === 'string' ? input.transcript_path.replace(/\/([^/]+)\/subagents\/[^/]+$/, '/$1.jsonl') : ''
  const fromLog = /^(\/.*\/projects)\/[^/]+\/[^/]+$/.exec(main)?.[1]
  return [env.HOME && `${env.HOME}/.claude/projects`, env.CLAUDE_CONFIG_DIR && `${env.CLAUDE_CONFIG_DIR}/projects`, fromLog].filter((f) => f && f.length > 1)
}
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const parentsOf = (folders) => folders.map((f) => f.replace(/\/[^/]+$/, '')).filter((f) => f.length > 1) // '' would match all

/** True when a text names a place in the logs' folders as written; the memory exception holds per path (L1). */
function namesLogs(raw, ctx) {
  for (const mark of ctx.marks) {
    for (const m of raw.matchAll(mark)) {
      const path = raw.slice(m.index, m.index + PATH_MAX).split(/[\s'"`;|&<>()]/)[0] // M2: one path's length at most
      if (!MEMORY.test(fold(path, ctx.system)) || path.includes('..')) return true
    }
  }
  return false
}

/** A path made absolute from `from` (absolute, normalized) with `.` and `..` read, by its text alone, in one pass. */
export const resolvePath = (from, path) => {
  let out = path.startsWith('/') || from === '/' ? '' : from
  for (const s of path.split('/')) {
    if (s === '..') out = out.slice(0, Math.max(0, out.lastIndexOf('/')))
    else if (s !== '' && s !== '.') out += `/${s}`
  }
  return out || '/'
}

/** A word's value with a leading `~` or `$HOME` read. */
const homeIn = (value, raw, home) => {
  const v = value.replace(/^~(?=\/|$)/, home)
  return v.startsWith(P.VAR) && /^"?\$(HOME\b|\{HOME\})/.test(raw) ? home + v.slice(1) : v
}
const unknownIn = (v) => v.includes(P.VAR) || v.includes(P.OUT)

/** Where an absolute path is: { in } (a logs folder, its memory folders aside), { up } (the name below it on the way to
 * a logs folder: `.claude` for `~`), and { path }. Links made earlier in the text (ctx.links) are followed. */
export function placeAt(path, ctx) {
  for (const l of ctx.links) if (at(path, l.from, ctx.system)) path = l.to + path.slice(l.from.length)
  if (path.length > PATH_MAX) return { in: ctx.vague, unknown: true }
  for (const f of ctx.folders) {
    if (at(path, f, ctx.system)) return MEMORY_AT.test(fold(path.slice(f.length), ctx.system)) ? { path } : { in: true, path }
    const above = path === '/' ? '/' : `${path}/`
    if (fold(f, ctx.system).startsWith(fold(above, ctx.system))) return { up: f.slice(above.length).split('/')[0], path }
  }
  return { path }
}

/** Where a word points (see placeAt). A value that can't be known is { in } only when the text names the logs' parent
 * (ctx.vague); so is a glob, a brace or `~+`/`~-` (review C L2). */
function placeOf(value, raw, ctx, blur = false) {
  if (namesLogs(raw, ctx) || namesLogs(value, ctx)) return { in: true }
  const v = homeIn(value, raw, ctx.home)
  if (v === '') return {}
  if (blur || /^~[+-]/.test(v) || unknownIn(v) || (!v.startsWith('/') && ctx.cwd === null)) return { in: ctx.vague, unknown: true }
  return placeAt(resolvePath(ctx.cwd ?? '/', v), ctx)
}

/** C L3: true when the known start of a value (before a variable, an output or a glob) resolves to the logs' parent or
 * below it. A value known in full that resolves into a memory folder does not (13a, kit 1.9.0): a memory read beside a
 * variable target is not a write into the logs. */
function reachesParent(value, raw, ctx) {
  const v = homeIn(value, raw, ctx.home)
  const cut = v.search(/[\x01\x02*?[{]/)
  const known = cut < 0 ? v : v.slice(0, v.lastIndexOf('/', cut) + 1)
  if (known === '' || known.length > PATH_MAX || (!known.startsWith('/') && ctx.cwd === null)) return false
  const path = resolvePath(ctx.cwd ?? '/', known)
  if (cut < 0 && ctx.folders.some((f) => at(path, f, ctx.system) && MEMORY_AT.test(fold(path.slice(f.length), ctx.system)))) return false
  return ctx.parents.some((p) => at(path, p, ctx.system))
}

// R17 (M1): only a write whose target is in the logs counts; a mention or a read passes.
const LOG_READERS = new Set(['cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'ls', 'wc', 'jq', 'stat', 'file', 'du', 'diff',
  'cmp', 'uniq', 'cut', 'tr', 'nl', 'readlink', 'realpath', 'test', '[', 'echo', 'printf', 'cd', 'pwd', 'less', 'more', 'find',
  'sort', 'basename', 'dirname', 'tree', 'true', 'false', 'xxd', 'od', 'md5sum', 'sha256sum'])
const ANY_OPERAND = new Set(['rm', 'rmdir', 'unlink', 'shred', 'mkdir', 'touch', 'truncate', 'chmod', 'chown', 'chgrp', 'tee', 'mv'])
const REMOVES = new Set(['rm', 'rmdir', 'unlink', 'shred']) // a folder above the logs counts too: rm -rf ~/.claude
const TO_DEST = new Set(['cp', 'ln', 'install', 'rsync', 'scp', 'mv'])
const TAKES_VALUE = /^-(m|o|g|S|e|f|-rsh|-mode|-owner|-group|-suffix)$/ // a flag of the TO_DEST programs whose value is the next word
const IN_PLACE = { sed: /^(-[a-zA-Z]*i|--in-place)/, perl: /^-[a-zA-Z0-9]*i/, ruby: /^-[a-zA-Z]*i/ }
const INLINE = /^(node|nodejs|bun|deno|(python|pypy|perl|ruby)[0-9.]*|sh|bash|zsh|dash|ksh|fish)$/
const WRITE_WORDS = new RegExp(`\\b(${[...ANY_OPERAND, ...TO_DEST, 'dd', 'sed', 'perl', 'open'].join('|')}|write\\w*|append\\w*|unlink\\w*|rename\\w*|copy\\w*)\\b|>`, 'i')
const VAGUE = /(~|\$home|\$\{home\})\/\.claude(?![\w.-])|claude_config_dir/ // on plain() text: the logs' parent named
const FIND_WRITES = /^(-delete|-exec|-execdir|-ok|-okdir|-fprint.*|-fls)$/
const READS_LINES = new Set(['read', 'mapfile', 'readarray'])

/** The targets of a simple command: { all, removes, dest, sources } (dest: its name below matters, cp x ~/.claude/). */
function targetsOf(program, args) {
  const operands = []
  const out = { all: [], removes: [], dest: null, sources: [] }
  for (let i = 0; i < args.length; i++) {
    const v = args[i].value
    if (TO_DEST.has(program) && TAKES_VALUE.test(v)) i++
    else if (TO_DEST.has(program) && /^(-t|--target-directory)$/.test(v)) out.dest = args[++i] ?? null
    else if (TO_DEST.has(program) && /^--target-directory=/.test(v)) out.dest = { value: v.slice(v.indexOf('=') + 1), raw: args[i].raw.slice(args[i].raw.indexOf('=') + 1) }
    else if (program === 'dd' && v.startsWith('of=')) out.all.push({ value: v.slice(3), raw: args[i].raw.replace(/^[^=]*=/, '') })
    else if (program === 'sort' && /^-[bdfghiMnRrsuVcCz]*o$|^--o(u(t(p(u(t)?)?)?)?)?$/.test(v)) i + 1 < args.length && out.all.push(args[++i])
    else if (program === 'sort' && /^-[bdfghiMnRrsuVcCz]*o./.test(v)) out.all.push({ value: v.slice(v.indexOf('o') + 1), raw: '' })
    else if (program === 'sort' && /^--o[a-z]*=/.test(v) && 'output'.startsWith(v.slice(2, v.indexOf('=')))) out.all.push({ value: v.slice(v.indexOf('=') + 1), raw: '' })
    else if (program === 'uniq' && /^-[fsw]$/.test(v)) i++
    else if (v === '-' || !v.startsWith('-')) operands.push(args[i])
  }
  if (ANY_OPERAND.has(program) || (IN_PLACE[program] && args.some((a) => IN_PLACE[program].test(a.value)))) out.all.push(...operands)
  if (REMOVES.has(program)) out.removes.push(...operands)
  if (program === 'uniq' && operands.length >= 2) out.all.push(operands[1])
  if (program === 'find' && args.some((a) => FIND_WRITES.test(a.value))) out.all.push(...operands)
  if (TO_DEST.has(program) && out.dest === null && operands.length >= 2) out.dest = operands.at(-1)
  if (TO_DEST.has(program)) out.sources = out.dest === operands.at(-1) ? operands.slice(0, -1) : operands
  return out
}

/** A write target as a path: absolute, or 'unknown'. */
function targetPath(w, ctx) {
  const v = homeIn(w.value, w.raw, ctx.home)
  if (v === '' || w.brace || (w.glob && /[*?[]/.test(w.raw)) || /^~[+-]/.test(v) || unknownIn(v) || (!v.startsWith('/') && ctx.cwd === null)) return 'unknown'
  const path = resolvePath(ctx.cwd ?? '/', v)
  return path.length > PATH_MAX ? 'unknown' : (placeAt(path, ctx).path ?? path)
}

/** C L1: the folder after a cd, pushd or popd, as the shell would leave it, or null when it can't be known. */
function moveFolder(cmd, program, args, ctx) {
  let next
  if (program === 'popd') next = ctx.stack.length > 0 ? ctx.stack.pop() : null
  else {
    const to = args.find((w) => !/^-[LPe@]+$/.test(w.value))
    if (to === undefined) next = program === 'pushd' ? null : ctx.home // pushd alone swaps the top two
    else if (to.value === '-') next = ctx.prev
    else {
      const v = homeIn(to.value, to.raw, ctx.home)
      next = unknownIn(v) || (to.glob && /[*?[]/.test(to.raw)) || to.brace || (!v.startsWith('/') && ctx.cwd === null) ? null : resolvePath(ctx.cwd ?? '/', v)
      const real = next === null || next.length > PATH_MAX ? null : (placeAt(next, ctx).path ?? next) // a link made earlier
      if (real === null || !statSync(real, { throwIfNoEntry: false })?.isDirectory()) next = null // the cd would fail
    }
    if (program === 'pushd') ctx.stack.push(ctx.cwd)
  }
  ctx.prev = ctx.cwd
  // a cd that may not run in this shell (after ||, or before & or |) leaves the folder unknown
  ctx.cwd = cmd.before === '||' || cmd.pipedFrom || cmd.pipedTo || cmd.after === '&' ? null : next
  if (ctx.cwd !== null && ctx.parents.some((p) => at(ctx.cwd, p, ctx.system))) ctx.vague = true // C L3: a cd went there
}

/** C L4: a text a shell runs, read as a list of its own. `own`: a new shell, whose folder changes stay inside it. */
function inner(text, ctx, out, own) {
  if (text === P.VAR) return
  const keep = [ctx.cwd, ctx.prev, [...ctx.stack]]
  try {
    walk(new P.Reader(text, 1, ctx.budget).list(), ctx, out)
  } catch (error) {
    if (!(error instanceof P.Refusal)) throw error
    ctx.unreadable = true
  }
  if (own) [ctx.cwd, ctx.prev, ctx.stack] = keep
}

/** Each simple command of a list (and of the texts inside it): { writes, paths } into `out`; ctx.targets gets every
 * write target. */
function walk(list, ctx, out) {
  let fed = false
  const saved = []
  for (const cmd of P.cutCommands(list)) {
    for (const n of P.allNested(cmd)) {
      const keep = [ctx.cwd, ctx.prev, [...ctx.stack]]
      walk(n, ctx, out) // a substitution runs in a subshell: its cd stays there
      ;[ctx.cwd, ctx.prev, ctx.stack] = keep
    }
    const named = cmd.words.length || cmd.redirects.length ? command(cmd, ctx, out, fed) : false
    fed = (fed || named) && cmd.pipedTo
    if (cmd.after === '(') saved.push([ctx.cwd, ctx.prev, [...ctx.stack]])
    if (cmd.after === ')' && saved.length > 0) [ctx.cwd, ctx.prev, ctx.stack] = saved.pop()
  }
}

function command(cmd, ctx, out, fed) {
  const paths = []
  const { at: i } = P.findProgram(cmd.words)
  const program = cmd.words[i] ? P.programName(cmd.words[i]) : ''
  const args = cmd.words.slice(i + 1)
  const hits = (w) => {
    const p = placeOf(w.value, w.raw, ctx, Boolean(w.brace || (w.glob && /[*?[]/.test(w.raw)))) // a leading ~ alone is no glob
    if (!p.in && p.path && ctx.weak) paths.push(p.path)
    return p
  }
  const t = targetsOf(program, args)
  const cwdIn = ctx.cwd !== null && Boolean(placeOf('.', '.', ctx).in)
  const named = args.some((w) => placeOf(w.value, w.raw, ctx).in)
  if (named && cmd.pipedTo) ctx.feeds = true
  if (READS_LINES.has(program) && ctx.feeds) ctx.vague = true // C L3: `echo <log> | while read p; do cp f "$p"; done`
  const texts = [...(INLINE.test(program) ? args.map((w) => w.value) : []), ...cmd.redirects.filter((r) => r.heredoc && INLINE.test(program)).map((r) => r.heredoc.body)]
  const inlineWrites = texts.some((x) => WRITE_WORDS.test(x))
  const outs = cmd.redirects.filter((r) => r.op.includes('>') && !(/&$/.test(r.op) && /^(\d+|-)$/.test(r.target.value)))
  for (const w of [...outs.map((r) => r.target), ...t.all, ...t.removes, ...(t.dest ? [t.dest] : [])]) ctx.targets.push(targetPath(w, ctx))
  if ((inlineWrites && !P.SHELLS.has(program)) || (fed && ANY_OPERAND.has(program))) ctx.targets.push('unknown') // a shell's text is read below
  const writes = outs.some((r) => hits(r.target).in) ||
    t.all.some((w) => hits(w).in) || t.removes.some((w) => placeOf(w.value, w.raw, ctx).up !== undefined) ||
    (t.dest !== null && (() => {
      const d = hits(t.dest)
      return d.in || (d.up !== undefined && t.sources.some((s) => { const p = placeOf(s.value, s.raw, ctx); return p.unknown || (p.path ?? '').endsWith(`/${d.up}`) }))
    })()) ||
    (program === 'mv' && t.sources.some((s) => { const p = placeOf(s.value, s.raw, ctx); return p.in || p.up !== undefined })) ||
    (program === 'ln' && (ctx.vague || ctx.memory)) || // C L6
    (inlineWrites && (named || cwdIn || texts.some((x) => namesLogs(x, ctx) || VAGUE.test(P.plain(x))))) ||
    (fed && cmd.words.slice(0, i).some((w) => P.programName(w) === 'xargs') && (ANY_OPERAND.has(program) || TO_DEST.has(program) || Boolean(IN_PLACE[program]))) ||
    (cwdIn && program !== '' && !LOG_READERS.has(program)) ||
    (ctx.strict && program !== '' && !LOG_READERS.has(program) && !TO_DEST.has(program) && args.some((w) => {
      const p = placeOf(w.value, w.raw, ctx)
      return p.in || p.up !== undefined || (p.path !== undefined && ctx.parents.some((f) => fold(p.path, ctx.system) === fold(f, ctx.system)))
    }))
  if (program === 'ln' && t.dest !== null) linkTo(t, ctx)
  out.push({ writes, paths: writes ? [] : paths })
  if (/^(cd|pushd|popd)$/.test(program)) moveFolder(cmd, program, args, ctx)
  // C L4: the text a shell runs: sh -c, eval, a heredoc to a shell
  if (P.SHELLS.has(program)) {
    const found = new Set()
    P.findShellText(cmd.words, i, found, { flag: -1, seen: new Set() })
    for (const j of found) inner(cmd.words[j].value, ctx, out, true)
  }
  if (program === 'eval') inner(args.map((w) => w.value).join(' '), ctx, out, false)
  for (const r of cmd.redirects) if (r.heredoc && P.HEREDOC_SHELLS.has(program)) inner(r.heredoc.body, ctx, out, true)
  return named
}

/** L1: `ln` of the logs or a folder above them makes its link name lead there for the rest of the text. */
function linkTo(t, ctx) {
  const dest = placeOf(t.dest.value, t.dest.raw, ctx)
  for (const s of t.sources) {
    const p = placeOf(s.value, s.raw, ctx)
    if (!(p.in || p.up !== undefined) || !p.path || !dest.path) continue
    if (ctx.links.length >= MAX_LINKS) ctx.vague = true
    else ctx.links.push({ from: dest.path, to: p.path }, { from: `${dest.path}/${p.path.slice(p.path.lastIndexOf('/') + 1)}`, to: p.path })
  }
}

/** C L3: every word of a list, and the value of an assignment or `--flag=`, tested with reachesParent. */
function anyReaches(list, ctx) {
  for (const cmd of P.cutCommands(list)) {
    for (const n of P.allNested(cmd)) if (anyReaches(n, ctx)) return true
    for (const w of [...cmd.words, ...cmd.redirects.map((r) => r.target)]) {
      if (!w) continue
      const eq = /^([A-Za-z_][A-Za-z0-9_]*|-[-\w]*)\+?=/.exec(w.raw)?.[0].length
      const parts = [[w.value, w.raw]]
      if (eq !== undefined) parts.push([w.value.slice(w.value.indexOf('=') + 1), w.raw.slice(eq)])
      if (parts.some(([value, raw]) => reachesParent(value, raw, ctx))) return true
    }
  }
  return false
}

function context(folders, cwd, system, extra = {}) {
  const flags = caseless(system) ? 'gi' : 'g'
  const own = extra.strict ? [] : [/\.claude\/projects/, /CLAUDE_CONFIG_DIR/]
  const marks = [...own, ...folders.map((f) => new RegExp(escapeRe(f)))].map((m) => new RegExp(m.source, flags))
  return {
    folders, parents: parentsOf(folders), marks, system, home: system.env.HOME ?? '/', cwd, prev: null, stack: [], links: [],
    vague: false, weak: false, memory: false, feeds: false, unreadable: false, targets: [], budget: { work: 0 }, ...extra,
  }
}

/** 13a (kit 1.8.8): a path in the text that is a memory folder's, or below one, written out in full (no `..`, variable,
 * output, glob, brace or escape in it): such a mention alone does not make the text name the logs' parent. */
const MEMORY_MENTION = /[^\s'"`;|&<>()]*\/projects\/[^/\s'"`;|&<>()]+\/memory(?![^/\s'"`;|&<>()])[^\s'"`;|&<>()]*/gi
const withoutMemory = (text) => text.replace(MEMORY_MENTION, (m) => (/\.\.|[$*?[{\\]/.test(m) ? m : ' '))

/** What a text says about the logs: { folders, vague (the logs' parent named as a path), strong (the logs named), weak
 * (a word a link may turn into a log's path), any }. vague is read from the text with its plain memory paths taken out
 * (13a): a memory-folder read beside a command whose target is a variable is not a write into the logs, unless the
 * text also names the logs' parent somewhere else. */
export function hints(command, input, cwd, system = SYSTEM) {
  const folders = logFolders(input, system)
  const texts = [P.plain(command), P.plain(P.withoutSubstitutions(command))]
  const home = system.env.HOME ?? '/'
  const has = (f) => fold(command, system).includes(fold(f, system))
  const bare = withoutMemory(command)
  const bareTexts = [P.plain(bare), P.plain(P.withoutSubstitutions(bare))]
  const hasBare = (f) => fold(bare, system).includes(fold(f, system))
  const vague = [...folders, ...parentsOf(folders)].some(hasBare) || bareTexts.some((t) => VAGUE.test(t) ||
    (cwd === home && /(?:^|[\s;&|(<>=])\.claude(?:\/|$|[\s;&|)<>])/.test(t)))
  const strong = folders.some(has) || texts.some((t) => /\.claude\/projects|claude_config_dir/.test(t))
  const weak = texts.some((t) => /projects|\.jsonl/.test(t))
  return { folders, vague, strong, weak, any: vague || strong || weak }
}

/** The logs scan of a Bash text (see the top of this file). `list`: the text already read, or undefined when it could
 * not be read. */
export function scanLogs(command, list, input, cwd, system = SYSTEM) {
  const h = hints(command, input, cwd, system)
  const out = []
  if (!h.any) return { logs: out, unreadable: false }
  const ctx = context(h.folders, cwd, system, { vague: h.vague, weak: h.weak, memory: MEMORY.test(fold(command, system)) })
  if (list !== undefined) {
    try {
      if (!ctx.vague && anyReaches(list, ctx)) ctx.vague = true
      walk(list, ctx, out)
    } catch (error) {
      if (!(error instanceof P.Refusal)) throw error
      ctx.unreadable = true
    }
  }
  const unreadable = list === undefined || ctx.unreadable
  if (unreadable) out.push({ writes: false, paths: plainPaths(command, ctx) }) // C L7
  return { logs: out, unreadable, strong: h.strong }
}

/** C L7: each plain word of a text that looks like a path, absolute, unless the text alone puts it in the logs or
 * their parent (those are judged by the text's own rules): a link may still lead it there. */
function plainPaths(command, ctx) {
  const paths = new Set()
  for (const raw of command.split(/[\s;|&<>()`'"]+/)) {
    if (paths.size >= MAX_PATHS) break
    const word = raw.replace(/^[A-Za-z_][A-Za-z0-9_]*=/, '')
    if (!word.includes('/') || /[$*?[{\\]/.test(word) || word.length > PATH_MAX) continue
    const v = word.replace(/^~(?=\/)/, ctx.home)
    if (!v.startsWith('/') && ctx.cwd === null) continue
    const path = resolvePath(ctx.cwd ?? '/', v)
    if (!ctx.parents.some((p) => at(path, p, ctx.system))) paths.add(path)
  }
  return [...paths]
}

/** The Write, Edit, MultiEdit and NotebookEdit tools: { writes, paths } for the path they write, or null. */
export function toolWrite(input, cwd, system = SYSTEM) {
  const args = input.tool_input
  const path = args?.file_path ?? args?.notebook_path
  if (typeof path !== 'string') return null
  const ctx = context(logFolders(input, system), cwd, system)
  const abs = resolvePath(cwd, path)
  const names = namesLogs(abs, ctx) || Boolean(placeAt(abs, ctx).in)
  if (!names && !/projects|\.jsonl/i.test(abs)) return null
  return { writes: names, paths: names ? [] : [abs] } // a link: linkedIn
}

/** Each path a Bash text writes (see the top of this file), absolute or 'unknown'. */
export function writeTargets(text, cwd, system = SYSTEM) {
  const ctx = context([], cwd, system)
  try {
    walk(new P.Reader(text, 0, ctx.budget).list(), ctx, [])
  } catch (error) {
    if (!(error instanceof P.Refusal)) throw error
    return ['unknown']
  }
  if (ctx.unreadable) ctx.targets.push('unknown')
  return [...new Set(ctx.targets)]
}

/** The scan of a Bash text for other folders than the logs (see the top of this file): { writes, paths }. */
export function scanFolders(command, folders, cwd, system = SYSTEM) {
  const ctx = context(folders, cwd, system, { strict: true, weak: true })
  const names = (text) => ctx.parents.some((f) => fold(text, system).includes(fold(f, system)))
  ctx.vague = names(command) || (cwd !== null && ctx.parents.some((f) => at(cwd, f, system)))
  const out = []
  try {
    const list = new P.Reader(command, 0, ctx.budget).list()
    if (!ctx.vague && anyReaches(list, ctx)) ctx.vague = true
    walk(list, ctx, out)
  } catch (error) {
    if (!(error instanceof P.Refusal)) throw error
    ctx.unreadable = true
  }
  if (ctx.unreadable) return { writes: ctx.vague, paths: plainPaths(command, { ...ctx, parents: [] }) }
  const paths = [...out.flatMap((o) => o.paths), ...ctx.targets.filter((t) => t !== 'unknown')]
  return { writes: out.some((o) => o.writes) || (ctx.vague && ctx.targets.includes('unknown')), paths }
}

/** Review D M1: a write target under .git/refs/remotes, or .git/packed-refs. */
export const refFiles = (targets) => targets.some((t) => /\/\.git\/(refs\/remotes(\/|$)|packed-refs$)/.test(t))

/** C L11: the plain absolute paths of a text (also after `NAME=`), for the repos the gate may be on in. */
export function repoPaths(command) {
  const found = new Set()
  for (const m of command.matchAll(/(?:^|[\s=:'"(])(\/[A-Za-z0-9._/@+-]*)/g)) {
    if (found.size >= MAX_REPOS) break
    if (m[1].length <= PATH_MAX) found.add(resolvePath('/', m[1]))
  }
  return [...found]
}

function realOf(path) {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

/** L1: true when a path, its links followed as far as they exist, is in a logs folder (its memory folders aside). The
 * roots are found once and each path once (M2). C L8: in one letter case on darwin and win32. */
export function linkedIn(all = [], folders = [], system = SYSTEM) {
  const paths = [...new Set(all)]
  if (paths.length === 0) return false
  const roots = [...new Set(folders.flatMap((f) => [f, realOf(f)]).filter(Boolean))]
  const realUp = (p) => {
    for (let head = p, tail = ''; ; tail = join(basename(head), tail), head = dirname(head)) {
      const real = realOf(head)
      if (real !== null) return join(real, tail)
      if (dirname(head) === head) return p
    }
  }
  return paths.some((path) => {
    const real = realUp(path)
    return roots.some((f) => at(real, f, system) && !MEMORY_AT.test(fold(real.slice(f.length), system)))
  })
}
