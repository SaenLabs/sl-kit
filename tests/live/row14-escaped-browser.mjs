/**
 * row14-escaped-browser.mjs — proof row 14, no browser leaves its lease (story 116.9): a real headless Chromium started
 * inside a `broker.mjs run` lease stays in the lease's systemd scope, so the lease's CPU and memory caps and its reap
 * cover it. 1.9.2: each browser asks the user's systemd over the session bus for a scope of its own
 * (`app-org.chromium.Chromium-<pid>.scope`), outside the lease's caps.
 *
 * A builder lease (1 to 2 CPUs) runs this file in launch mode, which starts BROWSERS headless browsers, each with a
 * profile folder of the scene's own, keeps them up about 20 s and ends them. While they run the scene looks three
 * times, 3 s apart, at every process of those browsers (the ones whose command line names the scene's profile folder,
 * and their descendants) and reads its control group from /proc/<pid>/cgroup. PASS: every browser was seen and no
 * process of them was outside the lease's scope at any look. The scene's environment carries the user's session bus
 * address (`unix:path=$XDG_RUNTIME_DIR/bus`), as a person's shell does, even when the calling run has none.
 *
 * Floors (else SKIP): user scopes, memory pressure at most 5, a browser (ROW14_CHROMIUM, else a Playwright
 * chrome-headless-shell or Chromium under ~/.cache/ms-playwright, else chromium, chromium-browser or google-chrome).
 * Cleanup: the lease's scope and every escaped browser scope the scene saw are stopped, and any process still naming
 * the scene's profile folder gets SIGKILL.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { ended, entries, MIN, RESERVE_CPU, RESERVE_MEM, runScene, say, sleep, start, temp, until, waitFloors } from './scene.mjs'

const SELF = fileURLToPath(import.meta.url)
const BROWSERS = 6
const UP_S = 20
const LOOKS = 3
const read = (path) => { try { return readFileSync(path, 'latin1') } catch { return null } }

// node row14-escaped-browser.mjs --launch <browser> <profile folder> <count> <seconds>
async function launch([browser, profiles, count, seconds]) {
  const children = Array.from({ length: Number(count) }, (_, at) => spawn(browser, ['--headless', '--no-sandbox', '--no-first-run', '--disable-gpu',
    '--no-default-browser-check', `--user-data-dir=${join(profiles, `p${at}`)}`, 'about:blank'], { stdio: 'ignore' }))
  process.stdout.write(`launched ${children.map((child) => child.pid).join(' ')}\n`)
  await sleep(Number(seconds) * 1000)
  for (const child of children) child.kill('SIGTERM')
  const end = Date.now() + 5000
  while (children.some((child) => child.exitCode === null && child.signalCode === null) && Date.now() < end) await sleep(200)
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
}

function browserPath() {
  const given = process.env.ROW14_CHROMIUM
  if (given) return existsSync(given) ? given : null
  const cache = join(homedir(), '.cache', 'ms-playwright')
  const folders = existsSync(cache) ? readdirSync(cache).sort().reverse() : []
  for (const folder of folders.filter((one) => one.startsWith('chromium_headless_shell-'))) {
    for (const path of [join(cache, folder, 'chrome-headless-shell-linux64', 'chrome-headless-shell'), join(cache, folder, 'chrome-linux', 'headless_shell')]) if (existsSync(path)) return path
  }
  for (const folder of folders.filter((one) => one.startsWith('chromium-'))) {
    for (const path of [join(cache, folder, 'chrome-linux64', 'chrome'), join(cache, folder, 'chrome-linux', 'chrome')]) if (existsSync(path)) return path
  }
  for (const name of ['chromium', 'chromium-browser', 'google-chrome']) {
    const found = spawnSync('which', [name], { encoding: 'utf8' }).stdout?.trim()
    if (found) return found
  }
  return null
}

/** Every process of the scene's browsers: { pid, main, group } (group: its control group, no leading slash). */
function browserProcesses(profiles) {
  const table = new Map()
  for (const name of readdirSync('/proc').filter((one) => /^[1-9]\d*$/.test(one))) {
    const stat = read(`/proc/${name}/stat`)
    const command = read(`/proc/${name}/cmdline`)
    if (stat === null || command === null) continue
    table.set(Number(name), { parent: Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]), command })
  }
  const ours = new Set([...table].filter(([, one]) => one.command.includes(`--user-data-dir=${profiles}/`)).map(([pid]) => pid))
  for (let grew = true; grew; ) {
    grew = false
    for (const [pid, one] of table) if (!ours.has(pid) && ours.has(one.parent)) (ours.add(pid), (grew = true))
  }
  return [...ours].map((pid) => ({
    pid,
    main: table.get(pid).command.includes(`--user-data-dir=${profiles}/`) && !table.get(pid).command.includes('--type='),
    group: (read(`/proc/${pid}/cgroup`) ?? '').split('\n').find((line) => line.startsWith('0::'))?.slice(3).replace(/^\/+/, '') ?? null,
  })).filter((one) => one.group !== null)
}

if (process.argv[2] === '--launch') await launch(process.argv.slice(3))
else await runScene('row 14: headless browsers started inside a lease stay in its scope', 10 * MIN, async (ctx) => {
  const s = ctx.scene({ broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM } })
  const runtime = s.env.XDG_RUNTIME_DIR
  if (!s.env.DBUS_SESSION_BUS_ADDRESS && runtime && existsSync(join(runtime, 'bus'))) s.env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${runtime}/bus`
  const figures = await waitFloors(s, {}, ctx.floorWaitMin)
  if (figures.skip) return { skip: figures.skip }
  const browser = browserPath()
  if (browser === null) return { skip: 'no Chromium or headless shell (set ROW14_CHROMIUM)' }
  if (!s.env.DBUS_SESSION_BUS_ADDRESS) return { skip: 'no user session bus: a browser cannot ask systemd for a scope here' }
  const profiles = temp('row14-profiles-')
  s.stops.push(() => {
    for (const one of browserProcesses(profiles)) try { process.kill(one.pid, 'SIGKILL') } catch { /* ended */ }
  })
  say(`browser ${browser}; profiles ${profiles}; bus ${s.env.DBUS_SESSION_BUS_ADDRESS}`)

  const run = start(s, ['--class', 'builder', '--cpu', '1-2', '--what', 'scene browsers'], [process.execPath, SELF, '--launch', browser, profiles, String(BROWSERS), String(UP_S)])
  const lease = await until(() => entries(s).find((one) => one.what === 'scene browsers' && !one.waiting), 'the lease', 5 * MIN)
  if (typeof lease.scope !== 'string') return { skip: `the lease has no scope (caps off): ${JSON.stringify(lease).slice(0, 200)}` }
  const scope = lease.scope.replace(/^\/+/, '')
  say(`lease ${lease.id}, scope ${scope}`)
  await until(() => browserProcesses(profiles).filter((one) => one.main).length >= BROWSERS, `${BROWSERS} browsers`, 60_000)
  await sleep(8_000) // the browsers are up; a broker that moves escaped processes back has had its pass
  const [mains, seen, outside, scopes] = [new Set(), new Set(), new Set(), new Set()]
  for (let look = 0; look < LOOKS; look += 1) {
    const found = browserProcesses(profiles)
    for (const one of found) {
      seen.add(one.pid)
      if (one.main) mains.add(one.pid)
      if (one.group === scope || one.group.startsWith(`${scope}/`)) continue
      outside.add(one.pid)
      const unit = one.group.split('/').pop()
      if (unit.endsWith('.scope')) (scopes.add(unit), s.units.add(unit)) // stopped by the cleanup
    }
    say(`look ${look + 1}: ${found.length} browser processes, ${found.filter((one) => one.group !== scope && !one.group.startsWith(`${scope}/`)).length} outside the lease's scope`)
    if (look < LOOKS - 1) await sleep(3_000)
  }
  const done = await Promise.race([ended(run), sleep(60_000).then(() => null)])
  say(`the lease's run ${done === null ? 'did not end in 60 s' : `ended ${done.code}`}`)
  const text = `${outside.size} of ${seen.size} processes of ${mains.size} headless browsers outside the lease's scope over ${LOOKS} looks${scopes.size > 0 ? ` (in ${[...scopes].slice(0, 4).join(', ')}${scopes.size > 4 ? ', ...' : ''})` : ''}`
  const problems = [...(mains.size < BROWSERS ? [`only ${mains.size} of ${BROWSERS} browsers seen`] : []), ...(outside.size > 0 ? ['browsers left the lease'] : [])]
  return { pass: problems.length === 0, figures: problems.length === 0 ? text : `${problems.join('; ')} | ${text}` }
})
