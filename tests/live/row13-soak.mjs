/**
 * row13-soak.mjs — proof row 13, the broker and watchman soak (story 116.7; proof only, no new behaviour): 20 minutes of
 * mixed load on real user systemd scopes, a temp state folder, the real broker, and a real watchman pass (`pass
 * --quick`: the watchman's own logic, no judgement agent) every 2 minutes. It measures, and does not stage, what the
 * kit does with the load.
 *
 * The repo (epic-repo.mjs): the kit of the copy under test synced in, settings on main (the approvals gate, the guard
 * layer, a pool of three stacks whose stackUp and stackDown are `true`, the watchman on, broker.idle reportMin 8 and
 * stopMin 16 so that an idle holder is found inside 11 minutes, reserve 4 CPUs and 8 GB), the kit's repo hook entries in
 * .claude/settings.json, and epic 13 with a real Ready record on its own branch (the owner's words in a session log), so
 * that the watchman's after-Ready typing applies. Started together at the soak's start:
 *   (a) a fixed final booking, 12-12 CPUs and 12-12 GB, whose command uses about 2 CPUs and 2 GB;
 *   (b) a busy final, 4-4 CPUs, whose command uses all 4 and writes its progress file once, at its start;
 *   (c) an idle holder, a builder of 2 CPUs and 2 GB that sleeps;
 *   (d) 6 small builders (1 CPU, 1 GB, each busy for 4 minutes), one every 2 minutes from the start;
 *   (e) a `--needs stack --stacks 1` builder that sleeps 5 minutes;
 *   (f) 3 minutes in (the lead's addition): a builder booked with a range, `--cpu <least>-<F>` where F is the booked
 *       room then free (least 8, or F - 4 when F is under 12), so it is granted its maximum and no CPU is booked free;
 *       its command uses 1 CPU. Then a final with no --cpu (`soak f head`, least 4) queues at the head. Measured: the
 *       time until the head starts, and the range lease's grant before, at its lowest, and when the head started.
 *       PASS for (f): the head starts within 2 minutes, by the broker or the watchman lowering the range lease towards
 *       its least (CPUQuota only, never below its least or its use, never a stop) or on lent room (`lent` is printed);
 *       1.9.2's final least is 12 with commands.unitAll set, so its head waits.
 *   (g) at the start (ruling R14c): once (a) to (e) and the first (d) hold their leases, a lender, a builder that books
 *       all the room the broker counts free (`--cpu 1-F --mem 4-4G`, F the booked room then free, so it is granted
 *       what the broker counts free beside the measured busy cores) and sleeps 150 s; once it holds it, a final with no --cpu
 *       (`soak g final`, `sleep 60`), and 3 s later a builder behind it (`soak g builder`, 1 CPU, 1 GB, `sleep 30`).
 *       PASS for (g): the final is granted within 2 minutes of its ask, on the lender's idle room, and the builder
 *       within 2 minutes of the final's grant. 1.9.2 lends no CPU, so its final waits for the lender's end (over 2 min).
 *   (h) stray server (ruling R14d): (a)'s command starts a small node http server on 127.0.0.1 that leaves (a)'s
 *       process tree (started detached through a parent that ends at once) but stays in (a)'s scope, with its working
 *       folder the run's own folder. DATA ONLY: its control group at the soak's end and any `stray-server` item naming
 *       it. The watchman lists a server only when it is over 30 minutes old, which a 20-minute soak cannot meet: (h) is
 *       proven by the unit test, not live.
 *
 * THE BROKER ITEMS (ruling R13f; tests/live/row13-measure.mjs measures them over EVERY lease on the machine: the
 * scene's and the machine broker's, whose CPUs and reserve each come from that broker's own `status`), sampled every
 * 10 s; PASS only when all four hold in every sample:
 *   1. the live grants of each broker state folder sum to at most its CPUs less its reserve (a `lent` grant, counted
 *      by use, is summed apart as data);
 *   2. each lease's measured CPU (its scope's usage plus its command's processes outside the scope), averaged over a
 *      window of at least 20 s, is at most its grant plus 0.5 cores;
 *   3. no grant was given while the measured room (the CPUs less the reserve less the busy cores of /proc/stat, the
 *      sample at or before the grant) did not cover its minimum, but with no lease live (the start at the minimum);
 *   4. no process of a lease of the broker under test is outside its scope.
 * A lease of another broker (another kit version) is listed as data (`otherBrokerLeases`) and counted in no item.
 * DATA ONLY: machine-wide busy cores and load, and the CPU outside every lease scope by owner (agent sessions, browsers,
 * other). Work the broker does not start (agent sessions) can still push the machine over the cap: the broker's answer
 * is to give no new room (item 3), which the result line says.
 * Every 10 s it also samples MemAvailable against the reserve, and for each waiting run whether the measured free room
 * (idle CPUs beside the reserve, and MemAvailable over the reserve) covers its minimum.
 *
 * It prints: the longest queue wait of any run (the broker's `grant` events, and what still waits), the longest wait
 * while the measured free room covered the run, false stall alerts on (b) (`run-stalled` or `final-stuck`), when (c)
 * was found (an incident or a stop naming it) and how, owner-typed incidents (the owner's end list apart), the broker's
 * stop and reap events, the broker items, the memory figures, and the watchman passes. PASS: no run waited over 2
 * minutes while the free room covered it, no false stall alert on (b), (c) found within 11 minutes, no owner-typed
 * incident outside the end list, no process stopped but (c) by the idle rule, (a) and (b) still running at the end,
 * the four broker items, (f), (g), and MemAvailable never under the reserve.
 * DRY RUN: ROW13_MINUTES=<1-19> (unset: 20) shortens the soak to check that every measure gives figures; such a run
 * never reports PASS.
 * DESKTOP NOTICES (story 115.8): a stub `notify-send` first on the PATH of the soak's runs and passes counts its calls
 * (one line each in its folder's notices.txt). PASS: 0 notices while no end-list item is open; 1.9.2 sends one a lead
 * incident 30 minutes old (its count is above 0 when a wait or give-back outlives that).
 *
 * SIDE BY SIDE: the figures go to <out>/row-13-<side>.json; when the other side's file is there, both are printed as a
 * table and the RESULT line carries both. Run it on a machine that is otherwise quiet, so the numbers are the kit's.
 * Floors (else SKIP): user scopes, 8 CPUs, busy cores (the mean over 5 s of /proc/stat) at most the machine broker's
 * CPUs less its reserve (its `status`) less the 20 CPUs the first leases (a), (b), (c), (e) and the first (d) need at
 * their minimum (8 on 32 CPUs with a reserve of 4; the load stays in the log). The soak measures the broker's promises
 * only when its own load has room to start; on a busy machine the broker correctly refuses it, and the scene waits up to
 * --floor-wait, then SKIPs with the numbers. Also 20 CPUs and 22 GB of room beside the reserve,
 * MemAvailable for the reserve and 10 GB, memory pressure at most 5. Every command ends by itself after the soak.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { cpus, loadavg } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { kitIn, makeEpicRepo, ownerLog, planOnBranch, readme, rootOf, settingsOf, story } from './epic-repo.mjs'
import { brokerLimits, machineEnv, machineState, makeMeasure, versionAt } from './row13-measure.mjs'
import { alive, available, entries, incidents, incidentText, MIN, readText, RESERVE_CPU, RESERVE_MEM, runScene, say, sleep, start, temp, waitFloors } from './scene.mjs'

const DRY = /^(?:[1-9]|1[0-9])$/.test(process.env.ROW13_MINUTES ?? '') ? Number(process.env.ROW13_MINUTES) : null // a dry run's minutes
const [SOAK_MS, SAMPLE_MS, PASS_MS, BUILDERS, FIND_MIN, COVERED_S] = [(DRY ?? 20) * MIN, 10_000, 2 * MIN, 6, 11, 120] // FIND_MIN: reportMin 8 + one watchman pass (2) + 1 of slack
const EPIC = '13-soak'
const WORDS = 'Approve the plan and be ready to implement the soak'
const LABEL = { a: 'soak a fixed final', b: 'soak b busy final', c: 'soak c idle holder', e: 'soak e stack run', f: 'soak f range', head: 'soak f head',
  lender: 'soak g lender', gFinal: 'soak g final', gBuilder: 'soak g builder' }
const [F_AT, HEAD_S, G_S, LENDER_S] = [3 * 60_000, 120, 120, 150]
const FIRST_CPU = { a: 12, b: 4, c: 2, e: 1, d: 1 } // the first leases' CPUs (each fixed: its minimum); the floor counts them
const fixed = (n) => `${n}-${n}`
const json = (text) => { try { return JSON.parse(text) } catch { return null } }
// a command that uses `cpus` CPUs and `mb` MB for `seconds`, then ends; `progress`: writes SAEN_PROGRESS_FILE once;
// `server` (a file): starts a node http server on 127.0.0.1 that leaves the command's tree (a detached parent that ends
// at once) but not its scope, in the command's folder; the server writes `<pid> <port> <start ms>` to the file
const serverCode = (file, seconds) => `const s = require('node:http').createServer((q, r) => r.end('ok')); s.listen(0, '127.0.0.1', () => require('node:fs').writeFileSync(${JSON.stringify(file)}, process.pid + ' ' + s.address().port + ' ' + Date.now())); setTimeout(() => process.exit(0), ${seconds * 1000});`
const detached = (code) => `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(code)}], { detached: true, stdio: 'ignore' }).unref();`
const work = (cpus, mb, seconds, progress = false, server = null) => [
  progress ? "const p = process.env.SAEN_PROGRESS_FILE; if (p) require('node:fs').writeFileSync(p, 'soak: started\\n');" : '',
  server === null ? '' : detached(detached(serverCode(server, seconds))),
  `const b = Buffer.alloc(${mb} * 1048576, 1); const { Worker } = require('node:worker_threads');`,
  `for (let i = 0; i < ${cpus}; i += 1) new Worker('for (;;) {}', { eval: true });`,
  `setInterval(() => b[0], 1000); setTimeout(() => process.exit(0), ${seconds * 1000});`].join(' ')
/** The watchman's stray-server items of a state folder (its attention store, every repo and epic). */
function strayItems(state) {
  const root = join(state, 'check-records', 'attention')
  const files = existsSync(root) ? readdirSync(root).flatMap((repo) => { try { return readdirSync(join(root, repo)).filter((name) => name.endsWith('.jsonl')).map((name) => join(root, repo, name)) } catch { return [] } }) : []
  return files.flatMap((file) => readText(file).split('\n').map(json)).filter((one) => one?.reason === 'stray-server')
}

/** The repo hook entries of the kit's layers core and guard, as hooks.mjs wants them (the copy's watchman-rules.mjs). */
async function hookSettings(root) {
  const rules = await import(pathToFileURL(join(root, 'kit', 'core', '.saen', 'watchman-rules.mjs')).href)
  const hooks = {}
  for (const row of rules.HOOKS ?? []) {
    if (row.file !== 'repo' || !['core', 'guard'].includes(row.layer) || typeof rules.entryOf !== 'function') continue
    hooks[row.event] = [...(hooks[row.event] ?? []), rules.entryOf(row)]
  }
  return `${JSON.stringify({ hooks }, null, 2)}\n`
}
/** One watchman pass of the scene's folder, without blocking the samples: { code, out, at }. */
function watchmanPass(s) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [join(s.kit, 'watchman.mjs'), 'pass', '--quick'], { cwd: s.dir, env: s.env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (out += chunk))
    const timer = setTimeout(() => child.kill('SIGTERM'), 110_000)
    child.on('close', (code, signal) => (clearTimeout(timer), done({ code: code ?? signal, out, at: Date.now() })))
  })
}
/** The broker's events of the scene's state folder. */
const events = (s) => readText(join(s.state, 'leases', 'events.jsonl')).split('\n').map(json).filter(Boolean)

/** The two sides as a table, one line a figure. */
function table(head, base) {
  const keys = Object.keys(head ?? base).filter((key) => key !== 'side')
  const cell = (value) => (value === undefined ? '-' : typeof value === 'object' ? JSON.stringify(value) : String(value))
  return ['figure | 1.9.5 head | 1.9.2 base', ...keys.map((key) => `${key} | ${cell(head?.[key])} | ${cell(base?.[key])}`)].join('\n')
}

await runScene(`row 13: a ${SOAK_MS / MIN}-minute broker and watchman soak under mixed load${DRY === null ? '' : ' (DRY RUN: ROW13_MINUTES)'}`, 45 * MIN, async (ctx) => {
  const s = ctx.scene({})
  const bin = temp('kit-live-notify-') // story 115.8: a stub notify-send first on the PATH counts the desktop notices
  const noticeFile = join(bin, 'notices.txt')
  writeFileSync(join(bin, 'notify-send'), `#!/bin/sh\nprintf '%s\\n' "$3" >> '${noticeFile}'\n`)
  chmodSync(join(bin, 'notify-send'), 0o755)
  const env = { ...s.env, GIT_CONFIG_NOSYSTEM: '1', PATH: `${bin}:${s.env.PATH ?? '/usr/bin:/bin'}` }
  const root = rootOf(ctx)
  // the load floor: busy cores (5 s mean) at most the machine broker's CPUs less its reserve (its `status`) less the
  // CPUs the first leases need at their minimum, so that the scene's own load has room to start
  const machineLimits = brokerLimits(ctx.kit, root, machineEnv())
  const firstNeed = Object.values(FIRST_CPU).reduce((sum, one) => sum + one, 0)
  const busyCap = (machineLimits?.cap ?? cpus().length - RESERVE_CPU) - firstNeed
  const first = await waitFloors(s, { load: true, busyCap, memGb: RESERVE_MEM + 10 }, ctx.floorWaitMin)
  if (first.skip) return { skip: `${first.skip}; the first leases need ${firstNeed} CPUs at their minimum. The soak measures the broker's promises only when its own load has room to start; on a busy machine the broker correctly refuses it` }
  const [room, memRoom] = [first.count - first.reserveCpu, first.total - first.reserveMem]
  if (room < 20 || memRoom < 22) return { skip: `${room} CPUs and ${memRoom.toFixed(1)} GB of room beside the reserve, under 20 and 22` }

  const plain = settingsOf({ unitAll: 'echo units ok' })
  const settings = { ...plain, commands: { ...plain.commands, stackUp: 'true', stackDown: 'true' }, watchman: { enabled: true },
    broker: { ...plain.broker, reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM, idle: { reportMin: 8, stopMin: 16 } } }
  const repo = makeEpicRepo(root, env, settings, { '.claude/settings.json': await hookSettings(root) })
  const owner = randomUUID()
  planOnBranch(repo, env, `feature/epic-${EPIC}`, { [`docs/epics/${EPIC}/README.md`]: readme('Epic 13: the soak', WORDS, owner),
    [`docs/epics/${EPIC}/stories/STORY-13.1-soak.md`]: story({ id: '13.1', title: 'The soak', goal: 'The soak.', doneWhen: ['The soak.'], files: ['src/a.mjs'] }) })
  await ownerLog(s, repo, owner, [WORDS])
  const approved = kitIn(repo.top, repo.top, env, 'approvals.mjs', ['check', `docs/epics/${EPIC}`])
  const ready = approved.status === 0
  say(`epic ${EPIC}: approvals check exit ${approved.status}: ${approved.stdout.trim().split('\n').at(-1)}`)
  Object.assign(s, { dir: repo.top, env }) // the broker runs and the watchman passes are the epic repo's
  const endList = (await import(pathToFileURL(join(ctx.kit, 'watchman-rules.mjs')).href)).END_LIST ?? []
  // R13f: each broker's own CPUs and reserve (its `status`): the scene's, and the machine's in its own state folder
  const sceneLimits = brokerLimits(ctx.kit, s.dir, s.env) ?? { cpus: first.count, reserve: first.reserveCpu, cap: first.count - first.reserveCpu }
  say(`broker limits: scene ${sceneLimits.cpus} CPUs less ${sceneLimits.reserve} = ${sceneLimits.cap}; machine ${machineLimits === null ? 'status not read: the scene\'s figures' : `${machineLimits.cpus} CPUs less ${machineLimits.reserve} = ${machineLimits.cap}`}`)
  const version = versionAt(ctx.kit)
  const measure = makeMeasure({ version, label: (st, lease) => (st.all ? `'${lease.what}'` : `${lease.class} ${lease.id.slice(0, 8)}`),
    states: [{ name: 'scene', dir: s.state, limits: sceneLimits, all: true }, { name: 'machine', dir: machineState(), limits: machineLimits ?? sceneLimits, all: false }] })
  say(`the copy under test is kit ${version ?? 'unknown'}; machine leases of another kit version are data only`)

  // the load, started together
  const node = process.execPath
  const lastS = SOAK_MS / 1000 + 60
  const serverFile = join(temp('kit-live-server-'), 'server.txt') // (h)
  const aS = lastS
  s.stops.push(() => { // (h)'s server is the scene's own: ended with it (its scope's stop ends it too)
    const [pid] = readText(serverFile).split(' ').map(Number)
    if (pid > 1 && alive(pid) && readText(`/proc/${pid}/cmdline`).includes(serverFile)) process.kill(pid, 'SIGTERM')
  })
  const runs = {
    a: start(s, ['--class', 'final', '--cpu', fixed(FIRST_CPU.a), '--mem', '12-12G', '--what', LABEL.a], [node, '-e', work(2, 2048, aS, false, serverFile)]),
    b: start(s, ['--class', 'final', '--cpu', fixed(FIRST_CPU.b), '--mem', '2-2G', '--what', LABEL.b], [node, '-e', work(4, 256, lastS, true)]),
    c: start(s, ['--class', 'builder', '--cpu', fixed(FIRST_CPU.c), '--mem', '2-2G', '--what', LABEL.c], ['sleep', String(lastS)]),
    e: start(s, ['--class', 'builder', '--cpu', fixed(FIRST_CPU.e), '--mem', '1-1G', '--needs', 'stack', '--stacks', '1', '--what', LABEL.e], ['sleep', '300']),
  }
  const t0 = Date.now()
  const smalls = []
  const ids = {}
  const covered = new Map() // id -> seconds waited while the measured free room covered it
  const sampled = { loads: [], mems: [], memUnder: 0 }
  const passes = []
  let [passing, nextPass, cFound, lastSay] = [null, t0 + PASS_MS, null, 0]
  const cap = sceneLimits.cap
  const lookForC = (at) => {
    if (cFound !== null || ids.c === undefined) return
    const named = incidents(s).filter((one) => one.subject === ids.c)
    const stopped = events(s).find((one) => ['stop', 'reap'].includes(one.type) && one.lease === ids.c)
    if (named.length > 0 || stopped) cFound = { at, how: stopped ? `${stopped.type} event` : `incident ${[...new Set(named.map((one) => `${one.level} ${one.rule}`))].join(', ')}` }
  }

  // (f): a range lease granted its maximum, then a final with no --cpu at the head
  const f = { state: 'later', range: null, before: null, lowest: null, atHead: null, headWaitS: null, headLent: null, why: null }
  const stepF = (now, all) => {
    const lease = all.find((one) => one.what === LABEL.f && !one.waiting)
    if (lease) f.lowest = Math.min(f.lowest ?? lease.cpu.grant, lease.cpu.grant)
    if (f.state === 'later' && now >= t0 + F_AT) {
      const free = cap - all.filter((one) => !one.waiting).reduce((sum, one) => sum + (one.cpu?.grant ?? 0), 0)
      if (free < 5) return void Object.assign(f, { state: 'done', why: `only ${free} booked CPUs free at 3 min: under 5, not measured` })
      f.range = { min: free >= 12 ? 8 : free - 4, max: free }
      runs.f = start(s, ['--class', 'builder', '--cpu', `${f.range.min}-${f.range.max}`, '--mem', '1-1G', '--what', LABEL.f], [node, '-e', work(1, 256, lastS - 180)])
      f.state = 'starting'
      f.asked = now
    } else if (f.state === 'starting' && lease) {
      f.before = lease.cpu.grant
      runs.head = start(s, ['--class', 'final', '--mem', '1-1G', '--what', LABEL.head], ['sleep', '300'])
      Object.assign(f, { state: 'head', headAsked: now })
    } else if (f.state === 'starting' && now - f.asked > 2 * MIN) {
      Object.assign(f, { state: 'done', why: `the range lease did not start within 2 min (asked ${f.range.min}-${f.range.max})` })
    } else if (f.state === 'head') {
      const head = all.find((one) => one.what === LABEL.head && !one.waiting)
      if (head) Object.assign(f, { state: 'done', atHead: lease?.cpu?.grant ?? null, headWaitS: Math.round((head.since - f.headAsked) / 1000), headLent: head.lent === true })
    }
  }

  // (g) R14c: a lender holds the booked room then free, idle; a final with no --cpu, then a builder behind it
  const g = { state: 'later', lenderCpu: null, finalAsked: null, why: null }
  const stepG = (now, all) => {
    const held = (what) => all.find((one) => one.what === what && !one.waiting)
    if (g.state === 'later' && ((['a', 'b', 'c', 'e'].every((key) => held(LABEL[key])) && smalls[0] && held(smalls[0].what)) || now - t0 > 30_000)) {
      g.lenderCpu = cap - all.filter((one) => !one.waiting && one.lent !== true).reduce((sum, one) => sum + (one.cpu?.grant ?? 0), 0)
      if (g.lenderCpu < 1) return void Object.assign(g, { state: 'done', why: `no booked room free for the lender (${g.lenderCpu})` })
      // a range: the broker grants it all the room it counts free (booked less the busy cores it cannot explain)
      runs.lender = start(s, ['--class', 'builder', '--cpu', `1-${g.lenderCpu}`, '--mem', '4-4G', '--what', LABEL.lender], ['sleep', String(LENDER_S)])
      Object.assign(g, { state: 'lending', lenderAsked: now })
    } else if (g.state === 'lending' && held(LABEL.lender)) {
      runs.gFinal = start(s, ['--class', 'final', '--what', LABEL.gFinal], ['sleep', '60'])
      Object.assign(g, { state: 'asked', finalAsked: now })
      setTimeout(() => { runs.gBuilder = start(s, ['--class', 'builder', '--cpu', '1-1', '--mem', '1-1G', '--what', LABEL.gBuilder], ['sleep', '30']) }, 3000)
    } else if (g.state === 'lending' && now - g.lenderAsked > MIN) {
      Object.assign(g, { state: 'done', why: `the lender (${g.lenderCpu} CPUs) did not start within 1 min` })
    }
  }

  for (let now = Date.now(); now < t0 + SOAK_MS; now = Date.now()) {
    if (smalls.length < BUILDERS && now >= t0 + smalls.length * PASS_MS) {
      const what = `soak d builder ${smalls.length + 1}`
      smalls.push({ what, run: start(s, ['--class', 'builder', '--cpu', fixed(FIRST_CPU.d), '--mem', '1-1G', '--what', what], [node, '-e', work(1, 256, 240)]) })
    }
    const all = entries(s)
    for (const key of ['a', 'b', 'c', 'e']) ids[key] ??= all.find((one) => one.what === LABEL[key])?.id
    // R13f: the broker items over every lease (row13-measure.mjs); the machine's busy cores and load are data only
    measure.sample()
    const [load, mem, used] = [loadavg()[0], available(), measure.samples.at(-1).busy]
    const [idleCpu, freeMem] = [first.count - (used ?? load) - first.reserveCpu, mem - first.reserveMem]
    sampled.loads.push(load), sampled.mems.push(mem)
    if (mem < first.reserveMem) sampled.memUnder += 1
    for (const one of all.filter((entry) => entry.waiting)) {
      if (idleCpu >= (one.cpu?.min ?? 1) && freeMem >= (one.mem?.min ?? 1)) covered.set(`${one.what} (${one.id})`, (covered.get(`${one.what} (${one.id})`) ?? 0) + SAMPLE_MS / 1000)
    }
    lookForC(now)
    stepF(now, all)
    stepG(now, all)
    if (now >= nextPass && passing === null) {
      nextPass += PASS_MS
      passing = watchmanPass(s).then((got) => { passes.push(got); say(`watchman pass ${passes.length}: exit ${got.code}; ${got.out.trim().split('\n').slice(-3).join(' | ') || '(no lines)'}`); lookForC(got.at); passing = null })
    }
    if (now - lastSay >= MIN) {
      lastSay = now
      say(`soak ${((now - t0) / MIN).toFixed(1)} min: busy cores ${used ?? '?'}, load ${load.toFixed(2)} (cap ${cap}; data only), MemAvailable ${mem.toFixed(1)} GB (reserve ${first.reserveMem}); ${all.filter((one) => !one.waiting).length} leases, ${all.filter((one) => one.waiting).length} waiting`)
    }
    await sleep(SAMPLE_MS)
  }
  if (passing !== null) await passing
  const last = await watchmanPass(s)
  passes.push(last), lookForC(last.at)
  const soakEnd = Date.now()
  const early = ['a', 'b'].filter((key) => runs[key].ended) // at the soak's end, before (h)'s wait
  const broker = measure.figures(t0 - 5000, soakEnd) // the grants of (a) to (e), asked just before t0, count too
  // (g): from the broker's grant events
  const grantOf = (what) => events(s).find((one) => one.type === 'grant' && one.what === what) ?? null
  const [gFinal, gBuilder] = [grantOf(LABEL.gFinal), grantOf(LABEL.gBuilder)]
  const gFinalWaitS = g.finalAsked === null ? null : Math.round(((gFinal ? Date.parse(gFinal.time) : soakEnd) - g.finalAsked) / 1000)
  const gBuilderAfterS = gFinal === null ? null : Math.round(((gBuilder ? Date.parse(gBuilder.time) : soakEnd) - Date.parse(gFinal.time)) / 1000)

  // (h), data only: the server's control group at the soak's end (the stray rule lists only servers over 30 minutes old,
  // so a 20-minute soak cannot meet it; (h) is proven by the unit test, not live)
  const [serverPid, serverPort, serverAt] = readText(serverFile).split(' ').map(Number)
  const scopeA = (entries(s).find((one) => one.id === ids.a)?.scope ?? '').replace(/^\/+/, '')
  const h = { group: serverPid > 1 && alive(serverPid) ? (/^0::\/(.*)$/m.exec(readText(`/proc/${serverPid}/cgroup`))?.[1] ?? null) : null }
  h.inScope = scopeA !== '' && h.group !== null && (h.group === scopeA || h.group.startsWith(`${scopeA}/`))
  say(`(h) data: server pid ${serverPid || '-'} port ${serverPort || '-'}, ${serverAt > 0 ? Math.round((soakEnd - serverAt) / MIN) : '-'} min old, cgroup ${h.group ?? 'not read'}, in (a)'s scope: ${h.inScope}`)
  const strays = strayItems(s.state)
  const strayOnServer = serverPid > 1 ? strays.filter((one) => String(one.what ?? '').includes(`(pid ${serverPid})`)) : []

  // the figures
  const scene = new Set([...Object.values(LABEL), ...smalls.map((one) => one.what)])
  const evs = events(s).filter((one) => scene.has(one.what))
  const grants = evs.filter((one) => one.type === 'grant')
  const stillWaiting = entries(s).filter((one) => one.waiting && scene.has(one.what)).map((one) => ({ what: one.what, waitedS: Math.round((Date.now() - one.arrival) / 1000) }))
  const waits = [...grants.map((one) => ({ what: one.what, waitedS: one.waitedS ?? 0 })), ...stillWaiting]
  const longest = waits.reduce((top, one) => (one.waitedS > (top?.waitedS ?? -1) ? one : top), null)
  const coveredMax = [...covered.entries()].reduce((top, [what, seconds]) => (seconds > (top?.seconds ?? -1) ? { what, seconds } : top), null)
  const lines = incidents(s)
  const stalls = lines.filter((one) => one.subject === ids.b && ['run-stalled', 'final-stuck'].includes(one.rule))
  const owners = lines.filter((one) => one.level === 'owner')
  const ownerOut = owners.filter((one) => !endList.includes(one.rule))
  const notices = readText(noticeFile).split('\n').filter(Boolean)
  say(`desktop notices: ${notices.length}${notices.length === 0 ? '' : ` (first: ${notices[0].slice(0, 120)})`}`)
  const stops = evs.filter((one) => ['stop', 'reap'].includes(one.type))
  // a `reap` is the broker's clean-up after a run ended by itself, not a stop: only a `stop` of another run is wrong
  const badStops = stops.filter((one) => one.type === 'stop' && one.lease !== ids.c)
  const cSince = entries(s).find((one) => one.id === ids.c)?.since ?? evs.find((one) => one.type === 'grant' && one.what === LABEL.c)?.time
  const cMin = cFound === null || ids.c === undefined ? null : (cFound.at - (typeof cSince === 'number' ? cSince : Date.parse(cSince ?? '') || t0)) / MIN
  if (f.state === 'head') { // the head still waits at the end
    Object.assign(f, { headWaitS: Math.round((soakEnd - f.headAsked) / 1000), why: 'the head still waits at the soak\'s end' })
  }
  const figures = {
    side: ctx.side,
    fRange: f.range === null ? 'none' : `${f.range.min}-${f.range.max}`,
    fGrantBefore: f.before ?? 'none',
    fGrantLowest: f.lowest ?? 'none',
    fGrantAtHeadStart: f.atHead ?? 'none',
    headWaitS: f.headWaitS ?? 'none',
    headStartedOn: f.state !== 'done' || f.why ? (f.why ?? 'not started') : f.headLent ? 'lent room' : 'booked room',
    ready: ready ? 'yes' : `no (approvals exit ${approved.status})`,
    longestWaitS: longest === null ? 0 : longest.waitedS,
    longestWaitRun: longest?.what ?? 'none',
    coveredWaitMaxS: coveredMax?.seconds ?? 0,
    coveredWaitRun: coveredMax?.what ?? 'none',
    falseStallsOnB: stalls.length,
    cFoundMin: cMin === null ? 'not found' : Number(cMin.toFixed(1)),
    cFoundHow: cFound?.how ?? 'none',
    ownerEntries: ownerOut.length,
    endListEntries: owners.length - ownerOut.length,
    desktopNotices: notices.length,
    firstNotice: notices[0] ?? 'none',
    stops: stops.map((one) => `${one.type} ${one.what}`).join(', ') || 'none',
    endedEarly: early.map((key) => LABEL[key]).join(', ') || 'none',
    gLenderCpu: g.lenderCpu ?? 'none',
    gFinalWaitS: gFinalWaitS ?? (g.why ?? 'not asked'),
    gFinalOn: gFinal === null ? 'not granted' : gFinal.lent === true ? 'lent room' : 'booked room',
    gBuilderAfterFinalS: gBuilderAfterS ?? 'none',
    strayServer: serverPid > 1 ? `data only, proven by the unit test, not live: ${strayOnServer.length} stray-server items on it, in (a)'s scope ${h.inScope} at the soak's end (the rule lists servers over 30 min old)` : 'data only: the server did not start',
    strayItemsAll: strays.length,
    cap,
    ...broker,
    memMinGb: Number(Math.min(...sampled.mems).toFixed(1)),
    memReserveGb: first.reserveMem,
    memUnderSamples: sampled.memUnder,
    samples: sampled.loads.length,
    watchmanPasses: `${passes.length} (exit ${[...new Set(passes.map((one) => one.code))].join('/')})`,
  }
  say(`incidents: ${incidentText(lines)}`)
  say(`figures:\n${JSON.stringify(figures, null, 2)}`)
  mkdirSync(ctx.out, { recursive: true })
  writeFileSync(join(ctx.out, `row-13-${ctx.side}.json`), `${JSON.stringify(figures, null, 2)}\n`)
  const otherFile = join(ctx.out, `row-13-${ctx.side === 'head' ? 'base' : 'head'}.json`)
  const other = existsSync(otherFile) ? json(readText(otherFile)) : null
  if (other !== null) say(`SIDE BY SIDE:\n${table(ctx.side === 'head' ? figures : other, ctx.side === 'head' ? other : figures)}`)

  const problems = [
    ...(figures.coveredWaitMaxS > COVERED_S ? [`${figures.coveredWaitRun} waited ${figures.coveredWaitMaxS} s while the free room covered it`] : []),
    ...(stalls.length > 0 ? [`${stalls.length} false stall alerts on (b)`] : []),
    ...(cMin === null || cMin > FIND_MIN ? [`(c) not found within ${FIND_MIN} min (${figures.cFoundMin})`] : []),
    ...(ownerOut.length > 0 ? [`owner-typed entries: ${incidentText(ownerOut)}`] : []),
    ...(notices.length > 0 && figures.endListEntries === 0 ? [`${notices.length} desktop notices with no end-list item`] : []),
    ...(badStops.length > 0 ? [`stopped: ${badStops.map((one) => one.what).join(', ')}`] : []),
    ...(early.length > 0 ? [`ended early: ${figures.endedEarly}`] : []),
    ...(f.why !== null || !(f.headWaitS <= HEAD_S) ? [`(f): the head did not start within ${HEAD_S} s (${f.why ?? `${f.headWaitS} s`})`] : []),
    ...(f.range !== null && f.lowest !== null && f.lowest < f.range.min ? [`(f): the range lease was lowered to ${f.lowest}, under its least ${f.range.min}`] : []),
    ...(runs.f?.ended ? ['(f): the range lease ended early'] : []),
    ...(broker.item1Over > 0 ? [`item 1: the grants passed the CPUs less the reserve in ${broker.item1Over} samples (${broker.item1Grants})`] : []),
    ...(broker.item2Windows === 0 ? ['item 2: no lease measured over a 20 s window'] : []),
    ...(broker.item2Over > 0 ? [`item 2: ${broker.item2Over} windows over the grant plus 0.5 (first: ${broker.item2FirstOver})`] : []),
    ...(broker.item3Faults > 0 ? [`item 3: ${broker.item3Faults} of ${broker.item3Grants} grants not covered by the measured room (first: ${broker.item3FirstFault})`] : []),
    ...(broker.item4Escaped > 0 ? [`item 4: ${broker.item4Escaped} processes outside their lease's scope (${broker.item4Leases})`] : []),
    ...(g.why !== null || !(gFinalWaitS <= G_S) ? [`(g): the final with no --cpu was not granted within ${G_S} s (${g.why ?? `${gFinalWaitS} s`})`] : []),
    ...(gFinal !== null && !(gBuilderAfterS <= G_S) ? [`(g): the builder behind it waited ${gBuilderAfterS} s past the final's grant`] : []),
    ...(DRY !== null ? [`a dry run of ${DRY} minutes (ROW13_MINUTES) is not the proof`] : []),
    ...(sampled.memUnder > 0 ? [`MemAvailable was under the reserve in ${sampled.memUnder} samples`] : []),
    ...(passes.some((one) => one.code !== 0) ? ['a watchman pass did not exit 0'] : []),
  ]
  const brief = (f) => `(f) range ${f.fRange} granted ${f.fGrantBefore}, lowest ${f.fGrantLowest}, ${f.fGrantAtHeadStart} when the head started after ${f.headWaitS} s (${f.headStartedOn}); ` +
    `longest wait ${f.longestWaitS} s (${f.longestWaitRun}), covered wait ${f.coveredWaitMaxS} s, false stalls on (b) ${f.falseStallsOnB}, ` +
    `(c) found ${f.cFoundMin} min (${f.cFoundHow}), owner entries ${f.ownerEntries}, desktop notices ${f.desktopNotices ?? '-'}, stops ${f.stops}, ` +
    `(g) final granted after ${f.gFinalWaitS ?? '-'} s (${f.gFinalOn ?? '-'}), its builder ${f.gBuilderAfterFinalS ?? '-'} s later, (h) ${f.strayServer ?? '-'}; ` +
    `broker items: 1 over in ${f.item1Over ?? '-'} samples, 2 over in ${f.item2Over ?? '-'} of ${f.item2Windows ?? '-'} windows (worst ${f.item2Worst ?? '-'}), ` +
    `3 ${f.item3Faults ?? '-'} of ${f.item3Grants ?? '-'} grants not covered, 4 ${f.item4Escaped ?? '-'} processes outside their scope; other-broker leases: ${f.otherBrokerLeases ?? '-'}; ` +
    `data: busy cores max ${f.busyCoresMax ?? '-'} (cap ${f.cap ?? '-'}), load max ${f.loadMax}, outside every lease: agents ${f.outsideAgentCores ?? '-'}, browsers ${f.outsideBrowserCores ?? '-'}, other ${f.outsideOtherCores ?? '-'} ` +
    `(work the broker does not start, such as agent sessions, can still push the machine over ${f.cap ?? 'the cap'}; the broker's answer is to give no new room: item 3); MemAvailable min ${f.memMinGb}/${f.memReserveGb} GB`
  const text = `${ctx.side}: ${brief(figures)}${other === null ? '' : ` || ${other.side}: ${brief(other)}`}`
  return { pass: problems.length === 0, figures: problems.length === 0 ? text : `${problems.join('; ')} | ${text}` }
})
