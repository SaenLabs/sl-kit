/**
 * row21-free-port.mjs — proof row 21, P5 of kit 1.9.7: a test inside a lease never takes a held port (stories 118.5 and
 * 118.12). A unit test inside a full run took a fixed port that the run's own lease held; the kit had no way to ask
 * for a port that is free and nobody's.
 *
 *   1. The scene's settings name broker.ports 21000-21999 (outside the OS's ephemeral range). A listener of the scene's
 *      own (node, 127.0.0.1) takes the first port from 10000 up that is free, outside both ranges: the command must
 *      pass over it.
 *   2. Lease B: a real `broker.mjs run --ports block` holding a whole port block, a sleep, live through step 3.
 *   3. Lease A: a real `broker.mjs run --ports block` whose command (a script outside the repo) starts 50
 *      `node <kit>/broker.mjs port` at once, inside the lease (its SAEN_LEASE and SAEN_PORTS), and writes each call's
 *      exit and output, and its own block, to a file.
 *
 * PASS: every call exits 0 with one port; the 50 are distinct; none is in lease A's or lease B's block, in broker.ports,
 * in /proc/sys/net/ipv4/ip_local_port_range, the listener's port or another port listening (/proc/net/tcp and tcp6,
 * read as the calls end), and none is protected (the machine file's ports; prod-guard.mjs reads it from the user
 * record's home, which a scene cannot move: with no machine file on the computer none is protected, and the figures
 * say which). On 1.9.6 `broker.mjs port` is not a command (exit 2, FAIL).
 *
 * Floors: user scopes, memory pressure at most 5. Each lease asks 1 CPU and 1 GB; every program ends within seconds,
 * lease B at the scene's cleanup.
 */
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tools } from './full-repo.mjs'
import { ended, entries, MIN, readText, RESERVE_CPU, RESERVE_MEM, runScene, say, start, until, waitFloors } from './scene.mjs'

const RANGE = { from: 21000, to: 21999 }
const CALLS = 50
const json = (text) => { try { return JSON.parse(text) } catch { return null } }
/** Every TCP port in LISTEN state on this computer (IPv4 and IPv6). */
const listening = () => new Set(['/proc/net/tcp', '/proc/net/tcp6'].flatMap((path) => readText(path).split('\n').slice(1)
  .map((line) => line.trim().split(/\s+/)).filter((f) => f[3] === '0A').map((f) => parseInt(f[1].split(':').at(-1), 16))))
const ephemeral = () => { const [from, to] = readText('/proc/sys/net/ipv4/ip_local_port_range').trim().split(/\s+/).map(Number); return { from, to } }
const within = (port, { from, to }) => port >= from && port <= to

/** The script lease A runs: 50 port calls at once, inside the lease; their results and the lease's own ports to `out`. */
const CALLER = (broker, out, n) => `const { spawn } = require('node:child_process')
const fs = require('node:fs')
const call = () => new Promise((done) => {
  const child = spawn(process.execPath, [${JSON.stringify(broker)}, 'port'], { stdio: ['ignore', 'pipe', 'pipe'] })
  let said = ''
  child.stdout.on('data', (c) => (said += c)); child.stderr.on('data', (c) => (said += c))
  child.on('close', (code) => done({ code, said: said.trim() }))
})
Promise.all(Array.from({ length: ${n} }, call)).then((calls) => {
  fs.writeFileSync(${JSON.stringify(out)}, JSON.stringify({ lease: process.env.SAEN_LEASE, ports: process.env.SAEN_PORTS ?? '', calls }))
  console.log('calls done')
})
`

await runScene('row 21: 50 concurrent port calls inside a lease give 50 distinct free ports outside every held block', 5 * MIN, async (ctx) => {
  const settings = { broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM, ports: `${RANGE.from}-${RANGE.to}`, portBlock: 16 } }
  const s = ctx.scene(settings)
  const figures = await waitFloors(s, {}, ctx.floorWaitMin)
  if (figures.skip) return { skip: figures.skip }
  const eph = ephemeral()
  say(`broker.ports ${RANGE.from}-${RANGE.to}; ephemeral range ${eph.from}-${eph.to}`)

  // 1. a listener of our own on the first free port from 10000 up
  const before = listening()
  let target = 10_000
  while (before.has(target) || within(target, RANGE) || within(target, eph)) target += 1
  const server = createServer((socket) => socket.end())
  await new Promise((done, fail) => { server.once('error', fail); server.listen({ port: target, host: '127.0.0.1' }, done) })
  s.stops.push(() => new Promise((done) => server.close(() => done())))
  say(`the scene's listener is on 127.0.0.1:${target}`)

  // the protected ports, as the copy reads them (prod-guard.mjs is 1.9.7's: none on the base)
  let machine = { state: 'none (no prod-guard.mjs in this copy)', protected: { ports: [] } }
  if (existsSync(join(s.kit, 'prod-guard.mjs'))) machine = (await import(pathToFileURL(join(s.kit, 'prod-guard.mjs')).href)).machineOf()
  say(`the machine file: ${machine.state}; protected ports: ${machine.protected.ports.join(',') || 'none'}`)

  // 2. lease B holds a block
  const leaseB = start(s, ['--class', 'builder', '--cpu', '1-1', '--mem', '1-1G', '--what', 'row21 holder', '--ports', 'block'], ['sleep', '300'])
  const heldB = await until(() => entries(s).find((one) => !one.waiting && one.what === 'row21 holder' && Array.isArray(one.ports) && one.ports.length > 0), 'lease B with its block', 2 * MIN)
  say(`lease B ${heldB.id} holds ports ${heldB.ports[0]}-${heldB.ports.at(-1)} (${heldB.ports.length})`)

  // 3. lease A: 50 calls at once inside it
  const t = tools()
  const out = t.file('calls.json')
  const caller = t.write('caller.cjs', CALLER(s.broker, out, CALLS))
  const leaseA = await ended(start(s, ['--class', 'builder', '--cpu', '1-1', '--mem', '1-1G', '--what', 'row21 caller', '--ports', 'block'], [process.execPath, caller]))
  const nowListening = listening()
  const got = json(existsSync(out) ? readFileSync(out, 'utf8') : '')
  say(`lease A ended ${leaseA.code}; ${leaseA.said.trim().split('\n').slice(-3).join(' | ')}`)
  if (got === null) return { pass: false, figures: `lease A wrote no results (exit ${leaseA.code})` }
  const blockA = got.ports.split(',').filter(Boolean).map(Number)
  say(`lease A ${got.lease} held ports ${blockA[0]}-${blockA.at(-1)} (${blockA.length})`)
  const ok = got.calls.filter((one) => one.code === 0 && /^\d+$/.test(one.said))
  const ports = ok.map((one) => Number(one.said))
  const codes = [...new Set(got.calls.map((one) => one.code))].join(',')
  say(`${ok.length} of ${got.calls.length} calls gave one port (exit codes ${codes}); first said: ${got.calls[0]?.said.split('\n')[0]}`)
  const distinct = new Set(ports).size
  const inBlocks = ports.filter((port) => blockA.includes(port) || heldB.ports.includes(port))
  const inRange = ports.filter((port) => within(port, RANGE))
  const inEph = ports.filter((port) => within(port, eph))
  const prot = ports.filter((port) => machine.protected.ports.includes(port))
  const listen = ports.filter((port) => port === target || before.has(port) || nowListening.has(port))
  say(`ports given: ${ports.length ? `${Math.min(...ports)}-${Math.max(...ports)}` : 'none'}: ${ports.join(',')}`)
  const pass = ok.length === CALLS && distinct === CALLS && inBlocks.length + inRange.length + inEph.length + prot.length + listen.length === 0 && blockA.length > 0 && heldB.ports.length > 0
  const text = `${ok.length}/${CALLS} calls gave a port (exit ${codes})${ports.length ? `, ${distinct} distinct, ${Math.min(...ports)}-${Math.max(...ports)}` : ''}; ` +
    `in a live block (A ${blockA[0] ?? '-'}-${blockA.at(-1) ?? '-'}, B ${heldB.ports[0]}-${heldB.ports.at(-1)}) ${inBlocks.length}, in broker.ports ${inRange.length}, in ephemeral ${eph.from}-${eph.to} ${inEph.length}, ` +
    `listening ${listen.length} (scene's listener ${target}${ports.includes(target) ? ' GIVEN' : ' passed over'}), protected ${prot.length} (machine file ${machine.state})`
  leaseB.child.kill('SIGTERM')
  return { pass, figures: ok.length === 0 ? `${text}; said: ${got.calls[0]?.said.split('\n')[0]}` : text }
})
