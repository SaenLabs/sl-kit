/**
 * row16-installed-watcher.mjs — proof row 16, only the installed watcher runs passes (story 116.14). The watchman's
 * state folder is one per user, and any repo's copy of the kit can run `node .saen/watchman.mjs pass` against it; a
 * copy of another version judges by other rules and opens items the installed watcher would not.
 *
 *   1. The copy under test (--kit: every file of its kit/core/.saen) goes into a repo of the scene's own as `.saen/`,
 *      with a lock naming the copy's version (kit/kit.json of --root), committed with `watchman.enabled`.
 *   2. Install, state only: that copy's `watchman-install.mjs` install(), imported here, with the scene's state folder
 *      and home and a stand-in for systemctl and loginctl that answers "done" to every call. No real systemd unit is
 *      written, enabled or started: the unit files go to the scene's home, the copy and its records to the scene's
 *      state folder, exactly as the timer's install writes them there.
 *   3. A harmless listener of the scene's own (node, 127.0.0.1, an ephemeral port, in the scene's repo) and the items
 *      an older copy (1.9.0) opened for it, in its wording: a `stray-server` attention item with its stop command and
 *      its `lead` incident. A real old copy cannot open one in a scene: the rule lists only servers over 30 minutes
 *      old, so the scene writes them, as row 13 leaves the rule itself to the unit test.
 *   4. Another version's copy: the same files with the lock's version changed, in a second repo; `watchman.mjs pass`
 *      there, against the same state folder. Every file of the state folder (bytes and mode) is compared before and
 *      after.
 *   5. The installed pass: `node <state>/watchman/<version>/watchman.mjs pass --installed` in the copy's folder, as the
 *      timer runs it.
 *
 * PASS: step 4 printed exactly `watchman: the installed watcher (<v>) runs passes on this machine; this copy is <v2>`,
 * exit 0, and changed no file of the state folder; step 5 ended 0 and closed the older copy's item and its incident;
 * the listener still runs (nothing was signalled). On 1.9.2 step 4 runs a whole pass and writes (FAIL).
 *
 * For the proof table: copies of 1.9.0 to 1.9.4 have no such check and cannot be stopped by new code; the installed
 * pass judges every open item again, so what they open lives at most one pass interval.
 *
 * Floors: none (no load, no systemd). The settings set `watchman.fix` off, so no pass acts or starts a judgement agent.
 * The listener is the scene's own program and ends with the scene's cleanup.
 */
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { git, readText, runScene, say, temp, until } from './scene.mjs'

const SETTINGS = { watchman: { enabled: true, everyMin: 5, fix: 'off' } }
const json = (text) => { try { return JSON.parse(text) } catch { return null } }

/** Every file of a folder with its bytes and mode, as one map. */
function snapshot(dir) {
  const files = {}
  for (const name of existsSync(dir) ? readdirSync(dir, { recursive: true }).sort() : []) {
    const path = join(dir, name)
    const stat = lstatSync(path)
    files[name] = stat.isFile() ? `${stat.mode & 0o777} ${readFileSync(path).toString('base64')}` : `${stat.isDirectory() ? 'dir' : 'other'} ${stat.mode & 0o777}`
  }
  return files
}
const changed = (before, after) => [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((name) => before[name] !== after[name])

/** The kit files of `kit` in <dir>/.saen, a lock naming `version`, the settings, all committed. */
function kitRepo(s, dir, kit, version) {
  mkdirSync(join(dir, '.saen'), { recursive: true })
  for (const one of readdirSync(kit, { withFileTypes: true })) if (one.isFile()) copyFileSync(join(kit, one.name), join(dir, '.saen', one.name))
  writeFileSync(join(dir, '.saen', 'process-kit.lock.json'), `${JSON.stringify({ kitVersion: version })}\n`)
  writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify(SETTINGS))
  const other = { ...s, dir }
  if (!existsSync(join(dir, '.git'))) git(other, 'init', '-q', '-b', 'main')
  git(other, 'add', '-A'), git(other, 'commit', '-qm', `kit ${version}`)
}

await runScene('row 16: only the installed watcher runs passes; another version\'s copy writes nothing', 5 * 60_000, async (ctx) => {
  const s = ctx.scene(SETTINGS)
  const version = json(readText(join(ctx.root ?? join(ctx.kit, '..', '..', '..'), 'kit', 'kit.json')))?.kitVersion
  if (typeof version !== 'string') return { pass: false, figures: 'the copy names no kit version (kit/kit.json)' }
  const otherVersion = version === '1.9.4' ? '1.9.3' : '1.9.4'
  say(`the copy under test is kit ${version}; the other copy is marked ${otherVersion}`)

  // 1-2. the copy in a repo of its own, installed, state only
  kitRepo(s, s.dir, ctx.kit, version)
  const install = await import(pathToFileURL(join(s.dir, '.saen', 'watchman-install.mjs')).href)
  const [lines, calls] = [[], []]
  const system = { ...install.SYSTEM, stateDir: () => s.state, home: () => s.env.HOME, top: () => s.dir, repo: () => basename(s.dir), user: () => 'scene',
    out: (line) => lines.push(line), err: (line) => lines.push(`err: ${line}`), which: () => null,
    run: (file, args) => (calls.push(`${file} ${args.join(' ')}`), { code: 0, text: args.includes('--property=Linger') ? 'Linger=yes\n' : args[1] === 'is-active' ? 'active\n' : '' }) }
  const installed = install.install(SETTINGS, system)
  say(`install (state only, no real systemctl: ${calls.length} calls answered by the stand-in) exit ${installed}: ${lines.join(' | ')}`)
  const copy = join(s.state, 'watchman', version)
  if (installed !== 0 || !existsSync(join(copy, 'watchman.mjs'))) return { pass: false, figures: `the install did not end 0 with its copy (${lines.join(' | ')})` }
  say(`installed record: ${readText(join(s.state, 'watchman', 'installed.json')).trim() || 'none'}`)

  // 3. a harmless listener of our own, and what an older copy opened for it
  const listener = spawn(process.execPath, ['-e', "require('http').createServer((q,r)=>r.end('ok')).listen(0,'127.0.0.1',function(){console.log('port '+this.address().port)})"], { cwd: s.dir, stdio: ['ignore', 'pipe', 'ignore'] })
  const run = { label: 'listener', child: listener, said: '', ended: false, code: null }
  listener.stdout.on('data', (chunk) => (run.said += chunk))
  listener.on('exit', (code, signal) => ((run.ended = true), (run.code = code ?? signal)))
  s.runs.push(run)
  const port = Number((await until(() => /port (\d+)/.exec(run.said), 'the listener\'s port', 15_000))[1])
  const repo = basename(s.dir)
  const rules = await import(pathToFileURL(join(s.dir, '.saen', 'watchman-rules.mjs')).href)
  const store = join(s.state, 'check-records', 'attention', repo)
  mkdirSync(store, { recursive: true, mode: 0o700 })
  const time = new Date(Date.now() - 2 * 60_000).toISOString()
  const item = { time, id: 'stray-server-0123456789ab', epic: 'unknown', story: null, reason: 'stray-server', what: `a server on port ${port} (pid ${listener.pid}) in ${s.dir}`,
    why: 'listening for 31 minutes with no lease and not a standing service', recommend: `stop it from ${s.dir} with: node .saen/stop-server.mjs ${port}`, cleared: null, by: 'watchman' }
  writeFileSync(join(store, 'unknown.jsonl'), `${JSON.stringify(item)}\n`, { mode: 0o600 })
  mkdirSync(join(s.state, 'incidents'), { recursive: true, mode: 0o700 })
  const incident = { id: rules.incidentId('attention', repo, item.id), time, level: 'lead', rule: 'attention', subject: item.id, action: `stray-server: ${item.what}; ${item.recommend}`, state: 'open' }
  writeFileSync(join(s.state, 'incidents', `${repo}.jsonl`), `${JSON.stringify(incident)}\n`, { mode: 0o600 })
  say(`listener pid ${listener.pid} on port ${port}; an older copy's item ${item.id} and incident ${incident.id} are open`)

  // 4. another version's copy runs a pass by hand
  const otherDir = temp('kit-live-other-')
  kitRepo(s, otherDir, ctx.kit, otherVersion)
  const before = snapshot(s.state)
  const other = spawnSync(process.execPath, [join(otherDir, '.saen', 'watchman.mjs'), 'pass'], { cwd: otherDir, env: s.env, encoding: 'utf8', timeout: 120_000 })
  const diff = changed(before, snapshot(s.state))
  const said = `${other.stdout ?? ''}`.trim()
  say(`the ${otherVersion} copy's pass: exit ${other.status}, ${diff.length} state files changed${diff.length ? ` (${diff.slice(0, 8).join(', ')})` : ''}\nstdout: ${said || '(none)'}\nstderr: ${(other.stderr ?? '').trim() || '(none)'}`)
  const expected = `watchman: the installed watcher (${version}) runs passes on this machine; this copy is ${otherVersion}`
  const quiet = other.status === 0 && said === expected && diff.length === 0

  // 5. the installed pass, as the timer runs it
  const pass = spawnSync(process.execPath, [join(copy, 'watchman.mjs'), 'pass', '--installed'], { cwd: copy, env: s.env, encoding: 'utf8', timeout: 300_000 })
  say(`the installed pass: exit ${pass.status}\nstdout: ${(pass.stdout ?? '').trim() || '(none)'}\nstderr: ${(pass.stderr ?? '').trim() || '(none)'}`)
  const last = (path, id) => readText(path).split('\n').map(json).filter((one) => one?.id === id).at(-1)
  const itemNow = last(join(store, 'unknown.jsonl'), item.id)
  const incidentNow = last(join(s.state, 'incidents', `${repo}.jsonl`), incident.id)
  const closed = itemNow?.cleared != null && incidentNow?.state === 'done'
  const running = existsSync(`/proc/${listener.pid}`) && !run.ended // read only: no signal, not even 0
  const mode = statSync(join(s.state, 'watchman', 'installed.json'), { throwIfNoEntry: false })
  const figures = `kit ${version}: installed record ${mode ? `written (mode ${(mode.mode & 0o777).toString(8)})` : 'none'}; the ${otherVersion} copy's pass exit ${other.status}, ` +
    `${diff.length} state files changed, ${said === expected ? 'the one line' : `said "${said.split('\n')[0].slice(0, 120)}"${said.includes('\n') ? ' and more' : ''}`}; ` +
    `the installed pass exit ${pass.status}, the older copy's item ${itemNow?.cleared != null ? 'closed' : 'open'}, its incident ${incidentNow?.state ?? 'missing'}; the listener ${running ? 'still runs' : 'ended'}`
  return { pass: quiet && pass.status === 0 && closed && running, figures }
})
