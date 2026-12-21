import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { PreconditionError, UsageError } from '../lib/errors.mjs'
import { checkRepo, renderCheck } from '../process/check.mjs'
import { findRepoRoot, loadProcessConfig, syncBlockers } from '../process/config.mjs'
import { assertKitFiles, hasLayer, loadKit } from '../process/kit.mjs'
import { readLock } from '../process/lock.mjs'
import { applySync, downgradeRefusal, formatOp, lockChangeLine, planSync, tarballKit, tarballRefusal } from '../process/sync.mjs'
import { statusRepos } from '../process/status.mjs'
import { safeLines, safeText } from '../process/text.mjs'

// `saenlabs-kit sync | check | status`, and `saenlabs-kit set` (setCommand, below), the owner's one way to change
// an allowed setting in .saen/process.json.
// Exit codes: 0 clean · 1 drift, a refusal, or a missing file or key (returned, or
// a PreconditionError) · 2 an unknown flag or subcommand, or a broken kit
// (UsageError). The kit ships inside the package at kit/; `--kit` points sync at
// another kit folder, for example a checkout of this repo's kit/.
//
// deps (tests): cwd, where relative paths and the repo search start (default
// process.cwd()); kitDir, the bundled kit folder (default kit/ of this package);
// out, where each output line goes (default console.log); home, the home folder
// whose ~/.claude/settings.json the hook line reads (default the user record's).

/** The only keys `saenlabs-kit set` changes, each matched whole. */
export const SET_KEYS = Object.freeze([
  'watchman.enabled',
  'watchman.everyMin',
  'watchman.fix',
  'watchman.sessionIdleMinutes',
  'checks.batch',
])

const PROCESS_HELP = `saenlabs-kit — the shared process kit

Usage:
  saenlabs-kit sync [--kit <dir>] [--dry-run] [--force]
  saenlabs-kit sync --tarball <file.tgz> [--dry-run]
  saenlabs-kit check [--allow-version-mismatch]
  saenlabs-kit status [--repos <dir>…]
  saenlabs-kit set <key> <json value>

sync    Copy the kit layers named in .saen/process.json (minus "exclude") into
        this repo, remove the retired paths the kit put there, and write
        .saen/process-kit.lock.json. Refuses to overwrite a kit file edited
        locally (hash differs from the lock) unless --force, and names the file.
        Once the lock lists a layer, refuses to replace a file at one of its
        kit paths that the lock does not list (the repo's own) unless --force.
        Refuses a kit older than the lock's kitVersion: use a newer saenlabs-kit
        or --kit; --force downgrades the repo to the older kit. A retired
        path that differs from a kit path only by letter case is renamed in two
        steps, never deleted. Never removes or renames a file that equals,
        apart from letter case, a path the repo excludes or a kit path of a
        layer it does not take (a note says so), and refuses a kit path whose
        folder or file exists only in another letter case. Never writes or
        deletes through a symbolic link: a target, retired path or lock path
        that passes through one is refused, with or without --force.
        --dry-run prints the change list and writes nothing. A change to
        the lock alone (a new kitVersion) is listed and counted too.
        --kit <dir>  a kit folder, the one that holds kit.json (default: the kit
                     bundled with saenlabs-kit)
        --tarball <file.tgz>  the kit of a released tarball, read in memory
                     (only package/kit/); prints its sha256. Refused with --kit,
                     --force, no lock, or a kit not above the lock's. An agent's
                     adopt needs the owner's grant: .saen/adopt-grant.mjs
check   Exit 0 only when every locked file exists with the locked hash, the
        lock's layers equal the layers in .saen/process.json, every required
        key of .saen/process.json is present, and the lock's file list and
        hashes match the kit this saenlabs-kit carries. Fails, naming both
        versions, when the lock's kitVersion differs from that kit's: an older
        lock is brought up by sync; a newer lock needs a newer saenlabs-kit.
        --allow-version-mismatch  a differing kitVersion is a note: line, and
        the lock is not compared with the kit. A repo without saenlabs-kit
        runs the same check, without the kit comparison, with plain node:
        node .saen/process-kit-check.mjs
status  One line per repo: kit version, layers, excluded paths, drifted files
        (a kitVersion that differs from this saenlabs-kit's kit counts as drift).
        --repos <dir>…  the repo folders to report on (default: the current repo)

set     The owner, in a terminal: changes one setting in .saen/process.json.
        It shows the change as one line (<key>: <old> -> <new>) and writes
        only after a typed yes. The keys it takes: ${SET_KEYS.join(', ')}.
        The value is JSON (true, 15, "off") and must pass the kit's settings
        check. Refused inside a Claude Code session or without a terminal. A
        copy of the old file and one line per change (settings-changes.jsonl)
        are kept in the kit's state folder.

Exit codes: 0 clean · 1 drift, a refusal, or a missing file or key · 2 unknown
flag or subcommand, or a broken kit
`

export function defaultKitDir() {
  // The kit ships at the package root: <package>/kit/, two folders up from this file.
  return fileURLToPath(new URL('../../kit/', import.meta.url))
}

/**
 * The hook survey of the kit this package carries (kit/core/.saen/hooks.mjs), or why there is none: another
 * kit in kit/ (an older one, or a test's fixture kit) may not hold that file, and then only the sync's hooks line
 * says so. Loaded once, as the module loads: hooks.mjs has a top-level await, so require() cannot load it, and
 * processCommand stays synchronous for its callers.
 */
const HOOKS = await (async () => {
  const file = join(defaultKitDir(), 'core', '.saen', 'hooks.mjs')
  if (!existsSync(file)) return { why: 'the kit has no .saen/hooks.mjs' }
  try {
    return await import(pathToFileURL(file).href)
  } catch (e) {
    return { why: `the kit's .saen/hooks.mjs cannot be loaded: ${e instanceof Error ? e.message : String(e)}` }
  }
})()

/** The settings advice of the kit this package carries (kit/core/.saen/settings-advice.mjs), or null without it. */
const ADVICE = await (async () => {
  const file = join(defaultKitDir(), 'core', '.saen', 'settings-advice.mjs')
  if (!existsSync(file)) return null
  try {
    return await import(pathToFileURL(file).href)
  } catch {
    return null
  }
})()

export function processCommand(argv, deps = {}) {
  const rawOut = deps.out ?? ((l) => console.log(l))
  // Every line may carry text from a repo's files (paths, layer names, versions,
  // exclude reasons): control characters are printed as visible escapes.
  const out = (l) => rawOut(safeText(l))
  const [sub, ...rest] = argv
  if (!sub || sub === '--help' || sub === '-h' || sub === 'help') {
    rawOut(PROCESS_HELP)
    return 0
  }
  try {
    if (sub === 'sync') return runSync(rest, deps, out)
    if (sub === 'check') return runCheck(rest, deps, out)
    if (sub === 'status') return runStatus(rest, deps, out)
    throw new UsageError(`error: unknown \`saenlabs-kit\` subcommand "${safeText(sub)}" (try: saenlabs-kit --help)`)
  } catch (e) {
    // the message goes to the terminal too; its own lines stay lines
    if (e instanceof Error) e.message = safeLines(e.message)
    throw e
  }
}

/**
 * The kit `check` and `status` compare a repo with: the one bundled with this CLI
 * (or the one a test injects). A kit that cannot be loaded, or that lists a file
 * it does not hold, is a broken kit: exit 2, as the help says, rather than a
 * `note:` line and a pass without the kit comparisons.
 */
function loadCarriedKit(dir) {
  try {
    const kit = loadKit(dir)
    assertKitFiles(kit)
    return kit
  } catch (e) {
    const why = e instanceof Error ? e.message.replace(/^error: /, '') : String(e)
    throw new UsageError(`error: the process kit this saenlabs-kit carries cannot be used (${why}); reinstall saenlabs-kit`)
  }
}

function runSync(argv, deps, out) {
  let kitFlag
  let tarballFlag
  let dryRun = false
  let force = false
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i]
    if (t === '--kit') {
      kitFlag = argv[++i]
      if (kitFlag === undefined || kitFlag.startsWith('--')) throw new UsageError('error: --kit requires a folder')
    } else if (t === '--tarball') {
      tarballFlag = argv[++i]
      if (tarballFlag === undefined || tarballFlag.startsWith('--')) throw new UsageError('error: --tarball requires a file')
    } else if (t === '--dry-run') {
      dryRun = true
    } else if (t === '--force') {
      force = true
    } else if (t.startsWith('--')) {
      throw new UsageError(`error: unknown flag "${t}" (try: saenlabs-kit --help)`)
    } else {
      throw new UsageError(`error: unexpected argument "${t}" (try: saenlabs-kit --help)`)
    }
  }
  const cwd = deps.cwd ?? process.cwd()
  const stop = (line) => (out(line), out(dryRun ? 'dry run: nothing written' : 'nothing written'), 1)
  // an adopt (story 118.11) takes the tarball's bytes only, and never writes over a local edit
  if (tarballFlag !== undefined && (kitFlag !== undefined || force)) {
    return stop(`refused: --tarball takes no ${kitFlag !== undefined ? '--kit' : '--force'}: the kit is the tarball's, and an adopt never writes over a local edit`)
  }
  const tarball = tarballFlag === undefined ? null : tarballKit(resolve(cwd, tarballFlag))
  if (tarball?.why !== undefined) return stop(`refused: the tarball ${tarballFlag} ${tarball.why}`)
  const kit = tarball?.kit ?? loadKit(kitFlag !== undefined ? resolve(cwd, kitFlag) : (deps.kitDir ?? defaultKitDir()))
  if (tarball === null) assertKitFiles(kit)

  const root = findRepoRoot(cwd)
  const config = loadProcessConfig(root)
  // sync needs the layers, a valid exclude list and, when it is there, a schemaVersion it
  // understands; `check` is what enforces the rest of the settings rules
  const blockers = syncBlockers(config)
  if (blockers.length > 0 || config.layers === null) {
    throw new PreconditionError(blockers.map((p) => safeText(p.line)).join('\n'))
  }
  for (const layer of config.layers) {
    if (!hasLayer(kit, layer)) {
      throw new UsageError(
        `error: layer "${safeText(layer)}" in .saen/process.json is not in kit.json (the kit has: ${Object.keys(kit.layers).join(', ')})`,
      )
    }
  }
  const lockRead = readLock(root)
  if (lockRead.state === 'invalid') {
    throw new PreconditionError(
      `refused: .saen/process-kit.lock.json is not valid (${lockRead.reason}); delete it to adopt the kit again`,
    )
  }

  const up = tarball === null ? null : tarballRefusal(kit, lockRead.state === 'ok' ? lockRead.lock : null)
  if (up !== null) return stop(up)
  if (tarball !== null) out(`tarball ${tarballFlag}: sha256 ${tarball.sha}, kit ${kit.kitVersion}`)
  const downgrade = downgradeRefusal(kit, lockRead.state === 'ok' ? lockRead.lock : null, force)
  if (downgrade !== null) {
    // nothing else is planned: every line would compare the repo with the wrong kit
    out(downgrade)
    out(dryRun ? 'dry run: nothing written' : 'nothing written')
    return 1
  }

  const lock = lockRead.state === 'ok' ? lockRead.lock : null
  const lockRaw = lockRead.state === 'ok' ? lockRead.raw : null
  const plan = planSync(root, kit, { layers: config.layers, exclude: config.exclude }, lock, force)
  const refused = plan.refusals.length > 0
  if (refused && !dryRun) {
    for (const n of plan.notes) out(n)
    for (const r of plan.refusals) out(r)
    out('nothing written')
    return 1
  }
  // the lock is a change of its own: a kit that differs only in kitVersion changes no file
  const lockLine = lockChangeLine(plan.lock, lock, lockRaw)
  const changes = plan.ops.length + (lockLine === null ? 0 : 1)
  for (const op of plan.ops) out(formatOp(op))
  // a refused run writes no lock, so it does not say it would
  if (lockLine !== null && !refused) out(lockLine)
  for (const n of plan.notes) out(n)
  if (refused) {
    for (const r of plan.refusals) out(r)
    out('dry run: nothing written')
    return 1
  }
  if (dryRun) {
    out(`${changes} would change (dry run, nothing written)`)
    return 0
  }
  applySync(root, plan, lockRaw)
  out(`${changes} changed`)
  hookLine(root, deps, out)
  if (ADVICE !== null) for (const l of ADVICE.settingsAdvice(root)) out(l)
  return 0
}

/**
 * One line when the kit's hook entries are missing from the Claude settings
 * (.saen/hooks.mjs). The sync reads those files and never writes them; the line
 * leaves the exit code as it is.
 */
function hookLine(root, deps, out) {
  if (HOOKS.why !== undefined) return out(`hooks: not checked (${HOOKS.why})`)
  const got = HOOKS.missingHooks(root, { ...HOOKS.SYSTEM, home: deps.home ?? HOOKS.SYSTEM.home })
  if (got.why !== undefined) out(`hooks: not checked (${got.why}); run node .saen/hooks.mjs check`)
  else if (got.missing.length > 0) out(`hooks: ${got.missing.length} entries missing; run node .saen/hooks.mjs check`)
}

function runCheck(argv, deps, out) {
  let allowVersionMismatch = false
  for (const t of argv) {
    if (t === '--allow-version-mismatch') {
      allowVersionMismatch = true
    } else {
      throw new UsageError(
        t.startsWith('--')
          ? `error: unknown flag "${t}" (try: saenlabs-kit --help)`
          : `error: unexpected argument "${t}" (try: saenlabs-kit --help)`,
      )
    }
  }
  const cwd = deps.cwd ?? process.cwd()
  const kit = loadCarriedKit(deps.kitDir ?? defaultKitDir())
  return renderCheck(checkRepo(findRepoRoot(cwd), kit, '', { allowVersionMismatch }), out)
}

function runStatus(argv, deps, out) {
  const cwd = deps.cwd ?? process.cwd()
  let dirs
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i]
    if (t === '--repos') {
      dirs = dirs ?? []
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) dirs.push(argv[++i])
      if (dirs.length === 0) throw new UsageError('error: --repos requires at least one folder')
    } else if (t.startsWith('--')) {
      throw new UsageError(`error: unknown flag "${t}" (try: saenlabs-kit --help)`)
    } else {
      throw new UsageError(`error: unexpected argument "${t}" (try: saenlabs-kit --help)`)
    }
  }
  const repos =
    dirs !== undefined
      ? dirs.map((d) => ({ label: d, root: resolve(cwd, d) }))
      : (() => {
          const root = findRepoRoot(cwd)
          return [{ label: root === resolve(cwd) ? '.' : root, root }]
        })()
  return statusRepos(repos, loadCarriedKit(deps.kitDir ?? defaultKitDir()), out)
}

// ── saenlabs-kit set ─────────────────────────────────────────────────────────
//
// `saenlabs-kit set <key> <json value>` (kit 1.8.8): the owner changes one setting of SET_KEYS in
// .saen/process.json, a file the agent lock keeps from agents. Modelled on `node .saen/hooks.mjs add`. Refused, exit
// 1 and nothing written: inside a Claude Code session (CLAUDECODE or CLAUDE_CODE_SESSION_ID set); stdin or stdout not
// a terminal; a key not in SET_KEYS (matched whole); a value that is not JSON or that the kit's settings check
// (opt-in.mjs, run on the changed file in a scratch repo) refuses; no repo (.saen/process.json) found; a process.json
// or .saen that is a link, a process.json that is not a regular file, another user's, over 1 MiB, or not a JSON
// object; no git user.name; a state folder that cannot be used; any answer but `yes`. After `yes` the file is read
// again and refused if it changed since it was shown; the old file is copied to <state folder>/settings-copies/; the
// new text (only that key changed, with the file's indent, line ends and last line break) goes to a temporary file
// in .saen with the old mode; one line { time, user, key, old, new } is appended to <state folder>/
// settings-changes.jsonl (no line, no change: the temporary file is removed); then it is renamed over the old one.
// Exit 2: a usage error (not exactly a key and a value). There is no flag that skips the question.
//
// deps (tests): cwd, out, env(name), terminal(), ask(prompt), user(root), now (ms), stateSystem (run-ledger's).

const SET_USAGE = 'usage: saenlabs-kit set <key> <json value>   (the owner, in a terminal; keys: ' +
  `${SET_KEYS.join(', ')})`
const SET_MAX_BYTES = 1024 * 1024
const SETTINGS_FILE = join('.saen', 'process.json')

const SET_SYSTEM = {
  env: (name) => process.env[name],
  terminal: () => process.stdin.isTTY === true && process.stdout.isTTY === true,
  ask: (prompt) => new Promise((done) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    let answered = false
    rl.question(prompt, (answer) => { answered = true; done(answer); rl.close() })
    rl.on('close', () => { if (!answered) done('') })
  }),
  user: (root) => {
    const r = spawnSync('git', ['config', 'user.name'], { cwd: root, encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] })
    return r.status === 0 ? r.stdout.trim() : ''
  },
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const shown = (v) => (v === undefined ? '(not set)' : JSON.stringify(v))

/** The settings file's bytes, value and stat, or { why }. Never follows a link. */
function readSettingsFile(root, uid) {
  const folder = lstatSync(join(root, '.saen'), { throwIfNoEntry: false })
  const path = join(root, SETTINGS_FILE)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (folder === undefined || stat === undefined) {
    return { why: `no repo found: no ${SETTINGS_FILE} in this folder or any folder above it` }
  }
  if (folder.isSymbolicLink()) return { why: `${SETTINGS_FILE} is behind a symbolic link (.saen is a link)` }
  if (stat.isSymbolicLink()) return { why: `${SETTINGS_FILE} is a symbolic link` }
  if (!stat.isFile()) return { why: `${SETTINGS_FILE} is not a regular file` }
  if (uid >= 0 && stat.uid !== uid) return { why: `${SETTINGS_FILE} belongs to another user` }
  if (stat.size > SET_MAX_BYTES) return { why: `${SETTINGS_FILE} is over 1 MiB` }
  const bytes = readFileSync(path)
  let value
  try {
    // ignoreBOM keeps a byte order mark, so JSON.parse refuses it, as the kit's settings check does
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
  } catch {
    return { why: `${SETTINGS_FILE} is not JSON` }
  }
  if (!isPlainObject(value)) return { why: `${SETTINGS_FILE} is not a JSON object` }
  return { path, bytes, value, stat }
}

/** The new text: the old file with one key set, in the old file's indent, line ends and last line break. */
function changedText(text, value, group, leaf, next) {
  const copy = { ...value, [group]: { ...(isPlainObject(value[group]) ? value[group] : {}), [leaf]: next } }
  const indent = /^\{\r?\n([ \t]+)\S/.exec(text)?.[1] ?? (/\n/.test(text.trim()) ? 2 : 0)
  let out = JSON.stringify(copy, null, indent)
  if (text.includes('\r\n')) out = out.replace(/\n/g, '\r\n')
  if (/\r?\n$/.test(text)) out += text.endsWith('\r\n') ? '\r\n' : '\n'
  return out
}

/** The kit's own settings check (opt-in.mjs) on `text`, in a scratch repo: its error lines, empty when good. */
async function settingsErrors(text) {
  const { readWorkTreeSettings } = await import('../../kit/core/.saen/opt-in.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'saenlabs-kit-set-'))
  try {
    const init = spawnSync('git', ['init', '-q', dir], { stdio: 'ignore', timeout: 10_000 })
    if (init.status !== 0) return ['the settings check cannot run (git init failed)']
    mkdirSync(join(dir, '.saen'))
    writeFileSync(join(dir, SETTINGS_FILE), text)
    const got = readWorkTreeSettings(dir)
    return got.ok ? [] : got.errors
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** `saenlabs-kit set <key> <json value>`. See the top of this part. Returns the exit code. */
export async function setCommand(argv, deps = {}) {
  const sys = { ...SET_SYSTEM, ...deps }
  const out = (line) => (deps.out ?? ((l) => console.log(l)))(safeText(line))
  const refuse = (why) => (out(`set: refused: ${why}; nothing written`), 1)
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) return (out(SET_USAGE), 0)
  if (argv.length !== 2) return (out(SET_USAGE), 2)
  if (sys.env('CLAUDECODE') !== undefined || sys.env('CLAUDE_CODE_SESSION_ID') !== undefined) {
    return refuse('set is for the owner in a terminal, not a Claude Code session')
  }
  if (!sys.terminal()) return refuse('set needs a terminal to ask the owner')
  const [key, raw] = argv
  if (!SET_KEYS.includes(key)) return refuse(`${key} is not a key set can change (it takes: ${SET_KEYS.join(', ')})`)
  let next
  try {
    next = JSON.parse(raw)
  } catch {
    return refuse(`${key}: the value ${raw} is not JSON (write true, 15 or "off")`)
  }
  const root = findRepoRoot(deps.cwd ?? process.cwd())
  const ledger = await import('../../kit/core/.saen/run-ledger.mjs')
  const stateSystem = deps.stateSystem ?? ledger.SYSTEM
  const file = readSettingsFile(root, stateSystem.uid)
  if (file.why !== undefined) return refuse(file.why)
  const [group, leaf] = key.split('.')
  const old = isPlainObject(file.value[group]) && Object.hasOwn(file.value[group], leaf) ? file.value[group][leaf] : undefined
  if (old !== undefined && JSON.stringify(old) === JSON.stringify(next)) {
    out(`set: ${key} is already ${shown(next)}; nothing to change`)
    return 0
  }
  const text = changedText(file.bytes.toString('utf8'), file.value, group, leaf, next)
  const errors = await settingsErrors(text)
  if (errors.length > 0) return refuse(`${key}: ${shown(next)} fails the kit's settings check: ${errors.join('; ')}`)
  const user = String(sys.user(root) ?? '')
  if (!/^[^\0-\x1f\x7f]{1,200}$/.test(user)) return refuse('git user.name is not set (it is written to the change log)')
  let state
  try {
    state = ledger.openState(stateSystem)
  } catch (error) {
    return refuse(`the state folder cannot be used (${error?.message ?? error})`)
  }

  out(`set: ${key}: ${shown(old)} -> ${shown(next)}   (${SETTINGS_FILE})`)
  const answer = String((await sys.ask('set: type yes to write this change: ')) ?? '').trim()
  if (answer !== 'yes') return refuse('the answer was not yes')

  const now = readSettingsFile(root, stateSystem.uid)
  if (now.why !== undefined) return refuse(now.why)
  if (Buffer.compare(now.bytes, file.bytes) !== 0) return refuse(`${SETTINGS_FILE} changed after it was shown`)
  const time = new Date(deps.now ?? Date.now()).toISOString()
  const name = `settings-copies/${time.replace(/[-:.]/g, '')}-process-${randomUUID().slice(0, 8)}.json`
  try {
    if (!ledger.saveOnce(state, name, file.bytes)) return refuse('the copy of the old file could not be made')
  } catch (error) {
    return refuse(`the copy of the old file could not be made (${error?.message ?? error})`)
  }
  out(`set: copy of ${SETTINGS_FILE}: ${join(state.path, name)}`)
  const mode = file.stat.mode & 0o7777
  const temp = join(root, '.saen', `.process.json.${randomUUID()}.tmp`)
  try {
    writeFileSync(temp, text, { flag: 'wx', mode })
    chmodSync(temp, mode)
  } catch (error) {
    try { unlinkSync(temp) } catch { /* not made */ }
    return refuse(`${SETTINGS_FILE} could not be written (${error?.message ?? error})`)
  }
  try {
    ledger.appendLine(state, 'settings-changes.jsonl', { time, user, key, old: old ?? null, new: next })
  } catch (error) {
    try { unlinkSync(temp) } catch { /* gone already */ }
    return refuse(`the change could not be logged (${error?.message ?? error})`)
  }
  try {
    renameSync(temp, join(root, SETTINGS_FILE))
  } catch (error) {
    try { unlinkSync(temp) } catch { /* gone already */ }
    out(`set: ${SETTINGS_FILE} could not be written (${error?.message ?? error}); the log line in ` +
      `${join(state.path, 'settings-changes.jsonl')} names a change that was not made`)
    return 1
  }
  out(`set: wrote ${SETTINGS_FILE}; logged in ${join(state.path, 'settings-changes.jsonl')}; commit it`)
  return 0
}
