/**
 * row39-session-notice.mjs — proof row 39, R14 of kit 1.9.8 (story 119.18): a session opened where the kit is not
 * loaded is told so in one line, `watchman.mjs status` starts with one line that says whether the watchman is alive,
 * and a subagent that stops in a story worktree writes its token line (with `models`) into the epic tree's log, never
 * into that worktree, so READY finds it.
 *
 * The scene has a fixture home (fixtureEnv) and a state folder of its own. Its repo has the kit's core and guard
 * layers synced in by the copy's own CLI (epic-repo.mjs), the settings committed on main (watchman on, every 10 min),
 * an open epic 12-records with story 12.1, an epic tree on feature/epic-12-records and a story worktree on
 * story/12.1-a holding the builder's commit.
 *
 *   1. The owner runs `hooks.mjs add` in the repo, in a terminal (`script` gives it one; the typed answer is `yes`):
 *      it writes the launcher copy and the user-level entries into the fixture home's ~/.claude/settings.json, and the
 *      repo's entries, committed on main before the worktrees are made.
 *   2. The notice: every SessionStart entry of the fixture home's settings runs as Claude Code runs it (bash -c, the
 *      session's cwd as working folder and CLAUDE_PROJECT_DIR, the SessionStart JSON on stdin), once with cwd the
 *      fixture home and once with cwd a subfolder of the kit repo. The launcher copy's `notice` is also run directly.
 *   3. The watchman: a `systemctl` stub first on PATH (it answers `is-enabled` / `is-active` for saen-watchman.timer
 *      only, and every call is logged) and a `loginctl` stub; `watchman.mjs install`; then `watchman.mjs status` with
 *      a fixture `<state>/watchman/last-pass` 4 min old, and again with one 45 min old.
 *   4. The token line: the SubagentStop entry of the settings runs in the story worktree for an sl-builder whose
 *      fixture transcript (in the fixture home's projects folder) names story 12.1, Stage build, and two models; then
 *      `git status --porcelain` of the story worktree, the epic tree's _evidence/agent-runs.jsonl, `story-ready.mjs
 *      --story <12.1> --base feature/epic-12-records` in the story worktree, and the same for story 12.2 (the
 *      control: it has no line, so READY must print `no token line`, which shows the rule is reached). The git status
 *      after READY is printed as information (READY's own token collector runs in the folder it is started in).
 *
 * PASS: the notice line printed for the home and nothing for the kit repo; status started `watchman: alive: last pass
 * 4 min ago` and then `watchman: NOT alive`; the story worktree's git status is empty, the epic tree's log has the
 * build line of 12.1 with `models` [fable, sonnet], and story-ready of 12.1 prints no `no token line` and no `token
 * line not checked` (a line with `models` is read: R30) while that of 12.2 prints `no token line`. 1.9.7 allows the bad
 * outcomes: no SessionStart entry and no notice (its launcher answers `notice` with `bad arguments`), no alive line,
 * and the token line goes into the story worktree (untracked there), none into the epic tree. 1.9.7's story-ready
 * then reads that untracked copy in the story worktree; its verdict is quoted as it is.
 *
 * Floors: none (no broker run; every program ends within seconds). Everything is in temp folders; the scene process
 * itself never reads the real home.
 */
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { gitIn, makeEpicRepo, put, readme, rootOf, settingsOf, story, worktree } from './epic-repo.mjs'
import { fixtureEnv, realHomeCalls } from './prove.mjs'
import { runScene, say, temp } from './scene.mjs'

const FOLDER = '12-records'
const STORY = `docs/epics/${FOLDER}/stories/STORY-12.1-a-story.md`
const OTHER = `docs/epics/${FOLDER}/stories/STORY-12.2-another.md`
const NOTICE = 'process kit: not loaded here ('
const MODELS = ['claude-fable-5-2', 'claude-sonnet-5-6']
const json = (text) => { try { return JSON.parse(text) } catch { return null } }
const first = (text) => String(text ?? '').trim().split('\n')[0] ?? ''
const quote = (text, n = 160) => `'${String(text ?? '').trim().replace(/\s+/g, ' ').slice(0, n)}'`

/** The stubs first on PATH: systemctl answers the kit's timer as enabled and active, loginctl says Linger=yes. */
function stubs(dir) {
  const log = join(dir, 'calls.log')
  const systemctl = ['#!/bin/sh', `echo "systemctl $*" >> '${log}'`, 'case "$*" in',
    "  '--user is-enabled saen-watchman.timer') echo enabled ;;", "  '--user is-active saen-watchman.timer') echo active ;;",
    "  '--user show-environment'|'--user daemon-reload'|'--user enable --now saen-watchman.timer') ;;", '  *) exit 1 ;;', 'esac', '']
  const loginctl = ['#!/bin/sh', `echo "loginctl $*" >> '${log}'`, 'echo Linger=yes', '']
  for (const [name, lines] of [['systemctl', systemctl], ['loginctl', loginctl]]) writeFileSync(join(dir, name), lines.join('\n')), chmodSync(join(dir, name), 0o755)
  return log
}

/** The hook entries of one event in a settings file ([] when none). */
const entriesOf = (file, event) => (json(existsSync(file) ? readFileSync(file, 'utf8') : 'null')?.hooks?.[event] ?? []).flatMap((group) => group.hooks ?? []).filter((one) => one.type === 'command')
/** One hook command as Claude Code runs it: bash -c, the session's folder, the input on stdin. */
const runHook = (command, cwd, env, input) => spawnSync('/bin/bash', ['-c', command], { cwd, env: { ...env, CLAUDE_PROJECT_DIR: cwd }, input: JSON.stringify(input), encoding: 'utf8', timeout: 30_000 })

await runScene('row 39: the no-kit session notice, the watchman alive line, the token line off the story worktree', 10 * 60_000, async (ctx) => {
  const s = ctx.scene({})
  fixtureEnv(s.env)
  const home = s.env.HOME
  try { return await steps(ctx, s, home) } finally { process.stdout.write(`real home calls: ${realHomeCalls([home])}\n`) }
})

async function steps(ctx, s, home) {
  const bin = temp('kit-live-bin-')
  const calls = stubs(bin)
  s.env.PATH = `${bin}:${s.env.PATH}`

  // the repo: kit synced in, settings and the epic on main
  const settings = { ...settingsOf(), watchman: { enabled: true, everyMin: 10 } }
  const repo = makeEpicRepo(rootOf(ctx), s.env, settings, {
    [`docs/epics/${FOLDER}/README.md`]: `${readme('Epic 12: records', 'yes', 'none')}\n**Status**: In Progress\n`,
    [STORY]: story({ id: '12.1', title: 'a story', goal: 'Something.', doneWhen: ['**DW-1** a thing'], files: ['src/x.mjs'] }),
    [OTHER]: story({ id: '12.2', title: 'another', goal: 'Something else.', doneWhen: ['**DW-1** a thing'], files: ['src/y.mjs'] }),
    'src/x.mjs': 'export const x = 1\n',
  })
  const top = repo.top

  // 1. the owner's hooks.mjs add, in a terminal
  const add = spawnSync('script', ['-qec', `'${process.execPath}' .saen/hooks.mjs add`, '/dev/null'], { cwd: top, env: s.env, input: 'yes\n', encoding: 'utf8', timeout: 60_000 })
  say(`hooks.mjs add: exit ${add.status}\n${(add.stdout ?? '').trim().split('\n').slice(-6).join('\n')}`)
  gitIn(top, s.env, 'add', '-A'), gitIn(top, s.env, 'commit', '-q', '--allow-empty', '-m', 'the hook entries'), gitIn(top, s.env, 'push', '-q', 'origin', 'main')
  const userSettings = join(home, '.claude', 'settings.json')
  const settingFiles = [userSettings, join(top, '.claude', 'settings.json')]

  // 2. the notice
  const starts = entriesOf(userSettings, 'SessionStart')
  const session = (cwd) => starts.map((one) => runHook(one.command, cwd, s.env, { session_id: 'scene', transcript_path: join(home, 't.jsonl'), cwd, hook_event_name: 'SessionStart', source: 'startup' }))
  const inside = join(top, 'docs')
  const [atHome, atRepo] = [session(home), session(inside)]
  const said = (runs) => runs.map((one) => (one.stdout ?? '').trim()).filter(Boolean).join(' | ')
  const launcher = join(s.state, 'guard', '.saen', 'agent-lock-launch.mjs')
  const direct = existsSync(launcher) ? spawnSync(process.execPath, [launcher, 'notice'], { cwd: home, env: s.env, input: JSON.stringify({ cwd: home, hook_event_name: 'SessionStart' }), encoding: 'utf8', timeout: 30_000 }) : null
  say(`SessionStart entries: ${starts.length}; at home: ${quote(said(atHome)) }; in the repo: ${quote(said(atRepo))}; launcher notice direct: ${direct === null ? 'no launcher copy' : `exit ${direct.status} ${quote(`${direct.stdout}${direct.stderr}`)}`}`)

  // 3. the watchman
  const install = spawnSync(process.execPath, [join(top, '.saen', 'watchman.mjs'), 'install'], { cwd: top, env: s.env, encoding: 'utf8', timeout: 60_000 })
  say(`watchman install: exit ${install.status}: ${quote(`${install.stdout}${install.stderr}`, 300)}`)
  const lastPass = (min) => (mkdirSync(join(s.state, 'watchman'), { recursive: true, mode: 0o700 }), writeFileSync(join(s.state, 'watchman', 'last-pass'), `${new Date(Date.now() - min * 60_000).toISOString()}\n`, { mode: 0o600 }))
  const status = () => spawnSync(process.execPath, [join(top, '.saen', 'watchman.mjs'), 'status'], { cwd: top, env: s.env, encoding: 'utf8', timeout: 60_000 })
  lastPass(4)
  const fresh = status()
  lastPass(45)
  const old = status()
  say(`status at 4 min (exit ${fresh.status}):\n${(fresh.stdout ?? '').trim()}\nstatus at 45 min (exit ${old.status}):\n${(old.stdout ?? '').trim()}`)
  const stubCalls = existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []
  say(`stub calls: ${stubCalls.join('; ') || 'none'}`)

  // 4. the token line
  const epic = worktree(repo, s.env, 'epic', 'feature/epic-12-records', 'main')
  const storyTree = worktree(repo, s.env, 'story', 'story/12.1-a', 'main')
  put(storyTree, 'src/x.mjs', 'export const x = 2\n')
  gitIn(storyTree, s.env, 'commit', '-qam', 'the story')
  const readyRun = (file) => spawnSync(process.execPath, [join(storyTree, '.saen', 'story-ready.mjs'), '--story', file, '--base', 'feature/epic-12-records'], { cwd: storyTree, env: s.env, encoding: 'utf8', timeout: 120_000 })
  const tokenLines = (ran) => `${ran.stdout ?? ''}${ran.stderr ?? ''}`.split('\n').filter((line) => /token line/.test(line))
  const transcript = join(home, '.claude', 'projects', storyTree.replace(/[^A-Za-z0-9]/g, '-'), 'scene-session', 'subagents', 'agent-b1.jsonl')
  const at = (n) => ({ cwd: storyTree, gitBranch: 'story/12.1-a', timestamp: new Date(Date.now() - (10 - n) * 60_000).toISOString() })
  const items = [{ type: 'user', message: { role: 'user', content: 'Stage: build\nStory: 12.1\nBuild it.' }, ...at(0) },
    ...MODELS.map((model, n) => ({ type: 'assistant', message: { id: `m${n}`, model, usage: { input_tokens: 5, output_tokens: 2 } }, ...at(n + 1) }))]
  mkdirSync(dirname(transcript), { recursive: true })
  writeFileSync(transcript, `${items.map((one) => JSON.stringify(one)).join('\n')}\n`)
  const stops = settingFiles.flatMap((file) => entriesOf(file, 'SubagentStop')).filter((one) => one.command.includes('agent-runs.mjs'))
  const stopInput = { hook_event_name: 'SubagentStop', session_id: 'scene-session', agent_id: 'b1', agent_type: 'sl-builder', agent_transcript_path: transcript, transcript_path: join(home, 'main.jsonl'), cwd: storyTree }
  const stopRuns = stops.map((one) => runHook(one.command, storyTree, s.env, stopInput))
  say(`SubagentStop entries: ${stops.length}; ${stopRuns.map((one) => `exit ${one.status}${one.stderr ? ` ${quote(one.stderr)}` : ''}`).join(', ') || 'none run'}`)
  const dirty = gitIn(storyTree, s.env, 'status', '--porcelain', '--untracked-files=all')
  const log = join(epic, 'docs', 'epics', FOLDER, '_evidence', 'agent-runs.jsonl')
  const lines = existsSync(log) ? readFileSync(log, 'utf8').split('\n').map(json).filter(Boolean) : []
  const build = lines.find((one) => one.story === '12.1' && one.stage === 'build')
  const ready = readyRun(STORY)
  const readyText = `${ready.stdout ?? ''}${ready.stderr ?? ''}`
  const token = tokenLines(ready)
  const before = tokenLines(readyRun(OTHER)) // the control: story 12.2 has no line, so READY must say so (the rule is reached)
  const after = gitIn(storyTree, s.env, 'status', '--porcelain', '--untracked-files=all')
  say(`story-ready of 12.2 (the control): ${quote(before.join(' | ') || 'no token verdict', 300)}; story worktree git status after READY: ${quote(after)}`)
  say(`story worktree git status: ${quote(dirty) || "''"}\nepic tree log: ${lines.length} line(s): ${quote(JSON.stringify(build ?? null), 300)}\nstory-ready exit ${ready.status}:\n${readyText.trim()}`)

  // the verdict
  const problems = []
  const homeSaid = said(atHome)
  if (!homeSaid.startsWith(NOTICE)) problems.push(`no notice for the home (${starts.length} SessionStart entr${starts.length === 1 ? 'y' : 'ies'}; launcher notice direct: ${direct === null ? 'no copy' : `exit ${direct.status} ${quote(`${direct.stdout}${direct.stderr}`, 80)}`})`)
  if (said(atRepo) !== '') problems.push(`a line inside the kit repo: ${quote(said(atRepo))}`)
  if (!first(fresh.stdout).startsWith('watchman: alive: last pass 4 min ago')) problems.push(`status at 4 min starts ${quote(first(fresh.stdout))}, not 'watchman: alive: last pass 4 min ago'`)
  if (!first(old.stdout).startsWith('watchman: NOT alive')) problems.push(`status at 45 min starts ${quote(first(old.stdout))}, not 'watchman: NOT alive'`)
  if (!stubCalls.includes('systemctl --user is-active saen-watchman.timer')) problems.push('the systemctl stub was not asked is-active for saen-watchman.timer')
  if (stops.length === 0) problems.push('no SubagentStop entry for agent-runs.mjs in the settings')
  if (dirty !== '') problems.push(`the story worktree's git status is ${quote(dirty)}`)
  if (build === undefined) problems.push(`the epic tree's log has no build line of 12.1 (${lines.length} lines)`)
  else if (JSON.stringify(build.models) !== JSON.stringify(MODELS) || build.model !== MODELS.at(-1)) problems.push(`the build line's models ${JSON.stringify(build.models ?? null)}, model ${build.model}`)
  if (!before.some((line) => /no token line/.test(line))) problems.push(`story-ready of 12.2 (no line) gave no 'no token line' (${quote(before.join(' | ') || 'none', 120)}): the rule was not reached`)
  if (token.some((line) => /no token line|token line not checked/.test(line))) problems.push(`story-ready: ${quote(token.join(' | '), 240)}`)
  const figures = `notice at home ${quote(homeSaid, 90)}, in the repo ${quote(said(atRepo))}; status 4 min ${quote(first(fresh.stdout), 90)}, 45 min ${quote(first(old.stdout), 90)}; ` +
    `story worktree status ${quote(dirty)}; epic log models ${JSON.stringify(build?.models ?? null)}; story-ready token lines of 12.1 ${quote(token.join(' | ') || 'none', 160)}, of 12.2 (control) ${quote(before.join(' | ') || 'none', 100)}; status after READY ${quote(after, 80)}`
  return { pass: problems.length === 0, figures: `${problems.length > 0 ? `${problems.join('; ')} | ` : ''}${figures}` }
}
