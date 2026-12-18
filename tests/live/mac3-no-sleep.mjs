/**
 * mac3-no-sleep.mjs — Mac proof row M3, no sleep under an unattended run (story 117.3): on macOS the driver's keeper
 * starts `/usr/bin/caffeinate -is -w <keeper pid>`, which holds PreventUserIdleSystemSleep (and PreventSystemSleep on
 * AC power) while the keeper lives and ends with it.
 *
 * The smallest real driven run: the temp epic repo of row 12 (epic-repo.mjs: the copy's kit synced in, a one-story
 * plan with a real Ready record, the owner's words in a session log under ~/.claude/projects that the cleanup removes)
 * and `node .saen/drive.mjs start --epic 3-mac --foreground --no-push`, the keeper in that process (macOS always keeps
 * in the terminal). The `claude` the driver finds on PATH is the scene's own stand-in: it starts no model, costs
 * nothing, and waits until it is stopped, so the keeper stays in its loop while the scene looks.
 *
 *   1. Within 90 s of the start: a process whose command line is caffeinate with `-w <keeper pid>` (ps), and
 *      `pmset -g assertions` lists an assertion owned by THAT caffeinate's pid of type PreventUserIdleSystemSleep (other
 *      apps hold the same type: only this pid counts). What was matched is printed: the ps line and the pmset lines.
 *   2. The driver is stopped (SIGTERM, as drive.mjs stop does: the keeper halts). Within 15 s: no such caffeinate, and
 *      no assertion of its pid.
 *
 * PASS: 1 and 2. On 1.9.5 no caffeinate starts: FAIL. PreventSystemSleep is data (only on AC power).
 * What it needs: the user-level hook entries of the agent lock (`hooks.mjs check` passes, else SKIP) and no broad allow
 * rule in ~/.claude/settings.json (drive.mjs start refuses one), as row 12. Git runs with a config of the scene's own.
 */
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, readdirSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { kitIn, makeEpicRepo, ownerLog, planOnBranch, put, readme, rootOf, settingsOf, story } from './epic-repo.mjs'
import { assertionsOf, caffeinateFor, hookSettings, macOnly, psNow, runText } from './mac-measure.mjs'
import { ended, readText, runScene, say, sleep, temp } from './scene.mjs'

const EPIC = '3-mac'
const WORDS = 'Approve the plan and be ready to implement the small function'
const json = (text) => { try { return JSON.parse(text) } catch { return null } }

/** The stand-in `claude`: no model, no cost; it waits until it is stopped (at most 10 min). */
function standIn() {
  const bin = temp('kit-live-claude-')
  writeFileSync(join(bin, 'claude'), [`#!${process.execPath}`, '// the M3 scene\'s claude: no model; it waits until it is stopped',
    "for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(name, () => process.exit(1))", 'setTimeout(() => process.exit(1), 600000)', ''].join('\n'))
  chmodSync(join(bin, 'claude'), 0o755)
  return bin
}
/** The keeper's pid from the driver's state (<state>/drive/<repo id>/<epic>/state.json), or null. */
function keeperOf(state) {
  const top = join(state, 'drive')
  for (const id of existsSync(top) ? readdirSync(top) : []) {
    const pid = json(readText(join(top, id, EPIC, 'state.json')))?.keeper?.pid
    if (Number.isInteger(pid)) return pid
  }
  return null
}
const pmset = () => runText('/usr/bin/pmset', ['-g', 'assertions']).out

if (macOnly()) {
  await runScene('M3: the driver\'s keeper keeps the Mac awake (caffeinate tied to the keeper)', 10 * 60_000, async (ctx) => {
    const s = ctx.scene({})
    const gitconfig = join(temp('kit-live-git-'), 'config')
    writeFileSync(gitconfig, '[user]\n\tname = scene\n\temail = scene@example.invalid\n[commit]\n\tgpgsign = false\n')
    const names = ['LANG', 'USER', 'LOGNAME', 'SHELL', 'TERM'].filter((name) => process.env[name])
    const env = { ...Object.fromEntries(names.map((name) => [name, process.env[name]])), PATH: `${standIn()}:${process.env.PATH}`, HOME: userInfo().homedir,
      SAEN_STATE_DIR: s.state, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1' }
    const root = rootOf(ctx)
    const repo = makeEpicRepo(root, env, settingsOf({ maxUsd: 60, maxHours: 1 }), { '.claude/settings.json': await hookSettings(root) })
    const hooks = kitIn(repo.top, repo.top, env, 'hooks.mjs', ['check'])
    if (hooks.status !== 0) return { skip: `the kit's hook entries are not all on (the agent lock's are the user's own): ${`${hooks.stdout}${hooks.stderr}`.trim().split('\n')[0]}` }
    const owner = randomUUID()
    planOnBranch(repo, env, `feature/epic-${EPIC}`, { [`docs/epics/${EPIC}/README.md`]: readme('Epic 3: one small function', WORDS, owner),
      [`docs/epics/${EPIC}/BATCHES.md`]: '# Epic 3 batches\n\nOne batch: 3.1.\n',
      [`docs/epics/${EPIC}/stories/STORY-3.1-sum.md`]: story({ id: '3.1', title: 'sum', goal: 'A function that adds two numbers, and its test.',
        doneWhen: ['`src/sum.mjs` exports `sum(a, b)`.', '`test/sum.test.mjs` checks sum(2, 3) is 5.'], files: ['src/sum.mjs', 'test/sum.test.mjs'] }) })
    await ownerLog(s, repo, owner, [WORDS])
    put(repo.top, 'docs/epics/SESSION-ACTIVE.md', `Lead: ${randomUUID()} | Since: ${new Date().toISOString().slice(0, 19)}Z\n`)

    const args = ['start', '--epic', EPIC, '--foreground', '--no-push', '--max-hours', '1']
    const child = spawn(process.execPath, [join(repo.top, '.saen', 'drive.mjs'), ...args], { cwd: repo.top, env, stdio: ['ignore', 'pipe', 'pipe'] })
    const run = { label: `drive.mjs ${args.join(' ')}`, child, said: '', ended: false, code: null }
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (run.said += chunk))
    child.on('exit', (code, signal) => ((run.ended = true), (run.code = code ?? signal)))
    s.runs.push(run)
    const t0 = Date.now()

    // 1. caffeinate -w <keeper pid>, and the assertion of that pid
    let [keeper, caf, held] = [null, null, null]
    while (Date.now() < t0 + 90_000 && !run.ended) {
      keeper = keeperOf(s.state) ?? keeper
      const pid = keeper ?? child.pid
      caf = caffeinateFor(psNow(), pid)[0] ?? null
      held = caf ? assertionsOf(pmset(), caf.pid) : null
      if (held?.types.includes('PreventUserIdleSystemSleep')) break
      await sleep(1000)
    }
    const at = ((Date.now() - t0) / 1000).toFixed(0)
    say(`keeper pid ${keeper ?? `not in the state (the driver's pid ${child.pid})`}; caffeinate: ${caf ? `pid ${caf.pid}: ${caf.command}` : 'NONE'}\n` +
      `pmset assertions of that pid: ${held?.lines.length ? held.lines.join('\n') : 'NONE'}`)
    const during = Boolean(caf && held?.types.includes('PreventUserIdleSystemSleep'))
    if (run.ended) say(`the driver ended before the look: exit ${run.code}\n${run.said.trim()}`)

    // 2. stop the driver; caffeinate ends with the keeper
    if (!run.ended) child.kill('SIGTERM')
    await Promise.race([ended(run), sleep(60_000)])
    let [left, leftHeld] = [caf ? caffeinateFor(psNow(), keeper ?? child.pid) : [], []]
    for (const end = Date.now() + 15_000; caf && Date.now() < end; await sleep(1000)) {
      left = caffeinateFor(psNow(), keeper ?? child.pid)
      leftHeld = assertionsOf(pmset(), caf.pid).types
      if (left.length === 0 && leftHeld.length === 0) break
    }
    const after = caf !== null && left.length === 0 && leftHeld.length === 0
    say(`the driver: ${run.ended ? `ended ${run.code}` : 'STILL RUNNING'}; caffeinate after: ${left.length ? left.map((one) => one.pid).join(', ') : 'none'}; assertions of its pid after: ${leftHeld.join(', ') || 'none'}`)
    const figures = `keeper ${keeper ?? child.pid}; caffeinate ${caf ? `pid ${caf.pid} ("${caf.command}")` : 'none'} after ${at} s; ` +
      `its assertions: ${held?.types.join(', ') || 'none'} (PreventSystemSleep ${held?.types.includes('PreventSystemSleep') ? 'held' : 'not held'}: AC power only, data); ` +
      `after the stop: ${caf === null ? 'nothing to end' : after ? 'caffeinate and its assertions gone' : `STILL THERE (${left.length} processes, ${leftHeld.join(', ') || 'no assertion'})`}`
    return { pass: during && after, figures }
  })
}
