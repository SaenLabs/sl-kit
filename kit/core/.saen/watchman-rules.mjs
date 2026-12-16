// watchman-rules.mjs: the rule table of the watchman, and the decisions it makes from one pass's findings.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by watchman.mjs; it
// has no command line. It uses Node built-ins and run-ledger.mjs's safeText, starts nothing and reads or writes no
// file: every function here is a pure function of its arguments. Importing it runs nothing.
//
// THE TABLE (RULES): one row per kind of finding, { id, symptom, act, level }. level `fixed`: the watchman makes the
// fix itself and logs it; `lead`: an incident for the lead of the repo it names; `owner`: an incident for the owner.
// Every `fixed` row is one the kit owns (KIT_OWNED): dead lease files, the pool stacks the broker started, one more
// stack for a waiting run, the give-back of broker-caps.mjs and the rule 6 stop of broker-idle.mjs.
//
// watchman.fix (R25) decides what a `fixed` row does: `kit-owned` (the default, and the value for anything else) acts
// on the KIT_OWNED rows and reports the others at level `lead`; `off` reports every row (a `fixed` row at `lead`);
// `all` acts on every `fixed` row. A `lead` or `owner` row is always a report at its own level.
//
//   RULES                       the frozen table
//   KIT_OWNED                   the ids of the rows `kit-owned` acts on
//   decide(findings, settings)  [{ rule, level, subject, act: fix|report, repo }] for the findings
//                               ([{ rule, subject, repo }]) whose rule is a row; settings: { watchman: { fix } }
//   ladder(facts)               the first step that applies for a run that has waited over 10 minutes with no room:
//                               `stack-start` (facts.stackWait and facts.stackRoom), `stack-idle` (facts.idleStacks
//                               over 0), `give-back` (facts.capsOn), `idle-holder` (facts.idleHolder), else
//                               `wait-queue`
//   queueText(ahead)            `queue ~<m> min`, or `queue at least ~<m> min` when the time of one run is unknown;
//                               ahead: [{ leftS }] (a number, or null when unknown)
//   incidentId(rule, repo, subject)  `<rule>-<12 hex>`: the same rule, repo and subject give the same id
//   clip(text)                  the text escaped (control characters and the marks that reorder text) and cut to 200
//   update(lines, outcomes, checked, nowMs)  the incident lines to add to one repo's file, see INCIDENTS below
//   isRule(id)                  whether id is a row of RULES
//   HOOKS                       the one list of the hook entries the kit wants: { event, script, timeout, matcher?,
//                               onFailure?, args?, layer, file }. args: words after the script in the command (`watch`). layer: the kit layer that ships the script; file: `repo`
//                               (the repo's .claude/settings.json) or `user` (the user's ~/.claude/settings.json, the
//                               agent lock's). hooks.mjs reads it whole; every hook script of a layer has a row
//   HOOK_FILES                  file -> the path it names: `.claude/settings.json`, `~/.claude/settings.json`
//   entryOf(row)                the settings entry of a row: { matcher?, hooks: [{ type, command, timeout,
//                               onFailure? }] }, its command built as session-guard.mjs's GUARD text (R27)
//   HOOK_EVENTS, hookEntries()  the guard layer's rows of the repo file, as [event, script, timeout, matcher?], and
//                               their entries grouped by event (an event can have more than one): what watchman.mjs
//                               hooks --print prints and its drift check reads. ask-guard.mjs's,
//                               agent-start-guard.mjs's and the command guard's whole matcher are asked for there only
//                               in pair mode
//                               (watchman-checks.mjs); hooks.mjs asks for every row in every mode (R6)
//   silentAfterTool(text)       whether a transcript's last assistant line has a tool_use with no tool_result after it
//                               (lines that are not JSON, or lack the fields, are skipped)
//   behind(version, versions)   whether `x.y.z` is older than the newest of versions; newest(versions) that newest
//   commandRefs(text)           { files, scripts }: the relative `node <path>` files and `npm run <script>` names of a
//                               commands.* value
//
// INCIDENTS (`<state folder>/incidents/<repo>.jsonl`, one JSON line each: { id, time (ISO), level, rule, subject,
// action, state: open|acked|done, ackedAt? }; the newest line of an id wins). update() is given the lines there are
// and this pass's outcomes ([{ rule, level, subject, act, ok?, action }]; `ok` for an act `fix`):
//   - a fix made: a `fixed` line, state done; a fix that failed: a `fixed` line, state open, action `failed: <why>`;
//     the second failure of the same id within 24 h opens a `fix-failed` incident for the owner (subject: that id)
//   - a report whose id is open or acked already: nothing (one open incident per rule and subject, R38)
//   - a report otherwise: an `open` line; when it is the third open of the id within 24 h, a `recurring` incident
//     for the owner (subject: that id) too
//   - an open or acked incident whose rule is in `checked` (its check ran in this pass) and that no outcome named:
//     a `done` line. A `recurring` or `fix-failed` incident is done once the incident it names is done
// subject and action are free text: clip() makes them safe, and only `watchman.mjs status` prints them (R23).
import { createHash } from 'node:crypto'
import { safeText } from './run-ledger.mjs'

const row = (id, level, symptom, act) => Object.freeze({ id, symptom, act, level })
export const RULES = Object.freeze([
  row('dead-lease', 'fixed', 'a lease or wait file whose process is gone or another process now', 'remove the file under leases/.lock'),
  row('stack-idle', 'fixed', 'a pool stack the broker started, free past broker.stacks.idleStopMin', 'broker-stacks.mjs sweep() stops it'),
  row('stack-orphaned', 'fixed', 'a pool stack whose lease ended or whose worktree is gone', 'broker-stacks.mjs sweep() frees or stops it'),
  row('stack-start', 'fixed', 'a run waits for a stack and there is room for one more', 'broker-stacks.mjs sweep() starts one stack'),
  row('give-back', 'fixed', 'a run waits with no room while live caps are on', 'broker-caps.mjs give-back under leases/.lock'),
  row('rule6-stop', 'fixed', 'a builder or nightly run idle past broker.idle.stopMin', 'broker-idle.mjs stop()'),
  row('wait-long', 'lead', 'a run has waited over 10 minutes', "report to the waiting run's repo, with the reason"),
  row('idle-holder', 'lead', 'a run idle past broker.idle.reportMin', "report to the holder's repo"),
  row('wall', 'lead', 'a run past broker.maxWall for its class', 'report'),
  row('run-overtime', 'lead', 'a run past 1.5 times its expected time, with progress', 'report'),
  row('silent-agent', 'lead', 'an agent silent 15 minutes after a tool call with no result', 'report'),
  row('session-idle', 'owner', 'a main session with work in flight idle past watchman.sessionIdleMinutes', 'report'),
  row('leftover-browser', 'lead', "browser processes of this user older than 10 minutes whose SAEN_LEASE names no live lease", 'one report with the count, never a signal'),
  row('drift-kit-check', 'lead', 'process-kit-check.mjs fails at HEAD', 'report'),
  row('drift-kit-behind', 'lead', 'the kit version is behind the newest seen on this machine', 'report'),
  row('drift-commands-empty', 'lead', 'broker.commands is empty while the guard layer is on', 'report'),
  row('drift-command-missing', 'lead', 'a commands.* value names a file or npm script that does not exist', 'report'),
  row('doctor-failed', 'lead', 'stack-doctor.mjs fails on an idle pool stack', 'report'),
  row('final-stuck', 'owner', 'a final or release run idle or past its time', 'report; never a stop'),
  row('memory-pressure', 'owner', 'memory pressure over broker.psi.disturbAvg10', 'report'),
  row('disk-low', 'owner', 'the state folder has below 10 % or 10 GB free', 'report'),
  row('guard-layer-missing', 'owner', "a repo's .saen/process.json leaves out the guard layer", 'report'),
  row('hooks-missing', 'owner', "hook entries missing in HEAD's .claude/settings.json", 'report the events'),
  row('guard-overrides', 'owner', 'guard overrides used in the last 24 h', 'report the count'),
  row('wait-queue', 'owner', 'a run waits over 10 minutes and no step makes room', 'report with a queue estimate'),
  row('recurring', 'owner', 'an incident back a third time within 24 h after its fix', 'report'),
  row('fix-failed', 'owner', 'a fix that failed twice', 'report'),
  row('watchman-install-stale', 'owner', "the installed timer's settings or kit version differ from its installing repo's HEAD", 'report; run install again'),
  row('run-lost', 'lead', 'a batch, full or nightly run killed by a reboot: its dead lease, or a part status with a start and no end, from another boot', 'report the run, its epic and the command that starts it again'),
  row('guard-slow', 'lead', 'a guard check that took over half its time limit (guard-timing.jsonl)', 'report the guard, the part and the time'),
  row('refusal-repeat', 'owner', 'the same guard refusal 3 times within 15 minutes (guard-refusals.jsonl)', 'report the guard and the key'),
  row('owner-only', 'owner', 'a guard refusal that only the owner can pass (guard-refusals.jsonl, ownerOnly)', 'report the guard and the key'),
  row('timer-node-missing', 'owner', "the node folder recorded in the timer's timer.json is gone (watchman-install.mjs checkNode)", 'report'),
])
export const KIT_OWNED = Object.freeze(['dead-lease', 'stack-idle', 'stack-orphaned', 'stack-start', 'give-back', 'rule6-stop'])
const BY_ID = new Map(RULES.map((one) => [one.id, one]))
const FIX = ['kit-owned', 'off', 'all']
const DAY_MS = 24 * 60 * 60_000
const SHOWN_MAX = 200

export const isRule = (id) => BY_ID.has(id)

/** The text escaped as run-ledger.mjs's safeText does, and cut to 200 characters. */
export function clip(text) {
  return safeText(String(text ?? '')).slice(0, SHOWN_MAX)
}

/** The id of the incident of a rule, repo and subject. */
export function incidentId(rule, repo, subject) {
  return `${rule}-${createHash('sha256').update(`${repo}\0${subject}`).digest('hex').slice(0, 12)}`
}

/** What each finding becomes. See the top of this file. */
export function decide(findings, settings) {
  const given = settings?.watchman?.fix
  const fix = FIX.includes(given) ? given : 'kit-owned'
  return (Array.isArray(findings) ? findings : []).filter((one) => isRule(one?.rule)).map((one) => {
    const rule = BY_ID.get(one.rule)
    const out = { rule: rule.id, subject: clip(one.subject), repo: one.repo ?? 'machine' }
    if (rule.level !== 'fixed') return { ...out, level: rule.level, act: 'report' }
    const acts = fix === 'all' || (fix === 'kit-owned' && KIT_OWNED.includes(rule.id))
    return acts ? { ...out, level: 'fixed', act: 'fix' } : { ...out, level: 'lead', act: 'report' }
  })
}

/** The first step for a run that has waited over 10 minutes with no room. See the top of this file. */
export function ladder(facts) {
  if (facts?.stackWait && facts.stackRoom) return 'stack-start'
  if (facts?.idleStacks > 0) return 'stack-idle'
  if (facts?.capsOn) return 'give-back'
  if (facts?.idleHolder) return 'idle-holder'
  return 'wait-queue'
}

/** The queue estimate of a waiting run from the runs ahead of it. See the top of this file. */
export function queueText(ahead) {
  const list = Array.isArray(ahead) ? ahead : []
  const known = list.map((one) => one?.leftS).filter((s) => Number.isFinite(s))
  const minutes = Math.ceil(known.reduce((sum, s) => sum + Math.max(0, s), 0) / 60)
  return known.length < list.length ? `queue at least ~${minutes} min` : `queue ~${minutes} min`
}

/** The lines to add to one repo's incident file. See INCIDENTS at the top of this file. */
export function update(lines, outcomes, checked, nowMs) {
  const time = new Date(nowMs).toISOString()
  const all = (Array.isArray(lines) ? lines : []).filter((one) => typeof one?.id === 'string' && typeof one.state === 'string')
  const added = []
  const last = new Map()
  for (const one of all) last.set(one.id, one)
  const recent = (id, test) => [...all, ...added].filter((one) => one.id === id && Date.parse(one.time) > nowMs - DAY_MS && test(one)).length
  const add = (line) => { const full = { id: line.id, time, ...line }; added.push(full); last.set(full.id, full); return full }
  const isOpen = (id) => ['open', 'acked'].includes(last.get(id)?.state)
  const owner = (rule, subject, repo, action) => {
    const id = incidentId(rule, repo, subject)
    if (!isOpen(id)) add({ id, level: 'owner', rule, subject, action: clip(action), state: 'open' })
  }
  const seen = new Set()
  for (const one of Array.isArray(outcomes) ? outcomes : []) {
    if (!isRule(one?.rule)) continue
    const subject = clip(one.subject)
    const id = incidentId(one.rule, one.repo ?? 'machine', subject)
    seen.add(id)
    if (one.act === 'fix') {
      const failed = one.ok !== true
      add({ id, level: 'fixed', rule: one.rule, subject, action: clip(failed ? `failed: ${one.action ?? 'no reason given'}` : one.action), state: failed ? 'open' : 'done' })
      if (failed && recent(id, (l) => l.level === 'fixed' && l.state === 'open') === 2) owner('fix-failed', id, one.repo ?? 'machine', `${one.rule} failed twice`)
      continue
    }
    if (isOpen(id)) continue
    add({ id, level: one.level, rule: one.rule, subject, action: clip(one.action), state: 'open' })
    if (recent(id, (l) => l.state === 'open' && l.level !== 'fixed') >= 3) owner('recurring', id, one.repo ?? 'machine', `${one.rule} back a third time in 24 h`)
  }
  const want = checked instanceof Set ? checked : new Set(checked ?? [])
  for (const [id, one] of [...last]) {
    if (!isOpen(id) || seen.has(id)) continue
    const named = one.rule === 'recurring' || one.rule === 'fix-failed'
    const clears = named ? last.get(one.subject)?.state === 'done' : want.has(one.rule)
    if (clears) add({ id, level: one.level, rule: one.rule, subject: one.subject, action: one.action, state: 'done' })
  }
  return added
}

const hook = (event, script, matcher, layer, file = 'repo', extra = {}) =>
  Object.freeze({ event, script, timeout: extra.timeout ?? 10, ...(matcher ? { matcher } : {}), ...extra, layer, file })
export const HOOKS = Object.freeze([
  hook('PreToolUse', 'command-guard.mjs', 'Bash|Monitor|Write|Edit|MultiEdit|NotebookEdit', 'guard'),
  hook('PreToolUse', 'agent-start-guard.mjs', 'Agent|Task|Workflow|EnterWorktree', 'guard'),
  hook('PreToolUse', 'ask-guard.mjs', 'AskUserQuestion', 'guard'),
  hook('UserPromptSubmit', 'session-guard.mjs', null, 'guard'), hook('Stop', 'session-guard.mjs', null, 'guard'),
  hook('SessionStart', 'session-guard.mjs', 'clear|compact', 'guard'),
  hook('SubagentStop', 'agent-runs.mjs', null, 'guard', 'repo', { timeout: 30 }),
  hook('SessionEnd', 'agent-runs.mjs', null, 'guard', 'repo', { timeout: 30 }),
  hook('PreToolUse', 'agent-lock.mjs', 'Bash|Monitor|Edit|Write|MultiEdit|NotebookEdit', 'guard', 'user',
    { onFailure: 'block' }),
  hook('PostToolUse', 'context-watch.mjs', 'Bash|AskUserQuestion', 'checkpoint'),
  hook('PreCompact', 'context-watch.mjs', null, 'checkpoint'),
  // 112.4's judge-file watch: the same script, run with `watch` after every tool call and before the guarded ones
  ...['PreToolUse', 'PostToolUse', 'PostToolUseFailure'].map((event) =>
    hook(event, 'agent-lock.mjs', '*', 'guard', 'user', { onFailure: 'block', args: 'watch' })),
  hook('PostToolUse', 'brief-warning.mjs', 'Write|Edit|MultiEdit', 'core'),
])
export const HOOK_FILES = Object.freeze({ repo: '.claude/settings.json', user: '~/.claude/settings.json' })
export const HOOK_EVENTS = Object.freeze(HOOKS.filter((one) => one.layer === 'guard' && one.file === 'repo')
  .map((one) => Object.freeze([one.event, one.script, one.timeout, ...(one.matcher ? [one.matcher] : [])])))

/** The settings entry of a row of HOOKS. See the top of this file. A `watch` row also tests for lock-sync.mjs, a file
 * only a guard layer with the watch has, so a repo or worktree still on an older kit runs nothing and prints nothing. */
export function entryOf(row) {
  const file = `"$d/.saen/${row.script}"`
  const needs = row.args === 'watch' ? ' test -f "$d/.saen/lock-sync.mjs" || exit 0;' : ''
  const command = `d="\${CLAUDE_PROJECT_DIR:-$PWD}"; test -f ${file} || exit 0;${needs} exec node ${file}${row.args ? ` ${row.args}` : ''}`
  const one = { type: 'command', command, timeout: row.timeout, ...(row.onFailure ? { onFailure: row.onFailure } : {}) }
  return { ...(row.matcher ? { matcher: row.matcher } : {}), hooks: [one] }
}

/** The hook entries of HOOK_EVENTS, grouped by event. See the top of this file. */
export function hookEntries() {
  const entries = {}
  for (const [event, script, timeout, matcher] of HOOK_EVENTS) {
    entries[event] = [...(entries[event] ?? []), entryOf({ script, timeout, matcher })]
  }
  return entries
}

/** Whether an agent's transcript ends on a tool call with no result. See the top of this file. */
export function silentAfterTool(text) {
  const parse = (line) => { try { return JSON.parse(line) } catch { return null } }
  const lines = String(text).split('\n').map(parse).filter((one) => one !== null && typeof one === 'object')
  const at = lines.findLastIndex((one) => one.type === 'assistant')
  const content = lines[at]?.message?.content
  if (at < 0 || !Array.isArray(content)) return false
  const ids = content.filter((part) => part?.type === 'tool_use' && typeof part.id === 'string').map((part) => part.id)
  const results = lines.slice(at + 1).flatMap((one) => (Array.isArray(one.message?.content) ? one.message.content : []))
  return ids.length > 0 && !results.some((part) => part?.type === 'tool_result' && ids.includes(part.tool_use_id))
}

const semver = (v) => (typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v) ? v.split('.').map(Number) : null)
const older = (a, b) => { for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] < b[i]; return false }
/** The newest `x.y.z` of a list, or null. */
export const newest = (versions) => versions.map(semver).filter(Boolean).reduce((a, b) => (a === null || older(a, b) ? b : a), null)?.join('.') ?? null
/** Whether a version is older than the newest of a list. */
export function behind(version, versions) {
  const [mine, top] = [semver(version), semver(newest(versions))]
  return mine !== null && top !== null && older(mine, top)
}

/** The files and npm scripts a commands.* value names. See the top of this file. */
export function commandRefs(text) {
  const files = [...String(text).matchAll(/(?:^|[\s;&|(])node\s+([A-Za-z0-9_./-]+\.[cm]?js)\b/g)].map((m) => m[1]).filter((f) => !f.startsWith('/'))
  const scripts = [...String(text).matchAll(/\bnpm\s+run\s+([A-Za-z0-9_:.-]+)/g)].map((m) => m[1])
  return { files, scripts }
}
