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
// Exports: waitsByName, stopsOf, gateOf, batchRows, batchText.

const PASS = ['pass', 'cached', 'override']
const num = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0)
const round = (value) => Math.round(value * 10) / 10
const sum = (list, of) => list.reduce((total, one) => total + of(one), 0)
const clean = (text) => String(text).replace(/[^\x20-\x7e]/g, '?').replace(/[`|\\[\]<>]/g, '?').slice(0, 100)
const holds = (what, id) => new RegExp(`(?<![0-9.])${String(id).replaceAll('.', '\\.')}(?![0-9])`).test(String(what))
const timeOf = (line) => Date.parse(line.time)
const red = (line) => line.exit !== 0 || !line.clean || Boolean(line.signal)
const counted = (list) => [...Map.groupBy(list, (one) => one)].map(([one, all]) => (all.length > 1 ? `${one} x${all.length}` : one))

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

/** A batch's gate: { green (ms), took (minutes from its last merge) } or { why }. See ITS GATE at the top. */
export function gateOf({ at, parts, lines, why, changedAfter, owes }) {
  if (why) return { why }
  if (lines.length === 0) return { why: 'no batch check after its last merge: the gate ran outside it' }
  const latest = new Map()
  for (const line of lines) {
    latest.set(`${line.commit} ${line.part}`, !red(line))
    if (!parts.every((part) => latest.get(`${line.commit} ${part}`))) continue
    if (owes || changedAfter?.(line.commit)) return { why: owes ? 'not green yet: owed checks no full run covers' : 'code changed after its first green batch check: a gate ran outside it' }
    const green = timeOf(line)
    return green > at ? { green, took: round((green - at) / 60_000) } : { why: 'the green record is not after the merge: a clock moved' }
  }
  return { why: 'not green yet: no green batch check of every part after its last merge' }
}

/** Minutes runs waited while the CPUs they asked were idle, from `grants` and every wait by lease. */
function idleWait(grants, waitsOf) {
  const waits = grants.flatMap((grant) => waitsOf.get(grant.lease) ?? [])
  if (waits.length === 0) return { value: 0 }
  if (!waits.some((wait) => wait.machine)) return { why: 'no idle CPU figure in its wait events' }
  return { value: round(sum(grants, (grant) => {
    const own = waitsOf.get(grant.lease) ?? []
    const asked = own.find((wait) => Number.isFinite(wait.asked?.cpu))?.asked.cpu
    const first = own.find((wait) => Number.isFinite(wait.machine?.idleCpu) && wait.machine.idleCpu >= asked)
    return first ? Math.max(0, timeOf(grant) - timeOf(first)) : 0
  }) / 60_000) }
}

/** CPU-minutes booked and used by the runs that ended. */
function cpuMinutes(ends) {
  const runs = ends.filter((end) => Number.isFinite(end.booked?.cpu))
  if (runs.length === 0) return { why: 'no end event with booked CPUs' }
  const measured = runs.filter((end) => Number.isFinite(end.usedCpu))
  const of = (list, cpu) => round(sum(list, (end) => cpu(end) * num(end.ranS)) / 60)
  return { booked: of(runs, (end) => end.booked.cpu), used: of(measured, (end) => end.usedCpu), unmeasured: runs.length - measured.length }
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
  const events = sources.events ?? []
  const waitsOf = Map.groupBy(events.filter((event) => event.type === 'wait'), (event) => event.lease)
  const placed = Map.groupBy(events.filter((event) => event.type !== 'wait'), placeOf)
  const stops = stopsOf(sources.refusals ?? [], sources.timings ?? [], [])
  return spans.map((span) => {
    const unread = span.batch.why // no batch could be read: none of its figures is 0
    if (unread) return { name: span.batch.name, clock: null, why: unread, idle: { why: unread }, cpu: { why: unread }, waits: [], watchman: [], onRed: [] }
    const own = placed.get(span) ?? []
    const grants = own.filter((event) => event.type === 'grant')
    const waits = [
      ...waitsByName([...grants, ...grants.flatMap((grant) => waitsOf.get(grant.lease) ?? [])]).map((w) => `${w.name} ${round(w.waitedS / 60)} min (${w.runs} runs)`),
      ...own.filter((event) => event.type === 'stack-wait' && Number.isFinite(event.waitedMin)).map((event) => `stack-wait ${event.waitedMin} min`),
      ...stops.filter((stop) => inside(stop.from, span.from, span.to)).map((stop) => `${stop.guard} ${stop.key} stop ${round(stop.ms / 60_000)} min`),
    ]
    const seen = (sources.queueIdle ?? []).filter((line) => inside(timeOf(line), span.from, span.to))
    const watchman = counted(seen.map((line) => (typeof line.action === 'string' ? `did ${line.action}` : `saw ${line.reason}`)))
    const onRed = (span.batch.stories ?? []).filter((story) => spans.some((other) => other !== span && other.batch.at < span.batch.at
      && (other.batch.lines ?? []).some((line) => red(line) && timeOf(line) <= story.at) && (other.gate.green ?? Infinity) > story.at)).map((story) => story.id)
    return {
      name: span.batch.name, clock: span.gate.green === undefined ? null : round((span.gate.green - span.from) / 60_000),
      ...(span.gate.why ? { why: span.gate.why } : {}), idle: idleWait(grants, waitsOf),
      cpu: cpuMinutes(own.filter((event) => event.type === 'end')), waits, watchman, onRed,
    }
  })
}

/** The per-batch view as a markdown table, or one line when no batch could be read. */
export function batchText(sources) {
  const rows = batchRows(sources)
  if (rows.length === 0) return `No batch to show${typeof sources.batchMerges === 'string' ? `: ${clean(sources.batchMerges)}` : ''}.`
  const list = (items, none) => (items.length === 0 ? none : items.map(clean).join('; '))
  const head = ['Batch', 'Clock minutes', 'Idle-CPU wait minutes (target 0)', 'CPU-minutes booked / used', 'Waits and stops', 'Watchman', 'Built on a red tip']
  const body = rows.map((row) => [clean(row.name), row.clock ?? `not measured (${clean(row.why)})`,
    row.idle.value ?? `not measured (${row.idle.why})`,
    row.cpu.why ? `not measured (${row.cpu.why})` : `${row.cpu.booked} / ${row.cpu.used}${row.cpu.unmeasured ? ` (${row.cpu.unmeasured} runs not measured)` : ''}`,
    list(row.waits, 'none'), list(row.watchman, 'no line'), list(row.onRed, 'none')])
  return [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...body.map((cells) => `| ${cells.join(' | ')} |`)].join('\n')
}
