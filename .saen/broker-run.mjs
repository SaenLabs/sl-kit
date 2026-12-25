// broker-run.mjs: starts the command of `broker.mjs run`: the lease, the spawn in its own process group, the signal
// pass-on, the exit code and the `{cpus}` filling.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It was moved out of broker.mjs with no change of behaviour (broker.mjs was at its line cap). broker.mjs calls
// run(asked, system, helpers) and passes the lease functions it owns (acquire, release, grantOf, limitsOf, folder, locked,
// writeEntry, report, Refused, CAPS, BLIND), so nothing is imported from broker.mjs. Importing this file runs nothing.
// A `--record` run's output (1.9.0) goes to `<state folder>/check-records/logs/<repo>-<time>-<random>.log` instead of the
// terminal, and test-summary.mjs's summary of it is printed; the record gets `log` and `summary`. The exit code, the
// signals and the process group are the same. When no log can be made the output goes through as before.
// broker.mjs's argument parser (parse) and its started-from check (startedFrom) moved here too, unchanged, in story
// 113.3 (broker.mjs is held to 470 lines).
// 1.9.2 (story 113.7): `--stacks <n>` (1 to 64, with `--needs stack`) asks the pool for n stacks, all or none (the
// lease's stackCount); `--ports block` asks for a whole port block (broker.portBlock). A run that took pool stacks gets
// SAEN_STACK_ID and SAEN_STACK_NAME (its first stack's number and name), and SAEN_STACK_IDS and SAEN_STACK_NAMES (all of
// them, comma lists in the same order); the name is broker-ports.mjs nameOf of the settings' broker.stacks.names, the
// one take hands a stack to (a pool stack is given only to a run whose settings name it so). Review 113.7b: inside a
// lease, --stacks n above the stacks the outer lease took exits 2; a --stacks run that takes no pool stack (no
// commands.stackUp, no usable pool) ends with exit 1 before its command; a --quiet docker run waits, before its
// command, while a pool stack starts or stops (stillOf).
// 1.9.5 (story 116.9): a lease with a scope runs its command without the session bus address a browser uses to put
// itself in a scope of its own, and a watch moves any process of the command that left the scope back into it
// (broker-escape.mjs).
// 1.9.6 (story 117.4): on macOS a lease's run starts the soft limit watch of broker-soft.mjs, loaded by name beside this
// file (none there: no watch); it ends with the lease.
// 1.9.7 (story 118.2): a command that is HEAD's commands.verifyPr, byte-equal, as `bash -c <text>`, meets the review rule
// first (review-gate.mjs: on an epic's integration branch a commit no done final review covers is refused, exit 2; one
// line says the rule, `off` elsewhere), and, when it exits 0, saves local-gate.mjs's pass record through verify's own
// checks; one line says whether it was saved, and why not (a tree that was not clean, another folder than the top).
// With review-gate.mjs missing or not loadable, that run is refused (exit 2) on an epic's integration branch (fail
// closed, gateAbsent); elsewhere one line says there is no review rule.
// 1.9.8 (story 119.4, H6, M14): that run also meets full-run-rule.mjs planRun, loaded by name (missing: refused, exit 2):
// under the 1.9.8 rules a commit that is neither a default ref's tip nor a release start commit is refused (exit 2); a
// fullCheck.only command (the full browser walk, journeys, phone runs) is refused outside a full check as before, so
// those run only inside full-check.mjs, whose start meets the same rule.
import { randomBytes } from 'node:crypto'
import { existsSync, realpathSync, unlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { constants as osConstants } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import * as BUILDER from './broker-builder.mjs'
import * as ESCAPE from './broker-escape.mjs'
import * as FULL from './broker-full-only.mjs'
import * as LOG from './broker-log.mjs'
import * as NAMES from './broker-names.mjs'
import * as PORTS from './broker-ports.mjs'
import * as RECORDS from './check-records.mjs'
import { openRepo } from './opt-in.mjs'
import { openState, safeText } from './run-ledger.mjs'
import { openLog, pruneLogs, readLog, summarize } from './test-summary.mjs'

const NAME = 'broker'
const DEFAULT_MAX = 4 // CPUs and GB
const DRAIN_MS = 2000 // for output still coming once the command has ended: a process it left behind may hold the pipe
const STILL_MS = 1000 // between two looks of a quiet run at the moving stacks (stillOf)
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const why = (error) => (error instanceof Error ? error.message : String(error))
const tenth = (n) => Math.floor(n * 10 + 1e-9) / 10
const gb = (n) => String(tenth(n))
const signalCode = (name) => 128 + (osConstants.signals[name] ?? 0)

export const command = (argv, cpus, env, system, started) => LOG.runCommand(argv, cpus, env, started, system)
/** A --cpu or --mem maximum as asked: its maximum, else 4, or the minimum when more (R1). */
const maxOf = (range) => range?.max ?? Math.max(range?.min ?? 1, DEFAULT_MAX)
/** `go` with the command's output in a log; then the summary, and `ended` with the log and the counts. */
async function captured(asked, system, h) {
  let log
  try {
    const folder = join(openState(system).path, 'check-records', 'logs')
    const now = system.wall()
    attempt(() => pruneLogs(folder, { now, keep: RECORDS.logKeeper({ ...RECORDS.SYSTEM, ...system }) }))
    log = openLog(folder, `${RECORDS.logName({ ...RECORDS.SYSTEM, ...system })}${new Date(now).toISOString().replace(/[-:.]/g, '')}-${randomBytes(4).toString('hex')}`)
  } catch (error) {
    system.err(`${NAME}: no log for this run, its output goes through (${safeText(why(error))})\n`)
    return go(asked, system, h)
  }
  let [child, closed, facts, broken] = [null, null, null, null]
  const keep = (chunk) => { try { log.write(chunk) } catch (error) { broken ??= why(error) } }
  const own = {
    ...system,
    spawn: (program, args, env) => {
      child = system.spawn(program, args, env, ['inherit', 'pipe', 'pipe']) // the system's spawn takes the stdio
      closed = new Promise((done) => child.once('close', done))
      child.stdout?.on('data', keep)
      child.stderr?.on('data', keep)
      return child
    },
    ...(system.ended ? { ended: (more) => (facts = more) } : {}),
  }
  let code
  try {
    code = await go(asked, own, h)
    if (child !== null) {
      let timer
      await Promise.race([closed, new Promise((done) => (timer = setTimeout(done, DRAIN_MS)))])
      clearTimeout(timer)
      child.stdout?.destroy()
      child.stderr?.destroy()
    }
  } finally {
    try { log.close() } catch (error) { broken ??= why(error) }
    if (!child?.stdout) attempt(() => unlinkSync(log.path)) // nothing ran, or no output came here to keep
  }
  if (!child?.stdout) {
    if (facts !== null) system.ended(facts)
    return code
  }
  const text = readLog(log.path)
  const summary = text === null ? null : summarize(text, log.path)
  if (broken !== null) system.err(`${NAME}: the log is not whole (${safeText(broken)})\n`)
  if (summary !== null) system.out(`${summary.lines.join('\n')}\n`)
  // fail-before's probe says why in lines of its own: they are the kit's, not the test's output, and stay on stderr
  if (asked.what === RECORDS.PROBED) for (const line of text?.split('\n') ?? []) {
    if (line.startsWith('fail-before: probe: ')) system.err(`${safeText(line).slice(0, 500)}\n`)
  }
  if (code === 0 && summary?.counts?.fail > 0) system.out(`test-summary: the command exited 0, but the log counts ${summary.counts.fail} failed\n`)
  if (code !== 0) system.out(`test-summary: the command exited ${code}, so this run is not a pass\n`)
  if (facts !== null) system.ended({ ...facts, log: log.path, summary: summary?.counts ?? null })
  return code
}

/** review-gate.mjs integrationName, the same steps (a test pins the two equal). */
export function integrationName(settingsText, epic) {
  const [, number, slug] = /^(\d+)-(.*)$/.exec(epic) ?? [null, '', '']
  const set = attempt(() => JSON.parse(settingsText)?.integrationBranch)
  const pattern = typeof set === 'string' && set.includes('{NN}') ? set : 'feature/epic-{NN}-{slug}'
  return pattern.replace('{NN}', number).replace('{slug}', slug)
}
/** With review-gate.mjs missing or not loadable (118 fix, fail closed): the refusal of `bash -c <HEAD's
 * commands.verifyPr>` when HEAD's branch, or a branch whose tip is HEAD (final review #3), is an epic's integration
 * branch (as review-gate.mjs judges it); else null. */
export function gateAbsent(argv, system) {
  const opened = attempt(() => openRepo(system.cwd()))
  if (opened?.ok !== true) return null
  const git = (...args) => attempt(() => ({ ...RECORDS.SYSTEM, ...system }).git(opened.top, args), { status: 1, stdout: '' })
  const branch = git('symbolic-ref', '-q', '--short', 'HEAD')
  const head = git('rev-parse', '--verify', 'HEAD^{commit}').stdout.trim()
  const shown = git('cat-file', 'blob', `${head}:.saen/process.json`)
  const text = shown.status === 0 ? String(shown.stdout) : ''
  if (head === '' || argv[2] !== attempt(() => JSON.parse(text)?.commands?.verifyPr)) return null
  const at = git('for-each-ref', '--points-at', head, '--format=%(refname)', 'refs/heads/', 'refs/remotes/')
  const names = [...(branch.status === 0 ? [String(branch.stdout).trim()] : []), ...String(at.stdout).split('\n').filter(Boolean)
    .map((ref) => ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref.split('/').slice(3).join('/'))]
  const listed = git('ls-tree', '-d', '--name-only', `${head}:docs/epics`)
  const folders = listed.status === 0 ? String(listed.stdout).split('\n').filter(Boolean) : []
  const fits = names.map((name) => folders.filter((folder) => integrationName(text, folder) === name)).find((one) => one.length === 1)
  if (fits === undefined) return null
  return `review-gate.mjs is missing beside broker.mjs or cannot be loaded, so the review rule cannot be judged on ${safeText(fits[0])}'s integration branch: ` +
    'commands.verifyPr is refused; put the kit file back (saenlabs-kit process sync)'
}

/** full-run-rule.mjs planRun for HEAD of the working folder's repo (a run of its commands.verifyPr), loaded by name;
 * not there or not loadable: { refused } (fail closed). A promise. */
async function fullRun(system) {
  const rule = await LOG.optional('full-run-rule.mjs', system)
  if (rule === null) return { refused: 'full-run-rule.mjs is missing beside broker.mjs or cannot be loaded, so the full-run rule cannot be judged: commands.verifyPr is refused; put the kit file back (saenlabs-kit process sync)' }
  const opened = attempt(() => openRepo(system.cwd()))
  if (opened?.ok !== true) return null
  const head = rule.SYSTEM.git(opened.top, ['rev-parse', '--verify', 'HEAD^{commit}'])
  return rule.planRun({ top: opened.top, commit: head.status === 0 ? head.stdout.trim() : '', system: { stateDir: system.stateDir, wall: system.wall } })
}

/** The command's run, with the review rule first and the pass record after when it is HEAD's commands.verifyPr
 * (review-gate.mjs forBroker). It is loaded by name, as broker-soft.mjs, only for a `bash -c <text>` command, so no other
 * run reads more and the watchman's copy of the broker stays its own graph; not there: one line, no rule. */
export async function run(asked, system, h) {
  const [program, flag] = asked.command
  const bash = asked.command.length === 3 && basename(program) === 'bash' && flag === '-c'
  const gate = bash ? await LOG.optional('review-gate.mjs', system) : null
  const closed = bash && gate === null ? gateAbsent(asked.command, system) : null // fail closed on an epic's branch
  if (closed !== null) throw new h.Refused(2, closed)
  if (bash && gate === null) system.err(`${NAME}: review-gate.mjs is not beside broker.mjs: no review rule\n`)
  const verifyPr = gate === null ? null : await gate.forBroker(asked.command, system)
  if (verifyPr?.refused !== undefined) throw new h.Refused(2, verifyPr.refused)
  const full = verifyPr === null ? null : await fullRun(system) // 1.9.8: the full-run rule
  if (full?.refused !== undefined) throw new h.Refused(2, full.refused)
  if (verifyPr !== null) system.err(`${NAME}: ${safeText(full?.line ? `${full.line}; ${verifyPr.line}` : verifyPr.line)}\n`)
  const code = await (asked.record ? captured(asked, system, h) : go(asked, system, h))
  const said = verifyPr?.after(code) ?? null
  if (said !== null) system.err(`${NAME}: ${safeText(said)}\n`)
  return code
}

const [STACKS_ARG, MOST_STACKS] = [/^\d{1,2}$/, 64] // --stacks, as broker-stacks.mjs take's stackCount
const CPU_ARG = /^(\d{1,4})(?:-(\d{1,4}))?$/
const MEM_ARG = /^(\d{1,5}(?:\.\d)?)(?:-(\d{1,5}(?:\.\d)?))?G$/
/** broker.mjs's command and its options; throws a Refused(2) when they are badly shaped. h: { Refused, UUID, WHAT,
 * CLASSES, BAD_CLASS } of broker.mjs. */
export function parse([name, ...rest], h) {
  const bad = (message = 'the arguments are missing, unknown or badly shaped') => new h.Refused(2, message)
  if ((name === 'status' && rest.length === 0) || (['status', 'release', 'cancel'].includes(name) && rest.length === 1 && h.UUID.test(rest[0]))) return { name, id: rest[0] }
  if (name !== 'run') throw bad()
  const asked = { name, class: 'builder', cpu: undefined, mem: undefined, what: undefined }
  const range = (match) => {
    if (match === null || !(Number(match[1]) > 0) || Number(match[2] ?? match[1]) < Number(match[1])) throw bad()
    return { min: Number(match[1]), max: match[2] === undefined ? undefined : Number(match[2]) }
  }
  let [seen, at] = [new Set(), 0]
  for (; rest[at] !== '--'; at += 2) {
    const [option, value] = [rest[at], rest[at + 1]]
    if (value === undefined || seen.has(option)) throw bad()
    seen.add(option)
    if (option === '--class' && h.CLASSES.includes(value)) [asked.class, asked.classGiven] = [value, true]
    else if (option === '--class') throw bad(h.BAD_CLASS)
    else if (option === '--cpu') asked.cpu = range(CPU_ARG.exec(value))
    else if (option === '--mem') asked.mem = range(MEM_ARG.exec(value))
    else if (option === '--what' && h.WHAT.test(value)) asked.what = value
    else if (option === '--ports' && (value === 'block' || PORTS.countOf(value) !== null)) asked.ports = value === 'block' ? value : PORTS.countOf(value)
    else if (option === '--stacks' && STACKS_ARG.test(value) && Number(value) >= 1 && Number(value) <= MOST_STACKS) asked.stacks = Number(value)
    else if (['--needs', '--quiet', '--changes'].includes(option)) (asked.names ??= {})[option.slice(2)] = value
    else if (['--record', '--story', '--epic', '--why', '--for'].includes(option)) asked[option.slice(2)] = value
    else throw bad()
  }
  const problem = RECORDS.askProblem(asked) ?? BUILDER.askProblem(asked)
  if (problem !== null) throw bad(problem)
  try { asked.names = NAMES.parseNames(asked.names ?? {}) } catch (error) { throw bad(error.message) }
  if (asked.stacks !== undefined && !asked.names.needs?.includes('stack')) throw bad('--stacks <n> needs --needs stack')
  asked.command = rest.slice(at + 1)
  if (asked.command.length === 0 || asked.command[0] === '') throw bad()
  asked.what ??= basename(asked.command[0]).replace(/[^A-Za-z0-9 ._-]/g, '_').slice(0, 64) || 'a run'
  return asked
}

/** How node started the script at `url`: 'file', 'text' (stdin, -e), 'search' (`node <folder>`, `node x`), or null when
 * imported. As workers.mjs. */
export function startedFrom(url) {
  try {
    const own = fileURLToPath(url)
    if (/^\[eval\d+\]$/.test(basename(own))) return 'text'
    const [, arg] = process.argv
    if (process.execArgv.some((option) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(option))) return null
    const script = realpathSync(own)
    if (existsSync(arg) && realpathSync(arg) === script) return 'file'
    if (!isAbsolute(arg)) return null
    return realpathSync(createRequire(own).resolve(arg)) === script ? 'search' : null
  } catch {
    return null
  }
}

/** A quiet run's last look before its command (113.7b M2): it waits while a pool stack starts or stops (broker-stacks.mjs
 * moving), with one line. Its lease holds no new start back meanwhile (it took its stack, or needs none). */
async function stillOf(lease, stacks, system) {
  for (let said = false; ;) {
    const still = attempt(() => stacks?.moving?.(LOG.moduleSystem(stacks, system)))
    if (!still) return
    if (!said) system.err(`${NAME}: ${lease.class} '${lease.what}' waits for stack ${still.name} (${still.state}) before its command (--quiet ${PORTS.poolKeys({}).quietName})\n`)
    said = true
    await new Promise((done) => system.timer(STILL_MS, done))
  }
}

/** The variables of a run's pool stacks (their numbers, the first one's first): see the top of this file. */
function stackEnv(stacks, settings) {
  const names = stacks.map((n) => PORTS.nameOf(n, PORTS.poolKeys(settings).names))
  return { SAEN_STACK_ID: String(stacks[0]), SAEN_STACK_NAME: names[0], SAEN_STACK_IDS: stacks.join(','), SAEN_STACK_NAMES: names.join(',') }
}

async function go(asked, system, h) {
  const { acquire, release, grantOf, limitsOf, folder, locked, writeEntry, report, Refused, CAPS, BLIND } = h
  const env = system.env()
  if (env.SAEN_BROKER === 'off') {
    const dropped = [...Object.entries(asked.names ?? {}).flatMap(([kind, list]) => list.map((name) => `--${kind} ${name}`)), ...(asked.ports ? [`--ports ${asked.ports}`] : []), ...(asked.stacks ? [`--stacks ${asked.stacks}`] : [])]
    system.err(`${NAME}: off (SAEN_BROKER=off), running directly${dropped.length > 0 ? `; not held: ${dropped.join(', ')}` : ''}\n`)
    const cpus = maxOf(asked.cpu)
    return command(asked.command, cpus, PORTS.withPorts({ ...env, SAEN_CPUS: String(cpus), SAEN_MEM_GB: gb(maxOf(asked.mem)) }, []), system)
  }
  const outer = env.SAEN_LEASE === undefined ? null : attempt(() => grantOf(env.SAEN_LEASE, system))
  const missing = outer === null ? null : await NAMES.outerMissing(env.SAEN_LEASE, asked.names, system) // names: the outer lease's only
  if (missing !== null) throw new Refused(2, `inside lease ${env.SAEN_LEASE}, which does not hold ${missing}: pass the names to the outer run`)
  const only = await FULL.refusal(asked.command, outer === null ? null : env.SAEN_LEASE, system) // fullCheck.only
  if (only !== null) throw new Refused(2, only)
  const quotes = outer === null && asked.why !== undefined ? await LOG.optional('full-run-rule.mjs', system) : null // R22: an owner-named --why
  const judged = quotes?.useOwnerWhy ? { ...system, ownerWhy: (facts) => quotes.useOwnerWhy(facts, { stateDir: system.stateDir, wall: system.wall, ...(system.home ? { home: system.home } : {}) }) } : system
  const size = outer === null ? BUILDER.check(asked, judged, () => folder(system, true).state) : null // a builder's own checks (112.26)
  if (size !== null) throw new Refused(2, size)
  if (outer !== null) { // inside a live lease: no second lease, the command runs within its grant (R12), and its ports
    const block = asked.ports === 'block' ? Math.max(1, PORTS.portsOf(outer).length) : asked.ports // a block inside: the outer lease's
    const [cpus, mem, held] = [Math.min(maxOf(asked.cpu), outer.cpu), tenth(Math.min(maxOf(asked.mem), outer.mem)), asked.ports ? PORTS.insideOf(block, outer, env.SAEN_LEASE) : null]
    if (held?.refused) throw new Refused(2, held.refused)
    const outerStacks = outer.stacks?.length ?? 0 // 113.7b M3: --stacks inside a lease only within what it took
    if (asked.stacks > outerStacks) throw new Refused(2, `inside lease ${env.SAEN_LEASE}, which holds ${outerStacks} pool stacks: pass --stacks to the outer run`)
    system.err(`${NAME}: inside lease ${env.SAEN_LEASE}, running within its grant (${cpus} CPUs, ${gb(mem)} GB)\n`)
    const inner = { ...env, SAEN_CPUS: String(cpus), SAEN_MEM_GB: gb(mem) }
    return command(asked.command, cpus, held === null ? inner : PORTS.withPorts(inner, held.ports), system)
  }
  if (env.SAEN_LEASE !== undefined) system.err(`${NAME}: SAEN_LEASE names no live lease of this user; it is ignored\n`)
  const { settings } = limitsOf(system)
  let [stop, signal] = [new AbortController(), null]
  const off = system.onSignals((name) => ((signal ??= name), stop.abort()))
  const spec = { class: asked.class, cpu: asked.cpu, mem: asked.mem, what: asked.what, names: asked.names, ports: asked.ports, stacks: asked.stacks, abort: stop.signal, scoped: true, memCap: asked.mem !== undefined, for: asked.for ?? (asked.classGiven && asked.class === 'builder' ? BUILDER.FOR_DEFAULT : undefined) }
  const lease = await acquire(spec, system).then((granted) => (off(), granted), (error) => (off(), { error }))
  if (!lease.error && signal !== null) await release(lease.id, system).catch(() => {}) // stopped as it was granted
  if (lease.error || signal !== null) return signal === null ? report(lease.error, system) : signalCode(signal)
  const [{ cpu, mem }, where, ports] = [lease, folder(system, false), PORTS.portsOf(lease)]
  system.err(`${NAME}: ${lease.class} '${lease.what}' starts with ${cpu.grant} CPUs, ${gb(mem.grant)} GB${ports.length > 0 ? `, ports ${ports.join(',')}` : ''}${BLIND.has(lease) ? ` (${PORTS.BLIND})` : ''}\n`)
  LOG.kickWatchman(settings, system)
  const [{ found, on }, progress] = [await LOG.modules(system), LOG.progressFile(lease.id, system)]
  let [code, watch, pressure, stack, idleMin, own, facts, escape, softWatch] = [1, await NAMES.watchQuiet(lease, system), null, null, null, null, {}, null, null]
  // facts at once, the lease file under the lock: the reap at the run's end reads facts, even while the lock is held
  const note = (more) => (Object.assign(facts, more), locked(where, lease, system, () => existsSync(join(where.dir, `${lease.id}.json`)) && writeEntry(where.dir, `${lease.id}.json`, { ...lease, ...facts })))
  try {
    const noteStack = (n, got) => note({ stack: n, ...(Array.isArray(got?.stacks) ? { stacks: got.stacks } : {}) }) // N stacks: all of them
    if (lease.needs?.includes('stack') && found.stacks !== null) stack = await LOG.takeStack(lease, settings, found.stacks, noteStack, system)
    if (lease.stackCount !== undefined && stack === null) throw new Error(`--stacks ${lease.stackCount}: no pool stack was taken (commands.stackUp not set, or the pool cannot be used), so the run does not start`)
    if (lease.quiet?.includes(PORTS.poolKeys({}).quietName)) await stillOf(lease, found.stacks, system) // 113.7b M2
    if (['final', 'release'].includes(lease.class)) pressure = await on('psi', 'watchPressure', lease, settings)
    const extra = { ...(progress ? { SAEN_PROGRESS_FILE: progress } : {}), ...(stack === null ? {} : stackEnv(facts.stacks ?? [stack], settings)) }
    const leaseEnv = PORTS.withPorts({ ...env, SAEN_LEASE: lease.id, SAEN_CPUS: String(cpu.grant), SAEN_MEM_GB: gb(mem.grant), ...extra }, ports)
    own = await on('idle', 'watchOwn', stack === null ? lease : { ...lease, stack }, settings) // rule 6 on its own lease (R47), its stack's containers too (M4)
    escape = lease.scope === undefined ? null : ESCAPE.watchEscapes(lease, () => ({ pid: facts.pgid, start: facts.pgidStart }), system) // 116.9: none leaves the scope; L6
    const soft = system.platform === 'darwin' ? await LOG.optional('broker-soft.mjs', system) : null // 117.4: macOS soft limits
    softWatch = attempt(() => soft?.watchSoft(lease, () => ({ pid: facts.pgid, start: facts.pgidStart }), LOG.moduleSystem(soft, system)))
    code = await command(CAPS.command(lease, asked.command), cpu.grant, lease.scope === undefined ? leaseEnv : ESCAPE.withoutBus(leaseEnv), system, (group) => note(group)) // the reap's group (M2)
  } catch (error) {
    code = report(error, system) // a stack that could not start
  } finally {
    attempt(() => pressure?.stop()); attempt(() => own?.stop()); attempt(() => escape?.stop()); attempt(() => softWatch?.stop()); watch.stop()
    const free = () => release(lease.id, system).catch((error) => system.err(`${NAME}: the lease ${lease.id} could not be freed (its process's end frees it): ${safeText(why(error))}\n`))
    idleMin = await LOG.endRun({ ...lease, ...facts }, { stack, settings, on, free }, system)
  }
  if (idleMin !== null) return system.err(`${NAME}: stopped '${safeText(lease.what).slice(0, 200)}' after ${idleMin} min idle (rule 6); do not retry, report it\n`), 75
  system.err(`${NAME}: ${lease.class} '${lease.what}' finished with exit ${code}\n`)
  return code
}
