/**
 * row11-stack-reset.mjs — proof row 11 and the evidence of ruling R5b (story 116.6): a stack reset does not wait behind
 * a `--quiet docker` holder whose stack the pool gave it (no flag), and the holder's real browser is not hurt by it.
 *
 * The scene's repo has a pool of two stacks (broker.stacks.names: two names of a random prefix, so nothing else on the
 * machine is touched). A stack is one docker network and one container on it serving HTTP on 127.0.0.1, from an image
 * already on the machine (busybox, python, node, nginx or caddy; never pulled). commands.stackUp makes both, stackDown removes
 * both, and commands.stackReset (the pool's real reset path, run by broker-stacks.mjs give when a run that held the
 * stack ends) removes and makes both again, network included; while `.row11-keep-network` is in the repo it only
 * restarts the container and keeps the network.
 *
 *   1. A run takes both stacks (`--needs stack --stacks 2`) and ends: both start, are reset and are free.
 *   2. The holder: `--class final --needs stack --quiet docker` (no --own-stacks), stack A from the pool. Its command is
 *      this file in browser mode: a real headless Chromium (CDP over the DevTools WebSocket) opens stack A's page and
 *      fetches from it in a loop for the whole scene, counting fetches that answer, failed fetches, and every
 *      Network.loadingFailed by its error text (net::ERR_NETWORK_CHANGED among them).
 *   3. A reset of A (`--changes docker --stack A`) and a reset naming no stack (`--changes docker`) must wait (10 s).
 *   4. Five resets of B through the pool (`--needs stack --changes docker --stack B`, the run holds B and ends, give
 *      runs stackReset), each starting within 15 s; then five more with `.row11-keep-network` (container restart only).
 *      Each reset is checked: B's container id (full reset) or start time (restart) changed.
 *   5. The holder is stopped; the browser's counts per phase are read.
 *
 * PASS: the resets of B started at once, the resets of A and of no stack waited, every reset ran, the browser fetched
 * from A throughout, and one of the two reset paths caused no failed fetch and no ERR_NETWORK_CHANGED. The figures name
 * the counts of each path and the verdict: R5a stands with that path (zero errors on the full reset: as configured; on
 * the restart only: the restart becomes the pool reset path), or R5a does not stand (both paths hurt the browser: the
 * default must apply only where the repo declares each stack's network isolated). On --side base (1.9.2) the resets
 * name no stack (1.9.2 has no --stack) and wait behind the holder: FAIL.
 *
 * NEEDS: docker with a running daemon and one of the images above; a Chromium (ROW11_CHROMIUM, else chromium,
 * chromium-browser, google-chrome or a Playwright Chromium under ~/.cache/ms-playwright); Node 22 or later (WebSocket);
 * user systemd scopes (scene.mjs floors). It changes docker, so it must itself run as a broker run that `--changes
 * docker` (SAEN_LEASE names a live lease holding it): then it never changes docker under another repo's quiet run.
 * Otherwise it SKIPs before it touches docker. Every container and network it made is removed at the end.
 */
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SELF = fileURLToPath(import.meta.url)
const RESETS = 5
const KEEP = '.row11-keep-network'
const json = (text) => { try { return JSON.parse(text) } catch { return null } }
const docker = (...args) => spawnSync('docker', args, { encoding: 'utf8', timeout: 120_000 })

// ── browser mode: the holder's command ───────────────────────────────────────
// node row11-stack-reset.mjs --browser <chromium> <port base> <out file> <stop file>; the port is base + SAEN_STACK_ID
async function browse([chromium, base, out, stop]) {
  const url = `http://127.0.0.1:${Number(base) + Number(process.env.SAEN_STACK_ID)}/`
  const note = (value) => appendFileSync(out, `${JSON.stringify({ at: Date.now(), ...value })}\n`)
  const profile = mkdtempSync(join(tmpdir(), 'row11-chromium-'))
  const browser = spawn(chromium, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-extensions',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' })
  const end = (code) => { try { browser.kill('SIGTERM') } catch { /* gone */ } setTimeout(() => (rmSync(profile, { recursive: true, force: true }), process.exit(code)), 1_000) }
  try {
    let active = null
    for (const until = Date.now() + 30_000; active === null && Date.now() < until; ) {
      const text = existsSync(join(profile, 'DevToolsActivePort')) ? readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n') : []
      if (text.length >= 2 && text[1]) active = text
      else await new Promise((done) => setTimeout(done, 200))
    }
    if (active === null) throw new Error('Chromium wrote no DevToolsActivePort in 30 s')
    const ws = new WebSocket(`ws://127.0.0.1:${active[0]}${active[1]}`)
    await new Promise((done, fail) => ((ws.onopen = done), (ws.onerror = () => fail(new Error('the DevTools socket did not open')))))
    let [next, session] = [0, null]
    const waiting = new Map()
    ws.onmessage = ({ data }) => {
      const message = json(String(data))
      if (message?.id !== undefined && waiting.has(message.id)) return waiting.get(message.id)(message), waiting.delete(message.id)
      if (message?.method === 'Network.loadingFailed' && message.sessionId === session && !message.params?.canceled) note({ failed: message.params?.errorText ?? '?' })
    }
    const send = (method, params = {}, sessionId) => new Promise((done) => {
      next += 1
      waiting.set(next, done)
      ws.send(JSON.stringify({ id: next, method, params, ...(sessionId ? { sessionId } : {}) }))
    })
    const { result: target } = await send('Target.createTarget', { url: 'about:blank' })
    session = (await send('Target.attachToTarget', { targetId: target.targetId, flatten: true })).result.sessionId
    await send('Network.enable', {}, session)
    await send('Page.enable', {}, session)
    await send('Page.navigate', { url }, session)
    await new Promise((done) => setTimeout(done, 2_000))
    const loop = `(() => { window.__c = { ok: 0, failed: 0 }; (async () => { for (;;) { try { const r = await fetch('/?' + Math.random(), { cache: 'no-store' }); await r.text(); window.__c.ok++ } catch { window.__c.failed++ } await new Promise((d) => setTimeout(d, 100)) } })(); return 'on' })()`
    note({ started: (await send('Runtime.evaluate', { expression: loop }, session)).result?.result?.value ?? 'no' })
    while (!existsSync(stop)) {
      await new Promise((done) => setTimeout(done, 1_000))
      const counts = json((await send('Runtime.evaluate', { expression: 'JSON.stringify(window.__c ?? null)' }, session)).result?.result?.value ?? 'null')
      note({ counts })
    }
    ws.close()
    end(0)
  } catch (error) {
    note({ error: String(error.message ?? error) })
    end(1)
  }
}

// ── the scene ────────────────────────────────────────────────────────────────
function chromiumPath() {
  const given = process.env.ROW11_CHROMIUM
  if (given) return existsSync(given) ? given : null
  for (const name of ['chromium', 'chromium-browser', 'google-chrome']) {
    const found = spawnSync('which', [name], { encoding: 'utf8' }).stdout?.trim()
    if (found) return found
  }
  const cache = join(homedir(), '.cache', 'ms-playwright')
  for (const folder of existsSync(cache) ? readdirSync(cache).filter((one) => one.startsWith('chromium-')).sort().reverse() : []) {
    for (const path of [join(cache, folder, 'chrome-linux', 'chrome'), join(cache, folder, 'chrome-linux64', 'chrome')]) if (existsSync(path)) return path
  }
  return null
}
/** A local image and how it serves HTTP on its port: { image, inner, command }, or null. Never pulls. */
function serverImage() {
  const listed = docker('image', 'ls', '--format', '{{.Repository}}:{{.Tag}}').stdout?.split('\n').filter((one) => one && !one.includes('<none>')) ?? []
  const kinds = [
    [/^(?:docker\.io\/)?(?:library\/)?busybox:/, 8080, "sh -c 'echo ok > /tmp/index.html && exec httpd -f -p 8080 -h /tmp'"],
    [/^(?:docker\.io\/)?(?:library\/)?python:/, 8080, 'python -m http.server 8080'],
    [/^(?:docker\.io\/)?(?:library\/)?node:/, 8080, `node -e "require('http').createServer((q, s) => s.end('ok')).listen(8080)"`],
    [/^(?:docker\.io\/)?(?:library\/)?nginx:/, 80, ''],
    [/^(?:docker\.io\/)?(?:library\/)?caddy:/, 8080, 'caddy respond --listen :8080 --body ok'],
  ]
  for (const [pattern, inner, command] of kinds) {
    const image = listed.find((one) => pattern.test(one))
    if (image) return { image, inner, command }
  }
  return null
}
/** A base port whose base + 1 and base + 2 are free on 127.0.0.1. */
async function freeBase() {
  const free = (port) => new Promise((done) => { const server = createServer().once('error', () => done(false)).listen(port, '127.0.0.1', () => server.close(() => done(true))) })
  for (let tries = 0; tries < 50; tries += 1) {
    const base = 20_000 + Math.floor(Math.random() * 30_000)
    if ((await free(base + 1)) && (await free(base + 2))) return base
  }
  throw new Error('no two free ports found')
}

async function scene() {
  const { entries, runScene, say, sleep, start, until, waitFloors, ended } = await import('./scene.mjs')
  await runScene('row 11: a reset of stack B does not wait behind a quiet holder of stack A, and its browser is not hurt', 20 * 60_000, async (ctx) => {
    if (!process.env.SAEN_LEASE) return { skip: 'not started as a broker run that --changes docker (no SAEN_LEASE)' }
    const names = await import(pathToFileURL(join(ctx.kit, 'broker-names.mjs')).href)
    const missing = await names.outerMissing(process.env.SAEN_LEASE, { changes: ['docker'] })
    if (missing !== null) return { skip: `the outer lease ${process.env.SAEN_LEASE} does not hold ${missing}: start this scene with --changes docker` }
    if (docker('version', '--format', '{{.Server.Version}}').status !== 0) return { skip: 'docker or its daemon is not there' }
    const chromium = chromiumPath()
    if (chromium === null) return { skip: 'no Chromium (set ROW11_CHROMIUM)' }
    const server = serverImage()
    if (server === null) return { skip: 'no busybox, python, node, nginx or caddy image on this machine (never pulled)' }
    if (typeof WebSocket !== 'function') return { skip: `node ${process.version} has no WebSocket (Node 22 or later)` }

    const prefix = `rw${[...randomBytes(6)].map((b) => String.fromCharCode(97 + (b % 26))).join('')}`
    const stackNames = [`${prefix}1`, `${prefix}2`]
    const base = await freeBase()
    const up = `docker network create row11-{stack} >/dev/null && docker run -d --name row11-{stack}-web --network row11-{stack} --label saen.stack=$SAEN_STACK_ID -p 127.0.0.1:$((${base} + SAEN_STACK_ID)):${server.inner} ${server.image} ${server.command} >/dev/null`
    const down = 'docker rm -f row11-{stack}-web >/dev/null 2>&1; docker network rm row11-{stack} >/dev/null 2>&1; true'
    const reset = `if [ -f ${KEEP} ]; then docker restart row11-{stack}-web >/dev/null; else ${down.replace(/; true$/, '')}; ${up}; fi`
    const settings = { broker: { reserveCpu: 4, reserveMemGb: 8, stacks: { min: 0, max: 2, idleStopMin: 60, names: stackNames } }, commands: { stackUp: up, stackDown: down, stackReset: reset } }
    const s = ctx.scene(settings)
    s.stops.push(() => { for (const name of stackNames) docker('rm', '-f', `row11-${name}-web`), docker('network', 'rm', `row11-${name}`) })
    say(`chromium ${chromium}; image ${server.image}; stacks ${stackNames.join(', ')}; ports ${base + 1}, ${base + 2}`)
    const figures = await waitFloors(s, { memGb: 4 }, ctx.floorWaitMin)
    if (figures.skip) return { skip: figures.skip }

    const prime = await ended(start(s, ['--needs', 'stack', '--stacks', '2', '--cpu', '1-1', '--what', 'prime'], ['true']))
    if (prime.code !== 0) return { pass: false, figures: `the two stacks did not start (exit ${prime.code}): ${prime.said.trim().split('\n').slice(-3).join(' | ')}` }

    const [out, stop] = [join(s.dir, '.row11-browser.jsonl'), join(s.dir, '.row11-stop')]
    const holderRun = start(s, ['--class', 'final', '--cpu', '1-2', '--needs', 'stack', '--quiet', 'docker', '--what', 'holder'], [process.execPath, SELF, '--browser', chromium, String(base), out, stop])
    const holder = await until(() => entries(s).find((one) => one.what === 'holder' && !one.waiting && Number.isInteger(one.stack)), 'the holder and its stack', 180_000)
    const [own, other] = [holder.stack, holder.stack === 1 ? 2 : 1]
    const lines = () => (existsSync(out) ? readFileSync(out, 'utf8').split('\n').map(json).filter(Boolean) : [])
    await until(() => lines().some((one) => one.counts?.ok > 0), 'the browser fetching from stack A', 60_000)
    say(`the holder ${holder.id} holds stack ${own}; its browser fetches from port ${base + own}; stack B is ${other}`)

    const head = ctx.side === 'head'
    const named = (n) => (head ? ['--stack', String(n)] : []) // 1.9.2 has no --stack
    const problems = []
    // 3. a reset of A, and one naming no stack, wait
    const waits = [start(s, ['--changes', 'docker', ...named(own), '--what', 'reset-own'], ['true']), start(s, ['--changes', 'docker', '--what', 'reset-none'], ['true'])]
    await sleep(10_000)
    for (const [run, what] of [[waits[0], 'reset-own'], [waits[1], 'reset-none']]) {
      const entry = entries(s).find((one) => one.what === what)
      if (entry?.waiting !== true) problems.push(`${what} did not wait (${run.ended ? `ended ${run.code}` : 'started'})`)
      say(`${what}: ${entry?.waiting ? 'waits' : 'does not wait'}: ${run.said.trim().split('\n').find((one) => one.includes('waits')) ?? '(no wait line)'}`)
      run.child.kill('SIGTERM')
    }
    await Promise.all(waits.map(ended))

    // 4. resets of B through the pool, the full one and the restart one
    const phases = []
    for (const keep of [false, true]) {
      if (keep) writeFileSync(join(s.dir, KEEP), '')
      const phase = { keep, from: Date.now(), resets: 0 }
      for (let i = 1; i <= RESETS; i += 1) {
        const before = docker('inspect', '-f', '{{.Id}} {{.State.StartedAt}}', `row11-${stackNames[other - 1]}-web`).stdout.trim()
        const asked = Date.now()
        const run = start(s, ['--needs', 'stack', '--changes', 'docker', ...named(other), '--cpu', '1-1', '--what', `reset-b-${keep ? 'keep' : 'full'}-${i}`], ['sleep', '1'])
        const began = await until(() => run.said.includes(' starts with ') || run.ended || Date.now() - asked > 15_000, 'the reset of B to start or 15 s', 20_000).then(() => run.said.includes(' starts with '))
        if (!began) { problems.push(`reset of B ${i} (${keep ? 'restart' : 'full'}) did not start within 15 s`); run.child.kill('SIGTERM'); await ended(run); break }
        const done = await ended(run)
        const after = docker('inspect', '-f', '{{.Id}} {{.State.StartedAt}}', `row11-${stackNames[other - 1]}-web`).stdout.trim()
        if (done.code !== 0 || after === '' || after === before) problems.push(`reset of B ${i} (${keep ? 'restart' : 'full'}): exit ${done.code}, container ${after === before ? 'unchanged' : after === '' ? 'gone' : 'changed'}`)
        else phase.resets += 1
        say(`reset of B ${i} (${keep ? 'restart' : 'full'}): started after ${((Date.now() - asked) / 1000).toFixed(1)} s, exit ${done.code}`)
      }
      phase.to = Date.now()
      phases.push(phase)
      await sleep(3_000) // late failures still land in this phase's window
      phase.to = Date.now()
    }

    // 5. the browser's counts
    writeFileSync(stop, '')
    await ended(holderRun)
    const seen = lines()
    const within = (phase) => seen.filter((one) => one.at >= phase.from && one.at <= phase.to)
    const fetched = (phase) => { const c = within(phase).filter((one) => one.counts).map((one) => one.counts); return c.length < 2 ? { ok: 0, failed: 0 } : { ok: c.at(-1).ok - c[0].ok, failed: c.at(-1).failed - c[0].failed } }
    const counts = phases.map((phase) => ({ ...phase, ...fetched(phase), changed: within(phase).filter((one) => /ERR_NETWORK_CHANGED/.test(one.failed ?? '')).length, other: within(phase).filter((one) => one.failed && !/ERR_NETWORK_CHANGED/.test(one.failed)).length }))
    const errorsOf = (c) => c.failed + c.changed + c.other
    if (seen.some((one) => one.error)) problems.push(`the browser: ${seen.find((one) => one.error).error}`)
    for (const c of counts) if (c.ok === 0) problems.push(`the browser fetched nothing during the ${c.keep ? 'restart' : 'full'} resets`)
    const clean = counts.filter((c) => c.resets === RESETS && errorsOf(c) === 0)
    const verdict = clean.length === 0 ? 'R5a does not stand: every reset path hurt the browser; the default must apply only where the repo declares each stack network isolated'
      : clean[0].keep ? 'R5a stands with the restart-only reset path (the full reset hurt the browser): make it the pool reset path'
        : `R5a stands: the full reset (network removed and made) caused no browser error${errorsOf(counts[1] ?? { failed: 0, changed: 0, other: 0 }) === 0 ? ', nor did the restart' : ''}`
    if (clean.length === 0) problems.push('no reset path left the browser unhurt')
    const text = counts.map((c) => `${c.keep ? 'restart' : 'full'} resets ${c.resets}/${RESETS}: fetches ok ${c.ok}, failed ${c.failed}, ERR_NETWORK_CHANGED ${c.changed}, other load failures ${c.other}`).join('; ')
    say(`VERDICT: ${verdict}`)
    return { pass: problems.length === 0, figures: `${problems.length > 0 ? `${problems.join('; ')} | ` : ''}${text} | ${verdict}` }
  })
}

if (process.argv[2] === '--browser') await browse(process.argv.slice(3))
else await scene()
