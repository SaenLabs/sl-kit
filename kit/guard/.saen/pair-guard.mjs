#!/usr/bin/env node
// pair-guard.mjs: in pair mode the lead does not build (kit 1.8.3). The rules both guards load.
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's files beside it: approvals-guard.mjs (which loads this file and runs decidePair
// in its worker), approvals-git.mjs, logs-guard.mjs and session-roles.mjs; the words of a text come from
// command-guard.mjs's reader. Importing it runs nothing.
// A MISTAKE GUARD, NOT A SECURITY BOUNDARY: a script file, a value no reader can see or a tool with no hook gets past.
//
// THE MODE AND THE ROLE are those of the repo whose .saen/ holds this file (the session's project root), whatever the
// hook's cwd; a git command is also judged in the repo it acts on. `single` refuses nothing; a mode that cannot be read
// is refused as `pair` is, in every session. "Outside the worker": the lead, a session with no role, and every session
// while SESSION-ACTIVE.md is missing or in error.
//   agent      outside the worker an Agent or Task start passes only with the stage plan, research, stories or
//              design-attack (read as agent-runs.mjs reads it) or the type Explore, Plan or claude-code-guide; never
//              with an `isolation` or as a story start (startTargets). Workflow and EnterWorktree never pass.
//   worktree   outside the worker, gate points (a) and (b) of approvals-guard.mjs; a commit whose every path is under
//              docs/epics/ passes.
//   heavy run  outside the worker: the runs in HEAVY of a .saen/ folder's scripts, a match of a broker.commands entry
//              or of a command in the settings' CHECKS (package.json scripts are followed on both sides).
//   session    in every session: a `claude` command that opens a session, also through tmux, screen or script.
//   file       in every session: a write to the main worktree's SESSION-ACTIVE.md, its removal or that of a folder
//              above it, a link to it, and git commands there that stash, clean, add, remove or restore it. A target
//              that cannot be known counts when the text holds SESSION-ACTIVE. Of sessions.mjs, show and pointer pass,
//              and claim and release as mayRun says; any other form is refused.
// All but `file` take SAEN_GUARD_OVERRIDE=<reason>, logged with the pattern `pair <rule>`. A text over 64 KiB is not
// read: it is refused when it holds a word of a rule.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { classify, globals } from './approvals-git.mjs'
import * as gate from './approvals-guard.mjs'

const { KIT_TOP } = gate
const ACTIVE = 'docs/epics/SESSION-ACTIVE.md'
/** The fixed lines (docs/workflow/sessions.md quotes them); `who` says why this session is not the worker. */
export const LINES = Object.freeze({
  agent: (who) => 'agent-start-guard: in pair mode build, merge, review and fix agents start in the worker session; ' +
    `${who}. Hand the work to the worker (docs/workflow/sessions.md).`,
  worktree: (who) => `command-guard: in pair mode story branches and worktrees are made in the worker session; ${who}.`,
  'heavy run': (who) => `command-guard: in pair mode heavy runs go in the worker session; ${who}.`,
  session: () => 'command-guard: in pair mode sessions are opened by the owner.',
  file: () => `command-guard: in pair mode ${ACTIVE} is written by node .saen/sessions.mjs only`,
})

/** agent-runs.mjs's stages, `Stage:` line and types with a stage of their own (a test compares them). */
export const STAGES = Object.freeze([
  'research', 'stories', 'design-attack', 'tests', 'build', 'merge', 'checks', 'walk', 'security-review',
  'final-review', 'fix', 'fix-review', 'other', 'plan', 'batch-check', 'final', 'release',
])
const STAGE_LINE = /^[ \t]*Stage:[ \t]*([A-Za-z][A-Za-z-]*)[ \t]*\r?$/gim
const BUILD_TYPE = /^(?:.*:)?sl-(builder|reviewer|walker|merger)$/
const LEAD_STAGES = new Set(['plan', 'research', 'stories', 'design-attack'])
const LEAD_TYPES = new Set(['Explore', 'Plan', 'claude-code-guide'])

const MAX_TEXT = 64 * 1024
const MAX_DEPTH = 20
const RUNNER = /(?<![\w-])(broker|full-check|local-gate|parallel-suite|nightly|rerun)\.mjs/
const SESSIONS = /(?<![\w-])sessions\.mjs/
const OPENS = /(?:^|[\s;&|(])claude(?:$|[\s;&|)])/
const RUNTIME = /^(node|nodejs|bun|deno|tsx)$/
const RUNTIME_VALUE = /^(-r|--require|--import|--loader|--experimental-loader|-C|--conditions|--env-file)$/
const NOT_A_RUN = /^(-c|--check|-e|-p|-pe|--eval|--print)$/
const INLINE = /^(node|nodejs|bun|deno|(python|pypy|perl|ruby)[0-9.]*)$/
/** What makes a run of a kit script heavy: its first word, or any run at all (null). */
const HEAVY = { broker: 'run', 'full-check': 'start', 'local-gate': 'verify', nightly: 'run', 'parallel-suite': null,
  rerun: null }
/** Programs that start another one from their words. */
const CARRIERS = new Set('tmux screen script flock watch unbuffer systemd-run caffeinate find'.split(' '))
const CARRIED = new Set(('claude claude-code node nodejs bun bunx deno tsx npx npm pnpm pnpx yarn env nohup setsid ' +
  'timeout exec sh bash zsh dash ksh').split(' '))
const CARRIER_VALUE = { tmux: /^-[stncLSfxye]$/, screen: /^-[StcLhep]$/ }
const CLAUDE = /^claude(-code)?(@.*)?$/
/** claude's sub-commands that open no session, and the flags that only print. */
const CLAUDE_OTHER = new Set(('--version -v --help -h mcp config doctor update upgrade install auth auto-mode plugin ' +
  'plugins setup-token logs stop kill rm purge import gateway accept-program').split(' '))
/** The settings' commands that are checks, and the programs and verbs in their texts that are not. */
const CHECKS = ['verifyPr', 'verifyCommit', 'verifyChanged', 'lint', 'typecheck', 'testGroups', 'testGroup']
const LIGHT = new Set(('git cd echo printf export set test [ true false exit mkdir rm cp mv cat grep ls sleep wait ' +
  'read xargs env find sort sh bash source .').split(' '))
const INSTALL = /^(ci|install|i)$/
const REMOVES = new Set('rm rmdir unlink shred mv ln'.split(' '))
const TO_FOLDER = new Set('cp mv ln install rsync scp'.split(' '))
const NAMES_PATHS = new Set('add stage rm mv checkout restore'.split(' '))

const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const realOf = (path) => attempt(() => realpathSync(path))
const isFolder = (path) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true

// ── the role file's place, read from the files alone (no process) ────────────

/** A path with its links followed as far as they exist. */
function realUp(path) {
  for (let head = path, tail = ''; ; tail = join(basename(head), tail), head = dirname(head)) {
    const real = realOf(head)
    if (real !== null) return tail === '' ? real : join(real, tail)
    if (dirname(head) === head) return path
  }
}

/** The work tree a folder is in: { top, main } (main: the repo's main worktree, or null), or null. */
function treeOf(dir) {
  for (let at = realUp(dir); ; at = dirname(at)) {
    const dot = join(at, '.git')
    if (attempt(() => isFolder(dot))) return { top: at, main: at }
    const named = /^gitdir: (.+)$/m.exec(attempt(() => readFileSync(dot, 'utf8'), ''))?.[1]
    if (named) {
      const own = resolve(at, named)
      const common = attempt(() => resolve(own, readFileSync(join(own, 'commondir'), 'utf8').trim()))
      return { top: at, main: common === null ? at : basename(common) === '.git' ? realOf(dirname(common)) : null }
    }
    if (dirname(at) === at) return null
  }
}

const lower = process.platform === 'darwin' || process.platform === 'win32'
const fold = (path) => (lower ? path.toLowerCase() : path)
/** True when one part of a glob fits a name; one of over 4 stars is taken to fit, so no pattern is slow. */
function globFits(part, name) {
  const stars = part.replace(/\*+/g, '*')
  if (stars.split('*').length > 5) return true
  const one = (c) => (c === '*' ? '.*' : c === '?' || c.length > 1 ? '.' : `\\${c}`)
  return new RegExp(`^${stars.replace(/\[[^\]]*\]|[.*+?^${}()|[\]\\]/g, one)}$`).test(name)
}

/** The main worktrees whose role file a text touches: `roots`, filled by the functions here. */
function fileRule(cwd) {
  const mains = [...new Set([treeOf(KIT_TOP)?.main, treeOf(cwd)?.main].filter(Boolean))]
  const roots = new Set()
  return {
    roots,
    /** A target nobody can know, in a text that holds SESSION-ACTIVE. */
    unknown: () => mains.forEach((main) => roots.add(main)),
    /** A path that is written: the role file itself, by its name or through a link. */
    written: (path) => {
      for (const real of [realUp(path), join(realUp(dirname(path)), basename(path))]) {
        if (!fold(real).endsWith(fold(`/${ACTIVE}`))) continue
        const root = real.slice(0, -ACTIVE.length - 1)
        if (isFolder(join(root, '.git'))) roots.add(root)
      }
    },
    /** A path (a glob when `glob`) that is removed or named: the role file or a folder above it. */
    reached: (path, glob = false) => {
      for (const main of mains) {
        const file = fold(join(main, ACTIVE))
        const [want, parts] = [file.split('/'), fold(path).split('/')]
        const fits = glob
          ? parts.length <= want.length && parts.every((part, n) => globFits(part, want[n]))
          : [realUp(path), path].some((p) => `${file}/`.startsWith(fold(p === '/' ? p : `${p}/`)))
        if (fits) roots.add(main)
      }
    },
  }
}

// ── the command guard's part: what a text may break, read with no process ────

/** The path a word names from `cwd`: { path, glob }, or null when it cannot be known. */
function pathOf(w, cwd, P) {
  if (w.brace || w.value.includes(P.VAR) || w.value.includes(P.OUT)) return null
  const value = w.value.replace(/^~(?=\/|$)/, process.env.HOME ?? '~')
  if (value === '' || (!value.startsWith('/') && cwd === null)) return null
  return { path: resolve(cwd ?? '/', value), glob: w.glob && /[*?[]/.test(w.raw) }
}

/** rm, mv and ln of the role file or a folder above it, and a copy into its folder under its name. */
function removals(words, at, cwd, file, holds, P) {
  const name = P.programName(words[at])
  if (!REMOVES.has(name) && !TO_FOLDER.has(name)) return
  const paths = words.slice(at + 1).filter((w) => !w.value.startsWith('-')).map((w) => pathOf(w, cwd, P))
  const sources = TO_FOLDER.has(name) && paths.length > 1 ? paths.slice(0, -1) : paths
  if (holds && paths.includes(null)) file.unknown()
  const gone = REMOVES.has(name) && (name !== 'ln' || holds) ? sources : []
  for (const one of gone) if (one) file.reached(one.path, one.glob)
  const dest = TO_FOLDER.has(name) ? paths.at(-1) : null
  if (dest && isFolder(dest.path)) for (const one of sources) if (one) file.written(join(dest.path, basename(one.path)))
}

/** The folder a git command acts in, after each -C, or null when it cannot be known. */
function dirOf({ args, cwd }) {
  const before = globals(args)
  return before.unreadable || cwd === null ? null : before.dirs.reduce((from, d) => resolve(from, d), cwd)
}

/** The git commands that take the role file away, bring an old one back or commit it, in the main worktree. */
function gitOnFile({ args, words, cwd }, file, holds, P) {
  const dir = dirOf({ args, cwd })
  if (dir === null) return holds ? file.unknown() : undefined
  const tree = treeOf(dir)
  if (tree === null || tree.main !== tree.top) return
  const [{ value: verb } = {}, ...rest] = args.slice(globals(args).i)
  const whole = () => file.roots.add(tree.top)
  if (verb === 'clean') return whole()
  if (verb === 'stash' && /^(-.*|push|save)?$/s.test(rest[0]?.value ?? '')) {
    for (let n = 0; n < rest.length && rest[n].value !== '--'; n++) {
      const v = rest[n].value
      if (/^(-[^-]*m|--message)$/.test(v) && !/^-[^m]*[ua]/.test(v)) n++
      else if (/^-[^-m]*[ua]|^--(i|a)/.test(v)) return whole() // --include-untracked, --all and their short forms
    }
  }
  if (!NAMES_PATHS.has(verb) || classify(args)?.create) return
  const from = words.length - rest.length
  let named = 0
  let after = false
  rest.forEach((a, n) => {
    if (!after && a.value === '--') after = true
    else if (after || !a.value.startsWith('-')) {
      named++
      if (/^:(?![!^])/.test(a.value)) return whole() // :/ and :(top): from the top folder
      const one = pathOf(words[from + n], dir, P)
      if (one) file.reached(one.path, one.glob)
      else if (holds) file.unknown()
    }
  })
  const every = () => rest.some((a) => /^(-[a-zA-Z]*A[a-zA-Z]*|--al?l?|--no-ignore-r.*)$/.test(a.value))
  if (/^(add|stage)$/.test(verb) && named === 0 && every()) whole()
}

/** A run of a kit script in a .saen/ folder: { name, args (the words after it) }, or null. */
function kitScript(words, at, cwd, P) {
  let k = at
  if (RUNTIME.test(P.programName(words[at]))) {
    for (k = at + 1; k < words.length; k++) {
      const v = words[k].value
      if (NOT_A_RUN.test(v)) return null
      if (RUNTIME_VALUE.test(v)) k++
      else if (!v.startsWith('-') && v !== 'run') break
    }
  }
  const name = words[k] && /^([a-z-]+)\.mjs$/.exec(P.programName(words[k]))?.[1]
  if (!name || (name !== 'sessions' && !Object.hasOwn(HEAVY, name))) return null
  const path = pathOf(words[k], cwd, P)
  const inKit = (file) => basename(dirname(file)) === '.saen'
  return path === null || inKit(path.path) || inKit(realUp(path.path)) ? { name, args: words.slice(k + 1) } : null
}

/** True when the words from `at` begin with the pattern; the program may be named by its path, and `npm t` is test. */
const startsWith = (words, at, pattern) => pattern.every((p, n) => {
  const v = words[at + n]?.value ?? ''
  const other = n === 0 ? v.slice(v.lastIndexOf('/') + 1) : n === 1 && pattern[0] === 'npm' && v === 't' ? 'test' : v
  return [v, other].some((one) => (p.endsWith('*') ? one.startsWith(p.slice(0, -1)) : one === p))
})
const scanOf = (cwd, each, holds = () => true) =>
  ({ table: [], found: [], scripts: [], cwd, budget: { work: 0 }, strictCd: true, each, holds })

/** The first words of every heavy command the settings name: broker.commands, and the texts of CHECKS. */
async function heavyPatterns(P, lease) {
  if (lease === null) return []
  const table = (await lease.brokerTable(() => true, { ...lease.SYSTEM, cwd: () => KIT_TOP })) ?? []
  const patterns = table.map((entry) => entry.words)
  const commands = attempt(() => JSON.parse(readFileSync(join(KIT_TOP, '.saen', 'process.json'), 'utf8')).commands)
  for (const text of CHECKS.map((key) => commands?.[key]).filter((t) => typeof t === 'string')) {
    const scan = scanOf(resolve(KIT_TOP), ({ words, at }) => {
      const name = P.programName(words[at])
      const rest = words.slice(at)
      const end = rest.findIndex((w) => !P.isLiteral(w))
      const known = (end < 0 ? rest : rest.slice(0, end)).map((w) => w.value)
      if (LIGHT.has(name) || INSTALL.test(known[1]) || known.length < (CARRIED.has(name) ? 2 : 1)) return
      if (RUNTIME.test(name) && /(^|\/)\.saen\/[\w-]+\.mjs$/.test(known[1])) return // ruled on by name
      patterns.push([known[0].slice(known[0].lastIndexOf('/') + 1), ...known.slice(1)])
    })
    try {
      P.brokerList(new P.Reader(text, 0, scan.budget).list(), null, scan)
      await P.brokerScripts(scan, lease)
    } catch (error) {
      if (!(error instanceof P.Refusal)) throw error // a text the reader cannot read names no pattern
    }
  }
  return patterns
}

/** The function that reads each simple command of a text into `found` and `file`. */
function reader({ found, file, patterns, holds, named, gated, P }) {
  let depth = 0
  const isXargs = (w) => P.programName(w) === 'xargs'
  const says = (text) => SESSIONS.test(P.plain(text))
  const other = () => named && found.sessions.push({ other: true })
  const inner = (words, override) => {
    if (depth >= MAX_DEPTH) return (found.unreadable = true)
    depth++
    P.brokerCommand(words, [], null, each.scan, override)
    depth--
  }
  /** tmux new 'claude -p x', flock <file> node ..., find -exec node ... */
  const carried = (words, at, name, override) => {
    let k = name === 'find' ? words.findIndex((w, n) => n > at && /^-(exec|ok)(dir)?$/.test(w.value)) : at
    for (k = k < 0 ? words.length : k + 1; k < words.length; k++) {
      if (CARRIER_VALUE[name]?.test(words[k].value)) k++
      else if (/\s/.test(words[k].value)) P.brokerText(words[k].value, null, each.scan)
      else if (CARRIED.has(P.programName(words[k]))) return inner(words.slice(k), override)
    }
  }
  const each = ({ words, at, override, redirects, cwd }) => {
    const name = P.programName(words[at])
    const args = words.slice(at + 1)
    const before = (test) => words.slice(0, at).some(test)
    if (!P.isLiteral(words[at]) && gated) found.unreadable = true
    if (!each.scripts) removals(words, at, cwd, file, holds, P)
    if (name === 'git' && !each.scripts) {
      const literal = args.map((w) => ({ value: w.value, literal: P.isLiteral(w) }))
      found.gits.push({ cwd, override, xargs: before(isXargs), args: literal })
      gitOnFile({ args: literal, words, cwd }, file, holds, P)
    }
    if (CLAUDE.test(name) && !(args[0] && P.isLiteral(args[0]) && CLAUDE_OTHER.has(args[0].value))) {
      const asks = (w, n) => P.programName(w) === 'command' && /^-[vV]/.test(words[n + 1].value) // command -v claude
      if (!before(asks)) found.opens.push({ override })
    }
    const script = kitScript(words, at, cwd, P)
    if (script?.name === 'sessions') {
      if (before(isXargs)) other()
      else found.sessions.push({ cwd, args: script.args.map((w) => (P.isLiteral(w) ? w.value : null)) })
    } else if (script) {
      const [want, first] = [HEAVY[script.name], script.args[0]]
      if (want === null || (first && (!P.isLiteral(first) || first.value === want))) found.heavy.push({ override })
      const end = script.name === 'broker' ? script.args.findIndex((w) => w.value === '--') : -1
      if (end >= 0) inner(script.args.slice(end + 1), override)
    }
    if (patterns.some((p) => startsWith(words, at, p))) found.heavy.push({ override })
    if (INLINE.test(name)) { // a program in the words or a heredoc that names sessions.mjs
      const texts = args.map((w) => w.value).filter((v) => /[\s()'"`]/.test(v))
      if ([...texts, ...redirects.map((r) => r.heredoc?.body ?? '')].some(says)) other()
    }
    if (P.SHELLS.has(name) && args.every((w) => /^-[abd-z]*$/.test(w.value))) { // a shell whose text comes on stdin
      other()
      if (found.runner) found.unreadable = true
    }
    if (CARRIERS.has(name)) carried(words, at, name, override)
  }
  each.scripts = false // true while package.json scripts are read
  each.shellText = (text) => (says(text) && other(), true) // every text given to a shell is read
  return each
}

/** What a Bash text may break, into `found` and `file`. */
async function readText(command, cwd, found, file, P, lease, logs) {
  const texts = [P.plain(command), P.plain(P.withoutSubstitutions(command))]
  const has = (re) => texts.some((t) => re.test(t))
  const holds = has(/session-active/)
  const inKit = has(/\.saen/) || /\/\.saen(\/|$)/.test(cwd)
  const named = inKit && has(SESSIONS)
  const gated = texts.some((t) => t.includes('git') && P.GATE_WORD.test(t))
  found.runner = inKit && has(RUNNER)
  Object.assign(found, { gitEnv: has(P.OTHER_REPO_SET), anyOrder: has(P.ANY_ORDER) })
  const unread = () => {
    if (named) found.sessions.push({ other: true })
    if (gated || found.runner || has(OPENS)) found.unreadable = true
  }
  if (Buffer.byteLength(command) > MAX_TEXT) {
    if (holds) file.unknown()
    return unread()
  }
  const each = reader({ found, file, patterns: await heavyPatterns(P, lease), holds, named, gated, P })
  const scan = (each.scan = scanOf(cwd, each, each.shellText))
  try {
    const list = new P.Reader(command, 0, scan.budget).list()
    P.brokerList(list, null, scan)
    if (gated && P.gateBlind(list)) found.unreadable = true
    each.scripts = true
    if (lease !== null) await P.brokerScripts(scan, lease)
  } catch (error) {
    if (!(error instanceof P.Refusal)) throw error
    if (!each.scripts) unread() // a package.json script that can't be read is not this text's
  }
  for (const target of logs === null ? ['unknown'] : logs.writeTargets(command, cwd)) {
    if (target !== 'unknown') file.written(target)
    else if (holds) file.unknown()
  }
  if (!gated) found.gits = []
}

/** The pair rules for a command, or for a file tool's input (command undefined): null, { key } or { key, text }. */
export async function checkCommand(command, input, P, lease) {
  const cwd = typeof input.cwd === 'string' && input.cwd.startsWith('/') ? input.cwd : process.cwd()
  const found = { gits: [], opens: [], heavy: [], sessions: [], unreadable: false }
  const file = fileRule(cwd)
  if (command === undefined) {
    const path = input.tool_input?.file_path ?? input.tool_input?.notebook_path
    if (typeof path !== 'string' || !/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(input.tool_name)) return null
    file.written(resolve(cwd, path.replace(/^~(?=\/)/, process.env.HOME ?? '~')))
  } else {
    const logs = await gate.logsGuard()
    logs?.useParser(P)
    await readText(command, cwd, found, file, P, lease, logs)
  }
  const points = found.gits.map((g) => classify(g.args, g.xargs))
  const asks = found.unreadable || points.some((p) => p && (p.create || p.branch || p.unreadable))
  if (!asks && file.roots.size + found.sessions.length + found.opens.length + found.heavy.length === 0) return null
  const who = { transcriptPath: input.transcript_path ?? null, sessionId: input.session_id ?? null }
  const verdict = await gate.withLimit(gate.runWorker({ ...found, ...who, kind: 'pair', cwd, files: [...file.roots] }))
  if (verdict.slow || verdict.failed || verdict.key) return { key: verdict.slow ? 'slow' : (verdict.key ?? 'internal') }
  const lines = verdict.line ? [verdict.line] : await gate.settle(verdict, process.env.SAEN_GUARD_OVERRIDE)
  return lines ? { key: 'pair', text: lines.at(-1).replace(/^command-guard: /, '') } : null
}

// ── the verdict, in approvals-guard.mjs's worker ─────────────────────────────

/** The mode and the session's role in the repo a folder is in, read once for each folder. */
function placesOf(ctx, roles) {
  const { transcriptPath, sessionId } = ctx.request
  const session = roles.sessionOfHook({ transcript_path: transcriptPath, session_id: sessionId })
  const seen = new Map()
  const at = (dir) => seen.get(dir) ?? seen.set(dir, read(dir)).get(dir)
  const read = (dir) => {
    const inRepo = dir !== null && existsSync(dir) && treeOf(dir) !== null
    const { mode, why } = inRepo ? roles.readMode(dir) : { mode: 'single' }
    if (mode === 'single') return { mode, blocked: false }
    const { active, why: bad } = roles.activeRoles(dir)
    const role = roles.roleOf(active, session)
    const unread = bad ?? (roles.activeFile(dir).missing ? 'it is missing' : null)
    const said = (text) =>
      text.replace(`${ACTIVE} is in error: `, '').replace(ACTIVE, 'it').replace(/\p{C}/gu, '?').slice(0, 300)
    const who = unread !== null ? `${ACTIVE} cannot be read: ${said(unread)}`
      : role === 'lead' ? 'this session is the lead' : 'this session has no role'
    return { mode, why: said(why ?? ''), active, role, who, blocked: mode !== 'pair' || role !== 'worker' }
  }
  return { at, session, home: () => at(KIT_TOP) }
}

/** The refusal of a rule; a mode that cannot be read has a line that says why. */
function refusal(rule, place, override) {
  const guard = rule === 'agent' ? 'agent-start-guard' : 'command-guard'
  const unread = `${guard}: sessions.mode cannot be read (${place.why}), so this is refused as in pair mode.`
  const line = place.mode === 'pair' ? LINES[rule](place.who) : unread
  return { lines: [line], pattern: `pair ${rule}`, override }
}

/** True when a sessions.mjs command may run ("file" above). */
function mayRun(form, places, roles) {
  const home = places.home()
  const there = form.other || form.cwd === null ? home : places.at(form.cwd)
  if (home.mode === 'single' && there.mode === 'single') return true
  if (form.other) return false
  const [verb, role, ...rest] = form.args
  if (verb === 'show' || verb === 'pointer') return true
  const mainOf = (dir) => realOf(roles.mainTree(dir).path ?? '')
  const main = mainOf(KIT_TOP)
  if (home.mode !== 'pair' || main === null || form.cwd === null || main !== mainOf(form.cwd)) return false
  const held = home.role === 'lead' || home.role === role // the lead releases both roles, the worker its own
  if (verb === 'release') return rest.length === 0 && /^(lead|worker)$/.test(role) && held
  const given = {}
  for (let n = 0; n < rest.length; n++) {
    const key = rest[n]
    if (key === null || Object.hasOwn(given, key)) return false
    given[key] = key === '--replace' ? true : (rest[++n] ?? null)
  }
  const only = (...keys) => Object.keys(given).every((key) => keys.includes(key))
  if (verb !== 'claim' || places.session === null || given['--session'] !== places.session) return false
  const root = realOf(KIT_TOP)
  const { lead, formerLeads, worker } = home.active
  if (role === 'lead') return only('--session', '--replace') && root === main && worker?.id !== places.session
  if (role !== 'worker' || !only('--session', '--epic') || typeof given['--epic'] !== 'string') return false
  const was = [lead, ...formerLeads].some((one) => one?.id === places.session)
  return worker === null && !was && root !== main && root === realOf(roles.epicTree(KIT_TOP, given['--epic']) ?? '')
}

function decideCommand(ctx, places, roles) {
  const r = ctx.request
  const home = places.home()
  if (r.files.some((root) => places.at(root).mode !== 'single')) return { line: LINES.file() }
  if (r.sessions.some((form) => !mayRun(form, places, roles))) return { line: LINES.file() }
  const any = () => home.blocked || [r.cwd, ...r.gits.map(dirOf)].some((dir) => places.at(dir).blocked)
  if (r.unreadable && any()) return { key: 'unreadable' }
  const git = gate.gatePoints({ ...ctx, anyEpic: true }, {
    any,
    on: (s) => !s.noRepo && (home.blocked || places.at(s.top).blocked),
    fixed: () => null,
    judge: (s, target, override) => refusal('worktree', home.blocked ? home : places.at(s.top), override),
  })
  if (git.key) return git
  const opens = home.mode === 'single' ? [] : r.opens.map((one) => refusal('session', home, one.override))
  const heavy = home.blocked ? r.heavy.map((one) => refusal('heavy run', home, one.override)) : []
  return { refusals: [...opens, ...heavy, ...git.refusals] }
}

/** The stage of a start, as agent-runs.mjs stageOf reads it: the type's own, else the first known `Stage:` line. */
function stageOf(type, prompt) {
  const lines = typeof prompt === 'string' ? [...prompt.matchAll(STAGE_LINE)].map((m) => m[1].toLowerCase()) : []
  const stage = lines.find((one) => STAGES.includes(one)) ?? null
  const own = BUILD_TYPE.exec(type.trim().toLowerCase())?.[1]
  return own === undefined || (own === 'reviewer' && stage === 'design-attack') ? stage : own
}

function decideAgent(ctx, places) {
  const home = places.home()
  if (!home.blocked) return {}
  const { tool, toolInput: input } = ctx.request
  const type = typeof input.subagent_type === 'string' ? input.subagent_type : ''
  const listed = (tool === 'Agent' || tool === 'Task') && (input.isolation ?? null) === null &&
    (LEAD_TYPES.has(type) || LEAD_STAGES.has(stageOf(type, input.prompt)))
  const settings = listed ? gate.settingsOf(ctx, KIT_TOP) : null
  const starts = () => (settings.error ? ['?'] : gate.startTargets(ctx, settings, input))
  if (listed && starts().length === 0) return {}
  return { refusals: [refusal('agent', home)] }
}

/** The verdict of the pair rules: {}, { key }, { line } or { refusals }, as approvals-guard.mjs's decide. */
export function decidePair(ctx, roles) {
  const places = placesOf(ctx, roles)
  return ctx.request.kind === 'agent' ? decideAgent(ctx, places) : decideCommand(ctx, places, roles)
}
