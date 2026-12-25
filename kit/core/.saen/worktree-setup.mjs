#!/usr/bin/env node
// worktree-setup.mjs: sets up a linked worktree with the repo's commands.worktreeSetup, records that it did, and says
// whether a worktree is set up (story 119.15).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins and the
// kit's opt-in.mjs beside it. It starts git from a list of arguments, and /bin/bash only with the setup text.
//
//   node .saen/worktree-setup.mjs run [--story <XX.N>] [--port <1-65535>]
//
// THE RUN. The text is commands.worktreeSetup of the default refs' committed .saen/process.json (opt-in.mjs's default
// refs: origin/HEAD, origin/main, origin/master, else local main or master; the first that sets it, and refs that
// disagree are settings in error, exit 3), never HEAD's or the work tree's: a branch cannot change what sets up its
// worktree. {story} and {port} are filled from the options; a text that holds one whose option is missing is refused
// (exit 2), nothing run. It runs as `/bin/bash -c <text>`, no input, in the top folder, in a process group of its own,
// with scriptEnv's environment without GIT_* (no secret names, isSecretName), for at most 30 minutes; past that the group is stopped (SIGKILL). It starts no broker
// lease. Exit: the setup's own (a stop past the limit: 124); 0 with one line when no default ref sets the command.
//
// THE RECORD, written after the run in the worktree's own git folder (`git rev-parse --git-path saen-setup.json`, mode
// 0600, never a file of the work tree), and removed before it: { v: 1, time, command, manifests, exit }. command: the
// sha256 of the unfilled text; manifests: the sha256 over HEAD's blobs (git ls-tree and git cat-file, never the work
// tree) of every tracked file whose path fits merge-story.mjs MANIFESTS, .python-version or pyproject.toml, in path
// order; exit: the setup's exit code. Any process of this user can write it: it stops a slip, never a forgery (A2-L1).
//
// setupState(top) -> { state, why }:
//   off      no default ref sets commands.worktreeSetup (or their settings cannot be read); `top` is the main
//            worktree (its git folder is the common one); or `top` is a detached-HEAD worktree under the state folder
//            ($SAEN_STATE_DIR, else ~/.saen-kit), under a `saen-nightly` folder, or (links resolved) in a folder directly
//            under the OS temp folder whose name starts with a KIT_TEMP prefix (R33): the kit's own worktrees
//   set-up   the record's exit is 0, and its command and manifests equal the values at HEAD
//   stale    the record's command or manifests differ, or its exit is not 0
//   never    no record, or it is a link, not this user's, not a file, or not of the shape above
// setupRefusal(top) -> the one refusal line (SETUP_LINE), or null: only with checks.worktreeReady true on the default refs
// and the state never or stale. owed.mjs nodeCheck (batch-check.mjs, full-check.mjs, full-check-plan.mjs) and
// broker-builder.mjs call it.
//
// Exports: SYSTEM, SETUP_LINE, MANIFESTS, KIT_TEMP, isSecretName, scriptEnv, setupText, manifestsHash, setupState, setupRefusal, setupRun, main.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { gitEnv, openRepo, readDefaultChecks, SAFE_GIT } from './opt-in.mjs'

const NAME = 'worktree-setup'
const USAGE = `usage: node .saen/${NAME}.mjs run [--story <XX.N>] [--port <1-65535>]`
const FILE = '.saen/process.json'
const RECORD = 'saen-setup.json'
const LIMIT_MS = 30 * 60_000
const MAX_RECORD = 64 * 1024
const STORY = /^\d{1,4}\.\d{1,3}[a-z]?$/
const HEX = /^[0-9a-f]{64}$/
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g // eslint-disable-line no-control-regex
/** merge-story.mjs MANIFESTS, as written there (the test compares them), plus the Python files. */
export const MANIFESTS = /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-(lock|workspace)\.yaml|bun\.lockb|go\.(mod|sum)|turbo\.json|\.npmrc|\.nvmrc|\.node-version|\.yarnrc\.yml|\.tool-versions|requirements[^/]*\.txt|[^/]+\.lock)$/
/** The mkdtemp prefixes of rule-units.mjs and fail-before.mjs, whose worktrees sit in `<temp folder>/<prefix>XXXXXX/`.
 * Those scripts write them inline, with no constant to import; the test compares them with each script's mkdtemp call. */
export const KIT_TEMP = Object.freeze(['saen-rule-units-', 'saen-fail-before-'])
const PYTHON_FILES =/(^|\/)(\.python-version|pyproject\.toml)$/
export const SETUP_LINE = 'this worktree was never set up (or its package files changed since): node .saen/worktree-setup.mjs run, then run again. Nothing ran'
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const safe = (text) => String(text).replace(HIDDEN, '?').slice(0, 300)

/** A name that holds a secret by its shape (S-L7): *_TOKEN, *_KEY, *_SECRET, *PASSWORD (any case), ANTHROPIC_* and AWS_*.
 * The kit has no allow-list setting: a step that needs one reads it from its own file, not the kit's environment. */
export const isSecretName = (name) => /(?:_TOKEN|_KEY|_SECRET|PASSWORD)$/i.test(name) || /^(?:ANTHROPIC|AWS)_/i.test(name)
/** The caller's environment without the session and guard variables and (unless `tokens`) the secret names
 * (isSecretName), with SAEN_STATE_DIR: what drive.mjs gives its steps (drive-steps.mjs scriptEnvOf). The setup gets it
 * without GIT_* too. */
export const scriptEnv = (env, stateDir, tokens = false) => ({
  ...Object.fromEntries(Object.entries(env).filter(([n]) => !/^(CLAUDE|SAEN_GUARD|SAEN_LEASE|SAEN_DRIVE|SAEN_READY)/.test(n) &&
    (tokens || !isSecretName(n)))),
  ...(stateDir ? { SAEN_STATE_DIR: stateDir } : {}),
})
const gitless = (env) => Object.fromEntries(Object.entries(env).filter(([n]) => !n.startsWith('GIT_')))

export const SYSTEM = Object.freeze({
  env: () => process.env,
  uid: () => (process.getuid ? process.getuid() : -1),
  now: () => new Date(),
  home: () => userInfo().homedir,
  tmp: () => tmpdir(),
  git: (top, args, input) => {
    const env = gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' })
    const ran = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], { cwd: top, env, input, maxBuffer: 1 << 28, timeout: 60_000, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
    return { status: ran.error ? null : ran.status, stdout: ran.stdout ?? Buffer.alloc(0) }
  },
  /** /bin/bash -c text in its own group; past `timeout` the group is stopped. { code }: 124 when stopped. */
  run: (text, cwd, env, timeout, quiet) => {
    const ran = spawnSync('/bin/bash', ['-c', text], { cwd, env, timeout, detached: true, killSignal: 'SIGKILL', stdio: ['ignore', quiet ? 'ignore' : 'inherit', quiet ? 'ignore' : 'inherit'], maxBuffer: 1 << 26 })
    const late = ran.error?.code === 'ETIMEDOUT'
    if (late && ran.pid) attempt(() => process.kill(-ran.pid, 'SIGKILL'))
    return { code: late ? 124 : ran.error ? 127 : ran.status ?? 128 }
  },
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
})

const text = (system, top, args) => {
  const ran = system.git(top, args)
  return ran.status === 0 ? ran.stdout.toString('utf8') : null
}

/** The default refs' commits, as opt-in.mjs finds them. */
function refCommits(system, top) {
  const head = text(system, top, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'])?.trim()
  const resolved = (refs) => [...new Set(refs)].flatMap((ref) => {
    const sha = text(system, top, ['rev-parse', '--verify', '-q', `${ref}^{commit}`])?.trim()
    return sha && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(sha) ? [sha] : []
  })
  const remote = resolved([...(head && /^refs\/remotes\/origin\/\S+$/.test(head) ? [head] : []), 'refs/remotes/origin/main', 'refs/remotes/origin/master'])
  return remote.length > 0 ? remote : resolved(['refs/heads/main', 'refs/heads/master'])
}

/** commands.worktreeSetup of the default refs: { text } (null when none sets it) or { error }. */
export function setupText(top, system = SYSTEM) {
  const texts = new Set()
  for (const commit of refCommits(system, top)) {
    const blob = text(system, top, ['cat-file', 'blob', `${commit}:${FILE}`])
    if (blob === null) continue
    const value = attempt(() => JSON.parse(blob), {})?.commands?.worktreeSetup
    if (value === undefined) continue
    if (typeof value !== 'string' || value.trim() === '') return { error: "the default branch's commands.worktreeSetup is not a command" }
    texts.add(value)
  }
  if (texts.size > 1) return { error: 'commands.worktreeSetup: the default refs disagree' }
  return { text: [...texts][0] ?? null }
}

/** The sha256 over HEAD's manifest blobs (see THE RECORD), or null when git cannot say. */
export function manifestsHash(top, system = SYSTEM) {
  const listed = text(system, top, ['ls-tree', '-r', '-z', '--full-tree', 'HEAD'])
  if (listed === null) return null
  const entries = listed.split('\0').filter(Boolean).map((line) => {
    const tab = line.indexOf('\t')
    const [, type, oid] = line.slice(0, tab).split(' ')
    return { type, oid, path: line.slice(tab + 1) }
  }).filter(({ type, path }) => type === 'blob' && (MANIFESTS.test(path) || PYTHON_FILES.test(path)))
    .sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)))
  const hash = createHash('sha256')
  if (entries.length === 0) return hash.digest('hex')
  const ran = system.git(top, ['cat-file', '--batch'], `${entries.map((e) => e.oid).join('\n')}\n`)
  if (ran.status !== 0) return null
  let at = 0
  for (const { oid, path } of entries) {
    const end = ran.stdout.indexOf(10, at)
    const [got, type, size] = ran.stdout.subarray(at, end).toString('utf8').split(' ')
    if (got !== oid || type !== 'blob' || !/^\d+$/.test(size ?? '')) return null
    const bytes = ran.stdout.subarray(end + 1, end + 1 + Number(size))
    hash.update(`${path}\0${bytes.length}\0`).update(bytes)
    at = end + 2 + Number(size)
  }
  return hash.digest('hex')
}

/** The worktree's own git folder, the common one and the record's path (absolute), or null. */
function folders(system, top) {
  const said = text(system, top, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'])
  const [own, common] = said?.replace(/\n$/, '').split('\n') ?? []
  const path = text(system, top, ['rev-parse', '--git-path', RECORD])?.replace(/\n$/, '') // never --path-format=absolute: it follows a link there
  if (!own || !common || !path || ![own, common].every((p) => isAbsolute(p))) return null
  const real = (one) => attempt(() => realpathSync(one), resolve(one))
  return { own: real(own), common: real(common), record: resolve(top, path) }
}

const stateFolder = (system) => {
  const given = system.env().SAEN_STATE_DIR
  const path = given && isAbsolute(given) ? resolve(given) : join(system.home(), '.saen-kit')
  return attempt(() => realpathSync(path), path)
}
const under = (path, root) => path.startsWith(root.endsWith(sep) ? root : root + sep)

/** The record, or null when there is none of the right kind (see setupState: never). */
function readRecord(path, system) {
  let fd
  try {
    const seen = lstatSync(path, { throwIfNoEntry: false })
    if (!seen || !seen.isFile() || seen.uid !== system.uid() || seen.size > MAX_RECORD) return null
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    const st = fstatSync(fd)
    if (!st.isFile() || st.uid !== system.uid() || st.ino !== seen.ino) return null
    const value = JSON.parse(readFileSync(fd, 'utf8'))
    const keys = ['v', 'time', 'command', 'manifests', 'exit']
    const shaped = value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length &&
      keys.every((key) => Object.hasOwn(value, key)) && value.v === 1 && TIME.test(String(value.time)) &&
      HEX.test(String(value.command)) && HEX.test(String(value.manifests)) && Number.isInteger(value.exit)
    return shaped ? value : null
  } catch {
    return null
  } finally {
    if (fd !== undefined) attempt(() => closeSync(fd))
  }
}

/** { state, why }: off, set-up, stale or never. See the top of this file. */
export function setupState(top, system = SYSTEM) {
  const setup = setupText(top, system)
  if (setup.error) return { state: 'off', why: safe(setup.error) }
  if (setup.text === null) return { state: 'off', why: 'no default ref sets commands.worktreeSetup' }
  const where = folders(system, top)
  if (where === null) return { state: 'never', why: 'git cannot name the worktree\'s git folder' }
  if (where.own === where.common) return { state: 'off', why: 'the main worktree' }
  const detached = system.git(top, ['symbolic-ref', '-q', 'HEAD']).status !== 0
  const real = attempt(() => realpathSync(top), resolve(top))
  const temp = attempt(() => realpathSync(system.tmp()), resolve(system.tmp())) // R33: rule-units.mjs's and fail-before.mjs's folder
  const made = dirname(dirname(real)) === temp && KIT_TEMP.some((prefix) => basename(dirname(real)).startsWith(prefix))
  if (detached && (made || under(real, stateFolder(system)) || real.split(sep).slice(0, -1).includes('saen-nightly'))) return { state: 'off', why: 'a worktree of the kit\'s own' }
  const record = readRecord(where.record, system)
  if (record === null) return { state: 'never', why: 'no setup record' }
  if (record.exit !== 0) return { state: 'stale', why: `the last setup exited ${record.exit}` }
  if (record.command !== sha256(setup.text)) return { state: 'stale', why: 'commands.worktreeSetup changed since' }
  if (record.manifests !== manifestsHash(top, system)) return { state: 'stale', why: 'the package files changed since' }
  return { state: 'set-up', why: `set up ${record.time}` }
}

/** SETUP_LINE when checks.worktreeReady is true on the default refs and the worktree is never or stale; else null. */
export function setupRefusal(top, system = SYSTEM) {
  const read = attempt(() => readDefaultChecks(top), { error: 'unreadable' })
  if (read.error || read.checks.worktreeReady !== true) return null
  return ['never', 'stale'].includes(setupState(top, system).state) ? SETUP_LINE : null
}

/** Writes the record (0600) through a new file and a rename; false when it cannot. */
function writeRecord(path, value) {
  const temp = `${path}.${process.pid}.tmp`
  let fd
  try {
    rmSync(temp, { force: true })
    fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600)
    writeSync(fd, `${JSON.stringify(value)}\n`)
    closeSync(fd)
    fd = undefined
    renameSync(temp, path)
    return true
  } catch {
    if (fd !== undefined) attempt(() => closeSync(fd))
    attempt(() => rmSync(temp, { force: true }))
    return false
  }
}

/**
 * Runs the setup in `top` and writes the record: { code, line }. options: story, port (a number, or a function that
 * gives one, asked only when the text is set), env (default: scriptEnv of the system's), stateDir, quiet (no output).
 */
export function setupRun(top, { story, port, env, stateDir, quiet = false } = {}, system = SYSTEM) {
  const setup = setupText(top, system)
  if (setup.error) return { code: 3, line: `settings in error: ${safe(setup.error)}; nothing ran` }
  if (setup.text === null) return { code: 0, line: 'no default ref sets commands.worktreeSetup: nothing to set up' }
  const value = setup.text.includes('{port}') && typeof port === 'function' ? port() : port
  for (const [mark, option, given] of [['{story}', '--story <XX.N>', story], ['{port}', '--port <1-65535>', value]]) {
    if (setup.text.includes(mark) && (given === undefined || given === null)) return { code: 2, line: `commands.worktreeSetup holds ${mark}: give ${option}; nothing ran` }
  }
  const where = folders(system, top)
  if (where === null) return { code: 1, line: "git cannot name the worktree's git folder; nothing ran" }
  rmSync(where.record, { force: true }) // first: a killed setup leaves no record
  const filled = setup.text.replaceAll('{story}', String(story)).replaceAll('{port}', String(value))
  const { code } = system.run(filled, top, gitless(env ?? scriptEnv(system.env(), stateDir ?? system.env().SAEN_STATE_DIR)), LIMIT_MS, quiet)
  const manifests = manifestsHash(top, system)
  const record = { v: 1, time: system.now().toISOString(), command: sha256(setup.text), manifests: manifests ?? '0'.repeat(64), exit: code }
  if (!writeRecord(where.record, record)) return { code: code === 0 ? 1 : code, line: `the setup record cannot be written to ${where.record}` }
  if (code === 124) return { code, line: `commands.worktreeSetup ran past ${LIMIT_MS / 60_000} minutes: its process group was stopped` }
  return { code, line: code === 0 ? 'set up: the record is in the worktree\'s git folder' : `commands.worktreeSetup failed (exit ${code})` }
}

/** The command line: an exit code. */
export function main(args, system = SYSTEM) {
  const [verb, ...rest] = args
  const options = {}
  for (let i = 0; i < rest.length; i += 2) {
    const [key, value] = [rest[i], rest[i + 1]]
    if (key === '--story' && STORY.test(value ?? '') && options.story === undefined) options.story = value
    else if (key === '--port' && /^\d{1,5}$/.test(value ?? '') && Number(value) >= 1 && Number(value) <= 65535 && options.port === undefined) options.port = Number(value)
    else return (system.err(`${NAME}: ${USAGE}`), 2)
  }
  if (verb !== 'run') return (system.err(`${NAME}: ${USAGE}`), 2)
  const opened = openRepo(attempt(() => process.cwd(), '.'))
  if (!opened.ok) return (system.err(`${NAME}: ${opened.error}`), 1)
  const { code, line } = setupRun(opened.top, options, system)
  ;(code === 0 ? system.out : system.err)(`${NAME}: ${line}`)
  return code
}

/** How node started this script: 'file', 'text' (stdin, -e), or null when imported. */
function startedFrom() {
  try {
    const own = fileURLToPath(import.meta.url)
    if (/^\[eval\d+\]$/.test(basename(own))) return 'text'
    if (process.execArgv.some((option) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(option))) return null
    const arg = process.argv[1]
    return arg && realpathSync(arg) === realpathSync(own) ? 'file' : null
  } catch {
    return null
  }
}
if (startedFrom() === 'file') process.exitCode = main(process.argv.slice(2))
