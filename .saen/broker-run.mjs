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
import { randomBytes } from 'node:crypto'
import { existsSync, unlinkSync } from 'node:fs'
import { constants as osConstants } from 'node:os'
import { join } from 'node:path'
import * as BUILDER from './broker-builder.mjs'
import * as FULL from './broker-full-only.mjs'
import * as LOG from './broker-log.mjs'
import * as NAMES from './broker-names.mjs'
import * as PORTS from './broker-ports.mjs'
import * as RECORDS from './check-records.mjs'
import { openState, safeText } from './run-ledger.mjs'
import { openLog, pruneLogs, readLog, summarize } from './test-summary.mjs'

const NAME = 'broker'
const DEFAULT_MAX = 4 // CPUs and GB
const DRAIN_MS = 2000 // for output still coming once the command has ended: a process it left behind may hold the pipe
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

export const run = (asked, system, h) => (asked.record ? captured(asked, system, h) : go(asked, system, h))

async function go(asked, system, h) {
  const { acquire, release, grantOf, limitsOf, folder, locked, writeEntry, report, Refused, CAPS, BLIND } = h
  const env = system.env()
  if (env.SAEN_BROKER === 'off') {
    const dropped = [...Object.entries(asked.names ?? {}).flatMap(([kind, list]) => list.map((name) => `--${kind} ${name}`)), ...(asked.ports ? [`--ports ${asked.ports}`] : [])]
    system.err(`${NAME}: off (SAEN_BROKER=off), running directly${dropped.length > 0 ? `; not held: ${dropped.join(', ')}` : ''}\n`)
    const cpus = maxOf(asked.cpu)
    return command(asked.command, cpus, PORTS.withPorts({ ...env, SAEN_CPUS: String(cpus), SAEN_MEM_GB: gb(maxOf(asked.mem)) }, []), system)
  }
  const outer = env.SAEN_LEASE === undefined ? null : attempt(() => grantOf(env.SAEN_LEASE, system))
  const missing = outer === null ? null : await NAMES.outerMissing(env.SAEN_LEASE, asked.names, system) // names: the outer lease's only
  if (missing !== null) throw new Refused(2, `inside lease ${env.SAEN_LEASE}, which does not hold ${missing}: pass the names to the outer run`)
  const only = await FULL.refusal(asked.command, outer === null ? null : env.SAEN_LEASE, system) // fullCheck.only
  if (only !== null) throw new Refused(2, only)
  const size = outer === null ? BUILDER.check(asked, system, () => folder(system, true).state) : null // a builder's own checks (112.26)
  if (size !== null) throw new Refused(2, size)
  if (outer !== null) { // inside a live lease: no second lease, the command runs within its grant (R12), and its ports
    const [cpus, mem, held] = [Math.min(maxOf(asked.cpu), outer.cpu), tenth(Math.min(maxOf(asked.mem), outer.mem)), asked.ports ? PORTS.insideOf(asked.ports, outer, env.SAEN_LEASE) : null]
    if (held?.refused) throw new Refused(2, held.refused)
    system.err(`${NAME}: inside lease ${env.SAEN_LEASE}, running within its grant (${cpus} CPUs, ${gb(mem)} GB)\n`)
    const inner = { ...env, SAEN_CPUS: String(cpus), SAEN_MEM_GB: gb(mem) }
    return command(asked.command, cpus, held === null ? inner : PORTS.withPorts(inner, held.ports), system)
  }
  if (env.SAEN_LEASE !== undefined) system.err(`${NAME}: SAEN_LEASE names no live lease of this user; it is ignored\n`)
  const { settings } = limitsOf(system)
  let [stop, signal] = [new AbortController(), null]
  const off = system.onSignals((name) => ((signal ??= name), stop.abort()))
  const spec = { class: asked.class, cpu: asked.cpu, mem: asked.mem, what: asked.what, names: asked.names, ports: asked.ports, abort: stop.signal, scoped: true, memCap: asked.mem !== undefined, for: asked.for ?? (asked.classGiven && asked.class === 'builder' ? BUILDER.FOR_DEFAULT : undefined) }
  const lease = await acquire(spec, system).then((granted) => (off(), granted), (error) => (off(), { error }))
  if (!lease.error && signal !== null) await release(lease.id, system).catch(() => {}) // stopped as it was granted
  if (lease.error || signal !== null) return signal === null ? report(lease.error, system) : signalCode(signal)
  const [{ cpu, mem }, where, ports] = [lease, folder(system, false), PORTS.portsOf(lease)]
  system.err(`${NAME}: ${lease.class} '${lease.what}' starts with ${cpu.grant} CPUs, ${gb(mem.grant)} GB${ports.length > 0 ? `, ports ${ports.join(',')}` : ''}${BLIND.has(lease) ? ` (${PORTS.BLIND})` : ''}\n`)
  LOG.kickWatchman(settings, system)
  const [{ found, on }, progress] = [await LOG.modules(system), LOG.progressFile(lease.id, system)]
  let [code, watch, pressure, stack, idleMin, own, facts] = [1, await NAMES.watchQuiet(lease, system), null, null, null, null, {}]
  // facts at once, the lease file under the lock: the reap at the run's end reads facts, even while the lock is held
  const note = (more) => (Object.assign(facts, more), locked(where, lease, system, () => existsSync(join(where.dir, `${lease.id}.json`)) && writeEntry(where.dir, `${lease.id}.json`, { ...lease, ...facts })))
  try {
    if (lease.needs?.includes('stack') && found.stacks !== null) stack = await LOG.takeStack(lease, settings, found.stacks, (n) => note({ stack: n }), system)
    if (['final', 'release'].includes(lease.class)) pressure = await on('psi', 'watchPressure', lease, settings)
    const extra = { ...(progress ? { SAEN_PROGRESS_FILE: progress } : {}), ...(stack === null ? {} : { SAEN_STACK_ID: String(stack) }) }
    const leaseEnv = PORTS.withPorts({ ...env, SAEN_LEASE: lease.id, SAEN_CPUS: String(cpu.grant), SAEN_MEM_GB: gb(mem.grant), ...extra }, ports)
    own = await on('idle', 'watchOwn', stack === null ? lease : { ...lease, stack }, settings) // rule 6 on its own lease (R47), its stack's containers too (M4)
    code = await command(CAPS.command(lease, asked.command), cpu.grant, leaseEnv, system, (group) => note(group)) // the reap's group (M2)
  } catch (error) {
    code = report(error, system) // a stack that could not start
  } finally {
    attempt(() => pressure?.stop()); attempt(() => own?.stop()); watch.stop()
    const free = () => release(lease.id, system).catch((error) => system.err(`${NAME}: the lease ${lease.id} could not be freed (its process's end frees it): ${safeText(why(error))}\n`))
    idleMin = await LOG.endRun({ ...lease, ...facts }, { stack, settings, on, free }, system)
  }
  if (idleMin !== null) return system.err(`${NAME}: stopped '${safeText(lease.what).slice(0, 200)}' after ${idleMin} min idle (rule 6); do not retry, report it\n`), 75
  system.err(`${NAME}: ${lease.class} '${lease.what}' finished with exit ${code}\n`)
  return code
}
