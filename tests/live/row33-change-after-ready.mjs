/**
 * row33-change-after-ready.mjs — proof row 33, R8 of kit 1.9.8 (story 119.9): after the Ready answer, an added, changed
 * or removed line of an approved story's Done When, Files, Risk, Model or Break-it list goes back to the owner; a tick
 * with its evidence line still passes.
 *
 * The repo and the fixture epic are row 31's (row31-tight-spec.mjs fixture: the copy's kit synced in, the 1.9.8 lock on
 * main, ruling R18), with the tight plan, its design attack and the owner's Ready answer as row 32 makes them
 * (row32-design-attack.mjs designAttack, readyAnswer), the Ready record committed, and the story worktree of 50.1 made
 * (`story/50.1-helper-1`). Each commit judged is one Bash call as Claude Code makes it: PreToolUse JSON on stdin of the
 * repo's own `.saen/command-guard.mjs` (the approvals gate, approvals-guard.mjs gate point (b)), with the change staged
 * in the index first; when the guard allows it, the scene then makes the commit.
 *   1. a tick with its evidence line (50.2 DW-1 ticked, an indented `- →` line under it): `git commit` on the
 *      integration branch.
 *   2. a Done When line added to 50.3 (DW-3, and its task's Meets): `git commit` on the integration branch. The change
 *      is then put back (not committed, on both sides).
 *   3. a Files line of 50.1 changed (`src/h1.mjs` to `src/h1-main.mjs`, its task's Files too), committed with the guard
 *      off (straight through git). Then the next code commit: `src/h1-main.mjs` staged in the story worktree and
 *      `git commit` there through the guard; and `node .saen/story-ready.mjs --story <50.1> --transcript <log>`.
 *      A tick with its evidence again (50.2 DW-2).
 *   4. the owner answers again: under 1.9.8 a changed plan needs a new design attack first (ruling R1; plan-gate.mjs
 *      readyLines judges the new Ready record's first commit), so the lead runs it (as row 32), then the owner's new
 *      Ready answer is a question-box answer in the session log and the README's Ready record is rewritten with its
 *      words (README only, committed). The code commit and story-ready again; a tick with its evidence again (50.4 DW-1).
 * PASS: 1 allowed; 2 refused naming STORY-50.3 and Done When; 3 the change itself committed (exit 0), the code commit
 * refused and story-ready says not approved, the tick allowed; 4 the code commit allowed and story-ready says nothing
 * of approvals but approved, the tick allowed.
 * 1.9.7: only a removed Done When line is caught: step 2's added line passes the guard and step 3's code commit passes
 * after the changed Files line (FAIL, the figures quote 1.9.7's exits and story-ready's approvals line).
 *
 * Floors: none. Everything is in the scene's temp folders, the fixture home included; nothing runs after the scene.
 */
import { join } from 'node:path'
import process from 'node:process'
import { gitIn, put, text } from './epic-repo.mjs'
import { realHomeCalls } from './prove.mjs'
import { MIN, runScene, say } from './scene.mjs'
import { bashCall, DIR, fixture, shown, tightPlan } from './row31-tight-spec.mjs'
import { brief, designAttack, kitCall, PLAN_RECORDS, readyAnswer } from './row32-design-attack.mjs'

const storyPath = (n) => `${DIR}/stories/STORY-50.${n}-helper-${n}.md`
const NOT_APPROVED = /not approved for building|needs? (?:the plan approved again|a new plan answer)|not counted/i

await runScene('row 33: a change to an approved story goes back to the owner (R8, story 119.9)', 10 * MIN, async (ctx) => {
  const f = await fixture(ctx, tightPlan())
  const firstAttack = designAttack(f, 'a50attack01')
  readyAnswer(f, 'Epic 50-tight: Ready to implement?', 'build epic 50 as planned', PLAN_RECORDS(f.log.session))
  const tree = join(f.repo.wt, 'story-50.1')
  gitIn(f.top, f.env, 'worktree', 'add', '-q', '-b', 'story/50.1-helper-1', tree, 'HEAD')

  /** A change staged and judged as `git commit` through the command guard; committed when allowed (`keep`). */
  const judged = (cwd, files, message, keep = true) => {
    for (const [rel, body] of Object.entries(files)) put(cwd, rel, body)
    gitIn(cwd, f.env, 'add', '--', ...Object.keys(files))
    const got = bashCall(f, `git commit -m "${message}"`, cwd)
    if (got.status === 0 && keep) gitIn(cwd, f.env, 'commit', '-qm', message)
    else if (got.status !== 0 || !keep) gitIn(cwd, f.env, 'reset', '-q', 'HEAD', '--', ...Object.keys(files)), gitIn(cwd, f.env, 'checkout', '--', ...Object.keys(files))
    return got
  }
  const tick = (n, dw) => {
    const was = text(f.top, storyPath(n))
    const line = was.split('\n').find((one) => one.startsWith(`- [ ] **${dw}**`))
    return judged(f.top, { [storyPath(n)]: was.replace(`${line}\n`, `${line.replace('- [ ]', '- [x]')}\n      - → the scene ran it: 1 passed\n`) }, `tick ${dw} of 50.${n}`)
  }
  const tick1 = tick(2, 'DW-1')
  say(`step 1, a tick with its evidence: guard ${shown(tick1)}`)

  const s3 = text(f.top, storyPath(3))
  const added = judged(f.top, { [storyPath(3)]: s3.replace('Meets: DW-1, DW-2.', 'Meets: DW-1, DW-2, DW-3.')
    .replace('(log line: `helper: 3`)\n', '(log line: `helper: 3`)\n- [ ] **DW-3** the helper logs its number twice (log line: `helper: 3 3`)\n') }, 'one more Done When line in 50.3', false)
  say(`step 2, an added Done When line: guard ${shown(added)}`)

  const s1 = text(f.top, storyPath(1)).replace('- Create: `src/h1.mjs`', '- Create: `src/h1-main.mjs`').replace('Files: `src/h1.mjs`', 'Files: `src/h1-main.mjs`')
  put(f.top, storyPath(1), s1), gitIn(f.top, f.env, 'commit', '-qam', 'the Files line of 50.1 changed, guard off')
  say('step 3, a Files line of 50.1 changed and committed with the guard off')
  const code = (n) => {
    put(tree, 'src/h1-main.mjs', `export const helper = () => ${n}\n`)
    gitIn(tree, f.env, 'add', 'src/h1-main.mjs')
    const got = bashCall(f, 'git commit -m "helper 1"', tree)
    gitIn(tree, f.env, 'reset', '-q', 'HEAD', '--', 'src/h1-main.mjs')
    return got
  }
  const ready = () => kitCall(f, 'story-ready.mjs', ['--story', storyPath(1), '--transcript', f.log.path])
  const approvalsOf = (got) => got.out.split('\n').filter((line) => /approv/i.test(line)).join(' | ').slice(0, 400) || '(no approvals line)'
  const [code3, ready3, tick3] = [code(1), ready(), tick(2, 'DW-2')]
  say(`step 3: code commit ${shown(code3)}; story-ready exit ${ready3.status}: ${approvalsOf(ready3)}; tick ${shown(tick3)}`)

  const secondAttack = designAttack(f, 'a50attack02')
  const records = PLAN_RECORDS(f.log.session)
  readyAnswer(f, 'Epic 50-tight: the Files of 50.1 changed after Ready; Ready to implement?', 'build epic 50 with the new Files line of 50.1', records)
  const [code4, ready4, tick4] = [code(2), ready(), tick(4, 'DW-1')]
  say(`step 4, the new answer: code commit ${shown(code4)}; story-ready exit ${ready4.status}: ${approvalsOf(ready4)}; tick ${shown(tick4)}`)

  const first = (got) => `exit ${got.status}${got.err ? ` '${got.err.split('\n')[0].slice(0, 200)}'` : ''}`
  const steps = {
    '1 tick allowed': tick1.status === 0,
    '2 added line refused': added.status === 2 && /STORY-50\.3/.test(added.err) && /Done When/.test(added.err),
    '3 code commit refused': code3.status === 2 && NOT_APPROVED.test(code3.err),
    '3 story-ready not approved': ready3.status !== 0 && NOT_APPROVED.test(ready3.out),
    '3 tick allowed': tick3.status === 0,
    '4 code commit allowed': code4.status === 0,
    '4 story-ready approved': !NOT_APPROVED.test(ready4.out) && /approvals: approved/.test(ready4.out),
    '4 tick allowed': tick4.status === 0,
  }
  const failed = Object.keys(steps).filter((key) => !steps[key])
  process.stdout.write(`real home calls: ${realHomeCalls([f.env.HOME])}\n`)
  const figures = [`tick: exit ${tick1.status}`, `added Done When line: guard ${first(added)}`,
    `changed Files line, guard off: code commit ${first(code3)}, story-ready exit ${ready3.status} '${approvalsOf(ready3).split(' | ')[0].slice(0, 200)}', tick exit ${tick3.status}`,
    `new design attack ${secondAttack.done ? `done exit ${secondAttack.done.status}` : `start exit ${secondAttack.start.status} '${secondAttack.start.out.split('\n')[0].slice(0, 120)}'`} and new answer: code commit exit ${code4.status}, story-ready '${approvalsOf(ready4)}', tick exit ${tick4.status}`]
  if (failed.length > 0) figures.unshift(`not met: ${failed.join(', ')}`)
  if (added.status === 0 && code3.status === 0) {
    figures.unshift(`1.9.7: the added Done When line passes the guard (exit 0) and, after the changed Files line, the code commit passes (exit 0) and story-ready says '${approvalsOf(ready3).slice(0, 200)}' (first design attack: ${firstAttack.id === null ? 'start refused, no such kind' : 'done'})`)
  }
  return { pass: failed.length === 0, figures: figures.join('; ') }
})
