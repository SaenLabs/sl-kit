/**
 * mac4-soft-limit.mjs — Mac proof row M4, a run over its grant is slowed and reported (story 117.4): macOS has no hard
 * CPU limit, so the broker samples each lease's process group (`ps`) every 5 s; a group over its grant + 0.5 CPU for
 * 30 s has every process reniced to 10 and a `soft-limit` event logged; the watchman lists a lease over its grant for
 * 10 min as a lead item. Never a kill. An unprivileged user cannot lower a nice value again: no restore is promised or
 * measured here (the nice values at the end are printed as data).
 *
 *   1. One busy loop of the scene's own, outside any lease (the control: it must keep nice 0).
 *   2. `broker.mjs run --class builder --cpu 1-1 -- node -e <4 busy loops as children>` in the scene's state folder.
 *   3. Every 2 s, `ps -A -o pid=,pgid=,nice=,%cpu=,command=`: within 80 s of the lease (50 s for the renice plus the 30 s
 *      window), every process of the lease's group reads nice 10.
 *   4. A `soft-limit` event in <state>/leases/events.jsonl (its `restored` value printed; when it has one it must be
 *      false), and `broker.mjs status` printed (data: the lease over its grant).
 *   5. Only with --full (prove.mjs --mac-full): the lease runs on; 10.5 min after its start a quick watchman pass of the
 *      scene's folder, and one more a minute later when needed: a lead item for the lease (an incident of level lead, or
 *      an attention item, naming the lease, a soft limit or its grant). Without --full this part is NOT measured and
 *      the figures say so.
 *
 * PASS: 3, 4, the control loop at nice 0, and (with --full) 5. On 1.9.5 nothing is reniced and no event is written: FAIL.
 * Floors: 6 CPUs.
 */
import { existsSync, readdirSync } from 'node:fs'
import { cpus } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { LOOPS, loopRun, macOnly, psNow } from './mac-measure.mjs'
import { entries, incidents, MIN, readText, runKit, runScene, say, sleep, start, until, watchmanPass } from './scene.mjs'

const at = process.argv.indexOf('--full')
const FULL = at > 1
if (FULL) process.argv.splice(at, 1) // scene.mjs reads the rest
const [RENICE_S, ITEM_MIN] = [80, 10.5]
const json = (text) => { try { return JSON.parse(text) } catch { return null } }
const lines = (path) => readText(path).split('\n').map(json).filter(Boolean)

if (macOnly()) {
  const limit = (FULL ? 16 : 5) * MIN
  await runScene(`M4: a lease over its grant is reniced and reported on macOS${FULL ? ' (with the 10-minute watchman item)' : ''}`, limit, async (ctx) => {
    if (cpus().length < 6) return { skip: `${cpus().length} CPUs, under 6` }
    const s = ctx.scene({ broker: { reserveCpu: 1, reserveMemGb: 1 }, watchman: { enabled: true, fix: 'off' } })
    const control = loopRun(limit, 'control loop (no lease)')
    s.runs.push(control)
    const run = start(s, ['--class', 'builder', '--cpu', '1-1', '--what', 'm4 soft limit'], [process.execPath, '-e', LOOPS(4, limit)])
    const lease = await until(() => entries(s).find((one) => !one.waiting && one.pgid > 1), 'the lease and its process group', 60_000)
    const t0 = Date.now()
    say(`lease ${lease.id}: group ${lease.pgid}, grant ${JSON.stringify(lease.cpu ?? null)}; control loop pid ${control.child.pid}`)

    // 3. the group's nice values
    let [group, reniced, took] = [[], false, null]
    while (Date.now() < t0 + RENICE_S * 1000 && !run.ended) {
      group = psNow().filter((one) => one.pgid === lease.pgid)
      if (group.length > 0 && group.every((one) => one.nice === 10)) { reniced = true; took = ((Date.now() - t0) / 1000).toFixed(0); break }
      await sleep(2000)
    }
    say(`group ${lease.pgid} after ${((Date.now() - t0) / 1000).toFixed(0)} s:\n${group.map((one) => `  pid ${one.pid} nice ${one.nice} cpu ${one.cpu}% ${one.command.slice(0, 80)}`).join('\n') || '  (no process)'}`)

    // 4. the event, the control, the status
    const events = join(s.state, 'leases', 'events.jsonl')
    const soft = async () => lines(events).filter((one) => JSON.stringify(one).includes('"soft-limit"'))
    let found = await soft()
    for (const end = Date.now() + 10_000; found.length === 0 && Date.now() < end; found = await soft()) await sleep(1000)
    const restored = found.filter((one) => Object.hasOwn(one, 'restored')).map((one) => one.restored)
    say(`soft-limit events: ${found.length ? found.map((one) => JSON.stringify(one)).join('\n') : 'none'}`)
    const controlNice = psNow().find((one) => one.pid === control.child.pid)?.nice ?? null
    const status = runKit(s, 'broker.mjs', ['status'])
    say(`broker.mjs status: exit ${status.status}\n${(status.stdout ?? '').trim()}`)

    // 5. the watchman's lead item (--full only)
    let item = 'not measured (run with --full)'
    let itemOk = true
    if (FULL) {
      itemOk = false
      for (const minutes of [ITEM_MIN, ITEM_MIN + 1]) {
        for (let left = t0 + minutes * MIN - Date.now(); left > 0; left = t0 + minutes * MIN - Date.now()) say(`the lease runs on: ${(left / MIN).toFixed(1)} min to the watchman pass`), await sleep(Math.min(left, MIN))
        if (run.ended) { item = `the lease ended before the pass (exit ${run.code})`; break }
        await watchmanPass(s)
        const named = (one) => { const text = JSON.stringify(one); return text.includes(lease.id) || /soft|over (its|the) grant/i.test(text) }
        const lead = incidents(s).filter((one) => one.level === 'lead' && named(one))
        const store = join(s.state, 'check-records', 'attention')
        const attention = existsSync(store) ? readdirSync(store, { recursive: true }).filter((name) => name.endsWith('.jsonl')).flatMap((name) => lines(join(store, name))).filter(named) : []
        say(`after the pass at ${minutes} min: ${lead.length} lead incidents and ${attention.length} attention items name the lease or a soft limit\n${[...lead, ...attention].map((one) => JSON.stringify(one)).join('\n')}`)
        if (lead.length + attention.length > 0) { itemOk = true; item = `a lead item at ${minutes} min (${lead.length} incidents, ${attention.length} attention items)`; break }
        item = `no lead item at ${minutes} min`
      }
    }
    const last = psNow().filter((one) => one.pgid === lease.pgid).map((one) => one.nice)
    const eventOk = found.length > 0 && restored.every((one) => one === false)
    const figures = `group ${lease.pgid}: ${reniced ? `every process at nice 10 after ${took} s (at most ${RENICE_S})` : `NOT reniced in ${RENICE_S} s (nice ${group.map((one) => one.nice).join(',') || 'none read'})`}; ` +
      `soft-limit events ${found.length}${restored.length ? ` (restored: ${restored.join(',')})` : ' (no restored field)'}; control loop nice ${controlNice}; ` +
      `watchman: ${item}; nice at the end ${last.join(',') || 'no process'} (data)`
    return { pass: reniced && eventOk && controlNice === 0 && itemOk, figures }
  })
}
