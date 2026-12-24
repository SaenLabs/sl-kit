// full-check-plan.mjs: the plan of a full run, checked before anything long starts (kit 1.9.0): the preflight, the
// dry run's plan line, the shard count, the smoke part and the rule that a red run is re-run first.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's scripts beside it. It starts git through the caller's system, and /bin/bash with
// the repo's own commands.stackDoctor. It writes nothing and takes no lease. Importing it runs nothing; it has no
// command line. full-check.mjs calls it; gate-list.mjs takes integrationName from it.
//
// `plan` prints the preflight lines and one plan line; it starts, takes and writes nothing, and exits 0 only when
// every line passes, else 3. `start` runs the same preflight first. --list F: a gate-list.mjs file, whose check names
// must be known to the change map.
//
// PREFLIGHT, one line each, `ok` or `refused: <why>`: node (owed.mjs nodeCheck), tree (work-state.mjs), integration tip
// (HEAD holds the epic's integration branch, when there is one), stack doctor (commands.stackDoctor, each free pool
// stack of the repo, the ones the run can use, when the text holds {stack}, in parallel, each within 60 s), and with a gate list, check names and the list's
// own state. A name is known when it is a file tracked at HEAD; a change map must exist, and what it holds is never
// read. A list marked not checked, or with an unread file that has no check, is refused.
// SHARDS: the largest count from fullCheck.minShards up that the free CPUs and the lease's class range fit, at most 16.
// The lease is never raised. One shard while there is room for more is refused, except when the repo's own
// broker.classCpu.final is the limit: then one warning line, and it passes.
// The plan line names the SAEN_SHARDS of that count and, when shard-demand.mjs has one, the suggested count beside it.
// SMOKE: with commands.keyChecks set, the check runs it first in the same shell group and environment, and a red one
// ends the check before commands.verifyPr starts. Its exit code and seconds go to smoke.txt in the run's folder. The
// smoke's SAEN_COMPLETE_FILE is removed after it, green or red, so it never stands for the long chain's; after a green
// one SAEN_RUN_DIR and SAEN_MAP_DIR are emptied too.
// RE-RUN FIRST: after the epic's newest finished full run is red on an earlier commit, a new one is refused unless
// --again is given. It is allowed, with one line saying why, where a re-run cannot work: a later re-run said FULL (exit
// 3), a dirty tree, a command rerun.mjs needs is not set, or, where the run saves its list, no or an incomplete list
// or another commands.failureList. With the red run's folder gone this rule refuses nothing: full-check-results.mjs's
// own rule still refuses where re-runs can carry the run. A run that timed out or went over its memory limit ended on
// a signal and does not count as red; neither do refused, cancelled, incomplete, cut and changed runs. A red and cut
// run (red-cut.mjs, kit 1.9.5) counts as red; until its cut files are cleared the refusal names them first.
//
// Exports: MAX_SHARDS, DOCTOR_MS, integrationName, readGateList, sized, smoked, readSmoke, skipNote, whyOf, smokeWhy, check, BadList.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { reserveOf } from './broker-caps.mjs'
import { list as poolStacks } from './broker-stacks.mjs'
import { snapshot as brokerSnapshot } from './broker.mjs'
import { findMap } from './change-map.mjs'
import { redStart } from './chain-links.mjs'
import { read as readCheckRecords, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { epicOfRun } from './full-check-results.mjs'
import { nodeCheck } from './owed.mjs'
import { uncleared } from './red-cut.mjs'
import { rerunLines } from './rerun-records.mjs'
import { safeText } from './run-ledger.mjs'
import { planNote } from './shard-demand.mjs'
import { workState } from './work-state.mjs'

export const MAX_SHARDS = 16
export const DOCTOR_MS = 60_000
const MAX_LIST = 4 * 1024 * 1024
const PATTERN = 'feature/epic-{NN}-{slug}'
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const short = (commit) => commit.slice(0, 12)
const quoted = (text) => `'${String(text).replace(/'/g, "'\\''")}'`
const minutes = (seconds) => `${(seconds / 60).toFixed(1)} min`

export class BadList extends Error {}

/** The integration branch of the epic folder `<NN>-<slug>`, by the settings' integrationBranch pattern. */
export function integrationName(settingsText, epic) {
  const [, number, slug] = /^(\d+)-(.*)$/.exec(epic) ?? [null, '', '']
  const set = attempt(() => JSON.parse(settingsText)?.integrationBranch)
  const pattern = typeof set === 'string' && set.includes('{NN}') ? set : PATTERN
  return pattern.replace('{NN}', number).replace('{slug}', slug)
}

/** A gate list file: { names (readers.checks and screenGroups[].checks), why (null, or why it is not checked) }. */
export function readGateList(path) {
  const bad = (why) => { throw new BadList(`the gate list ${safeText(path)} ${why}`) }
  const stat = attempt(() => lstatSync(path))
  if (stat === null) bad('cannot be read')
  if (stat.isSymbolicLink() || !stat.isFile()) bad('is a link or not a file')
  if (stat.size > MAX_LIST) bad('is over 4 MiB')
  const value = attempt(() => JSON.parse(readFileSync(path, 'utf8')))
  const names = attempt(() => [...value.readers.checks, ...value.screenGroups.flatMap((one) => one.checks)])
  if (names === null || !names.every((name) => typeof name === 'string')) bad('is not a gate list (not JSON, or no checks)')
  const open = attempt(() => value.unread.some((one) => one.checks.length === 0), false)
  const why = value.notChecked === true ? `it is marked not checked${typeof value.rest === 'string' ? ` (${value.rest})` : ''}`
    : open ? 'it has an unread file with no check' : null
  return { names: [...new Set(names)], why }
}

// ── shards ───────────────────────────────────────────────────────────────────
/** The CPUs that are free now: the broker's figure, else all but the reserve. */
function freeCpus(settings, system, cpus) {
  const free = attempt(() => brokerSnapshot(system).free?.cpu)
  return Number.isFinite(free) ? free : cpus - reserveOf(settings, cpus, 0).reserveCpu
}

/** planOf's plan with its shard count: { ...plan, shards, free }, the lease as it was; no shards: as it came. */
export function sized(plan, settings, system) {
  const cpus = attempt(() => system.cpus())
  if (!plan.on || plan.cpu === undefined || !Number.isInteger(cpus)) return plan
  const { minShards, cpuPerShard: per } = settings.fullCheck
  const free = freeCpus(settings, system, cpus)
  const max = plan.cpu.max ?? Infinity
  const want = Math.min(MAX_SHARDS, Math.max(minShards, Math.floor(Math.min(free, max) / per)))
  return { ...plan, shards: Math.max(1, Math.min(want, Math.floor(max / per))), free }
}

/** The line for a plan of one shard while there is room for more, or null: refused, or a warning. */
function oneShard(plan, settings, time) {
  if (plan.shards !== 1) return null
  const { minShards, cpuPerShard: per } = settings.fullCheck
  if (plan.free < Math.max(2, minShards) * per) return null
  const own = settings.broker?.classCpu?.final ?? 'half-3/4'
  const max = plan.cpu.max ?? Infinity
  if (own !== 'half-3/4' && max < 2 * per) {
    const text = `shards: warning: 1 shard, broker.classCpu.final (${own}) limits the run to ${max} CPUs while ${plan.free} are free (${per} CPUs each); ${time}`
    return { ok: true, warning: true, text: safeText(text) }
  }
  return line('shards', `the plan is 1 shard while ${plan.free} CPUs are free, room for ${Math.floor(plan.free / per)} shards (${per} CPUs each)`)
}

// ── the smoke part ───────────────────────────────────────────────────────────
/** `command` with commands.keyChecks first, when set: a red one ends it before `command`. `env`: the run's SAEN_*. */
export function smoked(command, keyChecks, file, env = {}) {
  if (typeof keyChecks !== 'string' || keyChecks.trim() === '') return command
  const { SAEN_COMPLETE_FILE: complete, SAEN_RUN_DIR: run, SAEN_MAP_DIR: map } = env
  return ['_t=$SECONDS', '(', keyChecks, ')', '_c=$?',
    `printf '%s %s\\n' "$_c" "$((SECONDS - _t))" > ${quoted(file)}`,
    ...(complete === undefined ? [] : [`rm -rf -- ${quoted(complete)} || exit 125`]),
    '[ "$_c" = 0 ] || exit "$_c"',
    ...[run, map].filter((dir) => dir !== undefined).map((dir) => `find ${quoted(dir)} -mindepth 1 -delete || exit 125`),
    `exec /bin/bash -c ${quoted(command)}`].join('\n')
}

/** { code, seconds } of the smoke part, or null. */
export function readSmoke(file) {
  const found = /^(\d{1,3}) (\d{1,9})\n$/.exec(attempt(() => readFileSync(file, 'utf8').slice(0, 64), ''))
  return found === null ? null : { code: Number(found[1]), seconds: Number(found[2]) }
}

/** What `start` adds to its plan line when there is no smoke part. */
export const skipNote = (settings) => (settings.commands?.keyChecks ? '' : '; smoke skipped (commands.keyChecks is not set)')

/** A finished run's `why`: a red smoke first, when the run failed, then the runner's own reason; or null. */
export const whyOf = (result, smoke, reason) => [result === 'failed' ? smokeWhy(smoke) : null, reason].filter(Boolean).join('; ') || null

export const smokeWhy = (smoke) => (smoke !== null && smoke.code !== 0
  ? `smoke failed after ${minutes(smoke.seconds)}: the long chain did not start` : null)

// ── the preflight ────────────────────────────────────────────────────────────
const line = (name, why) => ({ ok: why === null, text: `${name}: ${why === null ? 'ok' : `refused: ${safeText(why)}`}` })

/** One run of the doctor text: null when it passed, else why not. */
function doctorRun(text, top, env, ms) {
  return new Promise((done) => {
    const child = attempt(() => spawn('/bin/bash', ['-c', text], { cwd: top, env, detached: true, stdio: 'ignore' }))
    if (child === null) return done('cannot start')
    let late = false
    const timer = setTimeout(() => {
      late = true
      attempt(() => process.kill(-child.pid, 'SIGKILL'))
    }, ms)
    const finish = (why) => (clearTimeout(timer), done(why))
    child.on('error', () => finish('cannot start'))
    child.on('exit', (code, signal) => finish(late ? 'timed out' : code === 0 ? null : `failed (${signal ?? `exit ${code}`})`))
  })
}

/** The stack doctor lines: one for each stack the run can use. */
async function doctors(top, settings, system) {
  const hook = settings.commands?.stackDoctor
  if (typeof hook !== 'string' || hook === '') return [line('stack doctor', null)]
  const repo = attempt(() => system.repo(top).repo)
  const stacks = hook.includes('{stack}')
    // only a free stack is one the run can be given: one starting, resetting, busy or failed is another run's or none
    ? attempt(() => (system.poolStacks ?? poolStacks)(system).filter((one) => one.repo === repo && one.state === 'free')
      .map((one) => one.stack), [])
    : [null]
  if (stacks.length === 0) return [{ ok: true, text: 'stack doctor: ok (no free pool stack)' }]
  // `{stack}` is the stack's own name, as in the stack commands (broker-stacks.mjs, 113.7 M4); SAEN_STACK_ID its number
  const names = new Map(attempt(() => (system.poolStacks ?? poolStacks)(system).filter((one) => one.repo === repo).map((one) => [one.stack, one.name ?? String(one.stack)]), []))
  return Promise.all(stacks.map(async (n) => {
    const env = { ...system.env() }
    delete env.SAEN_STACK_ID
    if (n !== null) env.SAEN_STACK_ID = String(n)
    const why = await doctorRun(n === null ? hook : hook.replaceAll('{stack}', names.get(n) ?? String(n)), top, env, system.doctorMs ?? DOCTOR_MS)
    const name = n === null ? 'stack' : `stack ${n}`
    return line(`${name} doctor`, why === null ? null : `${name} doctor ${why}`)
  }))
}

/** The tip line: HEAD must hold the epic's integration branch. */
function tipLine(top, head, epic, system) {
  if (epic === undefined) return line('integration tip', null)
  const shown = system.git(top, ['cat-file', 'blob', `${head}:.saen/process.json`])
  const name = integrationName(shown.ok ? shown.stdout.toString('utf8') : '', epic)
  if (!system.git(top, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]).ok) return line('integration tip', null)
  const held = system.git(top, ['merge-base', '--is-ancestor', `refs/heads/${name}`, head]).ok
  return line('integration tip', held ? null : `HEAD does not hold the tip of ${name}: merge it first`)
}

/** The check names line: each name is a file tracked at HEAD, and there is a change map (its content is not read). */
function namesLine(names, { top, head, settings, system }) {
  const map = findMap({ top, base: head, head, maxCommits: settings.batchCheck.mapMaxCommits }, records(top, system))
  if (map.dir === undefined) return line('check names', 'no change map: names not checked')
  const listed = system.git(top, ['ls-tree', '-r', '-z', '--name-only', head])
  if (!listed.ok) return line('check names', 'the files at HEAD cannot be listed')
  const known = new Set(listed.stdout.toString('utf8').split('\0'))
  const unknown = names.filter((name) => !known.has(name))
  return line('check names', unknown.length === 0 ? null : unknown.map((name) => `unknown check: ${safeText(name)}`).join('; '))
}

const records = (top, { stateDir, wall }) => ({ ...RECORDS_SYSTEM, stateDir, wall, cwd: () => top, err: () => {} })

// ── re-run first ─────────────────────────────────────────────────────────────
/** Why rerun.mjs cannot start from the red full run `red`, or null. */
function noRerun({ top, head, epic, plan }, red, system) {
  const own = records(top, system)
  const behind = (a, b) => system.git(top, ['merge-base', '--is-ancestor', a, b]).ok
  if (attempt(() => rerunLines({ epic }, own), []).some((one) => one.exit === 3 && one.commit !== red.commit &&
    behind(red.commit, one.commit) && behind(one.commit, head))) return 'a re-run since it said FULL'
  if (!red.clean) return 'it ran on a dirty tree'
  const needed = ['failureList', 'checksForChange', 'runChecks']
  const shown = system.git(top, ['cat-file', 'blob', `${head}:.saen/process.json`])
  const commands = attempt(() => JSON.parse(shown.stdout.toString('utf8')).commands) ?? {}
  const unset = needed.find((name) => !commands[name])
  if (unset !== undefined) return `commands.${unset} is not set`
  if (!plan.on) return null // no list is saved: rerun.mjs reads the run's folder
  const failureList = createHash('sha256').update(commands.failureList).digest('hex')
  const start = attempt(() => redStart(red, { top, epic, failureList }, own), { line: 'its saved list cannot be read' })
  return start.line === undefined ? null : start.line.replace(/^.*? was red and |: run the full check$/g, '')
}

/** For the epic's red newest full run: { refused } (re-run it first), { note } (no re-run can work) or {}. */
function rerunFirst(asked, system) {
  const { top, head, epic, runs, again } = asked
  if (again !== undefined || epic === undefined) return {}
  const behind = (a, b) => system.git(top, ['merge-base', '--is-ancestor', a, b]).ok
  const all = attempt(() => readCheckRecords({ epic }, records(top, system)), []).map((one, n) => ({ ...one, n }))
  const red = all.filter((one) => one.kind === 'full-run' &&
    (one.what === 'pass' || (one.what === 'fail' && one.signal === null)) && behind(one.commit, head)).at(-1)
  if (red === undefined || red.what !== 'fail' || red.commit === head) return {}
  const cannot = noRerun(asked, red, system)
  if (cannot !== null) return { note: `re-run first: not required: ${cannot}` }
  const run = runs.findLast((one) => one.result !== 'missing' && one.result !== 'bad' && one.result.state === 'failed' &&
    one.record !== 'missing' && one.record !== 'bad' && one.record.commit === red.commit)
  if (run === undefined) return {}
  const folder = existsSync(join(run.path, 'out')) ? join(run.path, 'out') : run.path
  const cut = uncleared(red, all) // a red and cut run ran only what ran until its cuts are cleared (red-cut.mjs)
  const clear = cut.length === 0 ? '' : ` and ${cut.length} of its cut files are not cleared: clear each with a ` +
    `cut-rerun on ${short(red.commit)} (node .saen/full-check.mjs cut --run ${run.id}), then`
  return { refused: `the last full run is red${clear}: run node .saen/rerun.mjs --run ${folder} --since ${short(red.commit)} first` }
}

// ── the plan line ────────────────────────────────────────────────────────────
/** `planned time: ...` from the epic's last green full run and the last smoke, never a guess. */
function plannedTime({ top, epic, runs }, system) {
  const own = records(top, system)
  const green = epic === undefined ? undefined
    : attempt(() => readCheckRecords({ kind: 'full-run', epic }, own), []).findLast((one) => one.what === 'pass')
  const smoke = runs.map((one) => one.result?.smoke).findLast((one) => Number.isFinite(one?.seconds) && one.code === 0)
  if (green === undefined && smoke === undefined) return 'planned time: not measured'
  return `planned time: smoke ${smoke === undefined ? 'not measured' : minutes(smoke.seconds)}, long chain ` +
    (green === undefined ? 'not measured' : minutes(green.ranS))
}

function planLine(asked) {
  const { settings, plan, command } = asked
  const smoke = typeof settings.commands?.keyChecks === 'string' && settings.commands.keyChecks.trim() !== ''
  const order = [plan.on ? 'units (required green, not run here)' : 'units (not required here)',
    smoke ? 'smoke (commands.keyChecks)' : 'smoke skipped (commands.keyChecks is not set)', 'the long chain']
  const max = plan.cpu?.max
  const shards = plan.shards === undefined ? 'no shards' : `up to ${plan.shards} shards`
  const cpus = plan.cpu === undefined ? 'CPUs as the broker grants' : `${plan.cpu.min}${max === undefined ? ' or more' : ` to ${max}`} CPUs`
  const given = plan.shards === undefined ? '' : `SAEN_SHARDS ${plan.shards}${asked.suggested ?? ''}; ` // 118.6
  return `plan: runs ${command}; order: ${order.join(', ')}; ${shards}; ${cpus}; ${given}${asked.time}`
}

/**
 * The preflight, the re-run rule and the plan of a full run of `head`: { ok, lines, refused (the first refusal), line }.
 * asked: { top, head, settings, plan (sized), command (filled), runs (full-check.mjs listRuns), list, again, epic }.
 * Throws BadList for a gate list that cannot be read.
 */
export async function check(asked, system) {
  const { top, head, settings, plan, runs, list } = asked
  const gate = list === undefined ? null : readGateList(list)
  const epic = epicOfRun(asked.epic, top, head, system).epic
  const node = nodeCheck(top)
  const lines = [line('node', node.refuse ?? null), line('tree', workState(top, {}, system)),
    tipLine(top, head, epic, system), ...(await doctors(top, settings, system))]
  if (gate !== null) lines.push(namesLine(gate.names, { top, head, settings, system }))
  if (gate !== null && gate.why !== null) lines.push(line('gate list', gate.why))
  const time = plannedTime({ top, epic, runs }, system)
  const shard = oneShard(plan, settings, time)
  if (shard !== null) lines.push(shard)
  const { refused, note = null } = rerunFirst({ ...asked, epic }, system)
  if (refused !== undefined) lines.push({ ok: false, text: `re-run first: refused: ${safeText(refused)}`, why: refused })
  if (note !== null) lines.push({ ok: true, text: safeText(note) })
  const bad = lines.find((one) => !one.ok)
  return { ok: bad === undefined, note: note === null ? null : safeText(note), warning: lines.find((one) => one.warning)?.text ?? null, lines: lines.map((one) => one.text),
    refused: bad === undefined ? null : (bad.why ?? bad.text), line: planLine({ ...asked, time, suggested: planNote(top, head, system) }) }
}
