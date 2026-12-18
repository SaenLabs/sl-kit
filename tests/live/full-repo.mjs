/**
 * full-repo.mjs — what proof rows 6 to 10 (kit 1.9.5, Epic 116) share: an epic branch in the scene's repo, the real
 * batch check's unit part, and real `full-check.mjs` runs (start, wait, the run folder's files), all through the kit
 * copy under test (`s.kit`) and the scene's own state folder. Nothing here is mocked: the full check takes its lease
 * from the real broker, reads the real load, CPUs and memory, and its runner is the real detached runner.
 *
 * The scene's repo (scene.mjs makeScene) has its settings committed on `main`. epicRepo() adds the epic folder and the
 * files a row needs on main, then checks out `feature/epic-12-x` (the default integrationBranch of epic 12-x). The
 * commands a row's settings name live in a tools folder outside the repo (tools()), so the tree stays clean.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { git, readText, runKit, say, temp } from './scene.mjs'

export const EPIC = '12-x'
export const BRANCH = `feature/epic-${EPIC}`
const json = (text) => { try { return JSON.parse(text) } catch { return null } }
const tail = (text, n = 6) => String(text ?? '').trim().split('\n').slice(-n).join(' | ')

/** A folder outside the repo for a row's scripts and what its commands write: { dir, out, file(name), write(name, text) }. */
export function tools() {
  const dir = temp('kit-live-tools-')
  const out = join(dir, 'out')
  mkdirSync(out)
  return { dir, out, file: (name) => join(out, name), write: (name, text) => (writeFileSync(join(dir, name), text, { mode: 0o755 }), join(dir, name)) }
}
/** Writes `text` at `rel` in the scene's repo. */
export function put(s, rel, text) {
  mkdirSync(dirname(join(s.dir, rel)), { recursive: true })
  writeFileSync(join(s.dir, rel), text)
}
/** Commits `files` (path -> text) and returns the new commit's full id. */
export function commit(s, message, files = {}) {
  for (const [rel, text] of Object.entries(files)) put(s, rel, text)
  git(s, 'add', '-A')
  git(s, 'commit', '-q', '--allow-empty', '-m', message)
  return git(s, 'rev-parse', 'HEAD').trim()
}
/** On main: the epic folder and `files`; then the epic branch, checked out. -> the base commit. */
export function epicRepo(s, files = {}) {
  const base = commit(s, 'base', { [`docs/epics/${EPIC}/README.md`]: '# Epic 12: the proof scene\n', ...files })
  git(s, 'checkout', '-q', '-b', BRANCH)
  return base
}

/** The real batch check (`batch-check.mjs --epic 12-x --parts <parts>`): { status, said }; `need` true throws unless green. */
export function batchCheck(s, args = ['--parts', 'units'], need = true) {
  const ran = runKit(s, 'batch-check.mjs', ['--epic', EPIC, ...args], 10 * 60_000)
  const said = `${ran.stdout ?? ''}${ran.stderr ?? ''}`
  say(`batch-check ${args.join(' ')}: exit ${ran.status}\n${said.trim()}`)
  if (need && ran.status !== 0) throw new Error(`batch-check ${args.join(' ')} exit ${ran.status}: ${tail(said, 3)}`)
  return { status: ran.status, said }
}
/** The unit part on HEAD, green, as the full check asks for it before it starts. */
export const units = (s) => batchCheck(s, ['--parts', 'units'])

/** `<state>/checks/<repo>/<run id>`, or null. */
export function runFolder(s, id) {
  const checks = join(s.state, 'checks')
  for (const repo of existsSync(checks) ? readdirSync(checks) : []) if (existsSync(join(checks, repo, id))) return join(checks, repo, id)
  return null
}
/** A file of a run's folder (`started`, `result`, `record`: JSON; `log`: the command's output), or null. */
export function runFile(s, id, name) {
  const folder = runFolder(s, id)
  const text = folder === null ? '' : readText(join(folder, name))
  return name === 'log' ? (text || null) : json(text.trim())
}

/**
 * `full-check.mjs start <args>` in the scene's repo, with `env` added to the scene's environment (an inherited value,
 * e.g. SAEN_MAP_DIR). -> { status, said, id, queued }. The run is stopped at the scene's end when it has no result.
 */
export function startFull(s, args = [], env = {}) {
  const ran = spawnSync(process.execPath, [join(s.kit, 'full-check.mjs'), 'start', ...args], { cwd: s.dir, env: { ...s.env, ...env }, encoding: 'utf8', timeout: 120_000 })
  const said = `${ran.stdout ?? ''}${ran.stderr ?? ''}`
  const got = /^(started|queued): (\S+)/m.exec(said)
  const id = got?.[2] ?? null
  say(`full-check start ${args.join(' ')}: exit ${ran.status}\n${said.trim()}`)
  if (id !== null) {
    if (s.fullRuns === undefined) (s.fullRuns = []), s.stops.push(() => stopFulls(s))
    s.fullRuns.push(id)
  }
  return { status: ran.status, said, id, queued: got?.[1] === 'queued' }
}
/** At the scene's end: every run of it with no result is stopped politely; each runner's group is noted for cleanup. */
function stopFulls(s) {
  for (const one of s.fullRuns) {
    const record = runFile(s, one, 'record')
    if (record?.runner?.group > 1) s.groups.add(record.runner.group) // the runner's own group, ours
    if (runFile(s, one, 'result') !== null) continue
    const stopped = runKit(s, 'full-check.mjs', ['stop', '--run', one], 60_000)
    say(`full-check.mjs stop --run ${one}: exit ${stopped.status} ${tail(stopped.stdout)}`)
  }
}
/** `full-check.mjs wait --run <id>` (at most `ms`): { status, said, result (the run's result file) }. */
export function waitFull(s, id, ms = 15 * 60_000) {
  const ran = runKit(s, 'full-check.mjs', ['wait', '--run', id], ms)
  const said = `${ran.stdout ?? ''}${ran.stderr ?? ''}`
  say(`full-check wait --run ${id}: exit ${ran.status}\n${said.trim()}`)
  return { status: ran.status, said, result: runFile(s, id, 'result') }
}
/** start, then wait: { start, status, said, result, started, log, id }; throws when it did not start. */
export function fullRun(s, args = [], env = {}) {
  const start = startFull(s, args, env)
  if (start.id === null) throw new Error(`full-check start exit ${start.status}: ${tail(start.said, 3)}`)
  const waited = waitFull(s, start.id)
  return { ...waited, start, id: start.id, started: runFile(s, start.id, 'started'), log: runFile(s, start.id, 'log') ?? '' }
}
/** The value a command printed as `<name>=<value>` in a run's log, or null. */
export const printed = (log, name) => new RegExp(`^${name}=(.*)$`, 'm').exec(log ?? '')?.[1] ?? null
/** Removes every file the tools' commands wrote. */
export const clearOut = (t) => { for (const name of readdirSync(t.out)) rmSync(join(t.out, name), { force: true }) }
/** The full-run records of the epic in the scene's store (check-records.mjs read, the copy's own). */
export async function fullRuns(s) {
  const records = await import(pathToFileURL(join(s.kit, 'check-records.mjs')).href)
  const system = { ...records.SYSTEM, stateDir: () => s.state, cwd: () => s.dir }
  return records.read({ epic: EPIC }, system).filter((one) => one.kind === 'full-run')
}
