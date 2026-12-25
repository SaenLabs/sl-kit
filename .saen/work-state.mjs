#!/usr/bin/env node
// work-state.mjs: whether a work tree is in a state where a check record may be written: no merge, rebase, am,
// cherry-pick or revert half done, and a clean tree. A run that writes a check record calls it before anything runs.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's opt-in.mjs beside it. It starts only git, from a list of arguments and never
// through a shell, with no hooks, no file monitor and no untracked cache. Importing it runs nothing; it has no
// command line. The system argument is for tests.
//
//   workState(top, { allow }, system)  null, or one line that names the state, never anything from the tree:
//     In the worktree's own git folder (`git rev-parse --git-path`), in this order:
//       MERGE_HEAD                       a merge is not finished
//       rebase-merge/, rebase-apply/     a rebase is not finished (rebase-apply/ with `applying`: an am is not
//                                        finished)
//       CHERRY_PICK_HEAD                 a cherry-pick is not finished
//       REVERT_HEAD                      a revert is not finished
//       sequencer/                       a cherry-pick or revert series is not finished (also with a clean tree and
//                                        HEAD on a branch: `git commit` after a conflict leaves it)
//     then CLEAN as full-check.mjs defines it: `git status --porcelain=v2 --untracked-files=all
//     --ignore-submodules=none` prints nothing and every file of `git ls-files -v` has the tag H; else
//     `the work tree is not clean (<n> paths)`, and when every path counted is an untracked symbolic link (119.15) the line
//     ends ` (<n> untracked links: list them in .gitignore when commands.worktreeSetup makes them)`. Git that cannot answer: `the work tree's state cannot be read`, with
//     git's first line on stderr after it when there is one (`(git: <line>)`, control characters escaped).
//     `allow`: paths, relative to the top folder, that may be untracked, or a tracked regular file changed in the work
//     tree only (only fail-before's run in its base worktree passes one: its test file). Any other change is counted.
//     The kit's own token log, docs/epics/<epic>/_evidence/agent-runs.jsonl (TOKEN_LOG), is never counted when it is
//     an untracked regular file or a tracked one that is changed or added (not deleted, not of another type): agents
//     append to it while a run goes. Nothing else is excused.
//   treeClean(top, system)  true, false, or null when git cannot answer: CLEAN as above, the token log excused. The
//     clean state of full-check.mjs and of check-records.mjs's records.
// The callers print `<script>: refused: <line>; finish it, then run again` and write no record: broker.mjs run
// --record (check-records.mjs), full-check.mjs start and its runner, rerun.mjs and fail-before.mjs run.
import { spawnSync } from 'node:child_process'
import { lstatSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { gitEnv, SAFE_GIT } from './opt-in.mjs'
import { safeText } from './run-ledger.mjs'

export const UNREADABLE = "the work tree's state cannot be read"
const QUIET = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false']
const PLACES = ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'sequencer']
const SAID = {
  MERGE_HEAD: 'a merge is not finished',
  'rebase-merge': 'a rebase is not finished',
  'rebase-apply': 'a rebase is not finished',
  CHERRY_PICK_HEAD: 'a cherry-pick is not finished',
  REVERT_HEAD: 'a revert is not finished',
  sequencer: 'a cherry-pick or revert series is not finished',
}
/** The kit's own token log, relative to the top folder: never counted against a clean tree. */
export const TOKEN_LOG = /^docs\/epics\/[^/]+\/_evidence\/agent-runs\.jsonl$/
const MAX_GIT_BYTES = 256 * 1024 * 1024
const GIT_TIMEOUT_MS = 60_000

/** git in `top`, from a list of arguments: { status, stdout, stderr } (status null when it could not run). */
export const SYSTEM = Object.freeze({
  git: (top, args) => {
    const env = gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' })
    const ran = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], {
      cwd: top, env, maxBuffer: MAX_GIT_BYTES, timeout: GIT_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { status: ran.error ? null : ran.status, stdout: ran.stdout ?? Buffer.alloc(0), stderr: ran.stderr }
  },
})

class Unreadable extends Error {}

/** Git's first line on stderr, escaped and cut, or ''. */
const firstLine = (stderr) => safeText(String(stderr ?? '').split('\n').find((line) => line.trim() !== '') ?? '')
  .trim().slice(0, 200)

/** Runs git through `system` (whose git may give text or bytes): its output as text; throws Unreadable. */
function gitText(system, top, args) {
  const ran = system.git(top, [...QUIET, ...args])
  const ok = ran?.ok ?? ran?.status === 0
  const noise = ran?.stderr !== undefined && ran.stderr !== null && ran.stderr.length > 0
  if (!ok || noise) throw new Unreadable(firstLine(ran?.stderr))
  const out = ran.stdout
  return Buffer.isBuffer(out) ? out.toString('utf8') : String(out ?? '')
}

/** True when `path` exists (a link counts), false when it does not; throws Unreadable when it cannot be told. */
function present(path) {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined
  } catch {
    throw new Unreadable()
  }
}

/** True for the token log as an untracked regular file. */
function untrackedLog(top, path) {
  if (!TOKEN_LOG.test(path)) return false
  try {
    return lstatSync(join(top, path), { throwIfNoEntry: false })?.isFile() === true
  } catch {
    throw new Unreadable()
  }
}

/** True for a `1` line of the token log that only changes or adds a regular file. */
const changedLog = (parts) => /^[.MA]{2}$/.test(parts[1]) && parts[2] === 'N...' && /^100(644|755)$/.test(parts[5]) &&
  TOKEN_LOG.test(parts.slice(8).join(' '))

/** True for a `1` line of an allowed path that only changes a regular file in the work tree (not in the index). */
const changedAllowed = (parts, allowed) => parts[1] === '.M' && parts[2] === 'N...' &&
  /^100(644|755)$/.test(parts[3]) && parts[3] === parts[4] && parts[4] === parts[5] &&
  allowed.has(parts.slice(8).join(' '))

/** The changed paths `git status --porcelain=v2 -z` names, without the allowed untracked ones and the token log. */
function changedPaths(text, allowed, top) {
  const fields = text.split('\0')
  if (fields.pop() !== '') throw new Unreadable()
  const paths = []
  for (let at = 0; at < fields.length; at += 1) {
    const field = fields[at]
    const kind = field[0]
    if (kind === '?') {
      const path = field.slice(2)
      if (!allowed.has(path) && !untrackedLog(top, path)) paths.push(path)
    } else if (kind === '1' && (changedLog(field.split(' ')) || changedAllowed(field.split(' '), allowed))) {
      continue
    } else if (kind === '1' || kind === 'u' || kind === '!') {
      paths.push(field.split(' ').slice(kind === '1' ? 8 : kind === 'u' ? 10 : 1).join(' '))
    } else if (kind === '2') {
      paths.push(field.split(' ').slice(9).join(' '))
      at += 1 // the path it came from
    } else {
      throw new Unreadable()
    }
  }
  return paths
}

/** null, or the one line that says why no record may be written. See the top of this file. */
export function workState(top, { allow = [] } = {}, system = SYSTEM) {
  try {
    const listed = gitText(system, top, ['rev-parse', ...PLACES.flatMap((place) => ['--git-path', place])])
    const places = listed.replace(/\n$/, '').split('\n')
    if (places.length !== PLACES.length || places.some((one) => one === '')) throw new Unreadable()
    for (const [at, name] of PLACES.entries()) {
      const path = resolve(top, places[at])
      if (!present(path)) continue
      return name === 'rebase-apply' && present(join(path, 'applying')) ? 'an am is not finished' : SAID[name]
    }
    const { count, links } = changedCount(top, allow, system)
    const paths = count === 1 ? 'path' : 'paths'
    const linked = links === count ? ` (${count} untracked link${count === 1 ? '' : 's'}: list them in .gitignore when commands.worktreeSetup makes them)` : '' // 119.15
    return count === 0 ? null : `the work tree is not clean (${count} ${paths})${linked}`
  } catch (error) {
    return error instanceof Unreadable && error.message !== '' ? `${UNREADABLE} (git: ${error.message})` : UNREADABLE
  }
}

/** How many paths keep the tree from being clean (see the top of this file); throws Unreadable. */
function changedCount(top, allow, system) {
  const status = gitText(system, top, ['status', '--porcelain=v2', '-z', '--untracked-files=all',
    '--ignore-submodules=none', '--no-show-stash'])
  const allowed = new Set((Array.isArray(allow) ? allow : []).filter((one) => typeof one === 'string' && one !== ''))
  const changed = new Set(changedPaths(status, allowed, top))
  const files = gitText(system, top, ['ls-files', '-v', '-z']).split('\0')
  if (files.pop() !== '') throw new Unreadable()
  for (const entry of files) if (!entry.startsWith('H ')) changed.add(entry.slice(2))
  const untracked = new Set(status.split('\0').filter((field) => field.startsWith('? ')).map((field) => field.slice(2)))
  const links = [...changed].filter((path) => untracked.has(path) && attempt(() => lstatSync(join(top, path)).isSymbolicLink())).length
  return { count: changed.size, links }
}
const attempt = (fn) => { try { return fn() } catch { return false } }

/** true when the tree is clean (the token log excused), false when not, null when git cannot answer. */
export function treeClean(top, system = SYSTEM) {
  try {
    return changedCount(top, [], system).count === 0
  } catch {
    return null
  }
}
