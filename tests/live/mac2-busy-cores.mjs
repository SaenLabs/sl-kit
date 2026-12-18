/**
 * mac2-busy-cores.mjs — Mac proof row M2, the broker sees real CPU use (story 117.1): on macOS `broker.mjs status`
 * counts free CPUs from the busy cores it measures (os.cpus() time deltas), not from the load average.
 *
 *   1. Six busy loops (node processes of the scene's own, each ending by itself; the cleanup ends them first).
 *   2. 8 s after they start, `broker.mjs status` once (a cold first look primes the sample); 14 s after, `status` again
 *      beside `top -l 2 -n 0 -s 1` (the SECOND sample's `CPU usage:` line: user + sys % of all cores x the CPU count).
 *      Both are read 10 to 20 s after the loops start, while the one-minute load average is still low; it is logged.
 *   3. From the second status's free line: CPUs, reserve and free (no lease runs in the scene's state folder). The
 *      scene's own busy figure: two os.cpus() readings 5 s apart around that status call (11.5 s to 16.5 s).
 *
 * PASS (mac-measure.mjs busyVerdict, on integers as the broker counts): the status names its source `busy cores,
 * measured`; |free - max(0, floor(CPUs - reserve - busy by top))| <= 1; and free <= floor(CPUs - reserve - own busy) + 1.
 * The broker's free is a whole number rounded down from its own 5 to 30 s window, top's figure is a 1 s sample, and
 * another session's load moves (the first real Mac run had 3.6 busy before the loops). On 1.9.5 the free line follows
 * the load average and names no source: FAIL.
 * Floors: 8 CPUs (six loops beside the reserve). The cores busy before the loops, top's real figure, the own figure and
 * the load are logged (data); over 25 percent busy before the loops is said in the RESULT line (data, not a skip).
 */
import { cpus, loadavg } from 'node:os'
import { busyBetween, busyVerdict, loopRun, macOnly, runLater, runText, statusFree, topBusy } from './mac-measure.mjs'
import { runKit, runScene, say, sleep } from './scene.mjs'

const LOOPS = 6
const SETTINGS = { broker: { reserveCpu: 2, reserveMemGb: 2 } }

if (macOnly()) {
  await runScene('M2: the broker counts free CPUs from the busy cores it measures on macOS', 5 * 60_000, async (ctx) => {
    const count = cpus().length
    if (count < 8) return { skip: `${count} CPUs, under 8` }
    const s = ctx.scene(SETTINGS)
    const idle = topBusy(runText('/usr/bin/top', ['-l', '2', '-n', '0', '-s', '1']).out, count)
    say(`before the loops: top busy ${idle?.busy ?? '?'} of ${count} CPUs, load ${loadavg()[0].toFixed(2)}`)
    const t0 = Date.now()
    for (let n = 1; n <= LOOPS; n += 1) s.runs.push(loopRun(4 * 60_000, `busy loop ${n}`))
    await sleep(8000)
    const prime = runKit(s, 'broker.mjs', ['status'])
    say(`status at ${((Date.now() - t0) / 1000).toFixed(0)} s (primes): exit ${prime.status}\n${(prime.stdout ?? '').trim()}`)
    await sleep(Math.max(0, t0 + 11_500 - Date.now()))
    const [cpusBefore, ownFrom] = [cpus(), Date.now()] // the scene's own busy figure: ~5 s around the second status
    await sleep(Math.max(0, t0 + 14_000 - Date.now()))
    const top = runLater('/usr/bin/top', ['-l', '2', '-n', '0', '-s', '1']) // its two samples run while status reads
    const status = runKit(s, 'broker.mjs', ['status'])
    const at = ((Date.now() - t0) / 1000).toFixed(0)
    await sleep(Math.max(0, ownFrom + 5000 - Date.now()))
    const own = busyBetween(cpusBefore, cpus(), count)
    const ownS = ((Date.now() - ownFrom) / 1000).toFixed(1)
    const load = loadavg()[0]
    const busy = topBusy((await top).out, count)
    const text = `${status.stdout ?? ''}${status.stderr ?? ''}`
    say(`status at ${at} s: exit ${status.status}\n${text.trim()}\ntop (second sample): ${busy ? `${busy.user}% user, ${busy.sys}% sys, ${busy.idle}% idle = ${busy.busy} busy CPUs` : 'not read'}; ` +
      `own os.cpus() over ${ownS} s: ${own ?? 'not read'} busy CPUs; load ${load.toFixed(2)}`)
    const free = statusFree(text)
    if (free.free === null || busy === null) return { pass: false, figures: `not read: the free line "${free.line}", top ${busy ? 'read' : 'not read'}` }
    const v = busyVerdict({ free: free.free, cpus: free.cpus, reserve: free.reserve, source: free.source, topBusy: busy.busy, ownBusy: own, before: idle?.busy ?? null })
    const figures = `free ${free.free} of ${free.cpus} CPUs, reserve ${free.reserve}; top: ${busy.busy} busy (${busy.user}% user + ${busy.sys}% sys); ` +
      `expected floor ${v.expected}, off by ${v.off} (at most 1); own os.cpus() busy ${own ?? 'not read'} over ${ownS} s: free at most ${v.cap ?? '?'} ${v.cap !== null && free.free <= v.cap ? 'ok' : 'NOT MET'}; ` +
      `source ${free.source === 'measured' ? 'busy cores, measured' : free.source === 'load' ? 'load average' : 'not named'}; ` +
      `busy before the loops ${idle?.busy ?? '?'}; load ${load.toFixed(2)} at ${at} s; ${LOOPS} loops${v.busyBefore ? `; ${v.busyBefore}` : ''}`
    return { pass: v.pass, figures }
  })
}
