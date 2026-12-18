/**
 * row12-epic-unattended.mjs — proof row 12, an epic finishes unattended (story 115.5): the REAL driver
 * (`node .saen/drive.mjs`, never run live before) takes a small temp epic, two stories in one batch with a real Ready
 * record, to a PR-ready state with no owner prompt. On the way it stops at a low budget cap set for the scene, the lead
 * answers that cap, and it resumes; one story's branch changes `commands.unitAll` (a wider stack list) through the lock
 * after Ready. 1.9.2: the run stops at the cap and waits for the owner (the lead's answer is refused).
 *
 * IT COSTS MONEY. Every agent step is a real headless `claude` session (builds and their reviews, the security and the
 * final review, the retro), each with the driver's own `--max-budget-usd`, and the drive with its own cap: first
 * `--max-usd 21` (the scene's low cap: one $20 build fits, the second does not), then the lead's `--set maxUsd=60`, the
 * owner's ceiling (drive.maxUsd on main). So the whole row spends at most $60 on the head and about one build and one
 * review on 1.9.2. prove.mjs runs it only when named (--rows 12). The spend is quoted from the driver's state.
 *
 * The repo (epic-repo.mjs): the kit of the copy under test synced in, settings on main (the approvals gate, judgeFromMain,
 * drive.maxUsd 60 and maxHours 3), pushed to a bare origin of its own; the plan on `feature/epic-12-live` only, its
 * records naming the owner's session, whose log holds the owner's words; the repo's .claude/settings.json holds the
 * kit's repo hook entries. Before the driver starts, story 12.1's builder (a hook call of a builder session, as in row 5)
 * widens commands.unitAll in the story's worktree, where the driver then builds it: a driver session itself may not
 * edit `.saen/` (drive-steps.mjs DENY), so a builder before it does. The file is not in the story's Files: a listed
 * one is written by the lock's R13 with no judge-write line, which the driver's gate and push need (lockAllowed). The
 * lead is the session SESSION-ACTIVE.md names
 * (CLAUDE_CODE_SESSION_ID of the escalate call).
 *
 *   1. `drive.mjs start --epic 12-live --foreground --no-push --max-usd 21 --max-hours 3` in the main checkout: it
 *      ends `stopped: the budget of $21 ...` with escalation E<n> (stage drive).
 *   2. The lead: `escalate.mjs answer --epic 12-live --id E<n> --lead "<reason>" --set maxUsd=60`.
 *   3. `drive.mjs start --epic 12-live --foreground --no-push` in the integration worktree: it resumes and ends
 *      `PR ready (not pushed: --no-push)`.
 *   4. `release-report.mjs --print`: the decisions hold the ruling, the judge files the settings change.
 * PASS: the end is `PR ready`, every escalation is answered by the lead (none open, none by the owner), and the report
 * shows the ruling and .saen/process.json. The row gives the drive log (copied to <out>/row-12-<side>-drive-log.jsonl),
 * the clock time and the spend.
 *
 * What it needs: `claude` on PATH, signed in (it runs with the user's real home, which holds the sign-in; the session
 * logs the driver's sessions write stay under ~/.claude/projects, in folders named after the temp worktrees), the
 * user-level hook entries of the agent lock and its watch (`node .saen/hooks.mjs check` passes, else SKIP), no broad
 * allow rule in ~/.claude/settings.json (drive.mjs start refuses one), user systemd scopes and 6 GB free (the broker's
 * test runs), and up to 4 hours. Git runs with a config of the scene's own (GIT_CONFIG_GLOBAL), never the user's.
 */
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { isAbsolute, join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { builderEdit, builderLog, ASK_OWNER, gitIn, kitIn, makeEpicRepo, ownerLog, planOnBranch, put, readme, rootOf, section, settingsOf, stateLines, story,
  today, worktree } from './epic-repo.mjs'
import { ended, MIN, runScene, say, temp, waitFloors } from './scene.mjs'

const EPIC = '12-live'
const WORDS = 'Approve the plan and be ready to implement the two small functions'
const [LOW_CAP, CEILING, HOURS] = [21, 60, 3]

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
/** `node .saen/drive.mjs <args>` in `cwd`, the repo's own copy; kept in s.runs, so the cleanup stops it (the keeper
 * halts on SIGTERM: it stops its sessions' process groups and releases their leases). */
function drive(s, cwd, env, args) {
  const child = spawn(process.execPath, [join(cwd, '.saen', 'drive.mjs'), ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const run = { label: `drive.mjs ${args.join(' ')}`, child, said: '', ended: false, code: null }
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { run.said += chunk; process.stdout.write(chunk) })
  child.on('exit', (code, signal) => ((run.ended = true), (run.code = code ?? signal)))
  s.runs.push(run)
  return ended(run)
}
const json = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return null } }
/** The driver's folder of the epic in the state folder (<state>/drive/<repo id>/<epic>), or null. */
function driveDir(state) {
  const top = join(state, 'drive')
  const ids = existsSync(top) ? readdirSync(top, { withFileTypes: true }).filter((one) => one.isDirectory()).map((one) => one.name) : []
  return ids.map((id) => join(top, id, EPIC)).find((dir) => existsSync(join(dir, 'state.json'))) ?? null
}
const which = (name) => String(process.env.PATH ?? '').split(':').filter((dir) => isAbsolute(dir)).map((dir) => join(dir, name)).find((path) => existsSync(path)) ?? null

await runScene('row 12: the real driver takes a two-story epic to PR ready; the lead answers its cap', 240 * MIN, async (ctx) => {
  const s = ctx.scene({})
  const floor = await waitFloors(s, { memGb: 6 }, ctx.floorWaitMin)
  if (floor.skip) return { skip: floor.skip }
  const claude = which('claude')
  if (claude === null) return { skip: 'no claude on PATH' }
  const gitconfig = join(temp('kit-live-git-'), 'config')
  writeFileSync(gitconfig, '[user]\n\tname = scene\n\temail = scene@example.invalid\n[commit]\n\tgpgsign = false\n')
  const names = ['PATH', 'LANG', 'USER', 'LOGNAME', 'SHELL', 'TERM', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'].filter((name) => process.env[name])
  const env = { ...Object.fromEntries(names.map((name) => [name, process.env[name]])), HOME: userInfo().homedir, SAEN_STATE_DIR: s.state,
    GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1' }
  const root = rootOf(ctx)
  const repo = makeEpicRepo(root, env, settingsOf({ maxUsd: CEILING, maxHours: HOURS }), { '.claude/settings.json': await hookSettings(root) })
  const hooks = kitIn(repo.top, repo.top, env, 'hooks.mjs', ['check'])
  say(`hooks.mjs check: exit ${hooks.status}: ${`${hooks.stdout}${hooks.stderr}`.trim()}`)
  if (hooks.status !== 0) return { skip: `the kit's hook entries are not all on (the agent lock's are the user's own): ${`${hooks.stdout}${hooks.stderr}`.trim().split('\n')[0]}` }

  const [owner, lead] = [randomUUID(), randomUUID()]
  const stories = {
    [`docs/epics/${EPIC}/stories/STORY-12.1-sum.md`]: story({ id: '12.1', title: 'sum',
      goal: 'A function that adds two numbers. This branch also holds a wider unit stack list in `.saen/process.json`, written through the lock after Ready before the build: keep it.',
      doneWhen: ['`src/sum.mjs` exports `sum(a, b)`, which returns a + b.', '`test/sum.test.mjs` checks with node:test that sum(2, 3) is 5.'],
      files: ['src/sum.mjs', 'test/sum.test.mjs'] }),
    [`docs/epics/${EPIC}/stories/STORY-12.2-product.md`]: story({ id: '12.2', title: 'product', goal: 'A function that multiplies two numbers.',
      doneWhen: ['`src/product.mjs` exports `product(a, b)`, which returns a * b.', '`test/product.test.mjs` checks with node:test that product(2, 3) is 6.'],
      files: ['src/product.mjs', 'test/product.test.mjs'] }),
  }
  planOnBranch(repo, env, 'feature/epic-12-live', { [`docs/epics/${EPIC}/README.md`]: readme('Epic 12: two small functions', WORDS, owner),
    [`docs/epics/${EPIC}/BATCHES.md`]: '# Epic 12 batches\n\nOne batch: 12.1 and 12.2 at once; they share no file.\n', ...stories })
  const log = await ownerLog(s, repo, owner, [WORDS])
  put(repo.top, 'docs/epics/SESSION-ACTIVE.md', `Lead: ${lead} | Since: ${new Date().toISOString().slice(0, 19)}Z\n`)
  const ready = kitIn(repo.top, repo.top, env, 'approvals.mjs', ['check', `docs/epics/${EPIC}`])
  say(`approvals check: exit ${ready.status}: ${ready.stdout.trim().split('\n').at(-1)}`)
  if (ready.status !== 0) return { pass: false, figures: `the Ready record does not hold: approvals check exit ${ready.status}: ${ready.stdout.trim().split('\n').at(-1)}` }

  // story 12.1's builder widens the unit stack list, in the worktree the driver then builds the story in
  const story1 = worktree(repo, env, '12.1', 'story/12.1-sum', 'feature/epic-12-live')
  const edit = builderEdit(story1, env, '.saen/process.json', '"unitAll": "bash scripts/units.sh --stacks=t1,t2"', '"unitAll": "bash scripts/units.sh --stacks=t1,t2,t3"', builderLog(log))
  say(`story 12.1's settings write: ${edit.allowed ? 'allowed' : `refused: ${edit.after?.stderr || edit.before?.stderr || edit.lock.stderr}`}`)
  if (edit.allowed) gitIn(story1, env, 'commit', '-q', '-am', '12.1: a wider unit stack list')

  // 1. the driver, to its cap
  const t0 = Date.now()
  const first = await drive(s, repo.top, env, ['start', '--epic', EPIC, '--foreground', '--no-push', '--max-usd', String(LOW_CAP), '--max-hours', String(HOURS)])
  const dir = driveDir(s.state)
  const capped = dir ? json(join(dir, 'state.json')) : null
  say(`first run: exit ${first.code}; end: ${capped?.end ?? 'no state'}; escalation ${capped?.escalation ?? 'none'}; spent $${(capped?.usd ?? 0).toFixed(2)}`)
  const keep = () => {
    if (!dir) return null
    mkdirSync(ctx.out, { recursive: true })
    const kept = join(ctx.out, `row-12-${ctx.side}-drive-log.jsonl`)
    for (const [from, to] of [['log.jsonl', kept], ['state.json', join(ctx.out, `row-12-${ctx.side}-drive-state.json`)]]) if (existsSync(join(dir, from))) copyFileSync(join(dir, from), to)
    return kept
  }
  const spend = () => (dir ? json(join(dir, 'state.json'))?.usd ?? 0 : 0)
  const clock = () => `${((Date.now() - t0) / MIN).toFixed(1)} min`
  if (!/^stopped: the budget of \$21\b/.test(capped?.end ?? '') || !capped?.escalation) {
    return { pass: false, figures: `the run did not stop at the scene's cap: ${capped?.end ?? `no driver state (exit ${first.code})`}; drive log ${keep()}; clock ${clock()}; spend $${spend().toFixed(2)}` }
  }

  // 2. the lead answers the cap
  const int = join(repo.wt, '12-int')
  const answer = kitIn(int, int, { ...env, CLAUDE_CODE_SESSION_ID: lead }, 'escalate.mjs',
    ['answer', '--epic', EPIC, '--id', capped.escalation, '--lead', 'two small stories; the run goes on', '--set', `maxUsd=${CEILING}`])
  say(`the lead's answer: exit ${answer.status}: ${`${answer.stdout}${answer.stderr}`.trim()}`)
  if (answer.status !== 0) {
    return { pass: false, figures: `the cap waits for the owner: the lead's answer exit ${answer.status}: ${`${answer.stderr}${answer.stdout}`.trim().split('\n')[0]}; drive log ${keep()}; clock ${clock()}; spend $${spend().toFixed(2)}` }
  }

  // 3. the driver resumes
  const second = await drive(s, int, env, ['start', '--epic', EPIC, '--foreground', '--no-push'])
  const last = json(join(dir, 'state.json'))
  const kept = keep()
  say(`second run: exit ${second.code}; end: ${last?.end}; spent $${(last?.usd ?? 0).toFixed(2)}; clock ${clock()}`)
  const steps = stateLines(dir, 'log.jsonl').filter((one) => one.type === 'step-end' && one.usd !== null && one.usd !== undefined)
  const bySteps = steps.reduce((n, one) => n + Number(one.usd || 0), 0)

  // 4. what the owner finds at the end
  const escalations = (() => { try { return readFileSync(join(int, 'docs', 'epics', EPIC, 'ESCALATIONS.md'), 'utf8') } catch { return '' } })()
  const entries = escalations.split(/^(?=## E\d+: )/m).filter((one) => one.startsWith('## E'))
  const open = entries.filter((one) => /^## E\d+: open/.test(one)).length
  const byOwner = entries.filter((one) => /^- Answer: \d{4}-\d{2}-\d{2}, the owner: /m.test(one)).length
  const report = kitIn(int, int, env, 'release-report.mjs', ['--version', '0.0.1', '--epic', EPIC, '--print'])
  const [decisions, judged] = [section(report.stdout ?? '', "## Decisions taken in the owner's absence"), section(report.stdout ?? '', '## Judge files changed on this branch')]
  if (ctx.out && report.stdout) writeFileSync(join(ctx.out, `row-12-${ctx.side}-report.md`), report.stdout)
  say(`release-report --print: exit ${report.status}\n## Decisions\n${decisions}\n## Judge files\n${judged}`)
  const asked = ASK_OWNER.test(`${first.said}${second.said}`)
  const problems = [
    ...(!/^PR ready/.test(last?.end ?? '') ? [`the run ended "${last?.end}", not PR ready`] : []),
    ...(open + byOwner > 0 || asked ? [`owner prompts: ${open} open escalations, ${byOwner} answered by the owner${asked ? ', a line that asks the owner' : ''}`] : []),
    ...(!decisions.includes(`- ${today()} maxUsd = ${CEILING}: two small stories; the run goes on (by the lead)`) ? ["the report's decisions lack the lead's ruling"] : []),
    ...(!/\.saen\/process\.json/.test(judged) ? ["the report's judge files lack .saen/process.json"] : []),
    ...(!edit.allowed ? ["story 12.1's settings write was refused"] : []),
  ]
  const figures = `end "${last?.end}"; cap $${LOW_CAP} hit (${capped.escalation}), the lead set maxUsd=${CEILING}; clock ${clock()}; spend $${(last?.usd ?? 0).toFixed(2)} ` +
    `(steps $${bySteps.toFixed(2)}); ${entries.length} escalations, ${open} open, ${byOwner} by the owner; drive log ${kept}`
  return { pass: problems.length === 0, figures: problems.length === 0 ? figures : `${problems.join('; ')} | ${figures}` }
})
