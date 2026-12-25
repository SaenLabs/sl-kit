/**
 * row32-design-attack.mjs — proof row 32, R7 of kit 1.9.8 (story 119.8): one Fable design attack of the whole plan is
 * done, on the plan the owner approves, before "Ready to implement?" is asked and before a Ready record counts.
 *
 * The repo and the fixture epic are row 31's (row31-tight-spec.mjs fixture: the copy's kit synced in, the 1.9.8 lock on
 * main, ruling R18), with the TIGHT plan committed on the integration branch, the owner's Plan answer in the session
 * log of the fixture home. Hook calls are PreToolUse JSON on stdin of the repo's own ask-guard.mjs and command-guard.mjs;
 * the token-log line is written by the repo's own `.saen/agent-runs.mjs` from a SubagentStop call naming a fixture
 * subagent transcript (its brief holds `Stage: design-attack`, its assistant lines `claude-fable-5-2`, its branch the
 * integration branch, so the line goes to the epic's `_evidence/agent-runs.jsonl`).
 *   1. no design-attack record: "Epic 50-tight: Ready to implement?" is asked.
 *   2. `node .saen/review-record.mjs start --kind design-attack --epic 50-tight --commit <HEAD>`, the SubagentStop
 *      call, then `done --id <id> --findings none`. The question is asked again (new words).
 *   3. the owner answers that question (a question-box answer in the session log); the README's Ready record is
 *      committed (README only). The question is asked again (new words); `node .saen/approvals.mjs check 50-tight
 *      --transcript <log>`; a builder starts: `git worktree add -b story/50.1-helper-1 <path> HEAD` through the command
 *      guard (then run when it is allowed).
 *   4. one more Done When line added to STORY-50.1 and committed (straight through git: row 33 covers the commit guard).
 *      The question is asked again (new words).
 * PASS: 1 refused naming the missing design attack; 2 start, done exit 0, then the question passes; 3 the question
 * passes, the check says approved (exit 0) and the builder start is allowed; 4 refused naming the missing design attack
 * (the plan hash changed after the attack, ruling R1).
 * 1.9.7 (L1): review-record.mjs has no design-attack kind (start refused); the question passes at step 1, the Ready
 * record counts and the builder starts with no design attack on record (FAIL, the figures quote 1.9.7's output).
 *
 * The helpers above runScene are exported for row 33; runScene runs only when this file is started itself.
 * Floors: none. Everything is in the scene's temp folders, the fixture home included; nothing runs after the scene.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { gitIn, text } from './epic-repo.mjs'
import { realHomeCalls } from './prove.mjs'
import { MIN, runScene, say } from './scene.mjs'
import { answered, appendLog, askReady, asked, bashCall, BRANCH, DIR, EPIC, fixture, hookCall, readmeText, record, shown, tightPlan } from './row31-tight-spec.mjs'

const STORY1 = `${DIR}/stories/STORY-50.1-helper-1.md`
/** A kit program of the repo (`node .saen/<script> <args>`) in its top folder. -> { status, out }. */
export function kitCall(f, script, args) {
  const ran = spawnSync(process.execPath, [join(f.top, '.saen', script), ...args], { cwd: f.top, env: f.env, encoding: 'utf8', timeout: 120_000 })
  return { status: ran.status, out: `${ran.stdout ?? ''}${ran.stderr ?? ''}`.trim() }
}
export const brief = (got) => `exit ${got.status} '${got.out.split('\n').filter(Boolean).slice(-3).join(' | ').slice(0, 300)}'`

/** A design attack as the lead runs it: start, the Fable agent's SubagentStop hook line, done. -> { id, start, stop, done }. */
export function designAttack(f, agentId) {
  const start = kitCall(f, 'review-record.mjs', ['start', '--kind', 'design-attack', '--epic', EPIC, '--commit', gitIn(f.top, f.env, 'rev-parse', 'HEAD')])
  const id = /^(r[0-9a-f]{12})$/m.exec(start.out)?.[1] ?? null
  say(`review-record start --kind design-attack: ${brief(start)}`)
  if (id === null) return { id, start }
  const transcript = join(dirname(f.log.path), f.log.session, 'subagents', `agent-${agentId}.jsonl`)
  mkdirSync(dirname(transcript), { recursive: true, mode: 0o700 })
  const at = (s) => new Date(Date.now() + s * 1000).toISOString()
  const lines = [
    { type: 'user', isSidechain: true, agentId, gitBranch: BRANCH, cwd: f.top, timestamp: at(0), message: { role: 'user', content: `Stage: design-attack\nAttack the whole plan of epic ${EPIC} (docs/epics/${EPIC}) and list the findings.` } },
    { type: 'assistant', isSidechain: true, agentId, gitBranch: BRANCH, cwd: f.top, timestamp: at(1), message: { id: `msg_${agentId}`, role: 'assistant', model: 'claude-fable-5-2', content: [{ type: 'text', text: 'No findings.' }], usage: { input_tokens: 900, output_tokens: 120, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } },
  ]
  writeFileSync(transcript, lines.map((line) => `${JSON.stringify(line)}\n`).join(''), { mode: 0o600 })
  const stop = hookCall(f, 'agent-runs.mjs', { hook_event_name: 'SubagentStop', agent_id: agentId, agent_type: 'general-purpose', agent_transcript_path: transcript })
  say(`agent-runs.mjs SubagentStop (fable, Stage: design-attack): ${shown(stop)}; token log: ${text(f.top, `${DIR}/_evidence/agent-runs.jsonl`).trim().slice(0, 300)}`)
  const done = kitCall(f, 'review-record.mjs', ['done', '--id', id, '--findings', 'none'])
  say(`review-record done: ${brief(done)}`)
  return { id, start, stop, done }
}

/** The owner answers `question` with `words`, and the README's Ready record is committed (README only). */
export function readyAnswer(f, question, words, records) {
  const tool = `toolu_${Date.now().toString(16)}`
  appendLog(f.log, [asked(tool, question), answered(tool, question, words)])
  return f.commit({ [`${DIR}/README.md`]: readmeText([...records, record('Ready to implement', words, f.log.session)]) }, 'the Ready record of epic 50')
}
export const PLAN_RECORDS = (session) => [record('Plan approved', 'the plan of epic 50 is approved', session), '- **UI approved**: not needed: no screens']

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await runScene('row 32: one design attack before "Ready to implement?" (R7, story 119.8)', 8 * MIN, async (ctx) => {
  const f = await fixture(ctx, tightPlan())
  const noAttack = askReady(f, 'Epic 50-tight: Ready to implement?')
  say(`step 1, no design attack: ask-guard ${shown(noAttack)}`)
  const attack = designAttack(f, 'a50attack01')
  const afterAttack = askReady(f, 'Epic 50-tight: the attack is done; Ready to implement?')
  say(`step 2, after the attack: ask-guard ${shown(afterAttack)}`)
  readyAnswer(f, 'Epic 50-tight: the attack is done; Ready to implement?', 'build epic 50 as planned', PLAN_RECORDS(f.log.session))
  const afterReadme = askReady(f, 'Epic 50-tight: with the Ready record committed, still Ready to implement?')
  const check = kitCall(f, 'approvals.mjs', ['check', EPIC, '--transcript', f.log.path])
  const path = join(f.repo.wt, 'story-50.1')
  const builder = bashCall(f, `git worktree add -b story/50.1-helper-1 ${path} HEAD`)
  if (builder.status === 0) gitIn(f.top, f.env, 'worktree', 'add', '-q', '-b', 'story/50.1-helper-1', path, 'HEAD')
  say(`step 3, the README commit: ask-guard ${shown(afterReadme)}; approvals check ${brief(check)}; builder start ${shown(builder)}`)
  const story = text(f.top, STORY1).replace('(log line: `helper: 1`)\n', '(log line: `helper: 1`)\n- [ ] **DW-3** the helper logs its number twice (log line: `helper: 1 1`)\n').replace('Meets: DW-1, DW-2.', 'Meets: DW-1, DW-2, DW-3.')
  f.commit({ [STORY1]: story }, 'one more Done When line in 50.1')
  const afterEdit = askReady(f, 'Epic 50-tight: after the Done When edit, Ready to implement?')
  say(`step 4, one more Done When line: ask-guard ${shown(afterEdit)}`)
  const ATTACK = /plan: no done design attack on this plan/
  const steps = {
    '1 no attack refused': noAttack.status === 2 && ATTACK.test(noAttack.err),
    '2 start and done': attack.id !== null && attack.done?.status === 0,
    '2 question passes': afterAttack.status === 0,
    '3 question still passes': afterReadme.status === 0,
    '3 Ready record counts': check.status === 0,
    '3 builder starts': builder.status === 0,
    '4 edit refused': afterEdit.status === 2 && ATTACK.test(afterEdit.err),
  }
  const failed = Object.keys(steps).filter((key) => !steps[key])
  process.stdout.write(`real home calls: ${realHomeCalls([f.env.HOME])}\n`)
  const figures = [`no attack: ask-guard exit ${noAttack.status}${ATTACK.test(noAttack.err) ? " 'plan: no done design attack on this plan'" : ''}`, `attack: start ${attack.start.status}, done ${attack.done ? brief(attack.done) : 'not run (no id)'}`,
    `after it: ask-guard exit ${afterAttack.status}`, `README commit: ask-guard exit ${afterReadme.status}, approvals check ${brief(check)}, builder start exit ${builder.status}`,
    `Done When edit: ask-guard ${steps['4 edit refused'] ? "exit 2 'plan: no done design attack on this plan'" : shown(afterEdit)}`]
  if (failed.length > 0) figures.unshift(`not met: ${failed.join(', ')}`)
  if (noAttack.status === 0 && attack.id === null && check.status === 0 && builder.status === 0) {
    figures.unshift(`1.9.7 (L1): the Ready question passes (exit 0) with no design attack on record (review-record start --kind design-attack: exit ${attack.start.status} '${attack.start.out.split('\n')[0].slice(0, 160)}'); the Ready record counts (approvals check exit 0) and the builder start is allowed (exit 0)`)
  }
  return { pass: failed.length === 0, figures: figures.join('; ') }
})
