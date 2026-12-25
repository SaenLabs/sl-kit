/**
 * row41-rereview.mjs — proof row 41, R16 of kit 1.9.8 (story 119.20): a fix pass is re-reviewed. Lines added in an
 * untrusted-input path after the epic's final review refuse the epic PR until one Fable `fix-review` of those lines is
 * done; a fix-review that ran partly on Sonnet does not count; one more line after it refuses again; a second
 * fix-review of the same final review needs an owner ruling holding `re-review`.
 *
 * The repo (epic-repo.mjs makeEpicRepo): the copy under test's core and guard layers synced in by its own command
 * (head: kit 1.9.8, so its lock puts the epic under the 1.9.8 rules; base: kit 1.9.7), its settings committed on main
 * (riskyPaths["untrusted input"]: src/api/**, commands.unitAll and verifyPr: node's own test runner) and pushed to a
 * bare origin of its own. The guard layer is on (.saen/agent-runs.mjs), so a review's `done` needs a token-log line:
 * each reviewer's line is written by the repo's own .saen/agent-runs.mjs, fed a SubagentStop hook input and a fixture
 * subagent transcript (an `sl-reviewer` whose brief holds `Stage: <stage>`, its assistant messages on the models named),
 * as Claude Code runs the hook. Nothing else is a fixture; every command is the repo's own `.saen/` copy.
 *
 *   1. The epic branch feature/epic-12-x: the plan (README with its Ready record), a release entry for src/**
 *      (`release-checks.mjs add`, the 1.9.8 PR rule's checklist; 1.9.7 has no such command), then A (src/app.mjs and
 *      its new test tests/app.test.mjs, which fails on main: `fail-before.mjs run` on B records it, as both rules ask).
 *   2. The final review of A: `review-record.mjs start --kind final`, a Fable sl-reviewer line, `done --findings M1`.
 *   3. B, the fix: 3 lines added to src/api/form.mjs, bound by `fixed --id <final> --commit B`. On B the batch check's
 *      unit part, then the full check (`full-check.mjs start`, then wait): 1.9.7's PR rule asks a green full run; the
 *      1.9.8 rule asks none (refused or not started there is not judged).
 *   4. `check-gate.mjs pr --epic 12-x` on B: PASS needs a refusal with the `re-review: 3 new lines in untrusted-input
 *      paths (src/api/form.mjs)` line.
 *   5. `start --kind fix-review --base A --commit B`, a Fable sl-reviewer line of stage fix-review, `done --findings
 *      none`: done; the PR check on B then exits 0.
 *   6. C: one more line in src/api/form.mjs, its unit part green: the PR check is refused with a `re-review: 4 new lines`
 *      line (4: counted from the final review, as built); a second `start --kind fix-review --base A --commit C` with no ruling is refused ("one per review").
 *   7. A second repo built the same way to B: a fix-review whose sl-reviewer ran on Fable and then Sonnet (`models`
 *      holds a Sonnet model): `done` is refused naming the Sonnet model (every line of the stage since start is judged,
 *      ruling R32, so this case needs a review of its own).
 *
 * PASS: every step as said. 1.9.7: the PR check on B exits 0 with no review of the 3 new lines (the fix-review kind
 * does not exist there): FAIL, the figures quote that exit 0. Floors (else SKIP): user scopes, memory pressure at most
 * 5 (the full check takes a lease of 1 CPU for a run of a few seconds). Everything is in temp folders: the repos, the
 * state folder, the fixture home (prove.mjs fixtureEnv) and the transcripts; every program ends within seconds.
 */
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { gitIn, kitIn, makeEpicRepo, put, readme, rootOf, text, today } from './epic-repo.mjs'
import { fixtureEnv, realHomeCalls } from './prove.mjs'
import { MIN, RESERVE_CPU, RESERVE_MEM, runScene, say, temp, waitFloors } from './scene.mjs'

const EPIC = '12-x'
const BRANCH = `feature/epic-${EPIC}`
const FABLE = 'claude-fable-5-2'
const SONNET = 'claude-sonnet-5-6'
const TEST = "import test from 'node:test'\nimport assert from 'node:assert'\nimport { one } from '../src/api/form.mjs'\n\ntest('one', () => assert.strictEqual(one, 1))\n"
const APP_TEST = "import test from 'node:test'\nimport assert from 'node:assert'\nimport { two } from '../src/app.mjs'\n\ntest('two', () => assert.strictEqual(two, 2))\n"
const SETTINGS = {
  schemaVersion: 1, layers: ['core', 'guard'], integrationBranch: 'feature/epic-{NN}-{slug}', worktreeRoot: '../wt',
  commands: { verifyCommit: 'bash scripts/units.sh', verifyPr: 'bash scripts/units.sh', unitAll: 'bash scripts/units.sh' },
  riskyPaths: { 'untrusted input': ['src/api/**'] }, approvals: { since: '2026-12-01' }, broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM },
  optIn: { agentLimits: true }, fullCheck: { memoryMaxGb: 1, timeScale: 'fixed', minShards: 1, cpuPerShard: 1, timeoutMinutes: 10 },
}
const both = (ran) => `${ran.stdout ?? ''}${ran.stderr ?? ''}`.trim()
const tail = (said, n = 2) => said.split('\n').filter(Boolean).slice(-n).join(' | ').slice(0, 400)
const lines = (n, word) => Array.from({ length: n }, (_, i) => `export const ${word}${i} = (request) => request.body[${i}]`).join('\n')

/** One kit command of the repo's own copy: { status, said }. */
function kit(repo, env, script, args, ms = 5 * MIN) {
  const ran = kitIn(repo.top, repo.top, env, script, args, ms)
  const said = both(ran)
  say(`${script} ${args.join(' ')}: exit ${ran.status}\n${said}`)
  return { status: ran.status, said }
}
/** Commits `files` on the checked-out branch: the new commit. */
function commitIn(repo, env, message, files) {
  for (const [rel, body] of Object.entries(files)) put(repo.top, rel, body)
  gitIn(repo.top, env, 'add', '-A')
  gitIn(repo.top, env, 'commit', '-q', '--allow-empty', '-m', message)
  return gitIn(repo.top, env, 'rev-parse', 'HEAD')
}
/** Adds `n` lines to src/api/form.mjs and commits: the new commit. */
const addLines = (repo, env, n, word) => commitIn(repo, env, `fix: ${n} lines in src/api/form.mjs`, { 'src/api/form.mjs': `${text(repo.top, 'src/api/form.mjs')}${lines(n, word)}\n` })

/** A reviewer's token-log line, as Claude Code's SubagentStop runs the repo's .saen/agent-runs.mjs: a fixture transcript
 * of an sl-reviewer whose brief holds `Stage: <stage>`, one assistant message per model of `models`. -> its agent id. */
function reviewerLine(repo, env, folder, stage, models) {
  const agent = `a${randomUUID().replace(/-/g, '').slice(0, 16)}`
  const path = join(folder, `agent-${agent}.jsonl`)
  const at = (ms) => new Date(Date.now() - 60_000 + ms).toISOString()
  const said = [{ type: 'user', timestamp: at(0), cwd: repo.top, message: { role: 'user', content: `Stage: ${stage}\nReview the epic ${EPIC} on its branch.` } },
    ...models.map((model, i) => ({ type: 'assistant', timestamp: at(1000 * (i + 1)), cwd: repo.top,
      message: { id: `msg_${agent}_${i}`, role: 'assistant', model, content: [{ type: 'text', text: 'reviewed' }], usage: { input_tokens: 10, output_tokens: 5 } } }))]
  writeFileSync(path, `${said.map((one) => JSON.stringify(one)).join('\n')}\n`)
  const input = JSON.stringify({ hook_event_name: 'SubagentStop', session_id: randomUUID(), agent_id: agent, agent_type: 'sl-reviewer', agent_transcript_path: path, cwd: repo.top })
  const ran = spawnSync(process.execPath, [join(repo.top, '.saen', 'agent-runs.mjs')], { cwd: repo.top, env: { ...env, CLAUDE_PROJECT_DIR: repo.top }, input, encoding: 'utf8', timeout: 60_000 })
  say(`agent-runs.mjs SubagentStop (${stage}, ${models.join(' then ')}): exit ${ran.status}${ran.stderr ? ` ${ran.stderr.trim()}` : ''}`)
  return agent
}
/** The id a `start` printed alone on its last line, or null. */
const idOf = (said) => /^(r[0-9a-f]{12})$/m.exec(said.split('\n').at(-1) ?? '')?.[1] ?? null

/** The repo built to B: { repo, a, b, final }. */
function buildToB(ctx, env, folder) {
  const repo = makeEpicRepo(rootOf(ctx), env, SETTINGS, { 'src/api/form.mjs': 'export const one = 1\n', 'src/app.mjs': 'export const app = 1\n', 'tests/form.test.mjs': TEST })
  gitIn(repo.top, env, 'switch', '-q', '-c', BRANCH)
  commitIn(repo, env, 'the plan', { [`docs/epics/${EPIC}/README.md`]: readme('Epic 12: the proof scene', 'yes, ready to implement', randomUUID()) })
  const entry = kit(repo, env, 'release-checks.mjs', ['add', '--epic', EPIC, '--what', 'the form reads the request', '--verify', 'manual:the form', '--paths', 'src/**', '--evidence', 'manual'])
  if (entry.status === 0) commitIn(repo, env, 'the release entry', {})
  const a = commitIn(repo, env, 'A: the app and its test', { 'src/app.mjs': 'export const app = 1\nexport const two = 2\n', 'tests/app.test.mjs': APP_TEST })
  const start = kit(repo, env, 'review-record.mjs', ['start', '--epic', EPIC, '--commit', a, '--kind', 'final'])
  const final = idOf(start.said)
  reviewerLine(repo, env, folder, 'final-review', [FABLE])
  kit(repo, env, 'review-record.mjs', ['done', '--id', String(final), '--findings', 'M1'])
  const b = addLines(repo, env, 3, 'field')
  kit(repo, env, 'review-record.mjs', ['fixed', '--id', String(final), '--commit', b])
  return { repo, a, b, final }
}

await runScene('row 41: a fix pass in an untrusted-input path is re-reviewed once, on Fable (story 119.20)', 15 * MIN, async (ctx) => {
  const s = ctx.scene({ broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM } })
  fixtureEnv(s.env)
  const env = { ...s.env, GIT_CONFIG_NOSYSTEM: '1' }
  const figures = await waitFloors(s, {}, ctx.floorWaitMin)
  if (figures.skip) return { skip: figures.skip }
  const folder = temp('kit-live-transcripts-')
  const problems = []
  const got = {}

  // 1 to 3: the epic to B, its unit part and the full run 1.9.7's PR rule asks
  const { repo, a, b } = buildToB(ctx, env, folder)
  kit(repo, env, 'batch-check.mjs', ['--epic', EPIC, '--parts', 'units'], 10 * MIN)
  kit(repo, env, 'fail-before.mjs', ['run', '--epic', EPIC, '--', 'node', '--test', '{file}'], 10 * MIN)
  const full = kit(repo, env, 'full-check.mjs', ['start'])
  const run = /^(?:started|queued): (\S+)/m.exec(full.said)?.[1]
  if (run) {
    s.stops.push(() => kit(repo, env, 'full-check.mjs', ['stop', '--run', run]))
    kit(repo, env, 'full-check.mjs', ['wait', '--run', run], 10 * MIN)
  }

  // 4: the PR check on B
  const prB = kit(repo, env, 'check-gate.mjs', ['pr', '--epic', EPIC])
  got.prB = `check-gate pr on B exit ${prB.status} '${tail(prB.said) || '(prints nothing)'}'`
  const reB = /^.*re-review: 3 new lines in untrusted-input paths \(src\/api\/form\.mjs\).*$/m.exec(prB.said)?.[0]
  if (prB.status === 0 || !reB) problems.push(`the PR check on B was not refused with the re-review line (${got.prB})`)

  // 5: one Fable fix-review of A..B: done, and the PR check on B passes
  const fix = kit(repo, env, 'review-record.mjs', ['start', '--kind', 'fix-review', '--epic', EPIC, '--base', a, '--commit', b])
  const fixId = idOf(fix.said)
  if (fix.status !== 0 || fixId === null) problems.push(`fix-review start exit ${fix.status} '${tail(fix.said)}'`)
  reviewerLine(repo, env, folder, 'fix-review', [FABLE])
  const done = kit(repo, env, 'review-record.mjs', ['done', '--id', String(fixId), '--findings', 'none'])
  got.done = `fix-review done (Fable) exit ${done.status}`
  if (done.status !== 0) problems.push(`${got.done} '${tail(done.said)}'`)
  const prB2 = kit(repo, env, 'check-gate.mjs', ['pr', '--epic', EPIC])
  got.prB2 = `then check-gate pr on B exit ${prB2.status}`
  if (prB2.status !== 0) problems.push(`${got.prB2} '${tail(prB2.said)}'`)

  // 6: C, one more line: refused again; a second fix-review with no ruling refused
  const c = addLines(repo, env, 1, 'more')
  kit(repo, env, 'batch-check.mjs', ['--epic', EPIC, '--parts', 'units'], 10 * MIN)
  const prC = kit(repo, env, 'check-gate.mjs', ['pr', '--epic', EPIC])
  got.prC = `check-gate pr on C exit ${prC.status}`
  if (prC.status === 0 || !/re-review: 4 new lines in untrusted-input paths \(src\/api\/form\.mjs\)/.test(prC.said)) problems.push(`${got.prC} '${tail(prC.said)}', not the re-review line`)
  const second = kit(repo, env, 'review-record.mjs', ['start', '--kind', 'fix-review', '--epic', EPIC, '--base', a, '--commit', c])
  got.second = `a second fix-review start exit ${second.status}`
  if (second.status === 0 || !/one per review/.test(second.said)) problems.push(`${got.second} '${tail(second.said)}', not refused as one per review`)

  // 7: a second repo: a fix-review whose reviewer ran partly on Sonnet
  const other = buildToB(ctx, env, folder)
  const start2 = kit(other.repo, env, 'review-record.mjs', ['start', '--kind', 'fix-review', '--epic', EPIC, '--base', other.a, '--commit', other.b])
  reviewerLine(other.repo, env, folder, 'fix-review', [FABLE, SONNET])
  const sonnet = kit(other.repo, env, 'review-record.mjs', ['done', '--id', String(idOf(start2.said)), '--findings', 'none'])
  got.sonnet = `fix-review done with a Sonnet model exit ${sonnet.status}`
  if (start2.status !== 0 || sonnet.status === 0 || !sonnet.said.includes(SONNET)) problems.push(`${got.sonnet} '${tail(sonnet.said)}' (start exit ${start2.status}), not refused naming ${SONNET}`)

  process.stdout.write(`real home calls: ${realHomeCalls([s.env.HOME])}\n`)
  const shown = `${got.prB}${reB ? '' : ` with the 3 lines B added to src/api/form.mjs since the final review on ${a.slice(0, 12)} and no review of them`}; ${got.done}; ${got.prB2}; ${got.prC}; ${got.second}; ${got.sonnet} (today ${today()})`
  return { pass: problems.length === 0, figures: problems.length === 0 ? shown : `${problems.join('; ')} | ${shown}` }
})
