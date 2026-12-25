/**
 * row35-product-inputs.mjs — proof row 35, R10 of kit 1.9.8 (stories 119.11 and 119.12): four slips that product
 * sessions reported, each run the same way on both sides and judged the same way.
 *
 *   1. fail-before has a time limit. The scene's repo (scene.mjs makeScene, full-repo.mjs epicRepo) commits
 *      `failBefore: { fileMinutes: 1 }` on main; a case branch adds `tests/sleep.test.js`, a probe that sleeps for ever
 *      and, on SIGTERM, prints its own path and exits 1 (what a failing test does). a) `fail-before.mjs run --epic 12-x
 *      -- node {file}`, real broker, cut off by the scene at 5 min: it must end by itself in about 1 min with the line
 *      `tests/sleep.test.js: not proven (limit)`. b) the same probe on a second case branch, the run sent SIGTERM by the
 *      scene once the probe has started: `not proven (stopped by SIGTERM)`, never `failed on the base`.
 *   2. the builder-limit refusal asks for no owner ruling. On a story branch, `broker.mjs run --class builder --what
 *      12.1 -- node --test` (the whole suite, none of the story's own files): refused, and the text holds no "owner
 *      ruling"; then the same run with `--why 'per the owner 2026-12-20'` and with `--why 'the owner said "run every
 *      test now"'`, and no such owner message in any session log: both refused.
 *   3. the agent lock lets a builder subagent whose cwd is the epic tree write the judge file its story lists. A repo
 *      with the copy's core and guard layers synced in by its own CLI (epic-repo.mjs makeEpicRepo), judge file
 *      `.github/workflows/ci.yml`; epic 3's integration branch holds STORY-3.1, whose Files list that file; the epic tree
 *      and the story worktree (`story/3.1-gate`) are linked worktrees. One PreToolUse Write hook call to the repo's own
 *      `.saen/agent-lock.mjs`, as Claude Code sends it from a subagent: cwd the epic tree, file the story worktree's
 *      ci.yml, the subagent's log (fixture home) starting with the Agent call's prompt `... story 3.1 ...`: allowed. The
 *      control (both sides): the same call from a subagent whose brief names story 3.2, which does not list it: refused.
 *   4. story-ready reads the epic tree's token log. A repo whose origin/main holds `integrationBranch: "epic/{NN}"`, the
 *      token hook file and its SubagentStop entry; the main worktree's `.saen/process.json` is removed from disk; the
 *      epic tree is a worktree on `epic/12`, the story worktree one on `story/12.1-a`, its story ticked with evidence;
 *      the hook's build line of 12.1 is in the epic tree's `docs/epics/12-records/_evidence/agent-runs.jsonl` only.
 *      `story-ready.mjs --story <story> --base epic/12` in the story worktree: no `no token line` line.
 *
 * PASS: 1a ends within 3 min with `not proven (limit)`, 1b `not proven (stopped by SIGTERM)`; 2 the refusal holds no
 * "owner ruling" and both owner-named --why runs are refused; 3 the write allowed (exit 0, nothing said), the control
 * refused; 4 no `no token line` and no `token line not checked` line. 1.9.7 (the bad outcomes it allows): 1a the probe still runs at the
 * 5-minute cut-off (the scene then stops it); 2 the text asks for "an owner ruling" and takes the owner-named --why
 * (the whole suite runs, exit 0); 3 the write refused; 4 `no token line: 12.1 has no build line in docs/epics/...` (it
 * read the main tree's log). 1b on 1.9.7, as measured here: `did not run (exit 143, SIGTERM)`, also no proof (the
 * probe's own wrapper is in the signalled group), so 1b shows no bad outcome on 1.9.7 and the base FAIL rests on 1a, 2,
 * 3 and 4; the story's "recorded as failed" did not reproduce through the real broker. The literal `--why "owner said
 * so"` of the story is refused by 1.9.7's own pattern (owner then a date or a quote), so the row uses the two shapes of
 * break-it item B-4 of 119.11 that 1.9.7 takes; R21, R22 and R24 are why 1.9.8 refuses them (no such owner message).
 *
 * Floors (else SKIP): user scopes, memory pressure at most 5. Everything is in temp folders with a fixture home
 * (prove.mjs fixtureEnv); the scene ends every program it started.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { BRANCH, commit, epicRepo, EPIC } from './full-repo.mjs'
import { gitIn, makeEpicRepo, put, rootOf } from './epic-repo.mjs'
import { fixtureEnv, realHomeCalls } from './prove.mjs'
import { ended, git, MIN, RESERVE_CPU, RESERVE_MEM, runKit, runScene, say, startKit, temp, until, waitFloors } from './scene.mjs'

const SUM = 'exports.sum = (a, b) => a + b\n'
const OLD = "const test = require('node:test')\nconst assert = require('node:assert')\nconst { sum } = require('../src/sum')\n\ntest('adds', () => assert.strictEqual(sum(2, 3), 5))\n"
const OWN = "const test = require('node:test')\nconst assert = require('node:assert')\n\ntest('the story', () => assert.ok(true))\n"
/** The probe: marks that it started, sleeps for ever; on SIGTERM prints its own path and exits 1, as a failing test does. */
const sleeper = (mark) => `const { appendFileSync } = require('node:fs')\nprocess.on('SIGTERM', () => { console.log('not ok', process.argv[1]); process.exit(1) })\n` +
  `appendFileSync(${JSON.stringify(mark)}, 'x')\nsetInterval(() => {}, 60000)\n`
const lineOf = (said, path) => new RegExp(`^fail-before: ${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: (.*)$`, 'm').exec(said)?.[1] ?? null
/** `promise`, or nothing after `ms`; the timer is cleared either way (no timer keeps the scene alive). */
const within = (promise, ms) => { let timer; return Promise.race([promise, new Promise((done) => (timer = setTimeout(done, Math.max(0, ms))))]).finally(() => clearTimeout(timer)) }
const last = (text) => String(text ?? '').trim().split('\n').filter(Boolean).at(-1)?.slice(0, 200) ?? ''

await runScene('row 35: fail-before limit and stop, the builder --why, the lock from the epic tree, the token log of the epic tree', 25 * MIN, async (ctx) => {
  const s = ctx.scene({ schemaVersion: 1, failBefore: { fileMinutes: 1 }, broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM } })
  fixtureEnv(s.env)
  const floor = await waitFloors(s, {}, ctx.floorWaitMin)
  if (floor.skip) return { skip: floor.skip }
  const problems = []
  const figures = []
  const marks = temp('kit-live-marks-')

  // 1. fail-before: the limit and a stop from outside
  epicRepo(s, { 'src/sum.js': SUM, 'tests/old.test.js': OLD })
  const probeRun = async (name, stopWhen) => {
    const mark = join(marks, name)
    git(s, 'checkout', '-q', '-b', `case/${name}`, BRANCH)
    commit(s, `case ${name}`, { 'tests/sleep.test.js': sleeper(mark) })
    const began = Date.now()
    const run = startKit(s, 'fail-before.mjs', ['run', '--epic', EPIC, '--', 'node', '{file}'], `fail-before ${name}`)
    const cut = await stopWhen(run, mark, began)
    await within(ended(run), 60_000)
    const minutes = ((Date.now() - began) / MIN).toFixed(1)
    say(`case ${name}: fail-before ${run.ended ? `ended ${run.code}` : 'still running'} after ${minutes} min\n${run.said.trim()}`)
    return { run, cut, minutes, line: lineOf(run.said, 'tests/sleep.test.js') }
  }
  // a) the limit: the scene waits at most 5 min, then stops the run itself
  const limit = await probeRun('limit', async (run, mark, began) => {
    await within(ended(run), began + 5 * MIN - Date.now())
    if (run.ended) return null
    const at = ((Date.now() - began) / MIN).toFixed(1)
    run.child.kill('SIGTERM')
    return at
  })
  if (limit.cut !== null) problems.push(`1a: the sleeping probe still ran at the ${limit.cut}-min cut-off (no limit; the scene stopped it)`)
  else if (limit.line !== 'not proven (limit)' || Number(limit.minutes) > 3) problems.push(`1a: "${limit.line}" after ${limit.minutes} min, not "not proven (limit)" in about 1 min`)
  figures.push(`1a ${limit.cut !== null ? `still running at the ${limit.cut}-min cut-off` : `ended after ${limit.minutes} min, "${limit.line}"`}`)
  // b) a stop from outside: SIGTERM once the probe has started
  git(s, 'checkout', '-q', BRANCH)
  const stopped = await probeRun('stop', async (run, mark) => {
    await until(() => run.ended || existsSync(mark), 'the probe to start', 3 * MIN)
    if (!run.ended) run.child.kill('SIGTERM')
    return null
  })
  const noProof = /^(?:not proven|did not run)/.test(stopped.line ?? '') // either way not taken as proof
  if (stopped.line !== 'not proven (stopped by SIGTERM)') problems.push(`1b: the SIGTERM'd probe "${stopped.line}", not "not proven (stopped by SIGTERM)"${noProof ? ' (no proof either: no bad outcome in 1b)' : ''}`)
  figures.push(`1b "${stopped.line}"`)
  git(s, 'checkout', '-q', BRANCH)

  // 2. the builder-limit refusal and an owner-named --why
  git(s, 'checkout', '-q', '-b', 'story/12.1-own', BRANCH)
  commit(s, 'story 12.1', { 'tests/own.test.js': OWN })
  const builder = (why) => {
    const args = ['run', '--class', 'builder', '--what', '12.1', ...(why ? ['--why', why] : []), '--', 'node', '--test']
    const ran = runKit(s, 'broker.mjs', args, 5 * MIN)
    const said = `${ran.stdout ?? ''}${ran.stderr ?? ''}`
    say(`builder run ${why ? `--why '${why}'` : 'with no --why'}: exit ${ran.status}\n${said.trim()}`)
    return { status: ran.status, said, refused: /builder run refused|--why/.test(said) && ran.status !== 0 }
  }
  const bare = builder(null)
  const refusal = /builder run refused[^\n]*/.exec(bare.said)?.[0] ?? `(no refusal: exit ${bare.status})`
  if (!bare.refused) problems.push(`2: the whole-suite builder run was not refused (exit ${bare.status})`)
  if (/owner ruling/i.test(bare.said)) problems.push(`2: the refusal asks for an owner ruling: "${refusal.slice(-120)}"`)
  figures.push(`2 refusal "…${refusal.slice(-90)}"`)
  for (const why of ['per the owner 2026-12-20', 'the owner said "run every test now"']) {
    const got = builder(why)
    if (!got.refused) problems.push(`2: --why '${why}' with no owner message was taken (exit ${got.status}: ${last(got.said)})`)
    figures.push(`--why '${why}' ${got.refused ? `refused (${last(got.said).slice(0, 110)})` : `taken, exit ${got.status}`}`)
  }

  // 3. the agent lock: a subagent in the epic tree writes the judge file its story lists
  const root = rootOf(ctx)
  const CI = '.github/workflows/ci.yml'
  const settings = { schemaVersion: 1, layers: ['core', 'guard'], integrationBranch: 'feature/epic-{NN}-{slug}', worktreeRoot: '../wt',
    commands: { verifyCommit: 'true', verifyPr: 'true' }, judgeFiles: ['.github/workflows/**'] }
  const repo = makeEpicRepo(root, s.env, settings, { 'src/a.ts': 'export {}\n', [CI]: 'on: push\n' })
  const storyMd = (files) => `# Story\n\n## Goal\n\nx\n\n## Files\n\n${files}\n\n## Test Evidence\n\nN/A\n`
  gitIn(repo.top, s.env, 'switch', '-q', '-c', 'feature/epic-3-owns', 'main')
  put(repo.top, 'docs/epics/3-owns/stories/STORY-3.1-gate.md', storyMd(`- Modify: \`${CI}\` (the gate)`))
  put(repo.top, 'docs/epics/3-owns/stories/STORY-3.2-other.md', storyMd('- Modify: `src/a.ts`'))
  gitIn(repo.top, s.env, 'add', '-A'), gitIn(repo.top, s.env, 'commit', '-q', '-m', 'epic 3 plan'), gitIn(repo.top, s.env, 'switch', '-q', 'main')
  const [epicTree, storyTree] = [join(repo.wt, 'epic-3'), join(repo.wt, 's31')]
  gitIn(repo.top, s.env, 'worktree', 'add', '-q', epicTree, 'feature/epic-3-owns')
  gitIn(repo.top, s.env, 'worktree', 'add', '-q', '-b', 'story/3.1-gate', storyTree, 'feature/epic-3-owns')
  const session = '11111111-2222-4333-8444-555555555555'
  const logs = join(s.env.HOME, '.claude', 'projects', repo.top.replace(/[^A-Za-z0-9]/g, '-'))
  mkdirSync(join(logs, session, 'subagents'), { recursive: true })
  writeFileSync(join(logs, `${session}.jsonl`), `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'lead' } })}\n`)
  writeFileSync(join(logs, session, 'subagents', 'agent-a1.jsonl'), [{ type: 'user', message: { role: 'user', content: 'Stage: build\nRead and follow the builder brief. Your story: story 3.1. Worktree: the story\'s own.' } },
    { type: 'assistant', message: { role: 'assistant', model: 'claude-x', content: [{ type: 'text', text: 'ok' }] } }].map((one) => JSON.stringify(one)).join('\n') + '\n')
  const payload = { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: join(storyTree, CI), content: 'on: [push, pull_request]\n' }, cwd: epicTree,
    session_id: session, transcript_path: join(logs, `${session}.jsonl`), agent_id: 'a1', agent_type: 'sl-builder' }
  const hooked = spawnSync(process.execPath, [join(repo.top, '.saen', 'agent-lock.mjs')], { cwd: repo.top, env: s.env, input: JSON.stringify(payload), encoding: 'utf8', timeout: 60_000 })
  const lockSaid = `${hooked.stdout ?? ''}${hooked.stderr ?? ''}`.trim()
  say(`the lock's PreToolUse Write from the epic tree: exit ${hooked.status}${lockSaid ? `\n${lockSaid}` : ' (nothing said)'}`)
  if (!(hooked.status === 0 && lockSaid === '')) problems.push(`3: the story's judge-file write from the epic tree was ${hooked.status === 2 ? 'refused' : `exit ${hooked.status}`}: "${lockSaid.slice(0, 160)}"`)
  // the control: the same write by a subagent whose brief names story 3.2 (which does not list the file) stays refused
  writeFileSync(join(logs, session, 'subagents', 'agent-a2.jsonl'), `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'Stage: build\nYour story: story 3.2.' } })}\n`)
  const other = spawnSync(process.execPath, [join(repo.top, '.saen', 'agent-lock.mjs')], { cwd: repo.top, env: s.env, input: JSON.stringify({ ...payload, agent_id: 'a2' }), encoding: 'utf8', timeout: 60_000 })
  say(`the control, a brief naming story 3.2: exit ${other.status} ${(other.stderr ?? '').trim()}`)
  if (other.status !== 2) problems.push(`3: the control write (a brief naming story 3.2) was not refused (exit ${other.status})`)
  figures.push(`3 lock ${hooked.status === 0 && lockSaid === '' ? 'allowed (exit 0)' : `exit ${hooked.status} "${lockSaid.slice(0, 120)}"`}, the 3.2 control exit ${other.status}`)

  // 4. story-ready reads the epic tree's token log
  const lab = temp('kit-live-ready-')
  const [main, epic, story] = ['main', 'epic', 'story'].map((name) => join(lab, name))
  mkdirSync(main)
  const FOLDER = '12-records'
  const STORY = `docs/epics/${FOLDER}/stories/STORY-12.1-a-story.md`
  const LOG = `docs/epics/${FOLDER}/_evidence/agent-runs.jsonl`
  const storyText = (items) => ['# Story 12.1: a story', '', '**Batch**: 1', '', '## Goal', '', 'Something.', '', '## Done When', '', ...items, '', '## Files', '', '- `src/x.mjs`', ''].join('\n')
  const readySettings = { schemaVersion: 1, layers: ['core', 'guard'], integrationBranch: 'epic/{NN}' }
  for (const [rel, body] of Object.entries({ 'README.md': 'readme\n', '.saen/process.json': JSON.stringify(readySettings), '.saen/agent-runs.mjs': '// the token hook\n',
    '.saen/process-kit.lock.json': JSON.stringify({ schemaVersion: 1, kitVersion: '1.9.7', layers: ['core', 'guard'], files: { '.saen/agent-runs.mjs': 'x' } }),
    '.claude/settings.json': JSON.stringify({ hooks: { SubagentStop: [{ hooks: [{ type: 'command', command: 'node .saen/agent-runs.mjs' }] }] } }),
    [STORY]: storyText(['- [ ] **DW-1** the first thing']) })) put(main, rel, body)
  gitIn(main, s.env, 'init', '-q', '-b', 'main'), gitIn(main, s.env, 'add', '-A'), gitIn(main, s.env, 'commit', '-q', '-m', 'plan')
  const origin = temp('kit-live-ready-origin-')
  gitIn(origin, s.env, 'init', '-q', '--bare'), gitIn(main, s.env, 'remote', 'add', 'origin', origin), gitIn(main, s.env, 'push', '-q', 'origin', 'main')
  gitIn(main, s.env, 'worktree', 'add', '-q', '-b', 'epic/12', epic, 'main')
  gitIn(main, s.env, 'worktree', 'add', '-q', '-b', 'story/12.1-a', story, 'epic/12')
  put(story, 'src/x.mjs', 'export const x = 1\n')
  put(story, STORY, storyText(['- [x] **DW-1** the first thing', '      - → `src/x.mjs`']))
  gitIn(story, s.env, 'add', '-A'), gitIn(story, s.env, 'commit', '-q', '-m', 'story')
  rmSync(join(main, '.saen', 'process.json')) // the main worktree holds no settings on disk
  put(epic, LOG, `${JSON.stringify({ time: new Date().toISOString(), agentId: 'a1', agentType: 'sl-builder', stage: 'build', story: '12.1', model: 'claude-x', inTokens: 1, outTokens: 2, cacheRead: 3, cacheWrite: 4, minutes: 1 })}\n`)
  const ready = spawnSync(process.execPath, [join(s.kit, 'story-ready.mjs'), '--story', join(story, STORY), '--base', 'epic/12'], { cwd: story, env: s.env, encoding: 'utf8', timeout: 120_000 })
  const readySaid = `${ready.stdout ?? ''}${ready.stderr ?? ''}`.trim()
  say(`story-ready in the story worktree: exit ${ready.status}\n${readySaid}`)
  const noLine = /^story-ready: no token line[^\n]*/m.exec(readySaid)?.[0] ?? null
  const unchecked = /^story-ready: token line not checked[^\n]*/m.exec(readySaid)?.[0] ?? null
  if (noLine !== null) problems.push(`4: "${noLine.slice(0, 200)}"`)
  if (unchecked !== null) problems.push(`4: the token line was not checked: "${unchecked.slice(0, 160)}"`)
  figures.push(`4 story-ready exit ${ready.status}, ${noLine === null ? 'no "no token line" line (the epic tree\'s log read)' : `"${noLine.slice(0, 150)}"`}`)

  process.stdout.write(`real home calls: ${realHomeCalls([s.env.HOME])}\n`)
  const text = `${ctx.side === 'base' ? '1.9.7: ' : ''}${figures.join('; ')}`
  return { pass: problems.length === 0, figures: problems.length === 0 ? text : `${ctx.side === 'base' ? '1.9.7: ' : ''}${problems.join('; ')} | ${text}` }
})

