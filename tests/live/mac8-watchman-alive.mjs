/**
 * mac8-watchman-alive.mjs — Mac proof row m8, the `mac` part of R14 of kit 1.9.8 (story 119.18): on the Mac, the
 * watchman's LaunchAgent (under a test label) has run two passes, then `watchman.mjs status` starts `watchman: alive`
 * with the next pass within one interval; and a session opened in the Mac's home folder is told the kit is not loaded.
 *
 * !!! THIS SCENE LOADS A REAL LAUNCHAGENT INTO THE USER'S REAL launchd DOMAIN (gui/<uid>). It does so under a TEST
 * LABEL only, `io.saenlabs.kit.watchman.proof-<6 hex>`, given to the kit through SAEN_WATCHMAN_LABEL; it never
 * installs, boots out, reads into or writes the kit's own label (`io.saenlabs.kit.watchman`, the owner's real
 * watcher), and it checks that label's plist and loaded state are the same before and after. Its plist is written by
 * the kit under the FIXTURE home (fixtureEnv: the user record's home as the kit's programs see it), never in the real
 * ~/Library/LaunchAgents. It ALWAYS boots the test label out and removes its plist at the end, also on a failure or a
 * signal (scene.mjs cleanup, s.stops). A copy whose launchd file has no SAEN_WATCHMAN_LABEL override is not installed
 * at all (SKIP). As in m1, the passes launchd starts run outside the fixture (launchd gives them the user record's
 * home); the scene's state folder and repo are temp folders, and the pass's settings are the scene repo's. !!!
 *
 *   1. A repo with the copy's core and guard layers synced in by its own CLI (epic-repo.mjs), `watchman.enabled`,
 *      `everyMin` 1, committed on main; the fixture home and the scene's state folder.
 *   2. The owner runs `hooks.mjs add` in the repo in a terminal (`script` on Linux, python3's pty module on macOS gives it one; the typed answer is `yes`):
 *      the launcher copy and the fixture home's ~/.claude/settings.json entries. Every SessionStart entry there runs
 *      as Claude Code runs it (bash -c, CLAUDE_PROJECT_DIR and working folder the session's cwd, the SessionStart
 *      JSON on stdin) with cwd the fixture home (the Mac's home folder as the kit sees it).
 *   3. `watchman.mjs install` with the test label: the LaunchAgent loaded (`launchctl print` exit 0).
 *   4. Two passes: launchd's own count (`runs = <n>`) reaches 2 within 2 intervals + 60 s, the last exit code 0.
 *   5. `watchman.mjs status`; then `uninstall`: not loaded, the plist gone.
 *
 * PASS: the notice line printed for the home; status's first line starts `watchman: alive: last pass` and ends `next
 * in about <m> min` with m at most 1 (or `next due now`); the agent ran 2 passes; uninstall unloaded it; the real
 * label untouched. 1.9.7 allows the bad outcomes: `hooks.mjs add` writes no SessionStart entry (no notice), and
 * status has no alive line. Off macOS: `RESULT: SKIP not a Mac` (exit 3). About 3 to 4 minutes. Floors: none.
 */
import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { gitIn, makeEpicRepo, rootOf } from './epic-repo.mjs'
import { launchdOf, LABEL_FORM, macOnly, PROOF_LABEL, REAL_LABEL, runText } from './mac-measure.mjs'
import { fixtureEnv, realHomeCalls } from './prove.mjs'
import { readText, runScene, say, sleep } from './scene.mjs'

const EVERY_MIN = 1
const NOTICE = 'process kit: not loaded here ('
const ALIVE = /^watchman: alive: last pass \d+ min ago \([^)]+\), (next in about (\d+) min|next due now)$/
const json = (text) => { try { return JSON.parse(text) } catch { return null } }
const quote = (text, n = 160) => `'${String(text ?? '').trim().replace(/\s+/g, ' ').slice(0, n)}'`
const first = (text) => String(text ?? '').trim().split('\n')[0] ?? ''
const realAgents = () => join(userInfo().homedir, 'Library', 'LaunchAgents') // the scene process's own (real) home: read only, for the real label's plist
const print = (uid, label) => runText('/bin/launchctl', ['print', `gui/${uid}/${label}`])
const realState = (uid) => ({ loaded: print(uid, REAL_LABEL).status === 0, plist: readText(join(realAgents(), `${REAL_LABEL}.plist`)) })
/** The hook commands of one event in a settings file ([] when none). */
const entriesOf = (file, event) => (json(existsSync(file) ? readFileSync(file, 'utf8') : 'null')?.hooks?.[event] ?? []).flatMap((group) => group.hooks ?? []).filter((one) => one.type === 'command')
/**
 * A Python driver that runs `node .saen/hooks.mjs add` in a pseudo terminal (pty.fork), types `yes` once the question
 * is printed, and exits with add's exit code. It has its own limit: past 60 s it kills add's whole group and exits 124,
 * so the scene never waits for ever (the expect version of 2026-12-25 hung 9 h on the Mac: no yes was typed and
 * spawnSync's SIGTERM did not end expect). argv 1 is node.
 */
const PTY = `import os, pty, select, signal, sys, time
pid, fd = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], [sys.argv[1], '.saen/hooks.mjs', 'add'])
seen, sent, end = b'', False, time.time() + 60
while True:
    if time.time() > end:
        os.killpg(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
        sys.stdout.write('\\npty: hooks.mjs add over 60 s; killed\\n')
        sys.exit(124)
    ready, _, _ = select.select([fd], [], [], 0.5)
    if fd in ready:
        try:
            data = os.read(fd, 4096)
        except OSError:
            data = b''
        if not data:
            break
        seen += data
        sys.stdout.buffer.write(data)
        sys.stdout.flush()
        if not sent and b'type yes' in seen:
            os.write(fd, b'yes\\r')
            sent = True
_, status = os.waitpid(pid, 0)
sys.exit(os.WEXITSTATUS(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status))
`
/**
 * `hooks.mjs add` in a terminal. util-linux: `script -qec <cmd> /dev/null` with the answer on stdin. macOS: BSD
 * `script` refuses a stdin that is not a terminal ("tcgetattr/ioctl: Operation not supported on socket", the Mac run
 * of 2026-12-25), so python3's pty module opens the terminal and types the answer (PTY above). SAEN_M8_PTY=python
 * takes the Python route on Linux too, to test it there.
 */
function addInTerminal(top, env, home) {
  if (process.platform !== 'darwin' && process.env.SAEN_M8_PTY !== 'python') return spawnSync('script', ['-qec', `'${process.execPath}' .saen/hooks.mjs add`, '/dev/null'], { cwd: top, env, input: 'yes\n', encoding: 'utf8', timeout: 60_000 })
  const file = join(home, 'hooks-add.py')
  writeFileSync(file, PTY)
  return spawnSync('python3', ['-I', file, process.execPath], { cwd: top, env, encoding: 'utf8', timeout: 90_000, killSignal: 'SIGKILL' })
}

if (macOnly()) {
  await runScene('m8: the watchman is alive on macOS (a test label), and the no-kit session notice for the home', 8 * 60_000, async (ctx) => {
    const s = ctx.scene({})
    fixtureEnv(s.env)
    const home = s.env.HOME
    try { return await steps(ctx, s, home) } finally { process.stdout.write(`real home calls: ${realHomeCalls([home])}\n`) }
  })
}

async function steps(ctx, s, home) {
  const uid = process.getuid()
  const label = `${REAL_LABEL}.proof-${randomBytes(3).toString('hex')}`
  if (!LABEL_FORM.test(label) || !PROOF_LABEL.test(label)) return { pass: false, figures: `the test label ${label} is not of the kit's form` }
  const launchd = join(ctx.kit, 'watchman-launchd.mjs')
  if (existsSync(launchd) && !readText(launchd).includes('SAEN_WATCHMAN_LABEL')) return { skip: "the copy's watchman-launchd.mjs has no SAEN_WATCHMAN_LABEL override: not installed, so the real label is never touched" }
  const real = realState(uid)
  say(`the kit's own label ${REAL_LABEL}: ${real.loaded ? "LOADED (the owner's watcher; left alone)" : 'not loaded'}; the scene uses ${label}`)

  // 1. the repo
  const repo = makeEpicRepo(rootOf(ctx), s.env, { schemaVersion: 1, layers: ['core', 'guard'], watchman: { enabled: true, everyMin: EVERY_MIN, fix: 'off' } })
  const top = repo.top

  // 2. hooks.mjs add, then the notice for the home
  const add = addInTerminal(top, s.env, home)
  say(`hooks.mjs add: exit ${add.status}\n${(add.stdout ?? '').trim().split('\n').slice(-5).join('\n')}${add.stderr?.trim() ? `\nstderr: ${quote(add.stderr, 300)}` : ''}`)
  gitIn(top, s.env, 'add', '-A'), gitIn(top, s.env, 'commit', '-q', '--allow-empty', '-m', 'the hook entries')
  const starts = entriesOf(join(home, '.claude', 'settings.json'), 'SessionStart')
  const input = JSON.stringify({ session_id: 'scene', transcript_path: join(home, 't.jsonl'), cwd: home, hook_event_name: 'SessionStart', source: 'startup' })
  const notice = starts.map((one) => spawnSync('/bin/bash', ['-c', one.command], { cwd: home, env: { ...s.env, CLAUDE_PROJECT_DIR: home }, input, encoding: 'utf8', timeout: 30_000 }))
  const noticeSaid = notice.map((one) => (one.stdout ?? '').trim()).filter(Boolean).join(' | ')
  say(`SessionStart entries: ${starts.length}; at the home: ${quote(noticeSaid, 300)}`)

  // 3. install under the test label; the plist goes under the fixture home
  const env = { ...s.env, SAEN_WATCHMAN_LABEL: label }
  const plist = join(home, 'Library', 'LaunchAgents', `${label}.plist`)
  s.stops.push(async () => { // ALWAYS: the test label out of launchd and its plist gone, whatever happened above
    if (!PROOF_LABEL.test(label)) return
    if (print(uid, label).status === 0) say(`cleanup: launchctl bootout gui/${uid}/${label}: exit ${runText('/bin/launchctl', ['bootout', `gui/${uid}/${label}`]).status}`)
    if (existsSync(plist)) rmSync(plist, { force: true }), say(`cleanup: removed ${plist}`)
  })
  const kit = (args) => {
    const ran = runText(process.execPath, [join(top, '.saen', 'watchman.mjs'), ...args], { env, cwd: top, ms: 120_000 })
    say(`watchman.mjs ${args.join(' ')}: exit ${ran.status}\n${`${ran.out}${ran.err}`.trim() || '(no lines)'}`)
    return ran
  }
  const t0 = Date.now()
  const install = kit(['install'])
  if (install.status !== 0 || print(uid, label).status !== 0) return { pass: false, figures: `install exit ${install.status}, test label ${print(uid, label).status === 0 ? 'loaded' : 'NOT loaded'}: ${quote(`${install.err}${install.out}`)}; notice ${quote(noticeSaid, 90)}` }

  // 4. two passes, counted by launchd
  const deadline = t0 + 2 * EVERY_MIN * 60_000 + 60_000
  let got = launchdOf(print(uid, label).out)
  while (Date.now() < deadline && !(got.runs >= 2 && got.state !== 'running')) {
    await sleep(5000)
    const now = launchdOf(print(uid, label).out)
    if (now.runs !== got.runs) say(`launchd: runs ${now.runs}, last exit code ${now.lastExit}, state ${now.state} at ${((Date.now() - t0) / 1000).toFixed(0)} s`)
    got = now
  }
  await sleep(3000) // the second pass's last write (last-pass)
  got = launchdOf(print(uid, label).out)

  // 5. status, then uninstall
  const status = kit(['status'])
  const line = first(status.out)
  const alive = ALIVE.exec(line)
  const nextOk = alive !== null && (alive[1] === 'next due now' || Number(alive[2]) <= EVERY_MIN)
  const uninstall = kit(['uninstall'])
  const gone = uninstall.status === 0 && print(uid, label).status !== 0 && !existsSync(plist)
  const realAfter = realState(uid)
  const realSame = realAfter.loaded === real.loaded && realAfter.plist === real.plist

  const problems = []
  if (!noticeSaid.startsWith(NOTICE)) problems.push(`no notice for the home (${starts.length} SessionStart entries; add exit ${add.status})`)
  if (!(got.runs >= 2) || got.lastExit !== '0') problems.push(`launchd ran ${got.runs ?? '?'} passes, last exit code ${got.lastExit ?? '?'} (needed 2, exit 0)`)
  if (alive === null) problems.push(`status starts ${quote(line)}, not 'watchman: alive: last pass ...'`)
  else if (!nextOk) problems.push(`the next pass is not within one interval: ${quote(line)}`)
  if (!gone) problems.push(`uninstall exit ${uninstall.status}: the test label ${print(uid, label).status === 0 ? 'STILL LOADED' : 'unloaded'}, plist ${existsSync(plist) ? 'STILL THERE' : 'gone'}`)
  if (!realSame) problems.push('the real label CHANGED')
  const figures = `notice at the home ${quote(noticeSaid, 100)}; launchd runs ${got.runs ?? '?'} in ${((Date.now() - t0) / 1000).toFixed(0)} s, last exit ${got.lastExit ?? '?'}; status first line ${quote(line, 140)}; ` +
    `uninstall ${gone ? 'unloaded, plist gone' : 'NOT clean'}; the real label ${realSame ? 'untouched' : 'CHANGED'} (${real.loaded ? 'loaded' : 'not loaded'})`
  return { pass: problems.length === 0, figures: `${problems.length > 0 ? `${problems.join('; ')} | ` : ''}${figures}` }
}
