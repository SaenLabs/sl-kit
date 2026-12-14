import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { PreconditionError, UsageError } from '../lib/errors.mjs'
import { checkRepo, renderCheck } from '../process/check.mjs'
import { findRepoRoot, loadProcessConfig, syncBlockers } from '../process/config.mjs'
import { assertKitFiles, hasLayer, loadKit } from '../process/kit.mjs'
import { readLock } from '../process/lock.mjs'
import { applySync, downgradeRefusal, formatOp, lockChangeLine, planSync } from '../process/sync.mjs'
import { statusRepos } from '../process/status.mjs'
import { safeLines, safeText } from '../process/text.mjs'

// `saenlabs-kit sync | check | status`.
// Exit codes: 0 clean · 1 drift, a refusal, or a missing file or key (returned, or
// a PreconditionError) · 2 an unknown flag or subcommand, or a broken kit
// (UsageError). The kit ships inside the package at kit/; `--kit` points sync at
// another kit folder, for example a checkout of this repo's kit/.
//
// deps (tests): cwd, where relative paths and the repo search start (default
// process.cwd()); kitDir, the bundled kit folder (default kit/ of this package);
// out, where each output line goes (default console.log); home, the home folder
// whose ~/.claude/settings.json the hook line reads (default the user record's).

const PROCESS_HELP = `saenlabs-kit — the shared process kit

Usage:
  saenlabs-kit sync [--kit <dir>] [--dry-run] [--force]
  saenlabs-kit check [--allow-version-mismatch]
  saenlabs-kit status [--repos <dir>…]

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
  let dryRun = false
  let force = false
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i]
    if (t === '--kit') {
      kitFlag = argv[++i]
      if (kitFlag === undefined || kitFlag.startsWith('--')) throw new UsageError('error: --kit requires a folder')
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
  const kit = loadKit(kitFlag !== undefined ? resolve(cwd, kitFlag) : (deps.kitDir ?? defaultKitDir()))
  assertKitFiles(kit)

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
