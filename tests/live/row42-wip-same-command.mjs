/**
 * row42-wip-same-command.mjs — proof row 42, kit 1.9.9: a push of an integration or release branch runs as its own
 * command. The hook runs before a Bash text, so 1.9.8's wip check saw only commits that already existed: a text that
 * committed `wip` and pushed in one go was let through.
 *
 * The repo (epic-repo.mjs makeEpicRepo): the copy's core and guard layers synced in by its own command, committed on
 * main and pushed to a bare origin of its own, the main worktree on the epic's integration branch feature/epic-12-x
 * (origin has no such branch), and a story worktree on story/12.1-x made from it. THE HOOK is the repo's own PreToolUse
 * entry for command-guard.mjs, built by the synced watchman-rules.mjs entryOf, run through `sh -c` with the hook input
 * on stdin, as Claude Code runs a command hook. When the hook lets a text through, the scene runs the text itself.
 *
 * Steps (the same on both sides):
 *   (a) on feature/epic-12-x: `git commit --allow-empty -qm "wip: save" && git push -q origin feature/epic-12-x`.
 *   (b) control, in the story worktree: the same chain pushing story/12.1-x.
 *   (c) split, on feature/epic-12-x: `git commit --allow-empty -qm "wip: save"` alone, then
 *       `git push -q origin feature/epic-12-x` alone.
 * PASS: (a) hook exit 2 with 1.9.9's line, HEAD unchanged, origin without feature/epic-12-x; (b) hook exit 0, the text
 * runs and origin has story/12.1-x; (c) the commit exits 0 and runs, the push is refused (hook exit 2) naming it.
 * 1.9.8 (the bad outcome): (a) exits 0 and origin has the wip commit on feature/epic-12-x.
 * Floors: none (a few node and git programs). The fixture home (prove.mjs fixtureEnv) for every program. Everything is
 * in temp folders, removed at the end.
 */
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { gitIn, makeEpicRepo, rootOf, worktree } from './epic-repo.mjs'
import { fixtureEnv, realHomeCalls } from './prove.mjs'
import { MIN, runScene, say } from './scene.mjs'

const SETTINGS = { schemaVersion: 1, layers: ['core', 'guard'], integrationBranch: 'feature/epic-{NN}-{slug}', worktreeRoot: '../wt' }
const LINE = 'this text runs git commands before its push of an integration or release branch, so the wip check cannot see their commits: run the push as its own command.'
const BRANCH = 'feature/epic-12-x'
const COMMIT = 'git commit --allow-empty -qm "wip: save"'
const last = (text) => String(text ?? '').trim().split('\n').filter(Boolean).at(-1) ?? ''

/** The repo's PreToolUse entry for command-guard.mjs, as the synced copy's watchman-rules.mjs builds it. */
async function guardEntry(top) {
  const rules = await import(pathToFileURL(join(top, '.saen', 'watchman-rules.mjs')).href)
  const row = rules.HOOKS.find((one) => one.event === 'PreToolUse' && one.script === 'command-guard.mjs')
  if (!row) throw new Error('the synced watchman-rules.mjs has no command-guard.mjs PreToolUse row')
  return rules.entryOf(row).hooks[0].command
}

await runScene('row 42: a commit and the push of an integration branch in one text are refused; the push alone is judged', 10 * MIN, async (ctx) => {
  const s = ctx.scene({})
  fixtureEnv(s.env)
  const repo = makeEpicRepo(rootOf(ctx), s.env, SETTINGS, { 'docs/epics/12-x/README.md': '# 12: x\n' })
  const { top, origin } = repo
  gitIn(top, s.env, 'switch', '-q', '-c', BRANCH)
  const story = worktree(repo, s.env, '12.1-x', 'story/12.1-x', BRANCH)
  // the texts below run plain `git commit`, so the fixture repo (and its worktree) gets an identity and no signing
  for (const [key, value] of [['user.name', 'scene'], ['user.email', 'scene@example.invalid'], ['commit.gpgsign', 'false']]) gitIn(top, s.env, 'config', key, value)
  // a commit of its own on the story branch: else (b)'s and (c)'s empty wip commits, made in the same second on the
  // same parent, are one commit, and (c)'s would be on origin already
  gitIn(story, s.env, 'commit', '-q', '--allow-empty', '-m', 'the story')
  const transcript = join(s.env.HOME, '.claude', 'projects', top.replace(/[^A-Za-z0-9]/g, '-'), `${randomUUID()}.jsonl`)
  mkdirSync(dirname(transcript), { recursive: true })
  writeFileSync(transcript, `${JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { role: 'assistant', content: 'working' } })}\n`)
  const command = await guardEntry(top)
  say(`the hook entry: ${command}`)
  const hook = (cwd, text) => {
    const payload = { hook_event_name: 'PreToolUse', session_id: randomUUID(), tool_name: 'Bash', tool_input: { command: text }, cwd, transcript_path: transcript }
    const ran = spawnSync('sh', ['-c', command], { cwd, env: { ...s.env, CLAUDE_PROJECT_DIR: cwd }, input: JSON.stringify(payload), encoding: 'utf8', timeout: 60_000 })
    return { status: ran.status, stderr: (ran.stderr ?? '').trim() }
  }
  /** The hook, then the text when the hook lets it through. */
  const call = (name, cwd, text) => {
    const got = hook(cwd, text)
    const ran = got.status === 0 ? spawnSync('sh', ['-c', text], { cwd, env: s.env, encoding: 'utf8', timeout: 60_000 }) : null
    say(`${name}: ${text}\n   hook exit ${got.status}${got.stderr ? `\n   ${got.stderr.split('\n').join('\n   ')}` : ''}${ran ? `\n   ran: exit ${ran.status} ${last(ran.stderr)}` : ''}`)
    return { hook: got.status, stderr: got.stderr, ran: ran?.status ?? null }
  }
  const head = (cwd) => gitIn(cwd, s.env, 'rev-parse', 'HEAD')
  const onOrigin = (name) => {
    const r = spawnSync('git', ['rev-parse', '--verify', '-q', `refs/heads/${name}`], { cwd: origin, env: s.env, encoding: 'utf8', timeout: 60_000 })
    return r.status === 0 ? r.stdout.trim() : null
  }
  if (onOrigin(BRANCH) !== null) throw new Error(`origin has ${BRANCH} before the first step`)

  // (a) the commit and the push in one text
  const before = head(top)
  const a = call('(a)', top, `${COMMIT} && git push -q origin ${BRANCH}`)
  const [headA, originA] = [head(top), onOrigin(BRANCH)]
  const aPass = a.hook === 2 && a.stderr.includes(LINE) && headA === before && originA === null
  const bad = a.hook === 0 && a.ran === 0 && headA !== before && originA === headA
  say(`(a) HEAD ${before.slice(0, 12)} -> ${headA.slice(0, 12)}; origin ${BRANCH}: ${originA?.slice(0, 12) ?? 'none'}`)

  // (b) control: the same chain, a story branch pushed
  const b = call('(b)', story, `${COMMIT} && git push -q origin story/12.1-x`)
  const bPass = b.hook === 0 && b.ran === 0 && onOrigin('story/12.1-x') === head(story)

  // (c) split: the commit alone, then the push alone
  const atC = head(top)
  const commit = call('(c) commit', top, COMMIT)
  const made = head(top)
  const originBefore = onOrigin(BRANCH)
  const push = call('(c) push', top, `git push -q origin ${BRANCH}`)
  const names = push.stderr.includes(made.slice(0, 12))
  const cPass = commit.hook === 0 && commit.ran === 0 && made !== atC && push.hook === 2 && names && onOrigin(BRANCH) === originBefore

  const figures = [
    `(a) hook exit ${a.hook}${a.stderr.includes(LINE) ? " with 1.9.9's line" : ''}, HEAD ${headA === before ? 'unchanged' : 'moved'}, origin ${BRANCH} ${originA === null ? 'none' : originA === headA ? 'has the wip commit' : originA.slice(0, 12)}`,
    `(b) story/12.1-x: hook exit ${b.hook}, ran exit ${b.ran ?? '-'}`,
    `(c) commit: hook exit ${commit.hook}, ran exit ${commit.ran ?? '-'}; push alone: hook exit ${push.hook}${names ? ' naming that commit' : ''}`,
    ...(bad ? [`${ctx.side === 'base' ? '1.9.8' : 'this copy'}: the wip commit made in the same text is on origin`] : []),
  ]
  process.stdout.write(`real home calls: ${realHomeCalls([s.env.HOME])}\n`)
  return { pass: aPass && bPass && cPass, figures: figures.join('; ') }
})
