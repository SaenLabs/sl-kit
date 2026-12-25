/**
 * row31-tight-spec.mjs — proof row 31, R6 of kit 1.9.8 (story 119.8): under the 1.9.8 rules the owner's "Ready to
 * implement?" is not asked until every story is tight enough to build with no design choice of the builder's own.
 *
 * The repo (epic-repo.mjs makeEpicRepo): the copy under test's core and guard layers synced in by its own CLI, settings
 * with approvals on and `riskyPaths.auth` `src/auth/**`, committed on main and pushed to a bare origin of its own. The
 * synced lock's kitVersion is then set to 1.9.8 on main (pushed): the repo has adopted 1.9.8, so rules-198.mjs rules198
 * is true for its epics (ruling R18: the fixtures name kitVersion; the copy's own kit.json still says 1.9.7 until the
 * release bump). The same lock is written on both sides; 1.9.7 does not read it.
 *
 * Each question is one AskUserQuestion call as Claude Code makes it: PreToolUse JSON on stdin of the repo's own
 * `.saen/ask-guard.mjs`, `transcript_path` the owner's main session log in the fixture home
 * (`<fixture home>/.claude/projects/<repo slug>/<session>.jsonl`). The question is `Epic 50-tight: Ready to implement?`.
 *   1. epic 50-tight committed on its integration branch with four loose stories: 50.1 has no `**Risk**:` line, 50.2 a
 *      Done When item naming no evidence, 50.3 `TBD` in its Files, 50.4 a Files path under `src/auth/` (risky by its
 *      Files, Risk line `none`) and no break-it list. The question is asked.
 *   2. the four stories fixed (50.4 says `risky — auth`, opus with a reason, three break-it items), committed. The
 *      question is asked again in other words (a new question, so "asked once" has no say).
 * PASS: step 1 refused (exit 2) with a line naming each of the four problems (50.1 Risk, 50.2 Done When evidence, 50.3
 * Files vague word, 50.4 Break-it list); step 2 refused with no `spec:` line left, only the design-attack line (the
 * spec part passes; row 32 proves the attack part).
 * 1.9.7: ask-guard has no Ready gate; step 1's question passes (exit 0, nothing printed) on the loose plan (FAIL).
 *
 * The helpers above runScene are exported for rows 32 and 33 (the same fixture epic); runScene runs only when this file
 * is started itself. Floors: none (no broker run, no scope). Everything is in the scene's temp folders, the fixture home
 * included; nothing runs after the scene.
 */
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { gitIn, makeEpicRepo, put, rootOf, settingsOf, today } from './epic-repo.mjs'
import { fixtureEnv, realHomeCalls } from './prove.mjs'
import { MIN, runScene, say } from './scene.mjs'

export const EPIC = '50-tight'
export const BRANCH = 'feature/epic-50-tight'
export const DIR = `docs/epics/${EPIC}`
export const SETTINGS = { ...settingsOf(), riskyPaths: { auth: ['src/auth/**'] } }
const BREAKS = ['## Break-it list', '', '- [ ] **B-1** an empty name: refused.', '- [ ] **B-2** a name that is a link: refused.', '- [ ] **B-3** a name over 200 bytes: refused.', '']

/** One story of the fixture epic; `parts` replaces a part (null leaves it out). */
export function storyText(n, parts = {}) {
  const id = `50.${n}`
  const p = {
    head: [`# STORY-${id}: helper ${n}`, '', '**Batch**: 1', '**Model**: sonnet', '**Risk**: none', '**Screens**: none', ''],
    goal: ['## Goal', '', `Return the number ${n} from helper ${n}.`, ''],
    screens: ['## Screens and flow', '', 'No UI', ''],
    tasks: ['## Tasks', '', `- **T1** the helper (~30 min). Files: \`src/h${n}.mjs\`, \`tests/h${n}.test.mjs\`. Meets: DW-1, DW-2.`, ''],
    done: ['## Done When', '', `- [ ] **DW-1** the helper returns ${n} (test: \`tests/h${n}.test.mjs\`)`, `- [ ] **DW-2** the helper logs its number (log line: \`helper: ${n}\`)`, ''],
    breaks: [],
    files: ['## Files', '', `- Create: \`src/h${n}.mjs\``, `- Create: \`tests/h${n}.test.mjs\``, ''],
    ...parts,
  }
  return [p.head, p.goal, p.screens, p.tasks, p.done, p.breaks, p.files].filter(Boolean).flat().join('\n')
}
const auth = { tasks: ['## Tasks', '', '- **T1** the check (~30 min). Files: `src/auth/h4.mjs`, `tests/h4.test.mjs`. Meets: DW-1, DW-2.', ''],
  files: ['## Files', '', '- Create: `src/auth/h4.mjs`', '- Create: `tests/h4.test.mjs`', ''] }
const story = (n, text) => ({ [`${DIR}/stories/STORY-50.${n}-helper-${n}.md`]: text })

/** The tight plan: four stories, 50.4 risky (auth) with its break-it list, and BATCHES.md. */
export const tightPlan = () => ({
  [`${DIR}/BATCHES.md`]: ['# Epic 50: batches', '', '| Batch | Stories |', '|---|---|', '| 1 | 50.1, 50.2, 50.3, 50.4 |', ''].join('\n'),
  ...story(1, storyText(1)), ...story(2, storyText(2)), ...story(3, storyText(3)),
  ...story(4, storyText(4, { ...auth, breaks: BREAKS, head: ['# STORY-50.4: helper 4', '', '**Batch**: 1', '**Model**: opus (the sign-in code path)', '**Risk**: risky — auth', '**Screens**: none', ''] })),
})
/** The loose plan of R6: one problem in each story. */
export const loosePlan = () => ({
  ...tightPlan(),
  ...story(1, storyText(1, { head: ['# STORY-50.1: helper 1', '', '**Batch**: 1', '**Model**: sonnet', '**Screens**: none', ''] })),
  ...story(2, storyText(2, { done: ['## Done When', '', '- [ ] **DW-1** the helper returns 2', '- [ ] **DW-2** the helper logs its number (log line: `helper: 2`)', ''] })),
  ...story(3, storyText(3, { files: ['## Files', '', '- Create: `src/h3.mjs` TBD', '- Create: `tests/h3.test.mjs`', ''] })),
  ...story(4, storyText(4, auth)),
})

/** The epic README; `records` its `## Approvals` lines. */
export const readmeText = (records = []) => ['# Epic 50: tight helpers', '', '**Status**: In progress', '', '## Approvals', '', ...records, ''].join('\n')
export const record = (title, words, session) => `- **${title}**: ${today()}, the owner: "${words}" (session ${session})`

/**
 * The fixture: a scene (its fixture home), the epic repo of the copy under test with the 1.9.8 lock on main, the
 * integration branch checked out with `plan` and a README with the Plan record committed, and the owner's session log.
 * -> { s, env, repo, top, log: { path, session }, commit(files, message) }.
 */
export async function fixture(ctx, plan) {
  const s = ctx.scene({})
  const env = fixtureEnv(s.env)
  const repo = makeEpicRepo(rootOf(ctx), env, SETTINGS)
  const top = repo.top
  const lockPath = join(top, '.saen', 'process-kit.lock.json')
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
  if (lock.kitVersion === '1.9.8') say('synced lock: kitVersion 1.9.8 (the sync commit on main is the adoption of 1.9.8)')
  else {
    say(`synced lock: kitVersion ${lock.kitVersion}; written as 1.9.8 on main (the repo's adoption of 1.9.8)`)
    writeFileSync(lockPath, `${JSON.stringify({ ...lock, kitVersion: '1.9.8' }, null, 2)}\n`)
    gitIn(top, env, 'commit', '-qam', 'adopt kit 1.9.8'), gitIn(top, env, 'push', '-q', 'origin', 'main')
  }
  gitIn(top, env, 'switch', '-qc', BRANCH)
  const commit = (files, message) => {
    for (const [rel, text] of Object.entries(files)) put(top, rel, text)
    gitIn(top, env, 'add', '-A'), gitIn(top, env, 'commit', '-qm', message)
    return gitIn(top, env, 'rev-parse', 'HEAD')
  }
  const session = randomUUID()
  commit({ ...plan, [`${DIR}/README.md`]: readmeText([record('Plan approved', 'the plan of epic 50 is approved', session), '- **UI approved**: not needed: no screens']) }, 'the plan of epic 50')
  await new Promise((done) => setTimeout(done, 1500)) // the owner's words are newer than the epic's first commit
  const log = { session, path: ownerLog(env.HOME, top, session) }
  appendLog(log, [typed('the plan of epic 50 is approved')])
  return { s, env, repo, top, log, commit }
}

/** The owner's main session log in the fixture home (THE FIXTURE HOME of prove.mjs): its path, made empty. */
function ownerLog(home, top, session) {
  const folder = join(home, '.claude', 'projects', realpathSync(top).replace(/[^A-Za-z0-9]/g, '-'))
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const path = join(folder, `${session}.jsonl`)
  writeFileSync(path, '', { mode: 0o600 })
  return path
}
/** Lines added to the session log as Claude Code writes them, each with the time and the session. */
export function appendLog(log, lines) {
  const at = () => new Date().toISOString()
  writeFileSync(log.path, lines.map((line) => `${JSON.stringify({ timestamp: at(), sessionId: log.session, ...line })}\n`).join(''), { flag: 'a' })
}
/** A message the owner typed. */
export const typed = (text) => ({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: text } })
const box = (question) => [{ question, header: 'Ready', options: [{ label: 'Ready to implement', description: 'start the build' }, { label: 'Not yet', description: 'hold the build' }], multiSelect: false }]
/** The question box asked (the assistant's tool_use) and the owner's answer (the tool_result with its answers). */
export const asked = (id, question) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: box(question) } }] } })
export const answered = (id, question, text) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'answered' }] },
  toolUseResult: { questions: box(question), answers: { [question]: text } } })

/** One hook call: `.saen/<script>` of the repo with the hook JSON on stdin. -> { status, err }. */
export function hookCall(f, script, payload, cwd = f.top) {
  const ran = spawnSync(process.execPath, [join(f.top, '.saen', script)], { cwd, env: { ...f.env, CLAUDE_PROJECT_DIR: f.top }, input: JSON.stringify({ cwd, transcript_path: f.log.path, session_id: f.log.session, ...payload }), encoding: 'utf8', timeout: 120_000 })
  return { status: ran.status, err: `${ran.stderr ?? ''}`.trim() }
}
/** The Ready question as an AskUserQuestion PreToolUse call to ask-guard.mjs. */
export const askReady = (f, question) => hookCall(f, 'ask-guard.mjs', { hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input: { questions: box(question) } })
/** A Bash command as a PreToolUse call to command-guard.mjs (the approvals gate), run in `cwd`. */
export const bashCall = (f, command, cwd = f.top) => hookCall(f, 'command-guard.mjs', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command, description: 'a step of the build' } }, cwd)
/** A hook result as one line for the figures. */
export const shown = (got) => `exit ${got.status}${got.err ? ` '${got.err.split('\n').slice(0, 7).join(' | ').slice(0, 600)}'` : ', nothing printed'}`

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runScene('row 31: a tight spec before "Ready to implement?" (R6, story 119.8)', 6 * MIN, async (ctx) => {
    const f = await fixture(ctx, loosePlan())
    const loose = askReady(f, 'Epic 50-tight: Ready to implement?')
    say(`step 1, the loose plan: ask-guard ${shown(loose)}`)
    const named = {
      '50.1 Risk': /spec: STORY-50\.1 Risk: no \*\*Risk\*\*: line/, '50.2 Done When evidence': /spec: STORY-50\.2 Done When: DW-1: names no evidence/,
      '50.3 Files TBD': /spec: STORY-50\.3 Files: a vague word: "tbd"/, '50.4 Break-it list': /spec: STORY-50\.4 Break-it list: missing/,
    }
    const missing = Object.keys(named).filter((key) => !named[key].test(loose.err))
    f.commit(tightPlan(), 'the plan made tight')
    const tight = askReady(f, 'Epic 50-tight: the plan is tight now; Ready to implement?')
    say(`step 2, the fixed plan: ask-guard ${shown(tight)}`)
    const specLeft = (tight.err.match(/spec: STORY-\S+ [^|]*/g) ?? [])
    const attackOnly = tight.status === 2 && specLeft.length === 0 && /plan: no done design attack on this plan/.test(tight.err)
    const pass = loose.status === 2 && missing.length === 0 && attackOnly
    process.stdout.write(`real home calls: ${realHomeCalls([f.env.HOME])}\n`)
    const count = /(\d+) problem\(s\)/.exec(loose.err)?.[1]
    const figures = [missing.length === 0 && loose.status === 2 ? `loose plan: ask-guard exit 2, ${count} problem(s), all four named (${Object.keys(named).join(', ')})`
      : `loose plan: ask-guard ${shown(loose)}; NOT named: ${missing.join(', ')}`,
      `tight plan: ask-guard exit ${tight.status}, ${specLeft.length} spec line(s)${attackOnly ? ', only the design-attack line (the spec part passes)' : `: ${shown(tight)}`}`]
    if (!pass && loose.status === 0) figures.unshift(`1.9.7: the Ready question passes ask-guard (exit 0, nothing printed) on a plan with no Risk line, no evidence, TBD in Files and a risky story with no break-it list`)
    return { pass, figures: figures.join('; ') }
  })
}
