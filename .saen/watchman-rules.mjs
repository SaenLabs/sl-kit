// watchman-rules.mjs: the rule table of the watchman, and the decisions it makes from one pass's findings.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by watchman.mjs; it
// has no command line. It uses Node built-ins and run-ledger.mjs's safeText, starts nothing and reads or writes no
// file: each function here is pure. Importing it runs nothing.
//
// THE TABLE (RULES): one row per kind of finding, { id, symptom, act, level }. level `fixed`: the watchman makes the
// fix itself and logs it; `lead`: an incident for the lead of the repo it names; `owner`: an incident for the owner.
// Every `fixed` row is one the kit owns (KIT_OWNED). AFTER READY (kit 1.9.4): for a repo with a Ready epic
// (settings.ready, set by watchman-ready.mjs) an `owner` row is `lead`, except END_LIST, the owner's end list.
//
// watchman.fix (R25) decides what a `fixed` row does: `kit-owned` (the default, and the value for anything else) acts
// on the KIT_OWNED rows and reports the others at level `lead`; `off` reports every row (a `fixed` row at `lead`);
// `all` acts on every `fixed` row. A `lead` or `owner` row is always a report.
//
//   RULES                       the frozen table
//   KIT_OWNED                   the ids of the rows `kit-owned` acts on
//   decide(findings, settings)  [{ rule, level, subject, act: fix|report, repo }] for the findings
//     ([{ rule, subject, repo }]) whose rule is a row; settings: { watchman: { fix }, ready }
//   ladder(facts)               the first step that applies for a run that waited over 10 minutes with no room:
//     `stack-start` (facts.stackWait and facts.stackRoom, and facts.stackPool not false: no pool, nothing to start),
//     `stack-idle` (facts.idleStacks over 0), `lend-wake` (facts.lendFits), `give-back` (facts.capsOn), `idle-holder`
//     (facts.idleHolder), else `wait-queue`
//   WATCH_STEPS, watchLine(id, epic, step, ids)  the rules that give the epic's lead a line, and that line: exactly
//     `watch: <finding id> <epic> <step> <ids>` (step fix, build or close; ids joined by `,`)
//   JUDGED, JUDGE_ACTIONS       the rules a judgement agent is asked about, and the actions it may answer
//   judgeInput(items)           the agent's input: ids, rule names and numbers only, never a subject or log text
//   judgeAnswer(text, ids)      { ok, action, id } of `<action> <finding id>`, checked against JUDGE_ACTIONS and ids
//   busy, silence, lowerable, useReader (kit 1.9.3); END_LIST (kit 1.9.4); judgeArgs, judgeItems, judgeFits,
//   measureFindings, batchPlan, storyPlan, watchFinding, RECORD_WHAT, parseTrees, parseRefs, mergedIds, rerunTrees
//     the pure parts of THE WATCHER ACTS (each documented where it is)
//
// THE WATCHER ACTS (kit 1.9.2, story 113.5; watchman-checks.mjs runs it, and when in doubt it does nothing and reports).
// measures(ctx), each pass: measureFindings; the idle-wait minutes of the day to <state>/watchman/idle-wait.json
// ({ "<repo id>": minutes }, 0600); dead batch leases a pass found to watchman/lost.json for the next full pass.
// lendFits/wake: the head fits the lent room of broker.lend; one file made and removed in leases/.
// epicWork(ctx, known), full passes: each repo's epics with a batch record in 24 h (or a live run), its own
// watchman.fix deciding. On the record's commit: a part with any line that ran red, 10 min old, no fix started (no
// newer fix/ branch, `fix` run or branch holding the commit): `watch: … fix`; then nothing on that commit is run again.
// Parts that never ran, and no part ran red: the same complete check once per commit (`--parts` of the parts that
// ran; after a reboot the whole check), the worktree's own batch-check.mjs, detached, in a clean worktree at that
// commit that is on no story/ or fix/ branch (rerunTrees; none: report only), never beside a running batch check;
// still red 10 min after: `watch: … fix`. A part stopped by a signal:
// `part-cancelled`, never restarted. Stories at the tip of the branch that holds the record's commit (none: nothing):
// storyPlan's `build` lines; `close` for an agent whose records pass on its tip, or whose units record waited 10 min
// in the queue (when its wait is gone and no record of that commit was written since, the same record starts once,
// in a worktree of `git worktree list`, through that worktree's own broker.mjs with the unit command of its HEAD
// settings; never for a record the watchman started). These two starts run a worktree's own script and command, which
// a session there may have changed: unlike the drift's (R56 H1), they are not the watchman's own copies.
// afterSettle(ctx, opened, prompt): each new `watch:` line appended to <state>/drive/<repo>/<epic>/watch when that
// folder (the driver's, story 113.9) is there. Then, full passes with watchman.fix not off and a claude program
// (findClaude: PATH, then <home>/.local/bin), at most one judgement agent (askJudge: judgeArgs, stdin) for this pass's
// JUDGED findings, 48 a day; its answer runs only when judgeFits (stop-idle: broker-idle.mjs review() calls the run
// idle); every answer is logged in watchman/judge.jsonl. startDetached: system.start, detached, no shell.
//   queueText(ahead)            `queue ~<m> min`, or `queue at least ~<m> min` when the time of one run is unknown;
//     ahead: [{ leftS }] (a number, or null when unknown)
//   incidentId(rule, repo, subject)  `<rule>-<12 hex>`: the same rule, repo and subject give the same id
//   clip(text)                  the text escaped (control characters and the marks that reorder text) and cut to 200
//   update(lines, outcomes, checked, nowMs)  the incident lines to add to one repo's file, see INCIDENTS below
//   isRule(id)                  whether id is a row of RULES
//   HOOKS                       the one list of the hook entries the kit wants: { event, script, timeout, matcher?,
//     onFailure?, args?, layer, file }. args: words after the script in the command (`watch`). layer: the kit layer
//     that ships the script; file: `repo` (the repo's .claude/settings.json) or `user` (the user's
//     ~/.claude/settings.json, the agent lock's). hooks.mjs reads it whole; every hook script of a layer has a row
//   HOOK_FILES                  file -> the path it names: `.claude/settings.json`, `~/.claude/settings.json`
//   entryOf(row)                the settings entry of a row: { matcher?, hooks: [{ type, command, timeout,
//     onFailure? }] }, its command built as session-guard.mjs's GUARD text (R27)
//   HOOK_EVENTS, hookEntries()  the guard layer's rows of the repo file, as [event, script, timeout, matcher?], and
//     their entries grouped by event (an event can have more than one): what watchman.mjs hooks --print prints and its
//     drift check reads. ask-guard.mjs's, agent-start-guard.mjs's and the command guard's whole matcher are asked for
//     there only in pair mode (watchman-checks.mjs); hooks.mjs asks for every row in every mode (R6)
//   silentAfterTool(text)       whether a transcript's last assistant line has a tool_use with no tool_result after it
//     (lines that are not JSON, or lack the fields, are skipped)
//   behind(version, versions)   whether `x.y.z` is older than the newest of versions; newest(versions) that newest
//   commandRefs(text)           { files, scripts }: the relative `node <path>` files and `npm run <script>` names of a
//     commands.* value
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
  // kit 1.9.2 (story 113.5): what the watchman measures, what it does with no judgement, and the lead's `watch:` lines
  row('part-never-ran', 'fixed', 'a batch check part that never ran (refused, under 1 s, a reboot) on a commit where no part ran red', 'the same complete batch check started again in a clean worktree at that commit, once per commit'),
  row('lend-wake', 'fixed', 'the head waits while the lent room of broker.lend fits its minimum', 'wake the waiting runs (a change in leases/), so the head lends'),
  row('record-run', 'fixed', 'the units record of an agent that was told to close while it waited for it', 'the same units record started in its clean worktree at the same commit'),
  row('idle-wait', 'lead', 'a run waits while the CPUs it needs are idle (the standing figure, target 0)', 'report; minutes in watchman/idle-wait.json'),
  row('booked-unused', 'lead', 'a run (a final too) uses under half of the CPUs it booked, 2 or more spare, after 10 minutes', 'report booked and used'),
  row('run-stalled', 'lead', 'a run with no progress for 15 minutes', 'report'),
  row('stack-wait', 'lead', 'a run waits 5 minutes or more for a stack', 'report; stack-start acts when there is room and a pool'),
  row('batch-red-nofix', 'lead', 'a batch check part ran red 10 minutes ago and no fix has started', 'a `watch: ... fix` line for the lead'),
  row('batch-no-builder', 'lead', 'the next batch has approved stories and none of them has a builder', 'a `watch: ... build` line for the lead'),
  row('slots-free', 'lead', 'free worker slots (workers.max) and approved stories not yet started, of any batch', 'a `watch: ... build` line for the lead'),
  row('record-wait', 'lead', 'an agent only waits on a units record (queued 10 minutes) or on its merge turn (its records pass)', 'a `watch: ... close` line naming the agent; the watchman runs the record'),
  row('judge-lead', 'lead', 'the judgement agent answered tell-lead for a finding', 'report the finding id'),
  row('part-cancelled', 'lead', 'a batch check part stopped by a signal before it ran', 'report; never started again by the watchman'),
  row('soft-limit', 'lead', 'a lease over its CPU grant + 0.5 for 10 min, macOS', 'report'),
])
export const KIT_OWNED = Object.freeze(['dead-lease', 'stack-idle', 'stack-orphaned', 'stack-start', 'give-back', 'rule6-stop', 'part-never-ran', 'lend-wake', 'record-run'])
export const END_LIST = Object.freeze(['owner-only', 'hooks-missing', 'guard-layer-missing', 'session-idle'])
/** The rules whose finding becomes a `watch:` line for the epic's lead, and its step. */
export const WATCH_STEPS = Object.freeze({ 'batch-red-nofix': 'fix', 'batch-no-builder': 'build', 'slots-free': 'build', 'record-wait': 'close' })
/** The rules a judgement agent may be asked about, and the actions it may answer. */
export const JUDGED = Object.freeze(['wait-queue', 'idle-wait', 'booked-unused', 'run-stalled', 'stack-wait', 'idle-holder'])
export const JUDGE_ACTIONS = Object.freeze(['none', 'wake', 'give-back', 'start-stack', 'stop-idle', 'tell-lead'])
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
    if (rule.level !== 'fixed') return { ...out, level: rule.level === 'owner' && settings?.ready === true && !END_LIST.includes(rule.id) ? 'lead' : rule.level, act: 'report' }
    const acts = fix === 'all' || (fix === 'kit-owned' && KIT_OWNED.includes(rule.id))
    return acts ? { ...out, level: 'fixed', act: 'fix' } : { ...out, level: 'lead', act: 'report' }
  })
}

/** The first step for a run that has waited over 10 minutes with no room. See the top of this file. */
export function ladder(facts) {
  if (facts?.stackWait && facts.stackRoom && facts.stackPool !== false) return 'stack-start'
  if (facts?.idleStacks > 0) return 'stack-idle'
  if (facts?.lendFits) return 'lend-wake'
  if (facts?.capsOn) return 'give-back'
  if (facts?.idleHolder) return 'idle-holder'
  return 'wait-queue'
}

const WORD = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
/** The lead's line: exactly `watch: <finding id> <epic> <step> <ids>`, the ids joined by `,`; null for a bad part. */
export function watchLine(id, epic, step, ids) {
  const list = (Array.isArray(ids) ? ids : [ids]).map(String)
  const fine = /^[a-z0-9-]{1,64}$/.test(String(id)) && WORD.test(String(epic)) && Object.values(WATCH_STEPS).includes(step) && list.length > 0 && list.every((one) => WORD.test(one))
  return fine ? `watch: ${id} ${epic} ${step} ${list.join(',')}` : null
}

/** What the judgement agent reads: one line a finding, `<id> <rule> <key>=<number> ...`, ids, rule names and finite
 * numbers only (no subject, no action, no log text); items: [{ id, rule, nums }]. A key that is not a short word, a
 * value that is not a finite number, an id or rule of another shape: left out. */
export function judgeInput(items) {
  return (Array.isArray(items) ? items : []).filter((one) => /^[a-z0-9-]{1,64}$/.test(one?.id ?? '') && JUDGED.includes(one.rule)).map((one) => {
    const nums = Object.entries(one.nums ?? {}).filter(([key, value]) => /^[a-z][A-Za-z]{0,23}$/.test(key) && typeof value === 'number' && Number.isFinite(value))
    return [one.id, one.rule, ...nums.map(([key, value]) => `${key}=${Math.round(value * 10) / 10}`)].join(' ')
  }).join('\n')
}

/** The agent's answer: its first line that is not empty, exactly `<action> <finding id>`, the action one of
 * JUDGE_ACTIONS and the id one of `ids`: { ok: true, action, id }; else { ok: false, why } (nothing is done). */
export function judgeAnswer(text, ids) {
  const line = String(text ?? '').split('\n').map((one) => one.trim()).find((one) => one !== '') ?? ''
  const got = /^([a-z-]{1,20}) ([a-z0-9-]{1,64})$/.exec(line)
  if (got === null) return { ok: false, why: 'not one action and one id' }
  if (!JUDGE_ACTIONS.includes(got[1])) return { ok: false, why: `action ${got[1]} is not on the list` }
  if (!(ids instanceof Set ? ids : new Set(ids ?? [])).has(got[2])) return { ok: false, why: `id ${got[2]} is not in the findings` }
  return { ok: true, action: got[1], id: got[2] }
}

/** The judgement agent's command line: print mode, Sonnet, no tool at all, no MCP server, safe mode (no user hooks,
 * CLAUDE.md, plugins or memory), no permission prompt, no session kept, a cost cap; the prompt is watchman.mjs's. */
export const judgeArgs = (prompt) => ['-p', '--model', 'sonnet', '--tools', '', '--strict-mcp-config', '--safe-mode', '--permission-mode', 'dontAsk',
  '--no-session-persistence', '--output-format', 'text', '--max-budget-usd', '0.5', '--system-prompt', String(prompt)]

const MIN = 60_000
const label = (one) => `${one.class} '${one.what}'`
/** The measures of one pass, as findings. look: { queue, leases, free, now, gap (ms since the last measure, at most 15
 * min), idle ({ repo: minutes today }, added to), used(lease) (CPUs or null), silent(lease) (ms with no progress) }.
 * idle-wait: a run with no stack to wait for waits while the free CPUs and memory cover its minimum (the minutes of
 * the gap are added to its repo's figure; a finding once it waited 5 min); stack-wait: a run waits 5 min for a stack; booked-unused: a run 10 min old uses
 * under half of its CPU grant and 2 or more are spare; run-stalled: a run 15 min old with 15 min of no progress;
 * soft-limit: look.soft(lease) says over for 10 min, used() not under. */
export function measureFindings(look) {
  const { now, free, idle } = look
  const found = []
  for (const wait of look.queue) {
    const [waited, need, repo] = [now - (wait.arrival ?? now), Number(wait.cpu?.min ?? 1), typeof wait.repo === 'string' ? wait.repo : 'machine']
    const [minutes, target] = [Math.floor(waited / MIN), { wait: wait.id }]
    idle[repo] ??= 0
    // a wait for memory or a stack is no idle-CPU wait (final review Low 6)
    const forStack = Array.isArray(wait.needs) && wait.needs.includes('stack')
    if (free && free.cpu >= need && Number(free.mem) >= Number(wait.mem?.min ?? 1) && !forStack && waited > 0) {
      idle[repo] += Math.min(look.gap, waited) / MIN
      const nums = { waitedMin: waited / MIN, freeCpu: free.cpu, needCpu: need, freeMem: free.mem, needMem: Number(wait.mem?.min ?? 1), todayMin: idle[repo] }
      if (waited >= 5 * MIN) found.push({ rule: 'idle-wait', subject: wait.id, repo: wait.repo, target, nums, action: `${label(wait)} waits ${minutes} min while ${free.cpu} CPUs are free (it needs ${need}); idle-wait today ${Math.round(idle[repo])} min, target 0` })
    }
    if (Array.isArray(wait.needs) && wait.needs.includes('stack') && waited >= 5 * MIN) found.push({ rule: 'stack-wait', subject: wait.id, repo: wait.repo, target, nums: { waitedMin: waited / MIN }, action: `${label(wait)} waits ${minutes} min for a stack` })
  }
  for (const lease of look.leases) {
    const [ranMin, used, grant, silent, target] = [(now - lease.since) / MIN, look.used(lease), Number(lease.cpu?.grant), look.silent(lease), { lease: lease.id }]
    if (ranMin >= 10 && Number.isFinite(used) && grant - used >= 2 && used < grant / 2) found.push({ rule: 'booked-unused', subject: lease.id, repo: lease.repo, target, nums: { bookedCpu: grant, usedCpu: used, ranMin }, action: `${label(lease)} booked ${grant} CPUs, uses ${Math.round(used * 10) / 10}` })
    if (ranMin >= 15 && silent >= 15 * MIN) found.push({ rule: 'run-stalled', subject: lease.id, repo: lease.repo, target, nums: { ranMin, silentMin: silent / MIN }, action: `${label(lease)} shows no progress for ${Math.floor(silent / MIN)} min` })
    const soft = look.soft?.(lease), over = (now - Date.parse(soft?.overSince)) / MIN
    if (over >= 10 && !(used <= grant + 0.5 && used != null)) found.push({ rule: 'soft-limit', subject: lease.id, repo: lease.repo, target, action: `${label(lease)} used ${soft.usedCpu} CPUs, grant ${grant}, ${Math.floor(over)} min; at nice 10` })
  }
  return found
}

// ── kit 1.9.3 (114.2): a busy run is not stalled; a give-back only when it makes the room ──
const [BUSY_CPU, BUSY_MEM, BUSY_MAX_MS, RANK] = [0.5, 100 * 1024 ** 2, 60 * MIN, ['release', 'final', 'builder', 'nightly']]
/** Busy, not silent. act: broker-caps.mjs activity(lease) ({ cpu, memDelta } over 60 s): 0.5 CPU or more, or memory
 * moved 100 MB or more (memDelta null: CPU alone), progress at most 60 min old (ageMs). No CPU reading: false (1.9.2). */
export const busy = (act, ageMs) => Number.isFinite(act?.cpu) && ageMs <= BUSY_MAX_MS && (act.cpu >= BUSY_CPU || (Number.isFinite(act.memDelta) && act.memDelta >= BUSY_MEM))
/** The ms a run shows no progress: 0 when busy (its age: since its progress file's time `at`, else since it started);
 * else as 1.9.2: the age of the file, or with none its whole run when it used (CPUs, `used`) under 0.05, else 0. */
export const silence = (now, lease, at, used, act) => (busy(act, now - (Number.isFinite(at) ? at : lease.since)) ? 0
  : Number.isFinite(at) ? now - at : Number.isFinite(used) && used < 0.05 ? now - lease.since : 0)
/** A give-back can lower a capped lease of a lower class than the head above its minimum (no head: false); with free
 * (booked { cpu, mem, short }) those leases must cover what the head lacks, as giveBack counts (gb: GB used). */
export const lowerable = (leases, head, free, gb = () => 0) => {
  const low = head ? leases.filter((o) => typeof o?.scope === 'string' && RANK.indexOf(o.class) > RANK.indexOf(head.class)) : []
  const has = (k, at = (o) => o[k].min) => low.reduce((n, o) => n + Math.max(0, o[k].grant - at(o)), 0)
  if (!(has('cpu') + has('mem') > 0)) return false
  const need = (k) => head[k].min - free[k] + (free.short?.[k] ?? 0)
  return !free || ((need('cpu') > 0 || need('mem') > 0) && has('cpu') >= need('cpu') &&
    has('mem', (o) => Math.max(o.mem.min, Math.min(o.mem.grant, 1.25 * (+gb(o) || 0)))) >= need('mem'))
}
/** lendRoom's `used`: broker-caps.mjs used(lease, sys) when there; else 1.9.2's cpuUsed, and useOf if there. */
export const useReader = (caps, sys) => (typeof caps.used === 'function' ? (one) => caps.used(one, sys)
  : (one) => ({ cpu: caps.cpuUsed(one, sys), mem: typeof caps.useOf === 'function' ? caps.useOf(one, sys) : null }))

/** The batch checks of an epic on a commit (batch-records.mjs lines): { ran (parts), ranRed (parts whose newest line
 * is not green and with ANY line on that commit that ran red, a run of 1 s or more: a later refused start never hides
 * it), redAt (ms), cancelled (newest line ended by a signal in under 1 s: stopped by someone, never started again),
 * never (newest line red in under 1 s with no signal: refused, not clean at the start; none once a part ran red) }. */
export function batchPlan(lines, epic, commit) {
  const all = lines.filter((line) => line.epic === epic && line.commit === commit)
  const parts = [...new Map(all.map((line) => [line.part, line])).values()]
  const red = (l) => l.exit !== 0 || l.signal !== null || l.clean !== true
  const ranRed = all.filter((l) => red(l) && l.ranS >= 1 && red(parts.find((p) => p.part === l.part)))
  const short = parts.filter((l) => red(l) && l.ranS < 1)
  const redParts = [...new Set(ranRed.map((l) => l.part))]
  return { ran: parts.map((l) => l.part), ranRed: redParts, redAt: Math.max(0, ...ranRed.map((l) => Date.parse(l.time))),
    cancelled: short.filter((l) => l.signal !== null).map((l) => l.part), never: redParts.length > 0 ? [] : short.filter((l) => l.signal === null).map((l) => l.part) }
}

/** The builders an epic's lead should start. batches: BATCHES.md's text (its `Batch <label>` headings give the order);
 * stories: [{ id, text, started, merged }]; max: workers.max. A story is approved when its `**Status**:` starts with
 * Approved; in flight when started and not merged. { next, first (approved stories of the next batch, none of whose
 * stories is in flight, at most the free slots), more (other approved stories not started, any batch, the slots left),
 * inflight (ids) }. */
export function storyPlan(batches, stories, max) {
  const order = [...String(batches).matchAll(/^#{1,6}\s+Batch\s+([0-9]{1,3}[a-z]?)\b/gm)].map((m) => m[1])
  const all = stories.map((s) => ({ ...s, batch: /^\*\*Batch(?:es)?\*\*:\s*([0-9]{1,3}[a-z]?)\b/m.exec(s.text)?.[1] ?? null, approved: /^\*\*Status\*\*:\s*approved\b/im.test(s.text) }))
  const rank = (s) => (order.includes(s.batch) ? order.indexOf(s.batch) : order.length)
  const inflight = all.filter((s) => s.started && !s.merged)
  const todo = all.filter((s) => s.approved && !s.started && !s.merged).sort((a, b) => rank(a) - rank(b))
  let free = Math.max(0, max - inflight.length)
  const next = order.find((batch) => all.some((s) => s.batch === batch && s.approved && !s.merged))
  const first = inflight.some((s) => s.batch === next) ? [] : todo.filter((s) => s.batch === next).slice(0, free).map((s) => s.id)
  free -= first.length
  return { next, first, more: todo.filter((s) => !first.includes(s.id)).slice(0, free).map((s) => s.id), inflight: inflight.map((s) => s.id) }
}

/** The environment of a detached start (the process's without the SAEN_ variables of a lease the pass may run in,
 * SAEN_STATE_DIR kept), and of the judgement agent (only the variables it needs: no parent session's). */
export const startEnv = (env) => Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith('SAEN_') || key === 'SAEN_STATE_DIR'))
export const judgeEnv = (env) => Object.fromEntries(['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR', 'ANTHROPIC_API_KEY']
  .filter((key) => typeof env[key] === 'string').map((key) => [key, env[key]]))
/** Check records (check-records.mjs) of a story: whether its records pass on `head` (an own-tests record of its tests
 * and one of its units, each exit 0 and clean: it waits for its merge turn), and whether a record of `what` on `head`
 * was written at `since` or later. */
export const passesOn = (records, head) => ['tests', 'units'].every((kind) => records.some((r) => r.kind === 'own-tests' && r.commit === head && r.exit === 0 &&
  r.clean === true && (kind === 'units' ? /-units$/.test(String(r.what)) : !/-units(-shared)?$/.test(String(r.what)))))
export const recordedSince = (records, what, head, since) => records.some((r) => r.kind === 'own-tests' && r.what === what && r.commit === head && Date.parse(r.time) >= since)
/** A units record's `--what` (`<story>-units` or `<story>-units-shared`). */
export const RECORD_WHAT = /^(\d{1,4}\.\d{1,3}[a-z]?)-(units|units-shared)$/
/** A finding for an epic's lead: its action is the `watch:` line itself (the attention line when no driver runs). */
export function watchFinding(rule, repo, epic, subject, ids) {
  return { rule, subject, repo, watch: { epic, ids }, action: watchLine(incidentId(rule, repo, clip(subject)), epic, WATCH_STEPS[rule], ids) ?? `${rule} ${ids}` }
}

/** `git worktree list --porcelain` as [{ path, head, branch }]; `for-each-ref` lines `<name> <commit> <unix time>` as
 * [{ name, commit, time }]. */
export const parseTrees = (text) => String(text).split('\n\n').map((block) => ({ path: /^worktree (\/.*)$/m.exec(block)?.[1],
  head: /^HEAD ([0-9a-f]{40,64})$/m.exec(block)?.[1], branch: /^branch (.+)$/m.exec(block)?.[1] ?? null })).filter((one) => one.path && one.head)
/** The first story id of each merge subject: any subject, not only git's own "Merge branch" (final review Low 10). */
export const mergedIds = (subjects) => new Set(String(subjects).split('\n').map((s) => /(?<![\d.])\d{1,4}\.\d{1,3}[a-z]?(?!\w)/.exec(s)?.[0]))
/** The worktrees a re-run may use: never a builder's or a fixer's, on a story/ or fix/ branch (final review M3). */
export const rerunTrees = (list) => list.filter((one) => !/^refs\/heads\/(story|fix)\//.test(String(one.branch)))
export const parseRefs =(text) => String(text).split('\n').map((line) => line.split(' ')).filter((p) => p.length === 3).map(([name, commit, time]) => ({ name, commit, time: Number(time) }))

/** Which of the new findings a judgement agent is asked about: those of JUDGED with numbers, not asked in 7 days, while
 * fewer than `max` agents ran today. kept: judge.json ({ asked: { id: ms }, day, count }). { items, kept (the next
 * judge.json) }, or null for no agent. */
export function judgeItems(opened, kept, now, max) {
  const asked = Object.fromEntries(Object.entries(kept?.asked ?? {}).filter(([, t]) => now - t < 7 * DAY_MS))
  const day = new Date(now).toISOString().slice(0, 10)
  const count = kept?.day === day ? kept.count ?? 0 : 0
  const items = opened.filter((one) => JUDGED.includes(one.rule) && asked[one.id] === undefined && one.finding?.nums)
  if (items.length === 0 || count >= max) return null
  for (const one of items) asked[one.id] = now
  return { items, kept: { asked, day, count: count + 1 } }
}

/** Whether an answered action fits the live state: live { wait (in the queue now), lease (running now), capsOn,
 * stackPool, idle (broker-idle.mjs review() of the lease, with its repo's settings, calls it idle now), off (the
 * target repo's watchman.fix is off) }. none and tell-lead always fit; with off nothing else does; stop-idle only a
 * builder or nightly run that rule 6's own review calls idle, never a final or release run. */
export function judgeFits(action, live) {
  if (action === 'none' || action === 'tell-lead') return true
  if (live.off === true) return false
  if (action === 'wake') return Boolean(live.wait)
  if (action === 'give-back') return Boolean(live.wait) && live.capsOn === true
  if (action === 'start-stack') return Boolean(live.wait?.needs?.includes?.('stack')) && live.stackPool === true
  return action === 'stop-idle' && ['builder', 'nightly'].includes(live.lease?.class) && live.idle === true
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
