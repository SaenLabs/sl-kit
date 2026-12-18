/**
 * mac1-watchman-launchd.mjs — Mac proof row M1, the watchman runs on its own (story 117.2): `node .saen/watchman.mjs
 * install` on macOS loads a launchd LaunchAgent that runs a pass every `watchman.everyMin` minutes; `status` says it is
 * loaded; `uninstall` removes it.
 *
 * !!! THIS SCENE LOADS A REAL LAUNCHAGENT INTO THE USER'S REAL launchd DOMAIN (gui/<uid>) AND WRITES ITS PLIST TO THE
 * USER'S REAL ~/Library/LaunchAgents. It does so under a TEST LABEL only, `io.saenlabs.kit.watchman.proof-<6 hex>`, given
 * to the kit through SAEN_WATCHMAN_LABEL; it never installs, boots out, reads into or writes the kit's own label
 * (`io.saenlabs.kit.watchman`, the owner's real watcher), and it checks that label's plist and loaded state are the same
 * before and after. It ALWAYS uninstalls the test label at the end, also on a failure or a signal (scene.mjs cleanup:
 * `launchctl bootout gui/<uid>/<test label>` and the test plist removed). A copy whose launchd file has no
 * SAEN_WATCHMAN_LABEL override is not installed at all (SKIP). !!!
 *
 *   1. A repo of the scene's own: the copy's kit files as .saen/, a lock naming the copy's version, `watchman.enabled`,
 *      `everyMin` 1 and `fix` off, committed; the state folder is the scene's own (SAEN_STATE_DIR, written into the plist
 *      by the kit). A worktree of that repo is the only folder in the state's known repos (<state>/watchman/repos.json).
 *   2. install. The LaunchAgent loaded (`launchctl print gui/<uid>/<label>` exit 0).
 *   3. 3 passes in 3 intervals: launchd's own count (`runs = <n>`) reaches 3 within 3 x 60 s + 30 s of the install, the
 *      last exit code 0. No broker run is started in this window (the broker's own quick pass would not count anyway:
 *      launchd counts only the runs it started).
 *   4. The passes READ the repo: a full pass asks git for the worktree's common folder and adds the main checkout to
 *      repos.json, so repos.json then names the scene's repo folder. The pass log (the plist's StandardOutPath and
 *      StandardErrorPath) has no `Operation not permitted` / EPERM line (data: whether it has).
 *   5. `status` says loaded (and the last pass time, its `last run <time>`: data). 6. uninstall: not loaded, the plist and installed.json gone.
 *
 * PASS: each of 2 to 6, and the real label untouched. On 1.9.5 the install is refused on macOS (FAIL).
 * Floors: none. Note (data, for the Mac session): a launchd-started node has no privacy consent for ~/Documents,
 * ~/Desktop or ~/Downloads; the scene's repo is in the temporary folder, so it does not prove those folders are read.
 */
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { basename, join } from 'node:path'
import process from 'node:process'
import { lastPassOf, launchdOf, LABEL_FORM, macOnly, plistValue, PROOF_LABEL, REAL_LABEL, runText } from './mac-measure.mjs'
import { git, readText, runScene, say, sleep, temp } from './scene.mjs'

const EVERY_MIN = 1
const SETTINGS = { watchman: { enabled: true, everyMin: EVERY_MIN, fix: 'off' } }
const json = (text) => { try { return JSON.parse(text) } catch { return null } }
const agents = () => join(userInfo().homedir, 'Library', 'LaunchAgents')
const print = (uid, label) => runText('/bin/launchctl', ['print', `gui/${uid}/${label}`])
const realState = (uid) => ({ loaded: print(uid, REAL_LABEL).status === 0, plist: readText(join(agents(), `${REAL_LABEL}.plist`)) })

if (macOnly()) {
  await runScene('M1: the watchman runs on its own on macOS (launchd LaunchAgent, a test label)', 10 * 60_000, async (ctx) => {
    const uid = process.getuid()
    const label = `${REAL_LABEL}.proof-${randomBytes(3).toString('hex')}`
    if (!LABEL_FORM.test(label) || !PROOF_LABEL.test(label)) return { pass: false, figures: `the test label ${label} is not of the kit's form` }
    const launchd = join(ctx.kit, 'watchman-launchd.mjs')
    if (existsSync(launchd) && !readText(launchd).includes('SAEN_WATCHMAN_LABEL')) {
      return { skip: 'the copy\'s watchman-launchd.mjs has no SAEN_WATCHMAN_LABEL override: not installed, so the real label is never touched' }
    }
    const real = realState(uid)
    say(`the kit's own label ${REAL_LABEL}: ${real.loaded ? 'LOADED (the owner\'s watcher; left alone)' : 'not loaded'}; the scene uses ${label}`)
    const version = json(readText(join(ctx.root ?? join(ctx.kit, '..', '..', '..'), 'kit', 'kit.json')))?.kitVersion
    if (typeof version !== 'string') return { pass: false, figures: 'the copy names no kit version (kit/kit.json)' }

    // 1. the repo, its worktree as the only known repo
    const s = ctx.scene(SETTINGS)
    mkdirSync(join(s.dir, '.saen'), { recursive: true })
    for (const one of readdirSync(ctx.kit, { withFileTypes: true })) if (one.isFile() && one.name !== 'process.json') copyFileSync(join(ctx.kit, one.name), join(s.dir, '.saen', one.name))
    writeFileSync(join(s.dir, '.saen', 'process-kit.lock.json'), `${JSON.stringify({ kitVersion: version })}\n`)
    git(s, 'add', '-A'), git(s, 'commit', '-qm', `kit ${version}`)
    const wt = join(temp('kit-live-wt-'), 'wt')
    git(s, 'worktree', 'add', '-q', '-b', 'm1-wt', wt)
    const repo = basename(s.dir)
    mkdirSync(join(s.state, 'watchman'), { recursive: true, mode: 0o700 })
    writeFileSync(join(s.state, 'watchman', 'repos.json'), JSON.stringify({ [repo]: [wt] }), { mode: 0o600 })
    const env = { ...s.env, SAEN_WATCHMAN_LABEL: label }
    const plist = join(agents(), `${label}.plist`)
    s.stops.push(async () => { // ALWAYS: the test label out of launchd and its plist gone, whatever happened above
      if (!PROOF_LABEL.test(label)) return
      if (print(uid, label).status === 0) say(`cleanup: launchctl bootout gui/${uid}/${label}: exit ${runText('/bin/launchctl', ['bootout', `gui/${uid}/${label}`]).status}`)
      if (existsSync(plist)) rmSync(plist, { force: true }), say(`cleanup: removed ${plist}`)
    })
    const kit = (args) => {
      const ran = runText(process.execPath, [join(s.dir, '.saen', 'watchman.mjs'), ...args], { env, cwd: s.dir, ms: 120_000 })
      say(`watchman.mjs ${args.join(' ')}: exit ${ran.status}\n${`${ran.out}${ran.err}`.trim() || '(no lines)'}`)
      return ran
    }

    // 2. install
    const t0 = Date.now()
    const install = kit(['install'])
    if (install.status !== 0) return { pass: false, figures: `install refused (exit ${install.status}): ${`${install.err}${install.out}`.trim().split('\n')[0]}` }
    const first = print(uid, label)
    if (first.status !== 0) return { pass: false, figures: `install ended 0 but no LaunchAgent ${label} is loaded` }
    const xml = readText(plist)
    const [interval, outPath, errPath] = [plistValue(xml, 'StartInterval'), plistValue(xml, 'StandardOutPath'), plistValue(xml, 'StandardErrorPath')]
    say(`plist ${plist}: ${xml ? `StartInterval ${interval}, StandardOutPath ${outPath}, StandardErrorPath ${errPath}` : 'NOT THERE'}`)

    // 3. launchd's own count of runs, 3 within 3 intervals
    const deadline = t0 + 3 * EVERY_MIN * 60_000 + 30_000
    let got = launchdOf(first.out)
    const seen = []
    while (Date.now() < deadline && !(got.runs >= 3)) {
      await sleep(5000)
      got = launchdOf(print(uid, label).out)
      if (seen.at(-1)?.runs !== got.runs) seen.push({ runs: got.runs, at: ((Date.now() - t0) / 1000).toFixed(0), exit: got.lastExit }), say(`launchd: runs ${got.runs}, last exit code ${got.lastExit}, state ${got.state} at ${seen.at(-1).at} s`)
    }
    await sleep(5000) // the third pass's end (its writes)
    got = launchdOf(print(uid, label).out)
    const runsOk = got.runs >= 3 && got.lastExit === '0'

    // 4. the passes read the repo; the pass log
    const known = json(readText(join(s.state, 'watchman', 'repos.json'))) ?? {}
    const read = Object.values(known).flat().includes(s.dir)
    const logs = [outPath, errPath].filter((one, at, all) => typeof one === 'string' && all.indexOf(one) === at)
    const log = logs.map((one) => readText(one)).join('\n')
    const eperm = /Operation not permitted|EPERM/.test(log)
    say(`repos.json after the passes: ${JSON.stringify(known)}\npass log (${logs.join(', ') || 'none named'}), last lines:\n${log.trim().split('\n').slice(-12).join('\n') || '(empty)'}`)
    say(`'Operation not permitted' or EPERM in the pass log: ${eperm ? 'YES' : 'no'} (data)`)

    // 5. status; 6. uninstall
    const status = kit(['status'])
    const statusText = `${status.out}${status.err}`
    const statusOk = /\bloaded\b/i.test(statusText) && !/not loaded/i.test(statusText)
    const lastPass = lastPassOf(statusText) ?? 'not said'
    const uninstall = kit(['uninstall'])
    const after = { loaded: print(uid, label).status === 0, plist: existsSync(plist), installed: existsSync(join(s.state, 'watchman', 'installed.json')) }
    const realAfter = realState(uid)
    const realSame = realAfter.loaded === real.loaded && realAfter.plist === real.plist
    const gone = uninstall.status === 0 && !after.loaded && !after.plist && !after.installed
    const figures = `install ok, loaded; launchd runs ${got.runs} in ${((Date.now() - t0) / 1000).toFixed(0)} s (needed 3 within ${(deadline - t0) / 1000} s), last exit ${got.lastExit}; ` +
      `the pass read the repo: ${read ? 'yes' : 'NO'}; EPERM in the pass log: ${eperm ? 'YES' : 'no'}; status ${statusOk ? 'loaded' : `NOT loaded ("${statusText.trim().split('\n')[0]}")`}, last pass ${lastPass}; ` +
      `uninstall exit ${uninstall.status}: ${after.loaded ? 'STILL LOADED' : 'unloaded'}, plist ${after.plist ? 'STILL THERE' : 'gone'}, installed.json ${after.installed ? 'STILL THERE' : 'gone'}; ` +
      `the real label ${realSame ? 'untouched' : 'CHANGED'} (${real.loaded ? 'loaded' : 'not loaded'})`
    return { pass: runsOk && read && !eperm && statusOk && gone && realSame, figures }
  })
}
