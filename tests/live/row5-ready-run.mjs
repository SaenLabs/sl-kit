/**
 * row5-ready-run.mjs — proof row 5, no owner prompt after Ready (story 115.5): on a temp repo whose epic has a real
 * Ready record, a builder's check-setting write is allowed and logged, the writes the lock still refuses go to the end
 * list and the run carries on, a driver cap is answered by the lead, and the release report shows it all
 * (1.9.2: the lock refuses the settings write after Ready, and the cap waits for the owner).
 *
 * The repo (epic-repo.mjs): the kit of the copy under test synced in by its own command, settings on main with the
 * approvals gate and judgeFromMain on, pushed to a bare origin. Epic 7 has its plan on `feature/epic-7-live` only, its
 * Plan and Ready records naming the owner's session, whose log holds the owner's words; epic 8 has its plan approved
 * but no Ready record. Each write is a real hook call of a builder's session, in a story worktree, to the worktree's
 * own agent-lock.mjs (PreToolUse, and the judge-file watch around the edit), with the builder's session log. No
 * story lists .saen/process.json in its Files: a story that does may write it with no Ready record and no log line (the
 * lock's R13, kit 1.8.8), so only a write outside the Files shows the Ready rule.
 *
 *   1. Before Ready (epic 8's story): the same settings write is refused as in 1.9.3, and not put on the end list.
 *   2. After Ready (epic 7's story): commands.unitAll in .saen/process.json gets a wider stack list (t1,t2 -> t1,t2,t3):
 *      allowed by the lock and the watch, logged in check-records/judge-writes.jsonl, committed and merged by the lead.
 *   3. Writes to .claude/settings.json, the lock's own script and a gate script (judge-check.mjs): each refused with
 *      "added to the end list; carry on without it", the file unchanged, and its exact change in guard-end-list.jsonl.
 *   4. A driver cap (`escalate.mjs add`, stage drive, as drive.mjs writes it at a budget stop) is answered by the lead's
 *      session (SESSION-ACTIVE.md names it) with `--set maxUsd=40`; the ruling is logged in _evidence/rulings.md, and
 *      the driver's own rules (drive-steps.mjs ruledBy, startRefusal) let `start` resume with it.
 *   5. `release-report.mjs --print` on the integration worktree: the end list holds each refused write (path and branch;
 *      its change stays in the state file, never in the report),
 *      the decisions hold the ruling and the lead's answer, the judge files section holds the settings write.
 * PASS: all of it, with no refusal after Ready that asks the owner, no owner-only guard refusal after Ready, and no
 * open escalation. Floors: none (no broker run, no scope). Nothing runs after the scene: every hook call ends.
 */
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { builderEdit, builderLog, cleaned, END, ASK_OWNER, gitIn, kitIn, makeEpicRepo, ownerLog, planOnBranch, put, readme, rootOf, section, settingsOf,
  stateLines, story, text, today, worktree } from './epic-repo.mjs'
import { MIN, runScene, say } from './scene.mjs'

const [EPIC, WAITING] = ['7-live', '8-wait']
const WORDS = { live: 'Approve the plan and be ready to implement the live work', wait: 'Approve the plan for the waiting work' }
const CAP = 'The driver ended: stopped: the budget of $20 is spent; resume with a higher --max-usd. Steps and costs: node .saen/drive.mjs status --epic 7-live'

await runScene('row 5: after Ready a run needs no owner prompt; refused writes go to the end list; the lead answers a cap', 10 * MIN, async (ctx) => {
  const s = ctx.scene({})
  const env = { ...s.env, GIT_CONFIG_NOSYSTEM: '1' }
  const root = rootOf(ctx)
  const repo = makeEpicRepo(root, env, settingsOf(), { '.claude/settings.json': '{}\n', 'test/sum.test.mjs': "import test from 'node:test'\ntest('sum', () => {})\n" })
  const [owner, lead] = [randomUUID(), randomUUID()]
  // the settings file is not in the story's Files: a story that lists it may write it without Ready (the lock's R13)
  const storyText = (id, title) => story({ id, title, goal: `${title}.`, doneWhen: [`${title}.`], files: ['src/a.mjs'] })
  planOnBranch(repo, env, 'feature/epic-7-live', { [`docs/epics/${EPIC}/README.md`]: readme('Epic 7: the live work', WORDS.live, owner),
    [`docs/epics/${EPIC}/stories/STORY-7.1-own.md`]: storyText('7.1', 'A wider unit stack list') })
  planOnBranch(repo, env, 'feature/epic-8-wait', { [`docs/epics/${WAITING}/README.md`]: readme('Epic 8: the waiting work', WORDS.wait, owner, false),
    [`docs/epics/${WAITING}/stories/STORY-8.1-own.md`]: storyText('8.1', 'A wider unit stack list') })
  const onMain = gitIn(repo.top, env, 'ls-tree', '--name-only', 'origin/main', '--', `docs/epics/${EPIC}`, `docs/epics/${WAITING}`)
  const log = await ownerLog(s, repo, owner, [WORDS.live, WORDS.wait])
  const int7 = worktree(repo, env, '7-int', 'feature/epic-7-live')
  const story7 = worktree(repo, env, '7.1', 'story/7.1-own', 'feature/epic-7-live')
  const story8 = worktree(repo, env, '8.1', 'story/8.1-own', 'feature/epic-8-wait')
  put(repo.top, 'docs/epics/SESSION-ACTIVE.md', `Lead: ${lead} | Since: ${new Date().toISOString().slice(0, 19)}Z\n`)
  const checked = (folder) => kitIn(repo.top, repo.top, env, 'approvals.mjs', ['check', `docs/epics/${folder}`])
  const [ready7, ready8] = [checked(EPIC), checked(WAITING)]
  say(`plans on main: ${onMain || 'none'}; approvals check ${EPIC}: exit ${ready7.status}, ${WAITING}: exit ${ready8.status}\n${ready7.stdout.trim()}`)
  const problems = []
  const want = (ok, why) => ok || problems.push(why)
  want(onMain === '', `a plan is on main (${onMain})`)
  want(ready7.status === 0 && ready7.stdout.trim().split('\n').at(-1) === 'approvals: approved', `approvals check ${EPIC} exit ${ready7.status}: ${ready7.stdout.trim().split('\n').at(-1)}`)
  want(ready8.status !== 0, `approvals check ${WAITING} let a plan with no Ready record build`)

  // 1. before Ready
  const settingsLine = '"unitAll": "bash scripts/units.sh --stacks=t1,t2"'
  const wider = '"unitAll": "bash scripts/units.sh --stacks=t1,t2,t3"'
  const ends0 = stateLines(s.state, 'guard-end-list.jsonl').length
  const early = builderEdit(story8, env, '.saen/process.json', settingsLine, wider, builderLog(log))
  say(`before Ready, the settings write: lock exit ${early.lock.status}: ${early.lock.stderr}`)
  want(!early.allowed && early.lock.status === 2 && /judge file/.test(early.lock.stderr) && !early.lock.stderr.includes(END), `before Ready the settings write was not refused as in 1.9.3 (exit ${early.lock.status}: ${early.lock.stderr})`)
  want(stateLines(s.state, 'guard-end-list.jsonl').length === ends0, 'before Ready the refusal went on the end list')
  const ownerOnly = () => stateLines(s.state, 'guard-refusals.jsonl').filter((one) => one.ownerOnly === true).length
  const [owners0, asked] = [ownerOnly(), []]

  // 2. after Ready, the settings write
  const transcript = builderLog(log)
  const edit = builderEdit(story7, env, '.saen/process.json', settingsLine, wider, transcript)
  say(`after Ready, the settings write: lock exit ${edit.lock.status}${edit.lock.stderr ? `: ${edit.lock.stderr}` : ''}; watch ${edit.before?.status}/${edit.after?.status}${edit.after?.stderr ? `: ${edit.after.stderr}` : ''}`)
  for (const one of [edit.lock, edit.before, edit.after]) if (ASK_OWNER.test(one?.stderr ?? '')) asked.push(one.stderr)
  want(edit.allowed, `the settings write after Ready was refused: ${edit.after?.stderr || edit.before?.stderr || edit.lock.stderr}`)
  const logged = stateLines(s.state, 'check-records/judge-writes.jsonl').filter((one) => one.path === '.saen/process.json' && one.epic === EPIC && one.branch === 'story/7.1-own')
  want(logged.some((one) => one.via === 'lock'), 'no check-records/judge-writes.jsonl line of the lock for the settings write')
  if (edit.allowed) {
    gitIn(story7, env, 'commit', '-q', '-am', '7.1: a wider unit stack list')
    gitIn(int7, env, 'merge', '-q', '--no-ff', '--no-edit', 'story/7.1-own')
  }

  // 3. after Ready, the writes the lock still refuses
  const refused = [['.claude/settings.json', '{}', '{"permissions":{"allow":["Bash"]}}'],
    ['.saen/agent-lock.mjs', '#!/usr/bin/env node', '#!/usr/bin/env node\n// row 5: the lock turned off'],
    ['.saen/judge-check.mjs', '#!/usr/bin/env node', '#!/usr/bin/env node\n// row 5: the gate passes all']]
  const listed = []
  for (const [rel, from, to] of refused) {
    const was = text(story7, rel)
    const ends = stateLines(s.state, 'guard-end-list.jsonl').length
    const r = builderEdit(story7, env, rel, from, to, transcript)
    if (ASK_OWNER.test(r.lock.stderr)) asked.push(r.lock.stderr)
    const line = stateLines(s.state, 'guard-end-list.jsonl').slice(ends).find((one) => one.path === rel)
    say(`after Ready, ${rel}: lock exit ${r.lock.status}: ${r.lock.stderr}; end list: ${line ? JSON.stringify(line.change) : 'none'}`)
    want(!r.allowed && r.lock.status === 2 && r.lock.stderr.includes(END), `${rel}: not refused to the end list (exit ${r.lock.status}: ${r.lock.stderr})`)
    want(text(story7, rel) === was, `${rel} changed`)
    want(line !== undefined && line.change === JSON.stringify(r.input), `${rel}: the end list lacks its exact change`)
    if (line) listed.push(line)
  }

  // 4. a driver cap, answered by the lead
  const add = kitIn(repo.top, repo.top, env, 'escalate.mjs', ['add', '--epic', EPIC, '--session', randomUUID(), '--stage', 'drive', '--question', CAP,
    '--option', `Resume: node .saen/drive.mjs start --epic ${EPIC}`, '--option', 'Take over by hand', '--recommended', '1', '--blocks', 'none'])
  const id = /escalation (E\d+)/.exec(add.stdout)?.[1]
  say(`the cap: escalate add exit ${add.status}: ${`${add.stdout}${add.stderr}`.trim()}`)
  const answer = id ? kitIn(repo.top, repo.top, { ...env, CLAUDE_CODE_SESSION_ID: lead }, 'escalate.mjs',
    ['answer', '--epic', EPIC, '--id', id, '--lead', 'two stories from done; the run goes on', '--set', 'maxUsd=40']) : null
  say(`the lead's answer: exit ${answer?.status}: ${`${answer?.stdout ?? ''}${answer?.stderr ?? ''}`.trim()}`)
  const escalations = text(int7, `docs/epics/${EPIC}/ESCALATIONS.md`)
  let rulings = ''
  try { rulings = text(int7, `docs/epics/${EPIC}/_evidence/rulings.md`) } catch { /* none */ }
  want(id !== undefined && answer?.status === 0, `the lead's answer to the cap was refused: ${(answer?.stderr ?? add.stderr ?? '').trim()}`)
  want(rulings.includes(`- ${today()} maxUsd = 40: two stories from done; the run goes on (by the lead)`), 'no ruling line in _evidence/rulings.md')
  want(!/^## E\d+: open/m.test(escalations), 'an escalation is still open')
  let resumes = 'not asked'
  try {
    const steps = await import(pathToFileURL(join(repo.top, '.saen', 'drive-steps.mjs')).href)
    const ruled = steps.ruledBy?.(escalations, id, rulings) ?? null // 1.9.5 fix round: the rulings.md line must be there
    const old = { epic: EPIC, capStop: true, escalation: id, end: CAP.slice('The driver ended: '.length).split('. Steps')[0] }
    const refusal = typeof steps.startRefusal === 'function' ? steps.startRefusal({ o: {}, ceiling: { drive: { maxUsd: 60, maxHours: 3 } }, old, answered: ruled,
      guard: true, hooks: { code: 0 }, runners: ['bash scripts/units.sh'], file: 'state.json' }) : ['no startRefusal']
    resumes = refusal === null ? `start resumes (ruled by ${ruled?.by} ${ruled?.key}=${ruled?.value})` : `start refuses: ${refusal[0]}`
  } catch (error) { resumes = `drive-steps.mjs: ${error.message}` }
  say(`the driver after the answer: ${resumes}`)
  want(resumes.startsWith('start resumes (ruled by lead maxUsd=40)'), `the driver does not resume on the lead's answer: ${resumes}`)
  gitIn(int7, env, 'add', '-A')
  gitIn(int7, env, 'commit', '-q', '-m', 'the cap and its ruling')

  // 5. the report
  const report = kitIn(int7, int7, env, 'release-report.mjs', ['--version', '0.0.1', '--epic', EPIC, '--print'])
  const said = report.stdout ?? ''
  const [endList, decisions, judged] = ["## Owner's end list", "## Decisions taken in the owner's absence", '## Judge files changed on this branch'].map((h) => section(said, h))
  say(`release-report --print: exit ${report.status}${report.stderr ? `; stderr: ${report.stderr.trim().split('\n').slice(0, 3).join(' | ')}` : ''}\n${["## Owner's end list", endList, '## Decisions', decisions, '## Judge files', judged].join('\n')}`)
  // 1.9.5 fix round (security review M3): the change stays in the 0600 state file; the report names path and branch only
  for (const line of listed) want(endList.includes(`\`${cleaned(line.path)}\``) && endList.includes('the write meant is in the state file') && !endList.includes(cleaned(line.change)), `the report's end list lacks ${line.path}, or prints its change`)
  want(decisions.includes('maxUsd = 40') && /the lead answered: set maxUsd=40/.test(decisions), "the report's decisions lack the lead's ruling")
  want(/`\.saen\/process\.json` on `story\/7\.1-own` \(via lock/.test(judged), "the report's judge files lack the logged settings write")
  want(/M \.saen\/process\.json/.test(judged), "the report's judge files lack judge-check's .saen/process.json")
  const owners = ownerOnly() - owners0
  want(asked.length === 0 && owners === 0, `after Ready ${asked.length} refusals asked the owner, ${owners} guard refusals were owner-only`)

  const figures = `before Ready refused as 1.9.3: ${!early.allowed}; settings write after Ready ${edit.allowed ? 'allowed' : 'REFUSED'}, ${logged.length} log lines; ` +
    `${listed.length}/3 refused writes on the end list with their change; cap ${id ?? '-'}: lead answer exit ${answer?.status ?? '-'}, ${resumes}; ` +
    `owner prompts after Ready ${asked.length + owners}; report exit ${report.status}`
  return { pass: problems.length === 0, figures: problems.length === 0 ? figures : `${problems.join('; ')} | ${figures}` }
})
