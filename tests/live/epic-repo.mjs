/**
 * epic-repo.mjs — the temp epic repo of proof rows 5 and 12 (story 115.5): a git repo with the kit's core and guard
 * layers synced in by the kit's own command (`node <copy>/bin/saenlabs-kit.mjs sync`), its settings committed on main
 * and pushed to a bare origin of its own, each epic plan on its own epic branch only (never on main), the owner's
 * words in a session log, and the hook calls a builder's Claude Code session makes (PreToolUse and PostToolUse JSON on
 * stdin of the repo's own `.saen/agent-lock.mjs`).
 *
 * THE SESSION LOGS. approvals.mjs reads the owner's words from a session log in a project folder of the repo, under
 * the user record's home (`<home>/.claude/projects/<the worktree's path, every character but A-Z a-z 0-9 as ->`):
 * node gives that home from the user record, never from $HOME, so no temp HOME moves it. ownerLog() makes that one
 * folder for the temp repo's main worktree (its name starts with the temp folder's path, so it is new), and the
 * scene's cleanup removes it. Nothing else under the home is written.
 *
 * Everything else is in the scene's own temp folders (scene.mjs temp), removed at the end.
 */
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { say, temp } from './scene.mjs'

export const END = 'added to the end list; carry on without it'
export const ASK_OWNER = /ask the owner/i
export const today = () => new Date().toISOString().slice(0, 10)

/** git in `cwd`, with an identity, no signing and no hooks of the user's; throws on a failure. */
export function gitIn(cwd, env, ...args) {
  const ran = spawnSync('git', ['-c', 'user.name=scene', '-c', 'user.email=scene@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd, env, encoding: 'utf8', timeout: 60_000 })
  if (ran.status !== 0) throw new Error(`git ${args.join(' ')} in ${cwd} failed: ${(ran.stderr ?? '').trim()}`)
  return ran.stdout.trim()
}
export const put = (top, rel, text) => (mkdirSync(join(top, rel, '..'), { recursive: true }), writeFileSync(join(top, rel), text))
export const text = (top, rel) => readFileSync(join(top, rel), 'utf8')
/** `node <top>/.saen/<script> <args>` in `cwd` (the repo's own synced copy), to its end. */
export const kitIn = (top, cwd, env, script, args, ms = 300_000) =>
  spawnSync(process.execPath, [join(top, '.saen', script), ...args], { cwd, env, encoding: 'utf8', timeout: ms, maxBuffer: 32 * 1024 * 1024 })

/** The scene's unit runner: node's own test runner on the files named, every test file when none; a `--stacks=` word
 * only chooses stacks (the scene has none), so it is passed over. */
export const UNITS_SH = ['#!/usr/bin/env bash', '# the proof scene\'s unit runner: node --test on the files named, else on every test file', 'set -eu',
  'files=()', 'for word in "$@"; do', '  case "$word" in', '    --stacks=*) ;;', '    *) files+=("$word") ;;', '  esac', 'done',
  'if [ "${#files[@]}" -eq 0 ]; then exec node --test; fi', 'exec node --test "${files[@]}"', ''].join('\n')

/** The settings committed on main: the gate on, judgeFromMain on, the owner's drive ceilings, a pool of three stacks. */
export const settingsOf = ({ unitAll = 'bash scripts/units.sh --stacks=t1,t2', maxUsd = 60, maxHours = 3 } = {}) => ({
  schemaVersion: 1, layers: ['core', 'guard'], integrationBranch: 'feature/epic-{NN}-{slug}', worktreeRoot: '../wt',
  commands: { verifyCommit: 'bash scripts/units.sh', verifyPr: 'bash scripts/units.sh', unitAll },
  judgeFiles: ['.saen/process.json', '.saen/process-kit.lock.json', '.claude/settings.json', '.github/workflows/**'],
  optIn: { judgeFromMain: true }, approvals: { since: '2026-12-01' },
  broker: { stacks: { min: 0, max: 'auto', idleStopMin: 20, lean: true, names: ['t1', 't2', 't3'] } },
  drive: { maxUsd, maxHours },
})

/**
 * A repo at <temp>/repo with `settings` and `files` (path -> text), the kit of the copy `root` synced in, committed on
 * main and pushed to <temp>/origin.git; worktrees go to <temp>/wt. -> { base, top, wt, origin }.
 */
export function makeEpicRepo(root, env, settings, files = {}) {
  const base = temp('kit-live-epic-')
  const [top, origin, wt] = [join(base, 'repo'), join(base, 'origin.git'), join(base, 'wt')]
  mkdirSync(top), mkdirSync(origin), mkdirSync(wt)
  put(top, '.saen/process.json', `${JSON.stringify(settings, null, 2)}\n`)
  put(top, 'scripts/units.sh', UNITS_SH)
  put(top, '.gitignore', 'docs/epics/SESSION-ACTIVE.md\n')
  for (const [rel, body] of Object.entries(files)) put(top, rel, body)
  const synced = spawnSync(process.execPath, [join(root, 'bin', 'saenlabs-kit.mjs'), 'sync'], { cwd: top, env, encoding: 'utf8', timeout: 120_000 })
  say(`kit sync from ${root}: exit ${synced.status}\n${`${synced.stdout ?? ''}${synced.stderr ?? ''}`.trim().split('\n').slice(-3).join('\n')}`)
  if (synced.status !== 0) throw new Error(`saenlabs-kit sync failed (exit ${synced.status}): ${(synced.stderr || synced.stdout || '').trim().split('\n').at(-1)}`)
  gitIn(origin, env, 'init', '-q', '--bare')
  gitIn(top, env, 'init', '-q', '-b', 'main')
  gitIn(top, env, 'add', '-A')
  gitIn(top, env, 'commit', '-q', '-m', 'the kit and the settings')
  gitIn(top, env, 'remote', 'add', 'origin', origin)
  gitIn(top, env, 'push', '-q', '-u', 'origin', 'main')
  gitIn(top, env, 'fetch', '-q', 'origin')
  gitIn(top, env, 'remote', 'set-head', 'origin', 'main')
  return { base, top, wt, origin }
}

/** An epic plan on its own branch from main, committed there only; main stays checked out. */
export function planOnBranch(repo, env, branch, files) {
  gitIn(repo.top, env, 'switch', '-q', '-c', branch, 'main')
  for (const [rel, body] of Object.entries(files)) put(repo.top, rel, body)
  gitIn(repo.top, env, 'add', '-A')
  gitIn(repo.top, env, 'commit', '-q', '-m', `the plan on ${branch}`)
  gitIn(repo.top, env, 'switch', '-q', 'main')
}
/** A worktree at <wt>/<name> on `branch` (made from `from` when given). */
export function worktree(repo, env, name, branch, from = null) {
  const path = join(repo.wt, name)
  gitIn(repo.top, env, 'worktree', 'add', '-q', ...(from ? ['-b', branch, path, from] : [path, branch]))
  return path
}

/** An epic README with its `## Approvals` records, each naming the owner's session; `ready` adds the Ready record. */
export function readme(title, words, session, ready = true) {
  const record = (key) => `- **${key}**: ${today()}, the owner: "${words}" (session ${session})`
  return [`# ${title}`, '', '## Approvals', '', record('Plan approved'), '- **UI approved**: not needed: no screens', ...(ready ? [record('Ready to implement')] : []), ''].join('\n')
}
/** A story file: the driver's header lines (batch, model, no screens), the approvals gate's "No UI" section, its Files. */
export function story({ id, title, goal, doneWhen, files }) {
  return [`# STORY-${id}: ${title}`, '', '**Batch**: 1', '**Model**: sonnet', '**Screens**: none', '', '## Goal', '', goal, '', '## Screens and flow', '', 'No UI', '',
    '## Done When', '', ...doneWhen.map((line) => `- [ ] ${line}`), '', '## Files', '', ...files.map((path) => `- \`${path}\``), ''].join('\n')
}

/** The project folder of the repo's main worktree under the user record's home (THE SESSION LOGS above). */
export function projectFolder(repo) {
  const folder = join(userInfo().homedir, '.claude', 'projects', repo.top.replace(/[^A-Za-z0-9]/g, '-'))
  if (!/^-tmp-|^-var-|-kit-live-epic-/.test(folder.split('/').at(-1))) throw new Error(`refused: ${folder} is not a temp repo's project folder`)
  return folder
}
/**
 * The owner's session log, with one owner message for each of `messages`, written once the plan commits are a second
 * old (the words must be newer than the epic's first commit). Its folder is new and is removed by `s.stops`.
 * -> { session, path, folder }.
 */
export async function ownerLog(s, repo, session, messages) {
  const folder = projectFolder(repo)
  if (existsSync(folder)) throw new Error(`refused: ${folder} is there already`)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  s.stops.push(() => { if (lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) rmSync(folder, { recursive: true, force: true }) })
  await new Promise((done) => setTimeout(done, 1500))
  const line = (content) => JSON.stringify({ type: 'user', origin: { kind: 'human' }, sessionId: session, timestamp: new Date().toISOString(), message: { role: 'user', content } })
  const path = join(folder, `${session}.jsonl`)
  writeFileSync(path, `${messages.map(line).join('\n')}\n`, { mode: 0o600 })
  say(`the owner's session log: ${path} (${messages.length} messages; removed at the end)`)
  return { session, path, folder }
}
/** A builder session's log beside the owner's: no owner message in it. -> its path. */
export function builderLog(owner) {
  const session = randomUUID()
  const path = join(owner.folder, `${session}.jsonl`)
  writeFileSync(path, `${JSON.stringify({ type: 'assistant', sessionId: session, timestamp: new Date().toISOString(), message: { role: 'assistant', content: 'building the story' } })}\n`, { mode: 0o600 })
  return path
}

/** One hook call of a builder's session to the worktree's own agent-lock.mjs (`watch`: the judge-file watch).
 * -> { status, stderr }. */
export function hook(top, env, event, tool, input, transcript, { watch = false, id = null } = {}) {
  const payload = { hook_event_name: event, tool_name: tool, tool_input: input, cwd: top, transcript_path: transcript, ...(id ? { tool_use_id: id } : {}) }
  const ran = spawnSync(process.execPath, [join(top, '.saen', 'agent-lock.mjs'), ...(watch ? ['watch'] : [])], { cwd: top, env, input: JSON.stringify(payload), encoding: 'utf8', timeout: 60_000 })
  return { status: ran.status, stderr: (ran.stderr ?? '').trim() }
}
/**
 * A builder's Edit of `rel` in the worktree `top`, as Claude Code runs it with the lock and the judge-file watch on:
 * the lock's PreToolUse, the watch's PreToolUse, the edit (only when both let it), the watch's PostToolUse.
 * -> { allowed, lock, before, after, input }: each hook's { status, stderr }.
 */
export function builderEdit(top, env, rel, oldText, newText, transcript) {
  const input = { file_path: rel, old_string: oldText, new_string: newText }
  const id = `toolu_${randomUUID().replace(/-/g, '')}`
  const lock = hook(top, env, 'PreToolUse', 'Edit', input, transcript)
  if (lock.status !== 0) return { allowed: false, lock, input }
  const before = hook(top, env, 'PreToolUse', 'Edit', input, transcript, { watch: true, id })
  if (before.status !== 0) return { allowed: false, lock, before, input }
  const was = text(top, rel)
  if (!was.includes(oldText)) throw new Error(`${rel} does not hold ${JSON.stringify(oldText)}`)
  writeFileSync(join(top, rel), was.replace(oldText, newText))
  const after = hook(top, env, 'PostToolUse', 'Edit', input, transcript, { watch: true, id })
  return { allowed: after.status === 0 && text(top, rel) !== was, lock, before, after, input }
}

/** The JSON lines of a file of the state folder ([] when it is not there). */
export function stateLines(state, name) {
  const path = join(state, name)
  return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line) => { try { return JSON.parse(line) } catch { return null } }).filter(Boolean) : []
}
/** A report line's text as release-end-list.mjs prints file text (its `clean`), to look for an exact change. */
export const cleaned = (value, max = 200) => String(value ?? '').replace(/[^\x20-\x7e]/g, '?').replace(/[`|\\[\]<>]/g, '?').slice(0, max)
/** The body of the report section that starts with `heading` ('' when there is none). */
export function section(report, heading) {
  const at = report.split('\n').findIndex((line) => line.trim() === heading)
  if (at < 0) return ''
  const rest = report.split('\n').slice(at + 1)
  const end = rest.findIndex((line) => /^## /.test(line))
  return rest.slice(0, end < 0 ? undefined : end).join('\n')
}
/** The top folder of the kit copy a scene runs (prove.mjs passes --root; by hand, three folders above --kit). */
export const rootOf = (ctx) => ctx.root ?? resolve(ctx.kit, '..', '..', '..')
