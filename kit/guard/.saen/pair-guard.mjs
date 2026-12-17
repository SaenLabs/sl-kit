#!/usr/bin/env node
// pair-guard.mjs: in pair mode the lead does not build (kit 1.8.3). The rules both guards load.
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's files beside it: approvals-guard.mjs (which loads this file and runs decidePair
// in its worker), approvals-git.mjs, logs-guard.mjs, pair-files.mjs and session-roles.mjs; the words of a text come
// from command-guard.mjs's reader. Importing it runs nothing.
// A MISTAKE GUARD, NOT A SECURITY BOUNDARY: a script file, a value no reader can see or a tool with no hook gets past.
//
// THE MODE AND THE ROLE are those of the repo whose .saen/ holds this file (the session's project root), whatever the
// hook's cwd; a git command is also judged in the repo it acts on. `single` refuses nothing; a mode that cannot be read
// is refused as `pair` is, in every session. A role counts only for a session opened in its place (roleIn): the lead in
// the main worktree, the worker in the one on its epic's integration branch. "Outside the worker": the lead, a session
// with no role, and every session while SESSION-ACTIVE.md is missing or in error.
//   agent      outside the worker an Agent or Task start passes only with the stage plan, research, stories or
//              design-attack (read as agent-runs.mjs reads it) or the type Explore, Plan or claude-code-guide; never
//              with an `isolation` or as a story start (startTargets). Workflow and EnterWorktree never pass.
//   worktree   outside the worker, gate points (a) and (b) of approvals-guard.mjs; a commit whose every path is under
//              docs/epics/ passes, and an empty commit does not.
//   heavy run  outside the worker: the runs in HEAVY of a .saen/ folder's scripts, a match of a broker.commands entry
//              or of a command in the settings' CHECKS (package.json scripts are followed on both sides).
//   session    in every session: a `claude` command that opens a session, also through tmux, screen or script. The
//              one allowed opener is `node .saen/drive.mjs start` (kit 1.9.2, docs/workflow/drive.md): a drive.mjs
//              run whose first word is not start, status, stop or next opens sessions and is refused.
//              The driver claims the worker role with its own id; a session sessions.mjs driverOf lists for that
//              driver and its epic is the worker wherever it was opened (its worktree is the driver's choice).
//   file       in every session: a write to the main worktree's SESSION-ACTIVE.md, its removal, a link to it, and the
//              git commands of pair-files.mjs. A target that cannot be known counts when the text holds SESSION-ACTIVE.
//   claim      in every session: of a script named sessions.mjs in any folder (a copy is one too), show and pointer
//              pass, and claim and release as whyNot says; any other form is refused with the reason, and so is a text
//              that sets or unsets CLAUDE_CODE_SESSION_ID.
// SINGLE MODE costs a git command no git process more than the approvals gate's own: the mode comes from the settings
// that gate reads, in the same worker, and the verdict ends there.
// All but `file` and `claim` take SAEN_GUARD_OVERRIDE=<reason>, logged with the pattern `pair <rule>` (1.9.0: a good
// one is read before the check, override-first.mjs pairFirst, and logged `pair rules not checked`); `session` takes
// it only from the hook's environment, not from the command. A text over 64 KiB is not
// read: it is refused when it holds a word of a rule.
// 1.8.8, with guard-records.mjs beside this file: the pair check writes a timing line (session-named hook calls only),
// a refusal for time names the slowest part, and a pass after half the limit gives a line to print ({ note }). The pair
// rules never use a stored verdict: a check given up is refused.
import { readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { classify } from './approvals-git.mjs'
import * as gate from './approvals-guard.mjs'
import { ACTIVE, attempt, dirOf, fileRule, gitOnFile, pathOf, realOf, realUp, removals, treeOf } from './pair-files.mjs'

const { KIT_TOP } = gate
/** The fixed lines (docs/workflow/sessions.md quotes them); `who` says why this session is not the worker. */
export const LINES = Object.freeze({
  agent: (who) => 'agent-start-guard: in pair mode build, merge, review and fix agents start in the worker session; ' +
    `${who}. Hand the work to the worker (docs/workflow/sessions.md).`,
  worktree: (who) => `command-guard: in pair mode story branches and worktrees are made in the worker session; ${who}.`,
  'heavy run': (who) => `command-guard: in pair mode heavy runs go in the worker session; ${who}.`,
  session: () => 'command-guard: in pair mode sessions are opened by the owner.',
  file: () => `command-guard: in pair mode ${ACTIVE} is written by node .saen/sessions.mjs only`,
})

/** The line of a claim, release or other sessions.mjs command that is refused. */
export const claimLine = (why) => `command-guard: in pair mode this role command is refused: ${why}.`

/** agent-runs.mjs's stages, `Stage:` line and types with a stage of their own (a test compares them). */
export const STAGES = Object.freeze([
  'research', 'stories', 'design-attack', 'tests', 'build', 'merge', 'checks', 'walk', 'security-review',
  'final-review', 'fix', 'fix-review', 'other', 'plan', 'batch-check', 'final', 'release', 'diff-review',
])
const STAGE_LINE = /^[ \t]*Stage:[ \t]*([A-Za-z][A-Za-z-]*)[ \t]*\r?$/gim
const BUILD_TYPE = /^(?:.*:)?sl-(builder|reviewer|walker|merger)$/
const LEAD_STAGES = new Set(['plan', 'research', 'stories', 'design-attack'])
const LEAD_TYPES = new Set(['Explore', 'Plan', 'claude-code-guide'])

const MAX_TEXT = 64 * 1024
const MAX_DEPTH = 20
const RUNNER = /(?<![\w-])(broker|full-check|local-gate|parallel-suite|nightly|rerun|fail-before)\.mjs/
const SESSIONS = /(?<![\w-])sessions\.mjs/
const SETS_ID = /(?:^|[^a-z0-9_$])claude_code_session_id\+?=/
const ID_WORDS = /\sclaude_code_session_id|[\n;|&]|\b(?:unset|env)\b/g
/** On plain() text: the variable that names the session to sessions.mjs is set, or named after unset or env in the same
 * command. One pass: a single pattern read the rest of the command again from each env (quadratic). */
function setsId(text) {
  if (SETS_ID.test(text)) return true
  let after = false
  for (const [found] of text.matchAll(ID_WORDS)) {
    if (found === 'unset' || found === 'env') after = true
    else if (found.length === 1) after = false
    else if (after) return true
  }
  return false
}
const OPENS = /(?:^|[\s;&|(])claude(?:$|[\s;&|)])/
const DRIVE_FORMS = new Set(['start', 'status', 'stop', 'next'])
const RUNTIME = /^(node|nodejs|bun|deno|tsx)$/
const RUNTIME_VALUE = /^(-r|--require|--import|--loader|--experimental-loader|-C|--conditions|--env-file)$/
const NOT_A_RUN = /^(-c|--check|-e|-p|-pe|--eval|--print)$/
const INLINE = /^(node|nodejs|bun|deno|(python|pypy|perl|ruby)[0-9.]*)$/
/** What makes a run of a kit script heavy: its first word, or any run at all (null). */
const HEAVY = { broker: 'run', 'full-check': 'start', 'local-gate': 'verify', nightly: 'run', 'parallel-suite': null,
  rerun: null, 'fail-before': 'run' }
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

// ── the command guard's part: what a text may break, read with no process ────

/** A run of a kit script in a .saen/ folder, or of a sessions.mjs in any: { name, args (the words after) }, or null. */
function kitScript(words, at, cwd, P) {
  let k = at
  if (RUNTIME.test(P.programName(words[at]))) {
    for (k = at + 1; k < words.length; k++) {
      const v = words[k].value
      if (NOT_A_RUN.test(v)) return null
      if (RUNTIME_VALUE.test(v)) k++
      else if (!v.startsWith('-') && v !== 'run' && (/[./]/.test(v) || k === at + 1)) break // else a flag's value
    }
  }
  const name = words[k] && /^([a-z-]+)\.mjs$/.exec(P.programName(words[k]))?.[1]
  if (!name || (name !== 'sessions' && name !== 'drive' && !Object.hasOwn(HEAVY, name))) return null
  const path = pathOf(words[k], cwd, P)
  const inKit = (file) => basename(dirname(file)) === '.saen'
  const kit = name === 'sessions' || path === null || inKit(path.path) || inKit(realUp(path.path))
  return kit ? { name, args: words.slice(k + 1) } : null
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
      gitOnFile({ args: literal, words, cwd, gitEnv: found.gitEnv }, file, holds, P)
    }
    if (CLAUDE.test(name) && !(args[0] && P.isLiteral(args[0]) && CLAUDE_OTHER.has(args[0].value))) {
      const asks = (w, n) => P.programName(w) === 'command' && /^-[vV]/.test(words[n + 1].value) // command -v claude
      if (!before(asks)) found.opens.push({})
    } else if (!P.isLiteral(words[at]) && OPENS.test(words[at].raw)) found.opens.push({}) // $(command -v claude) -p x
    const script = kitScript(words, at, cwd, P)
    if (script?.name === 'drive') { // the one allowed opener is `drive.mjs start`; the keeper's own forms open sessions
      const first = script.args[0]
      if (before(isXargs) || !first || !P.isLiteral(first) || !DRIVE_FORMS.has(first.value)) found.opens.push({})
    } else if (script?.name === 'sessions') {
      if (before(isXargs)) other()
      else found.sessions.push({ cwd, args: script.args.map((w) => (P.isLiteral(w) ? w.value : null)) })
    } else if (script) {
      const [want, first] = [HEAVY[script.name], script.args[0]]
      const runs = want === null || before(isXargs) || (first && (!P.isLiteral(first) || first.value === want))
      if (runs) found.heavy.push({ override })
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
      if (found.claude) found.opens.push({})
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
  const named = has(SESSIONS)
  const gated = texts.some((t) => t.includes('git') && P.GATE_WORD.test(t))
  found.runner = inKit && has(RUNNER)
  Object.assign(found, { gitEnv: has(P.OTHER_REPO_SET), anyOrder: has(P.ANY_ORDER), claude: has(OPENS) })
  if (texts.some(setsId)) found.sessions.push({ setsId: true })
  const unread = () => {
    if (named) found.sessions.push({ other: true })
    if (gated || found.runner || found.claude) found.unreadable = true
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
  const file = fileRule(cwd, KIT_TOP)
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
  const touched = file.roots.size + file.added.size + found.sessions.length + found.opens.length + found.heavy.length
  if (!asks && touched === 0) return null
  const who = { transcriptPath: input.transcript_path ?? null, sessionId: input.session_id ?? null }
  const driver = (await gate.kitModule('./sessions.mjs'))?.driverOf?.(who.sessionId) // kit 1.9.2: the driver's sessions
  const request = { ...found, ...who, kind: 'pair', cwd, files: [...file.roots], added: [...file.added],
    driven: driver?.driver ? { driver: driver.driver, epic: driver.epic } : null }
  const first = await gate.kitModule('./override-first.mjs') // kit 1.9.0: override first
  if (await first?.pairFirst(gate, request)) return null
  const pending = gate.runWorker(request, true)
  const verdict = await gate.withLimit(pending)
  const R = await gate.kitModule('./guard-records.mjs')
  const t = R?.took(pending.progress)
  const timed = (label) => {
    if (R && typeof input.session_id === 'string' && input.session_id !== '') {
      R.timing({ repo: R.repoOf(cwd), guard: 'pair-guard', part: t.part, ms: t.ms, limit: gate.LIMIT_MS,
        verdict: label })
    }
    return label === 'pass' ? (R?.warnLine('pair-guard', t, gate.LIMIT_MS) ?? null) : null
  }
  if (verdict.slow || verdict.failed || verdict.key) {
    timed(verdict.slow ? 'slow' : 'failed')
    const key = verdict.slow ? 'slow' : (verdict.key ?? 'internal')
    return { key, ...(verdict.slow && R ? { text: R.slowLine(SLOW, t) } : {}) }
  }
  const lines = verdict.line ? [verdict.line] : await gate.settle(verdict, process.env.SAEN_GUARD_OVERRIDE)
  const note = timed(lines ? 'refused' : 'pass')
  return lines ? { key: 'pair', text: lines.at(-1).replace(/^command-guard: /, '') } : note ? { note } : null
}
const SLOW = 'the approvals check took over 8 s, so the call is refused.' // command-guard.mjs's line

// ── the verdict, in approvals-guard.mjs's worker ─────────────────────────────

/** The mode and the session's role in the repo a folder is in, read once for each folder. */
function placesOf(ctx, roles) {
  const { transcriptPath, sessionId, kind, gits = [] } = ctx.request
  const session = roles.sessionOfHook({ transcript_path: transcriptPath, session_id: sessionId })
  const seen = new Map()
  const single = new Set() // the repos whose default refs say so: one read for all their worktrees
  const at = (dir) => {
    const key = dir === null ? null : realOf(dir)
    if (!seen.has(key)) seen.set(key, read(key))
    return seen.get(key)
  }
  /** True when the settings the approvals gate reads too (where it will) say single. */
  const isSingle = (dir) => {
    const settings = kind === 'agent' || gits.length > 0 ? gate.settingsOf(ctx, dir) : {}
    return Boolean(settings.sessions) && roles.modeOf(settings.sessions) === 'single'
  }
  const read = (dir) => {
    const repo = dir === null ? null : treeOf(dir)
    if (repo === null || single.has(repo.main ?? repo.top)) return { mode: 'single', blocked: false }
    const known = isSingle(dir)
    if (known) single.add(repo.main ?? repo.top)
    const { mode, why } = known ? { mode: 'single' } : roles.readMode(dir)
    if (mode === 'single') return { mode, blocked: false }
    const { active, why: bad } = roles.activeRoles(dir)
    const { driven } = ctx.request // a session the worker's driver started is the worker (kit 1.9.2)
    const role = roles.roleIn(dir, KIT_TOP, active, session) ?? (bad === null && driven &&
      driven.driver === active.worker?.id && driven.epic === active.worker?.epic ? 'worker' : null)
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

const PLAIN = 'write it alone, with literal words: node .saen/sessions.mjs <command>'

/** Why a sessions.mjs command may not run (`claim` above), or null when it may. */
function whyNot(form, places, roles, transcript) {
  const home = places.home()
  const there = typeof form.cwd === 'string' ? places.at(form.cwd) : home
  if (home.mode === 'single' && there.mode === 'single') return null
  if (form.setsId) return 'a command does not set or unset CLAUDE_CODE_SESSION_ID'
  if (form.other) return PLAIN
  const [verb, role, ...rest] = form.args
  if (verb === 'show' || verb === 'pointer') return null
  if (home.mode === 'error') return `sessions.mode cannot be read (${home.why})`
  const mainOf = (dir) => realOf(roles.mainTree(dir).path ?? '')
  const main = mainOf(KIT_TOP)
  if (form.cwd === null) return PLAIN
  if (home.mode !== 'pair' || main === null || main !== mainOf(form.cwd)) {
    return 'a session has a role only in the repo it was opened in'
  }
  if (!/^(claim|release)$/.test(verb) || !/^(lead|worker)$/.test(role)) return PLAIN
  if (verb === 'release') {
    if (rest.length > 0) return PLAIN
    if (home.role === 'lead' || home.role === role) return null // the lead releases both roles, the worker its own
    return role === 'lead' ? 'only the lead releases the lead' : 'only the worker or the lead releases the worker'
  }
  const given = {}
  for (let n = 0; n < rest.length; n++) {
    const key = rest[n]
    if (key === null || Object.hasOwn(given, key)) return PLAIN
    given[key] = key === '--replace' ? true : (rest[++n] ?? null)
  }
  const only = (...keys) => Object.keys(given).every((key) => keys.includes(key))
  if (places.session === null) return 'the hook call names no session'
  if (given['--session'] !== places.session) return `--session must be this session's own id, ${places.session}`
  const root = realOf(KIT_TOP)
  const { lead, formerLeads, worker } = home.active
  if (role === 'lead') {
    if (!only('--session', '--replace')) return 'claim lead takes --session and --replace only'
    if (root !== main) return 'the lead is a session opened in the main worktree, and this one was not'
    if (worker?.id === places.session) return 'this session is the worker'
    if (!given['--replace'] || lead === null || lead.id === places.session) return null
    // a lead's log is in the main worktree's project folder, and so is this session's
    const log = transcript ? join(dirname(transcript), `${lead.id}.jsonl`) : roles.findSessionLog(lead.id, KIT_TOP).path
    const left = roles.busyMs(log)
    return left > 0 ? `${roles.heldLine(lead.id, left)}, or the owner runs it in a terminal` : null
  }
  const epic = given['--epic']
  if (!only('--session', '--epic') || typeof epic !== 'string') return 'claim worker takes --session and --epic only'
  if (worker !== null) return `the worker is ${worker.id.slice(0, 8)}; it is released first`
  const was = [lead, ...formerLeads].some((one) => one?.id === places.session)
  if (was) return 'a lead or a former lead is never the worker'
  const tree = realOf(roles.epicTree(KIT_TOP, epic) ?? '')
  return root !== main && root === tree ? null
    : "the worker is a session opened in the worktree on the epic's integration branch, and this one was not"
}

function decideCommand(ctx, places, roles) {
  const r = ctx.request
  const moved = r.sessions.map((form) => form.cwd ?? null)
  const dirs = [r.cwd, ...r.gits.map(dirOf), KIT_TOP, ...r.files, ...r.added, ...moved]
  if (dirs.every((dir) => places.at(dir).mode === 'single')) return {}
  const home = places.home()
  const inPair = (root) => places.at(root).mode !== 'single'
  const added = r.added.filter((root) => inPair(root) && !roles.isIgnored(root))
  if (r.files.some(inPair) || added.length > 0) return { line: LINES.file() }
  for (const form of r.sessions) {
    const why = whyNot(form, places, roles, ctx.transcript)
    if (why !== null) return { line: claimLine(why) }
  }
  const any = () => home.blocked || [r.cwd, ...r.gits.map(dirOf)].some((dir) => places.at(dir).blocked)
  if (r.unreadable && any()) return { key: 'unreadable' }
  const git = gate.gatePoints({ ...ctx, anyEpic: true }, {
    any,
    on: (s) => !s.noRepo && (home.blocked || places.at(s.top).blocked),
    fixed: () => null,
    judge: (s, target, override) => refusal('worktree', home.blocked ? home : places.at(s.top), override),
  })
  if (git.key) return git
  const opens = home.mode === 'single' ? [] : r.opens.map(() => refusal('session', home))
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
