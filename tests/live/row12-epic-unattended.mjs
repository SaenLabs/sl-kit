/**
 * row12-epic-unattended.mjs — proof row 12, an epic finishes unattended (story 115.5; cut to the lead's ruling R10 of
 * the 1.9.5 plan): the REAL driver (`node .saen/drive.mjs`) takes a tiny temp epic, two stories in one batch with a
 * real Ready record, to a PR-ready state with no owner prompt. It stops at a cap forced low, the lead answers that cap,
 * and it resumes; story 1's branch changes `commands.unitAll` (a wider stack list). It proves the driver's control
 * flow, not model quality. 1.9.2: the run waits for the owner at the cap (the lead's answer is refused), and the scene
 * ends there.
 *
 * THE COST: about 45 minutes and $15 at most. Every agent step is a real headless `claude` session, started by the
 * driver as it always is, but through the scene's own `claude` on PATH (a wrapper in a temp folder, ahead of the real
 * one): it runs each session on Sonnet (no Opus, no Fable: the driver asks Opus for a review and Fable for the security
 * and final reviews) with `--max-budget-usd` at most $2, and logs each call. The driver charges its own budgets up front
 * (`--max-usd` counts $20 a build, $25 a Fable review), so its caps are set for that: `--max-usd 10` first (below one
 * build: the cap is hit at once, before any session), then the lead's `--set maxUsd=60`, the owner's ceiling on main.
 * The scene's own cap is the real spend: the driver's step-end costs summed every 20 s; over $15 the scene stops the
 * driver and FAILs. prove.mjs runs the row only when named (--rows 12).
 *
 * The repo (epic-repo.mjs): the kit of the copy under test synced in, tiny commands (node --test, seconds; no stack, no
 * browser), settings on main (the approvals gate, judgeFromMain, drive.maxUsd 60, maxHours 3), a bare origin of its
 * own; the plan on `feature/epic-12-live` only, its records naming the owner's session, whose log holds the owner's
 * words; the kit's repo hook entries in .claude/settings.json. Story 1's unitAll change is forced: before the driver
 * starts, its builder (a hook call of a builder session, as in row 5) writes it in the story's worktree, where the
 * driver then builds the story; `.saen/process.json` is in its Files, so the scope check passes it.
 *
 *   1. `drive.mjs start --epic 12-live --foreground --no-push --max-usd 10 --max-hours 3` in the main checkout: it ends
 *      `stopped: the budget of $10 ...` with escalation E<n> (stage drive).
 *   2. The lead (the session SESSION-ACTIVE.md names): `escalate.mjs answer --epic 12-live --id E<n> --lead "<reason>"
 *      --set maxUsd=60`. On 1.9.2 it is refused: the scene ends, FAIL, nothing more spent.
 *   3. `drive.mjs start --epic 12-live --foreground --no-push` in the integration worktree: builders, their own tests,
 *      reviews, READY, merges, the batch check, the units, the fail-before run, the two reviews (each recorded with
 *      review-record.mjs), the one full check (1.9.7: after the reviews), the retro, the gates; it ends
 *      `PR ready (not pushed: --no-push)`.
 *   4. `release-report.mjs --print`: its owner's end list (printed), the decisions with the lead's ruling, the judge
 *      files with .saen/process.json.
 * PASS: the end is `PR ready`; each of those steps ended ok in the drive log; every escalation is answered by the lead
 * (none open, none by the owner); the report holds the end list, the ruling and the settings file; the real spend is
 * at most $15; the epic's token log holds exactly one token-hook line (agentId) per session the driver started before its
 * retro (1.9.5: the hook keeps a driven session's line in the state folder, and the retro adds it). The row gives the
 * drive log (copied to <out>/row-12-<side>-drive-log.jsonl, each step's output to <out>/row-12-<side>-steps/), the clock
 * time and the spend, and it says the
 * `git status --porcelain --untracked-files=all` of each temp worktree before the cleanup removes them.
 *
 * What it needs: `claude` on PATH, signed in (it runs with the user's real home, which holds the sign-in; the logs of
 * the driver's sessions stay under ~/.claude/projects, in folders named after the temp worktrees), the user-level hook
 * entries of the agent lock and its watch (`hooks.mjs check` passes, else SKIP), no broad allow rule in
 * ~/.claude/settings.json (drive.mjs start refuses one), user systemd scopes and 6 GB free (the broker's test runs).
 * Git runs with a config of the scene's own (GIT_CONFIG_GLOBAL), never the user's.
 */
import { randomUUID } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { isAbsolute, join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { builderEdit, builderLog, ASK_OWNER, gitIn, kitIn, makeEpicRepo, ownerLog, planOnBranch, put, readme, rootOf, section, settingsOf, stateLines, story,
  today, worktree } from './epic-repo.mjs'
import { ended, MIN, runScene, say, sleep, temp, waitFloors } from './scene.mjs'

const EPIC = '12-live'
const WORDS = 'Approve the plan and be ready to implement the two small functions'
const [LOW_CAP, CEILING, HOURS, SCENE_USD, SESSION_USD, MODEL] = [10, 60, 3, 15, 2, 'sonnet']
/** The steps that must end ok in the drive log: builders (their own tests are in READY's records), READY, merges, the
 * batch check, the units, the full check, the gates. */
const MUST = ['build:12.1', 'build:12.2', 'ready:12.1', 'ready:12.2', 'merge:12.1', 'merge:12.2', 'check:1.1', 'units:1', 'full:1', 'gate']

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
/** The scene's `claude` (THE COST): the real one at `real`, each session on MODEL with at most SESSION_USD; one line a
 * call in `calls`. -> the folder to put first on PATH. */
function wrapper(real) {
  const bin = temp('kit-live-claude-')
  const calls = join(bin, 'calls.jsonl')
  const text = [`#!${process.execPath}`, '// the proof scene\'s claude: the real one, every session on one model and a small budget (row12-epic-unattended.mjs)',
    "const { spawn } = require('node:child_process')", "const { appendFileSync } = require('node:fs')",
    'const args = process.argv.slice(2)', 'const asked = {}',
    'for (let i = 0; i < args.length - 1; i++) {',
    `  if (args[i] === '--model') { asked.model = args[i + 1]; args[i + 1] = ${JSON.stringify(MODEL)} }`,
    `  if (args[i] === '--max-budget-usd') { asked.usd = args[i + 1]; args[i + 1] = String(Math.min(Number(args[i + 1]) || ${SESSION_USD}, ${SESSION_USD})) }`,
    '}',
    `appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ time: new Date().toISOString(), asked, ran: { model: ${JSON.stringify(MODEL)}, usd: Math.min(Number(asked.usd) || ${SESSION_USD}, ${SESSION_USD}) } }) + '\\n')`,
    `const child = spawn(${JSON.stringify(real)}, args, { stdio: 'inherit' })`,
    "for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(name, () => child.kill(name))",
    "child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))", ''].join('\n')
  writeFileSync(join(bin, 'claude'), text) // no extension and no package.json beside it: node reads it as CommonJS
  chmodSync(join(bin, 'claude'), 0o755)
  return { bin, calls }
}
const json = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return null } }
/** The driver's folder of the epic in the state folder (<state>/drive/<repo id>/<epic>), or null. */
function driveDir(state) {
  const top = join(state, 'drive')
  const ids = existsSync(top) ? readdirSync(top, { withFileTypes: true }).filter((one) => one.isDirectory()).map((one) => one.name) : []
  return ids.map((id) => join(top, id, EPIC)).find((dir) => existsSync(join(dir, 'state.json'))) ?? null
}
/** The real spend so far: the costs the driver logged at each session's end. */
const spentOf = (state) => { const dir = driveDir(state); return dir ? stateLines(dir, 'log.jsonl').filter((one) => one.type === 'step-end').reduce((n, one) => n + (Number(one.usd) || 0), 0) : 0 }
/** `node .saen/drive.mjs <args>` in `cwd`, the repo's own copy; kept in s.runs, so the cleanup stops it (the keeper
 * halts on SIGTERM: it stops its sessions' process groups and releases their leases). Over SCENE_USD of real spend it
 * is stopped the same way. -> { code, said, over }. */
async function drive(s, cwd, env, args) {
  const child = spawn(process.execPath, [join(cwd, '.saen', 'drive.mjs'), ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const run = { label: `drive.mjs ${args.join(' ')}`, child, said: '', ended: false, code: null, over: false }
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { run.said += chunk })
  child.on('exit', (code, signal) => ((run.ended = true), (run.code = code ?? signal)))
  s.runs.push(run)
  while (!run.ended) {
    await Promise.race([ended(run), sleep(20_000)])
    if (!run.ended && !run.over && spentOf(s.state) > SCENE_USD) {
      say(`the real spend passed the scene's cap of $${SCENE_USD}: stopping the driver`)
      run.over = true
      child.kill('SIGTERM')
    }
  }
  return ended(run)
}
const which = (name) => String(process.env.PATH ?? '').split(':').filter((dir) => isAbsolute(dir)).map((dir) => join(dir, name)).find((path) => existsSync(path)) ?? null

await runScene('row 12: the real driver takes a two-story epic to PR ready; the lead answers its cap', 60 * MIN, async (ctx) => {
  const s = ctx.scene({})
  const floor = await waitFloors(s, { memGb: 6 }, ctx.floorWaitMin)
  if (floor.skip) return { skip: floor.skip }
  const real = which('claude')
  if (real === null) return { skip: 'no claude on PATH' }
  const shim = wrapper(real)
  const gitconfig = join(temp('kit-live-git-'), 'config')
  writeFileSync(gitconfig, '[user]\n\tname = scene\n\temail = scene@example.invalid\n[commit]\n\tgpgsign = false\n')
  const names = ['LANG', 'USER', 'LOGNAME', 'SHELL', 'TERM', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'].filter((name) => process.env[name])
  const env = { ...Object.fromEntries(names.map((name) => [name, process.env[name]])), PATH: `${shim.bin}:${process.env.PATH}`, HOME: userInfo().homedir,
    SAEN_STATE_DIR: s.state, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1' }
  const root = rootOf(ctx)
  const repo = makeEpicRepo(root, env, settingsOf({ maxUsd: CEILING, maxHours: HOURS }), { '.claude/settings.json': await hookSettings(root) })
  const hooks = kitIn(repo.top, repo.top, env, 'hooks.mjs', ['check'])
  say(`hooks.mjs check: exit ${hooks.status}: ${`${hooks.stdout}${hooks.stderr}`.trim()}`)
  if (hooks.status !== 0) return { skip: `the kit's hook entries are not all on (the agent lock's are the user's own): ${`${hooks.stdout}${hooks.stderr}`.trim().split('\n')[0]}` }

  const [owner, lead] = [randomUUID(), randomUUID()]
  const tiny = (name, sign, a, b, result) => [`\`src/${name}.mjs\` exports \`${name}(a, b)\`, which returns a ${sign} b.`,
    `\`test/${name}.test.mjs\` checks with node:test that ${name}(${a}, ${b}) is ${result}.`]
  const stories = {
    [`docs/epics/${EPIC}/stories/STORY-12.1-sum.md`]: story({ id: '12.1', title: 'sum',
      goal: 'A function that adds two numbers, and its test. This branch also holds a wider unit stack list in `.saen/process.json`, written before the build: keep it as it is.',
      doneWhen: [...tiny('sum', '+', 2, 3, 5), '`commands.unitAll` in `.saen/process.json` lists the stacks t1,t2,t3 (already on this branch; keep it).'],
      files: ['src/sum.mjs', 'test/sum.test.mjs', '.saen/process.json'] }),
    [`docs/epics/${EPIC}/stories/STORY-12.2-product.md`]: story({ id: '12.2', title: 'product', goal: 'A function that multiplies two numbers, and its test.',
      doneWhen: tiny('product', '*', 2, 3, 6), files: ['src/product.mjs', 'test/product.test.mjs'] }),
  }
  planOnBranch(repo, env, 'feature/epic-12-live', { [`docs/epics/${EPIC}/README.md`]: readme('Epic 12: two small functions', WORDS, owner),
    [`docs/epics/${EPIC}/BATCHES.md`]: '# Epic 12 batches\n\nOne batch: 12.1 and 12.2 at once; they share no file.\n', ...stories })
  const log = await ownerLog(s, repo, owner, [WORDS])
  put(repo.top, 'docs/epics/SESSION-ACTIVE.md', `Lead: ${lead} | Since: ${new Date().toISOString().slice(0, 19)}Z\n`)
  const ready = kitIn(repo.top, repo.top, env, 'approvals.mjs', ['check', `docs/epics/${EPIC}`])
  say(`approvals check: exit ${ready.status}: ${ready.stdout.trim().split('\n').at(-1)}`)
  if (ready.status !== 0) return { pass: false, figures: `the Ready record does not hold: approvals check exit ${ready.status}: ${ready.stdout.trim().split('\n').at(-1)}` }

  // story 1's unitAll change, forced: its builder writes it in the worktree the driver then builds the story in
  const story1 = worktree(repo, env, '12.1', 'story/12.1-sum', 'feature/epic-12-live')
  const edit = builderEdit(story1, env, '.saen/process.json', '"unitAll": "bash scripts/units.sh --stacks=t1,t2"', '"unitAll": "bash scripts/units.sh --stacks=t1,t2,t3"', builderLog(log))
  say(`story 12.1's settings write: ${edit.allowed ? 'allowed' : `refused: ${edit.after?.stderr || edit.before?.stderr || edit.lock.stderr}`}`)
  if (edit.allowed) gitIn(story1, env, 'commit', '-q', '-am', '12.1: a wider unit stack list')

  const t0 = Date.now()
  const clock = () => `${((Date.now() - t0) / MIN).toFixed(1)} min`
  const keep = () => {
    const dir = driveDir(s.state)
    if (!dir) return 'none'
    mkdirSync(ctx.out, { recursive: true })
    const kept = join(ctx.out, `row-12-${ctx.side}-drive-log.jsonl`)
    for (const [from, to] of [[join(dir, 'log.jsonl'), kept], [join(dir, 'state.json'), join(ctx.out, `row-12-${ctx.side}-drive-state.json`)],
      [shim.calls, join(ctx.out, `row-12-${ctx.side}-claude-calls.jsonl`)]]) if (existsSync(from)) copyFileSync(from, to)
    for (const name of ['sessions.jsonl', 'session-lines.jsonl']) { // the driven-session registry and the token hook's lines of them
      if (existsSync(join(s.state, 'drive', name))) copyFileSync(join(s.state, 'drive', name), join(ctx.out, `row-12-${ctx.side}-${name}`))
    }
    const steps = join(dir, 'steps') // each step's output (a script's whole text, a session's stream) and reply, before the cleanup
    const keptSteps = join(ctx.out, `row-12-${ctx.side}-steps`)
    if (existsSync(steps)) mkdirSync(keptSteps, { recursive: true }), readdirSync(steps, { withFileTypes: true }).filter((one) => one.isFile())
      .forEach((one) => copyFileSync(join(steps, one.name), join(keptSteps, one.name)))
    return kept
  }
  /** `git status --porcelain --untracked-files=all` of each worktree of the temp repo, said before the cleanup removes them. */
  const statuses = () => (existsSync(repo.wt) ? readdirSync(repo.wt) : []).forEach((name) => {
    const ran = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: join(repo.wt, name), env, encoding: 'utf8', timeout: 60_000 })
    say(`git status of wt/${name} (exit ${ran.status}):\n${`${ran.stdout ?? ''}${ran.stderr ?? ''}`.trim() || '(clean)'}`)
  })
  const tail = () => (statuses(), `drive log ${keep()}; clock ${clock()}; spend $${spentOf(s.state).toFixed(2)} (scene cap $${SCENE_USD})`)

  // 1. the driver, to its cap
  const first = await drive(s, repo.top, env, ['start', '--epic', EPIC, '--foreground', '--no-push', '--max-usd', String(LOW_CAP), '--max-hours', String(HOURS)])
  const dir = driveDir(s.state)
  const capped = dir ? json(join(dir, 'state.json')) : null
  say(`first run: exit ${first.code}; end: ${capped?.end ?? 'no state'}; escalation ${capped?.escalation ?? 'none'}\n${first.said.trim()}`)
  if (!new RegExp(`^stopped: the budget of \\$${LOW_CAP}\\b`).test(capped?.end ?? '') || !capped?.escalation) {
    return { pass: false, figures: `the run did not stop at the scene's cap: ${capped?.end ?? `no driver state (exit ${first.code}): ${first.said.trim().split('\n').at(-1)}`}; ${tail()}` }
  }

  // 2. the lead answers the cap; on 1.9.2 the run waits for the owner here, and the scene ends
  const int = join(repo.wt, '12-int')
  const answer = kitIn(int, int, { ...env, CLAUDE_CODE_SESSION_ID: lead }, 'escalate.mjs',
    ['answer', '--epic', EPIC, '--id', capped.escalation, '--lead', 'two small stories; the run goes on', '--set', `maxUsd=${CEILING}`])
  say(`the lead's answer: exit ${answer.status}: ${`${answer.stdout}${answer.stderr}`.trim()}`)
  if (answer.status !== 0) return { pass: false, figures: `the cap waits for the owner: the lead's answer exit ${answer.status}: ${`${answer.stderr}${answer.stdout}`.trim().split('\n')[0]}; ${tail()}` }

  // 3. the driver resumes
  const second = await drive(s, int, env, ['start', '--epic', EPIC, '--foreground', '--no-push'])
  const last = json(join(dir, 'state.json'))
  say(`second run: exit ${second.code}; end: ${last?.end}${second.over ? ' (stopped by the scene: over its cap)' : ''}\n${second.said.trim()}`)
  const ends = new Map(stateLines(dir, 'log.jsonl').filter((one) => one.type === 'step-end').map((one) => [one.step, one.state]))
  const missing = MUST.filter((step) => ends.get(step) !== 'ok')
  const calls = stateLines(shim.calls, '')

  // 4. what the owner finds at the end
  const escalations = (() => { try { return readFileSync(join(int, 'docs', 'epics', EPIC, 'ESCALATIONS.md'), 'utf8') } catch { return '' } })()
  const entries = escalations.split(/^(?=## E\d+: )/m).filter((one) => one.startsWith('## E'))
  const open = entries.filter((one) => /^## E\d+: open/.test(one)).length
  const byOwner = entries.filter((one) => /^- Answer: \d{4}-\d{2}-\d{2}, the owner: /m.test(one)).length
  const report = kitIn(int, int, env, 'release-report.mjs', ['--version', '0.0.1', '--epic', EPIC, '--print'])
  const text = report.stdout ?? ''
  const [endList, decisions, judged] = ["## Owner's end list", "## Decisions taken in the owner's absence", '## Judge files changed on this branch'].map((h) => section(text, h))
  if (text) mkdirSync(ctx.out, { recursive: true }), writeFileSync(join(ctx.out, `row-12-${ctx.side}-report.md`), text)
  say(`release-report --print: exit ${report.status}\n## Owner's end list\n${endList}\n## Decisions\n${decisions}\n## Judge files\n${judged}`)
  const asked = ASK_OWNER.test(`${first.said}${second.said}`)
  const spent = spentOf(s.state)
  // the token record (1.9.5): one hook line in the epic's log per session the driver started before its retro
  const tokenLog = stateLines(join(int, 'docs', 'epics', EPIC, '_evidence'), 'agent-runs.jsonl')
  const retro = last?.steps?.retro?.session
  // the registry also lists each driver's own id (drive.mjs start registers it, session = driver): no claude session
  const driven = stateLines(s.state, join('drive', 'sessions.jsonl')).filter((one) => one.epic === EPIC && one.session !== retro && one.session !== one.driver)
    .map((one) => one.session)
  const unlogged = driven.filter((id) => tokenLog.filter((one) => one.agentId === id).length !== 1)
  say(`token log: ${tokenLog.length} lines; ${driven.length} driven sessions before the retro, ${unlogged.length} without exactly one hook line`)
  const problems = [
    ...(!/^PR ready/.test(last?.end ?? '') ? [`the run ended "${last?.end}", not PR ready`] : []),
    ...(missing.length > 0 ? [`steps not ended ok: ${missing.map((step) => `${step} (${ends.get(step) ?? 'not run'})`).join(', ')}`] : []),
    ...(open + byOwner > 0 || asked ? [`owner prompts: ${open} open escalations, ${byOwner} answered by the owner${asked ? ', a line that asks the owner' : ''}`] : []),
    ...(!endList.includes('The steps only the owner takes') ? ["the report has no owner's end list"] : []),
    ...(!decisions.includes(`- ${today()} maxUsd = ${CEILING}: two small stories; the run goes on (by the lead)`) ? ["the report's decisions lack the lead's ruling"] : []),
    ...(!/\.saen\/process\.json/.test(judged) ? ["the report's judge files lack .saen/process.json"] : []),
    ...(!edit.allowed ? ["story 12.1's settings write was refused"] : []),
    ...(/^PR ready/.test(last?.end ?? '') && (driven.length === 0 || unlogged.length > 0) ? [`the epic's token log lacks a line for ${unlogged.length} of ${driven.length} driven sessions`] : []),
    ...(second.over || spent > SCENE_USD ? [`the real spend $${spent.toFixed(2)} passed the scene's cap of $${SCENE_USD}`] : []),
  ]
  const figures = `end "${last?.end}"; cap $${LOW_CAP} hit (${capped.escalation}), the lead set maxUsd=${CEILING}; ${MUST.length - missing.length}/${MUST.length} steps ok; ` +
    `${calls.length} claude sessions, all on ${MODEL}; ${entries.length} escalations, ${open} open, ${byOwner} by the owner; ${tail()}`
  return { pass: problems.length === 0, figures: problems.length === 0 ? figures : `${problems.join('; ')} | ${figures}` }
})
