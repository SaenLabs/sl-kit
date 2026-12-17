// release-batches.mjs: the release report's per-batch view (kit 1.9.2, story 113.8) and the readers it shares with
// release-speed.mjs's table. Every figure comes from a log a script wrote; one with no such log is "not measured".
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Node built-ins only: it reads
// no file (release-speed.mjs loadSources gives it the sources) and changes nothing. Importing it runs nothing.
//
// A BATCH (release-speed.mjs batchMerges): its stories (`stories`: each id with its branch's first commit time), the
// first of those (`from`), its last story merge (`at`), its parts and its batch check lines after that merge. ITS
// GATE (gateOf): the first check line that makes every part green on one commit; not measured while checks are owed,
// when code changed after it, or when it is not after the merge. ITS SPAN: `from` to its gate, else to the window's end.
// AN EVENT'S BATCH: the batch of a story its `what` names, else the batch `batch <label>` in its `what` names, else the
// one whose check (last merge to gate) holds its time, else the one whose build (`from` to last merge) holds it. A grant
// takes its run's waits with it. A guard stop or a watchman line counts in each batch whose span holds its time.
// THE ROW (batchRows): the clock minutes (`from` to the gate); the idle-CPU wait minutes (target 0): for each run that
// waited, from its first `wait` event whose `machine.idleCpu` is at least the CPUs it `asked` to its grant, not measured
// when no wait of the batch carries `machine`; CPU-minutes booked and used (`end` events: `booked.cpu` and `usedCpu`
// times `ranS`; a run with no `usedCpu` is counted apart); each wait (waitsByName, and the minutes of `stack-wait` ends)
// and each guard stop (stopsOf) with its cause and minutes; what the watchman did (attention lines: one with an `action`
// is a thing done, any other a thing seen); the stories built on a red tip (a first commit after a red check line of an
// earlier batch and before that batch's gate).
// THE REPLAY (replayRows, replayText; `release-report.mjs --replay <file>`): MODELLED, NOT MEASURED. A timeline a person
// wrote from measured records (JSON): { previous: { label, merged, green }, checkMin (one complete batch check),
// rerecordMin (a story's unit record on a new tip), machine: { cpus, reserveCpu, reserveMemGb, availableGb }, batches:
// [{ label, built, merged, fixed (the first fix merge), green, finals: null or { list: { booked, min, usedCpu, ranMin },
// smoke: { min, ranMin } } }] }, times ISO. Each batch is replayed twice, each chained to the batch before as replayed
// the same way. Both: 113.1's overlap, modelled (its merge gate is not run): builds start at the previous batch's last
// merge, take as long as measured; the merge waits for the previous green, then rerecordMin; the first check is red
// after checkMin; the first fix takes as long as measured. BEST CASE (113.2, one fix round): then one complete check
// and the finals. CONSERVATIVE: the measured time from the first fix merge to green, kept. THE FINALS' QUEUE through the
// kit's own code: the smoke's wait as the broker words it with the list booked (broker-status.mjs waitReason) and the
// room 1.9.1's lending gives it (broker-caps.mjs lendRoom): beside the list when that room holds its minimum, else after.
// Exports: waitsByName, stopsOf, gateOf, batchRows, batchText, finalsQueue, replayRows, replayText.
import { lendRoom } from './broker-caps.mjs'
import { waitReason } from './broker-status.mjs'

const PASS = ['pass', 'cached', 'override']
const num = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0)
const round = (value) => Math.round(value * 10) / 10
const sum = (list, of) => list.reduce((total, one) => total + of(one), 0)
const clean = (text) => String(text).replace(/[^\x20-\x7e]/g, '?').replace(/[`|\\[\]<>]/g, '?').slice(0, 100)
const holds = (what, id) => new RegExp(`(?<![0-9.])${String(id).replaceAll('.', '\\.')}(?![0-9])`).test(String(what))
const timeOf = (line) => Date.parse(line.time)
const red = (line) => line.exit !== 0 || !line.clean || Boolean(line.signal)
const GIB = 1024 ** 3

/** Broker wait per resource name in the events: [{ name, waitedS, runs }], the longest first. */
export function waitsByName(events) {
  const reasons = new Map(events.filter((one) => one.type === 'wait').map((one) => [one.lease, String(one.reason)]))
  const out = new Map()
  for (const grant of events.filter((one) => one.type === 'grant' && num(one.waitedS) > 0)) {
    const reason = reasons.get(grant.lease) ?? ''
    const short = /^(\d+(?:\.\d+)?) CPUs \/ (\d+(?:\.\d+)?) GB short/.exec(reason)
    const name = short ? (Number(short[1]) > 0 ? 'CPUs' : 'memory') : /^memory pressure/.test(reason) ? 'memory'
      : /^stack\b/.test(reason) ? 'stack' : /^(\S+) held by /.exec(reason)?.[1] ?? 'other'
    const row = out.get(name) ?? { name, waitedS: 0, runs: 0 }
    out.set(name, { name, waitedS: row.waitedS + grant.waitedS, runs: row.runs + 1 })
  }
  return [...out.values()].sort((a, b) => b.waitedS - a.waitedS || a.name.localeCompare(b.name))
}

/** The guard stops: 2 or more refusals of one guard and key with no pass of that guard between, up to that pass (or
 * the last refusal, said in `notes`): [{ guard, key, from (ms), ms }]. */
export function stopsOf(refusals, timings, notes = []) {
  const events = [
    ...refusals.map((r) => ({ at: timeOf(r), guard: r.guard, key: r.key })),
    ...timings.filter((t) => PASS.includes(t.verdict)).map((t) => ({ at: timeOf(t), guard: t.guard, pass: true })),
  ].sort((a, b) => a.at - b.at)
  const [open, out] = [new Map(), []]
  const close = (id, at) => {
    const run = open.get(id)
    if (run.count >= 2) out.push({ guard: run.guard, key: run.key, from: run.first, ms: at - run.first })
    open.delete(id)
  }
  for (const event of events) {
    if (event.pass) {
      for (const [id, run] of [...open]) if (run.guard === event.guard) close(id, event.at)
      continue
    }
    const id = `${event.guard}\0${event.key}`
    const run = open.get(id) ?? { guard: event.guard, key: event.key, first: event.at, last: event.at, count: 0 }
    open.set(id, { ...run, last: event.at, count: run.count + 1 })
  }
  for (const [id, run] of [...open]) {
    if (run.count >= 2) notes.push(`a ${clean(run.guard)} stop has no later pass: counted up to its last refusal`)
    close(id, run.last)
  }
  return out
}

/** The first check line that makes every part green on one commit, or null. */
function firstGreen({ parts, lines }) {
  const latest = new Map()
  for (const line of lines ?? []) {
    latest.set(`${line.commit} ${line.part}`, !red(line))
    if ((parts ?? []).every((part) => latest.get(`${line.commit} ${part}`))) return line
  }
  return null
}

/** A batch's gate: { green (ms), took (minutes from its last merge) } or { why }. See ITS GATE at the top. */
export function gateOf(batch) {
  const { at, lines, why, changedAfter, owes } = batch
  if (why) return { why }
  if (lines.length === 0) return { why: 'no batch check after its last merge: the gate ran outside it' }
  const line = firstGreen(batch)
  if (line === null) return { why: 'not green yet: no green batch check of every part after its last merge' }
  if (owes || changedAfter?.(line.commit)) return { why: owes ? 'not green yet: owed checks no full run covers' : 'code changed after its first green batch check: a gate ran outside it' }
  const green = timeOf(line)
  return green > at ? { green, took: round((green - at) / 60_000) } : { why: 'the green record is not after the merge: a clock moved' }
}

/** Minutes runs waited while the CPUs they asked were idle: { value, unmeasured } or { why }. See THE ROW at the top. */
function idleWait(grants, waitsOf) {
  const waited = grants.filter((grant) => num(grant.waitedS) > 0)
  if (waited.length === 0) return { value: 0, unmeasured: 0 }
  const firsts = waited.map((grant) => [grant, (waitsOf.get(grant.lease) ?? []).find((wait) => wait.machine !== undefined)])
  if (firsts.every(([, wait]) => wait === undefined)) return { why: 'no idle CPU figure in its wait events' }
  // the broker logs a run's first wait only: idle at least what it asked then counts the whole wait; less is unknown
  const idle = (wait) => Number.isFinite(wait?.machine?.idleCpu) && Number.isFinite(wait?.asked?.cpu) && wait.machine.idleCpu >= wait.asked.cpu
  const read = firsts.filter(([, wait]) => idle(wait))
  return { value: round(sum(read, ([grant, wait]) => Math.max(0, timeOf(grant) - timeOf(wait))) / 60_000), unmeasured: waited.length - read.length }
}

/** CPU-minutes booked and used by the runs that ended: { booked, used (the measured runs), unmeasured, unmeasuredBooked }. */
function cpuMinutes(ends) {
  const runs = ends.filter((end) => Number.isFinite(end.booked?.cpu))
  if (runs.length === 0) return { why: 'no end event with booked CPUs' }
  const measured = runs.filter((end) => Number.isFinite(end.usedCpu))
  const of = (list, cpu) => round(sum(list, (end) => cpu(end) * num(end.ranS)) / 60)
  const rest = runs.filter((end) => !Number.isFinite(end.usedCpu))
  if (measured.length === 0) return { why: `no ended run has its CPU use (${runs.length} runs booked ${of(runs, (end) => end.booked.cpu)})` }
  return { booked: of(measured, (end) => end.booked.cpu), used: of(measured, (end) => end.usedCpu), unmeasured: rest.length, unmeasuredBooked: of(rest, (end) => end.booked.cpu) }
}

/** One row per batch: { name, clock, why?, idle, cpu, waits, watchman, onRed }. `sources`: release-speed.mjs loadSources's. */
export function batchRows(sources) {
  const batches = Array.isArray(sources.batchMerges) ? sources.batchMerges : []
  const end = sources.window?.until ?? Infinity
  const spans = batches.map((batch) => {
    const gate = gateOf(batch)
    return { batch, gate, from: batch.from ?? batch.at, to: gate.green ?? end }
  })
  const inside = (at, from, to) => at >= from && at <= to
  const placeOf = (event) => {
    const at = timeOf(event)
    const label = /\bbatch ([0-9]+[a-z]?)\b/i.exec(String(event.what))?.[1]
    return spans.find(({ batch }) => (batch.stories ?? []).some((story) => holds(event.what, story.id)))
      ?? (label === undefined ? undefined : spans.find(({ batch }) => batch.name.endsWith(` ${label}`) || batch.name === `batch ${label}`))
      ?? spans.find((span) => inside(at, span.batch.at, span.to)) ?? spans.find((span) => inside(at, span.from, span.batch.at))
  }
  const logged = Array.isArray(sources.events) // no event log: no broker figure is 0
  const events = logged ? sources.events : []
  const waitsOf = Map.groupBy(events.filter((event) => event.type === 'wait'), (event) => event.lease)
  const granted = new Set(events.filter((event) => event.type === 'grant').map((event) => event.lease))
  const unplaced = events.filter((event) => event.type !== 'wait' && placeOf(event) === undefined).length
  const placed = Map.groupBy(events.filter((event) => event.type !== 'wait' || !granted.has(event.lease)), placeOf)
  const stops = stopsOf(sources.refusals ?? [], sources.timings ?? [], [])
  const newest = [...new Map((sources.incidents ?? []).map((line) => [line.id, line])).values()].filter((line) => line.level === 'fixed')
  const rows = spans.map((span) => {
    const unread = span.batch.why // no batch could be read: none of its figures is 0
    if (unread) return { name: span.batch.name, clock: null, why: unread, idle: { why: unread }, cpu: { why: unread }, waits: [], watchman: [], onRed: [] }
    const own = placed.get(span) ?? []
    const grants = own.filter((event) => event.type === 'grant')
    const stacks = Map.groupBy(own.filter((event) => event.type === 'stack-wait' && Number.isFinite(event.waitedMin)), (event) => String(event.reason))
    const open = new Set(own.filter((event) => event.type === 'wait').map((event) => event.lease)).size
    const waits = [
      ...(logged ? [] : ['broker waits not measured (no broker event log)']),
      ...waitsByName([...grants, ...grants.flatMap((grant) => waitsOf.get(grant.lease) ?? [])]).map((w) => `${w.name} ${round(w.waitedS / 60)} min (${w.runs} runs)`),
      ...[...stacks].map(([reason, list]) => `stack-wait ${round(sum(list, (event) => event.waitedMin))} min (${list.length} runs): ${reason}`),
      ...(open > 0 ? [`${open} runs waited with no grant (cancelled or still waiting)`] : []),
      ...stops.filter((stop) => inside(stop.from, span.from, span.to)).map((stop) => `${stop.guard} ${stop.key} stop ${round(stop.ms / 60_000)} min`),
    ]
    const during = (line) => inside(timeOf(line), span.from, span.to)
    const ids = (list, label) => [...Map.groupBy(list, label)].map(([name, all]) => (new Set(all.map((line) => line.id)).size > 1 ? `${name} x${new Set(all.map((line) => line.id)).size}` : name))
    const watchman = [
      ...ids(newest.filter(during), (line) => `${line.state === 'done' ? 'did' : 'fix failed'} ${line.rule}`),
      ...ids((sources.queueIdle ?? []).filter(during), (line) => `saw ${line.reason}`),
    ]
    const redUntil = (other) => (other.gate.green ?? (firstGreen(other.batch) ? timeOf(firstGreen(other.batch)) : Infinity))
    const onRed = (span.batch.stories ?? []).filter((story) => spans.some((other) => other !== span && other.batch.at < span.batch.at
      && (other.batch.lines ?? []).some((line) => red(line) && timeOf(line) <= story.at) && redUntil(other) > story.at)).map((story) => story.id)
    const none = { why: 'no broker event log' }
    return {
      name: span.batch.name, clock: span.gate.green === undefined ? null : round((span.gate.green - span.from) / 60_000),
      ...(span.gate.why ? { why: span.gate.why } : {}), idle: logged ? idleWait(grants, waitsOf) : none,
      cpu: logged ? cpuMinutes(own.filter((event) => event.type === 'end')) : none, waits, watchman, onRed,
    }
  })
  return Object.assign(rows, { unplaced })
}

/** The per-batch view as a markdown table, or one line when no batch could be read. */
export function batchText(sources) {
  const rows = batchRows(sources)
  if (rows.length === 0) return `No batch to show${typeof sources.batchMerges === 'string' ? `: ${clean(sources.batchMerges)}` : ''}.`
  const list = (items, none) => (items.length === 0 ? none : items.map(clean).join('; '))
  const head = ['Batch', 'Clock minutes', 'Idle-CPU wait minutes (target 0)', 'CPU-minutes booked / used (measured runs)', 'Waits and stops', 'Watchman', 'Built on a red tip']
  const more = (n, what) => (n > 0 ? ` (${n} ${what})` : '')
  const body = rows.map((row) => [clean(row.name), row.clock ?? `not measured (${clean(row.why)})`,
    row.idle.why ? `not measured (${clean(row.idle.why)})` : `${row.idle.value}${row.idle.unmeasured > 0 ? ' or more' : ''}${more(row.idle.unmeasured, 'runs not measured')}`,
    row.cpu.why ? `not measured (${clean(row.cpu.why)})` : `${row.cpu.booked} / ${row.cpu.used}${more(row.cpu.unmeasured, `runs not measured, booked ${row.cpu.unmeasuredBooked}`)}`,
    list(row.waits, 'none'), list(row.watchman, 'no line'), list(row.onRed, 'none')])
  return [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...body.map((cells) => `| ${cells.join(' | ')} |`),
    ...(rows.unplaced > 0 ? ['', `${rows.unplaced} broker events fall in no batch.`] : [])].join('\n')
}

// ── the replay (THE REPLAY at the top): modelled, not measured ───────────────

/** The finals' queue through the kit's code: { was (the wait reason with the list booked), lentCpu, beside, minutes }. */
export function finalsQueue({ list, smoke }, machine) {
  const lease = { cpu: { grant: list.booked, min: list.min }, mem: { grant: 4, min: 4 } }
  const me = { cpu: { min: smoke.min }, mem: { min: 0 } }
  const free = { cpu: machine.cpus - machine.reserveCpu - list.booked, mem: machine.availableGb - machine.reserveMemGb - lease.mem.grant }
  const was = waitReason({ me, free, blocked: null, head: null, hold: null }, {})
  const limits = { cpus: machine.cpus, reserveCpu: machine.reserveCpu, reserveMemGb: machine.reserveMemGb }
  const lent = lendRoom({ leases: [lease], held: 0, limits, load: list.usedCpu, memory: { available: machine.availableGb * GIB } }, () => ({ cpu: list.usedCpu, mem: null }))
  const beside = lent.cpu >= smoke.min
  return { was, lentCpu: lent.cpu, beside, minutes: beside ? Math.max(list.ranMin, smoke.ranMin) : list.ranMin + smoke.ranMin }
}

/** The replay: [{ label, measured, best, conservative }], each { clock, mergeToGreen, sooner? } in minutes; throws on
 * a timeline that is not of THE REPLAY's shape. */
export function replayRows(input) {
  const at = (text) => {
    const ms = Date.parse(text)
    if (!Number.isFinite(ms)) throw new Error(`not a time: ${clean(text)}`)
    return ms
  }
  const minutes = (value) => {
    if (!(typeof value === 'number' && Number.isFinite(value) && value >= 0)) throw new Error(`not a number of minutes: ${clean(value)}`)
    return value * 60_000
  }
  const [check, rerecord] = [minutes(input?.checkMin), minutes(input?.rerecordMin)]
  if (!Array.isArray(input.batches) || input.batches.length === 0) throw new Error('no batches')
  const batches = input.batches.map((b) => ({ label: clean(b.label), built: at(b.built), merged: at(b.merged), fixed: at(b.fixed), green: at(b.green),
    finals: b.finals ? minutes(finalsQueue(b.finals, input.machine).minutes) : 0 }))
  const chain = (keep) => {
    let prev = { merge: at(input.previous?.merged), green: at(input.previous?.green) }
    return batches.map((b) => {
      const start = Math.min(b.built, prev.merge)
      const ready = start + (b.merged - b.built)
      const merge = ready >= prev.green ? ready : prev.green + rerecord
      const fixed = merge + check + Math.max(0, b.fixed - (b.merged + check))
      const green = keep ? fixed + (b.green - b.fixed) : fixed + check + b.finals
      prev = { merge, green }
      return { clock: round((green - start) / 60_000), mergeToGreen: round((green - merge) / 60_000), sooner: round((b.green - green) / 60_000) }
    })
  }
  const [best, conservative] = [chain(false), chain(true)]
  return batches.map((b, i) => ({ label: b.label, measured: { clock: round((b.green - b.built) / 60_000), mergeToGreen: round((b.green - b.merged) / 60_000) },
    best: best[i], conservative: conservative[i] }))
}

/** THE REPLAY as the report prints it: the table, the assumptions beside it, the queue; or why it cannot be read. */
export function replayText(input) {
  let rows
  try {
    rows = replayRows(input)
  } catch (error) {
    return `No replay: the timeline is not of the replay's shape (${clean(error.message)}).`
  }
  const both = (one) => `${one.clock} / ${one.mergeToGreen} / ${one.sooner}`
  const queues = input.batches.filter((b) => b.finals).map((b) => {
    const q = finalsQueue(b.finals, input.machine)
    return `- Batch ${clean(b.label)} finals (kit code): with the list booked the smoke waits "${clean(q.was)}"; 1.9.1's lending gives it ${q.lentCpu} CPUs of the ${b.finals.smoke.min} it needs (list minimum ${b.finals.list.min}, using ${b.finals.list.usedCpu}: assumed, a setting and a use not measured), so it runs ${q.beside ? 'beside' : 'after'} the list: ${round(q.minutes)} min.`
  })
  return [
    'MODELLED, NOT MEASURED: the timeline measured from the logs, replayed under the 1.9.2 rules; no batch has run live under them, so these are not measured speed figures. Two figures per batch, a range: the best case (one fix round) and a conservative one (the measured time from the first fix merge to green kept).',
    '',
    '| Batch | Measured: clock / merge to green (min) | Modelled best case: clock / merge to green / green sooner by (min) | Modelled conservative: clock / merge to green / green sooner by (min) |',
    '|---|---|---|---|',
    ...rows.map((r) => `| ${r.label} | ${r.measured.clock} / ${r.measured.mergeToGreen} | ${both(r.best)} | ${both(r.conservative)} |`),
    '',
    'Assumptions of the model:',
    `- 113.1's overlap: a batch's builds start at the previous batch's last merge and take as long as measured; every story is approved and ready then, with no conflict and no rework of a story built on a red tip. Its merge waits for the previous green, then ${input.rerecordMin} min for the unit record on the new tip. 113.1's merge gate itself is not run.`,
    `- The first batch check is red ${input.checkMin} min after the merge (one complete check); the first fix takes as long as measured (that red to the first fix merge).`,
    `- Best case: 113.2's one fix round finds every failure at once and is green on the next complete check (${input.checkMin} min), then the finals. A check that stops at its first failure, or a fix that shows a new one, needs more rounds: the conservative figure. 113.2's fix plan itself is not run: the timeline holds no failure list.`,
    '- Conservative: everything from the first fix merge to green takes as long as measured; only the overlap moves it.',
    '- A clock (first build to green) can grow under overlap while green comes sooner: builds start earlier and wait for the merge.',
    ...queues,
  ].join('\n')
}
