#!/usr/bin/env node
// merge-story.mjs: one command for the merger's steps of one story: its checks, the merge, the checks of the merged
// commit and the ledger finish (kit 1.9.0).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Node built-ins and the kit's
// scripts beside it. It starts git and those scripts, without a shell (commands.worktreeSetup runs through /bin/bash).
// Importing it runs nothing.
//
//   node .saen/merge-story.mjs --epic <folder> --story <id> [--branch fix/<name>] [--reply <file>] [--accept "<reason>"]
//
// The story's branch is story/<id>-*. --branch (kit 1.9.2): a fix of a red batch check on a fix/<name> branch; the
// story's file on the integration branch has `**Fixes batch check**: <12 hex>`, no story/<id>-* branch is there, and
// every step below runs for it with the same records. Its merge's message names STORY-<id> first, so the readers find
// it. The batch step alone decides whether the line names a red check.
// Run it on the integration branch. The steps, in this order:
//   return      builder-return.mjs check of --reply (without --reply: "not checked")
//   batch       check-gate.mjs mergeGate, with checks.batch on (no line when off): builds overlap, merges wait. A
//               story of the next batch waits until the batch before it is green; a fix story does not wait; a story
//               cut before the newest green commit merges the integration branch in first, in its worktree
//   units       builder-return.mjs unitsCheck of the story tip, with its setting and exemptions (no line when off); a
//               missing record stops the run and prints the command that makes it
//   own-tests   with checks.ready on and the integration branch merged into the story (a merge on the story branch
//               with a later parent on the integration branch): an own-tests record of the story, exit 0, clean, that
//               covers the new tip (it, or one that only follows it with the epic's documents); nothing is carried over
//   screens     screen-collision.mjs none, only for a story whose Screens line says none
//   rule-units  rule-units.mjs units, only with commands.ruleUnits set
//   no-save     rule-units.mjs no-save
//   merge       git merge --no-ff of the story branch. Before it, merge-check.mjs clear (--next <id> for a story/
//               branch, 1.9.2): a block that names another story stops here. A conflict or a refused commit is
//               aborted, never resolved: it goes back to a builder.
//   readers     merge-check.mjs readers
//   clear       merge-check.mjs clear --next <id>: only a red story that shares a file with this merge blocks (a story/
//               or fix/ branch, 1.9.2). --accept goes to it, for the story of --story only. An accepted red
//               summary does not stop a later story; a newer red one does (--keep-accepted, here and at merge)
//   ledger      run-ledger.mjs finish, only with optIn.runLedger on
// Each step prints one line. A real fail stops the run; exit 3 of screens, readers or ledger is "not checked" and the
// run goes on. A step that passed is kept (in the state folder, for the story commit it ran on) and is not run again;
// a story that is merged is never merged twice. The output of a step that did not pass stays in a log file.
//
// A readers step whose only gap is the browser part with no map on this machine passes, and the last line says so
// (merge-no-map.mjs). Exit codes: 0 done; 1 stopped; 2 bad arguments; 3 done, and a step is "not checked", or stopped before the merge
// because the default branch's settings are in error (units).
//
// Also here, for merge-check.mjs: the merge worktree it keeps for each epic (keptTree, claim, moved, setUp, drop,
// removeTree).
// Exports: keptTree, claim, drop, moved, setUp, removeTree, main.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmdirSync,
  rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { commandsAt } from './batch-records.mjs'
import { unitsCheck } from './builder-return.mjs'
import { fixIds, storyId } from './chain-links.mjs'
import { mergeGate, SYSTEM as GATE } from './check-gate.mjs'
import { covers, read as readRecords, SYSTEM as RECORDS } from './check-records.mjs'
import { noMapDone } from './merge-no-map.mjs'
import { gitEnv, openRepo, readDefaultChecks, readWorkTreeSettings } from './opt-in.mjs'
import { openState, safeText } from './run-ledger.mjs'
import { parseScreens } from './screen-collision.mjs'
import { treeClean } from './work-state.mjs'

const NAME = 'merge-story'
const USAGE = `usage: node .saen/${NAME}.mjs --epic <folder> --story <id> [--branch fix/<name>] [--reply <file>] ` +
  '[--accept "<reason>"]'
const EPIC = /^\d{1,4}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const STORY = /^\d{1,4}\.\d{1,3}[a-z]?$/
const FIX_BRANCH = /^fix\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
// what commands.worktreeSetup installs from
const MANIFESTS = /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-(lock|workspace)\.yaml|bun\.lockb|go\.(mod|sum)|turbo\.json|\.npmrc|\.nvmrc|\.node-version|\.yarnrc\.yml|\.tool-versions|requirements[^/]*\.txt|[^/]+\.lock)$/
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }

// ── the kept worktree ────────────────────────────────────────────────────────
function stateDir(system, name) {
  const dir = join(openState(system).path, name)
  mkdirSync(dir, { mode: 0o700, recursive: true })
  return dir
}
const repoKey = (system, top) => sha256(system.repo(top).repo).slice(0, 12)

/** The epic's kept worktree: { dir, tree, lock, stamp }. */
export function keptTree(system, top, epic) {
  const dir = stateDir(system, 'merge-check')
  const tree = join(dir, `${repoKey(system, top)}-${epic}-tree`)
  return { dir, tree, lock: `${tree}.lock`, stamp: `${tree}.setup` }
}

/** True when this process now holds the lock: none did, or every process (-n: a group) it names is gone. */
export function claim(lock) {
  const mine = () => attempt(() => (writeFileSync(lock, `${process.pid}\n`, { flag: 'wx', mode: 0o600 }), true), false)
  if (mine()) return true
  // one process at a time takes a dead lock over, or two could each remove the other's new one
  const take = `${lock}.take`
  if (!attempt(() => (mkdirSync(take), true), false)) {
    // left by a killed process: dropped after a minute
    if (attempt(() => Date.now() - statSync(take).mtimeMs > 60_000, false)) attempt(() => rmdirSync(take))
    return false
  }
  try {
    const pids = attempt(() => readFileSync(lock, 'utf8').split('\n').map(Number), [])
    if (pids.some((pid) => pid && attempt(() => (process.kill(pid, 0), true), false))) return false
    rmSync(lock, { force: true })
    return mine()
  } finally {
    rmdirSync(take)
  }
}

export function drop(git, tree) {
  git('worktree', 'remove', '--force', tree)
  rmSync(tree, { recursive: true, force: true })
}

/**
 * True when the kept worktree now holds `commit` and nothing of an earlier run but the installed packages: ignored
 * build output goes too, so that no check reads what an earlier story built.
 */
export function moved(system, tree, commit) {
  const at = (...args) => system.git(tree, args).status === 0
  // without its .git file, git would act on a repo above it
  return existsSync(join(tree, '.git')) && at('checkout', '--quiet', '--force', '--detach', commit) &&
    at('clean', '-fdqx', '-e', 'node_modules')
}

/** True when the tree holds only the commit and installed packages, so that leaving the setup out loses nothing. */
function onlyInstalled(ctx) {
  const empty = (...args) => {
    const ran = ctx.system.git(ctx.tree, args)
    return ran.status === 0 && ran.stdout.trim() === ''
  }
  return empty('clean', '-ndx', '-e', 'node_modules') && empty('status', '--porcelain', '--untracked-files=no')
}

/**
 * commands.worktreeSetup of ctx.merge.commit in ctx.tree, unless ctx.stamp (the kept worktree) already had it for the
 * same command, lock files, package.json and tool settings files. A setup that leaves anything but installed packages
 * (a build) gets no stamp, so it runs every time. False when it failed.
 */
export function setUp(ctx, say) {
  const { commit } = ctx.merge
  const settings = ctx.git('cat-file', 'blob', `${commit}:.saen/process.json`)
  const setup = attempt(() => JSON.parse(settings).commands.worktreeSetup)
  if (typeof setup !== 'string' || setup.trim() === '') return true
  const installs = (ctx.git('ls-tree', '-r', '-z', '--full-tree', commit) ?? '').split('\0')
    .filter((line) => MANIFESTS.test(line.slice(line.indexOf('\t') + 1)))
  const want = sha256([setup, ...installs].join('\n'))
  if (ctx.stamp && attempt(() => readFileSync(ctx.stamp, 'utf8')) === want) {
    say('worktreeSetup: not run again (no lock file or package.json changed)')
    return true
  }
  if (ctx.stamp) rmSync(ctx.stamp, { force: true }) // first: a killed setup runs again
  const ran = spawnSync('/bin/bash', ['-c', setup], { cwd: ctx.tree, stdio: 'inherit', env: gitEnv() })
  if (ran.status !== 0) return false
  if (ctx.stamp && onlyInstalled(ctx)) writeFileSync(ctx.stamp, want, { mode: 0o600 })
  return true
}

/** Removes the epic's kept worktree; false when a run is using it. */
export function removeTree(top, epic, system) {
  const kept = keptTree(system, top, epic)
  if (!claim(kept.lock)) return false
  drop((...args) => system.git(top, args), kept.tree)
  rmSync(kept.stamp, { force: true })
  rmSync(kept.lock, { force: true })
  return true
}

// ── one story ────────────────────────────────────────────────────────────────
class Stop extends Error {}

/** One kit script: { code, lines, log }. */
function script(ctx, name, args) {
  ctx.logs ??= mkdtempSync(join(tmpdir(), 'saen-merge-story-'))
  ctx.count = (ctx.count ?? 0) + 1
  const log = join(ctx.logs, `${ctx.count}-${name}.log`)
  const fd = openSync(log, 'w', 0o600)
  const ran = spawnSync(process.execPath, [fileURLToPath(new URL(`./${name}.mjs`, import.meta.url)), ...args],
    { cwd: ctx.top, stdio: ['ignore', fd, fd] })
  closeSync(fd)
  return { code: ran.status ?? 1, lines: readFileSync(log, 'utf8').split('\n').filter(Boolean), log }
}

const show = (ctx, lines) => lines.forEach((line) => ctx.print(`    ${safeText(line)}`))

/** One step: runs it unless it passed before at `at`, prints its line, keeps a pass, and stops at a real fail. */
function step(ctx, name, at, work, { mayNotCheck = false } = {}) {
  if (at !== null && ctx.state[name] === at) return ctx.out(`${name}: ok (before)`)
  const ran = work()
  if (ran.code !== 0 && !(mayNotCheck && ran.code === 3)) {
    ctx.out(`${name}: failed (exit ${ran.code})${ran.log ? `, log: ${ran.log}` : ''}`)
    show(ctx, ran.lines.slice(-40))
    throw new Stop(name)
  }
  const result = ran.code === 0 ? 'ok' : 'not checked'
  ctx.out(`${name}: ${result}`)
  if (result === 'ok') show(ctx, ran.lines.filter((line) => /units: at the batch check|: accepted: /.test(line)))
  else {
    ctx.notChecked.push(name)
    const own = ran.lines.filter((line) => /^(screens-none|merge-readers|run-ledger|return)\b|not checked/.test(line))
    show(ctx, own.length > 0 ? own : ran.lines.slice(-10))
  }
  // "not checked" is not kept: a later run may be able to check it
  if (at !== null && result === 'ok') {
    ctx.state[name] = at
    writeFileSync(ctx.stateFile, JSON.stringify(ctx.state), { mode: 0o600 })
  }
}

/** No merge without a green record of the whole unit suite at the story tip (builder-return.mjs unitsCheck). */
function units(ctx, tip, ref) {
  const { checks, error } = readDefaultChecks(ctx.top)
  if (error === undefined && (checks.ready !== true || checks.unitsBeforeReady === false)) return
  const found = unitsCheck({ top: ctx.top, tip, base: ref, story: ctx.id, epic: ctx.epic })
  if (found.said.length > 0) return found.said.forEach((line) => ctx.out(line))
  if (found.error !== undefined) ctx.exit = 3
  step(ctx, 'units', null, () => (found.error !== undefined
    ? { code: 3, lines: [`settings in error: ${found.error}`] }
    : { code: found.lines.length === 0 ? 0 : 1, lines: found.lines }))
}

/** The merge gate (check-gate.mjs mergeGate): no line when checks.batch is off. Never kept: the integration moves. */
function batchGate(ctx, tip, ref) {
  const { checks, error } = readDefaultChecks(ctx.top)
  if (error !== undefined || checks.batch !== true) return // settings in error: units stops with exit 3
  const head = ctx.git('rev-parse', ref)?.trim() ?? ''
  const found = mergeGate({ repo: ctx.top, epic: ctx.epic, story: ctx.id, tip, head, into: ref.slice('refs/heads/'.length) },
    { ...GATE, cwd: () => ctx.top }) // review H1: check-gate.mjs's own system, which reads the records
  if (found.off) return
  step(ctx, 'batch', null, () => ({ code: found.ok ? 0 : 1, lines: found.lines }))
}

/** True when the story branch holds a merge of the integration branch (a merge with a later parent on it). */
function mergedIn(ctx, tip, ref) {
  const rows = (ctx.git('rev-list', '--merges', '--parents', tip, `^${ref}`, '--') ?? '').split('\n').filter(Boolean)
  return rows.some((row) => row.split(' ').slice(2).some((p) => ctx.git('merge-base', '--is-ancestor', p, ref) !== null))
}

/** With checks.ready on, after a merge-in, or a rewritten history (review M2: the story has own-tests records, none on an
 * ancestor of the tip, as after a rebase): the story's own-tests record covers the new tip; nothing is carried over. */
function ownTests(ctx, tip, ref) {
  const { checks, error } = readDefaultChecks(ctx.top)
  if (error !== undefined || checks.ready !== true) return // in error: units has stopped
  const system = { ...RECORDS, cwd: () => ctx.top }
  let records
  try {
    records = readRecords({ kind: 'own-tests', story: ctx.id }, system)
  } catch (e) {
    records = e
  }
  const rewritten = Array.isArray(records) && records.length > 0 &&
    !records.some((r) => ctx.git('merge-base', '--is-ancestor', r.commit, tip) !== null)
  if (!rewritten && !mergedIn(ctx, tip, ref)) return
  step(ctx, 'own-tests', null, () => {
    if (!Array.isArray(records)) return { code: 1, lines: [`check records cannot be read: ${records.message}`] }
    const green = records.some((r) => r.exit === 0 && r.signal === null && r.clean === true &&
      covers(r, tip, [`docs/epics/${ctx.epic}/`], ctx.top, system))
    return { code: green ? 0 : 1, lines: green ? [] : [`no green own-tests record of ${ctx.id} covering ${tip.slice(0, 12)}` +
      ' (a merge of the integration branch into the story needs a new one): node .saen/broker.mjs run --record ' +
      `own-tests --story ${ctx.id} --class builder --what ${ctx.id}-tests -- <command>`] }
  })
}

/** merge-check.mjs clear, before a merge: a block that names only this story lets its new merge go ahead. */
function gate(ctx) {
  const plain = ['clear', '--epic', ctx.epic, '--keep-accepted']
  // 1.9.2: --next keeps only the blocks of red stories that share a file with this one (a story/ branch only); a
  // merge-check.mjs that does not know it yet says usage (exit 2): then the plain clear
  let ran = script(ctx, 'merge-check', ctx.branch === undefined ? [...plain, '--next', ctx.id] : plain)
  if (ran.code === 2 && ctx.branch === undefined) ran = script(ctx, 'merge-check', plain)
  if (ran.code === 0) return
  const blocked = ran.lines.map((line) => /^merge-readers: clear: (\d+\.\d+[a-z]?): /.exec(line)?.[1]).filter(Boolean)
  // --accept is for this story only, at the clear after its merge: another story's block stops here
  if (blocked.length > 0 && blocked.every((id) => id === ctx.id)) return
  ctx.out(`merge: not run: clear blocks (exit ${ran.code}), log: ${ran.log}`)
  show(ctx, ran.lines.slice(-20))
  throw new Stop('merge')
}

function refuse(ctx, name, why) {
  ctx.out(`${name}: ${safeText(why)}`)
  throw new Stop(name)
}

function merge(ctx, branch, ref) {
  if (ctx.git('symbolic-ref', '--quiet', 'HEAD')?.trim() !== ref) {
    refuse(ctx, 'merge', `not run: check out ${ref.slice('refs/heads/'.length)} first`)
  }
  if (treeClean(ctx.top, ctx.system) !== true) refuse(ctx, 'merge', 'not run: the work tree is not clean')
  gate(ctx)
  // the merger's own git: its hooks and its identity
  // a fix branch names no story: its message names STORY-<id> first, for merge-check.mjs findMerge
  const message = ctx.branch === undefined ? ['--no-edit'] : ['-m', `Merge STORY-${ctx.id}: branch '${branch}'`]
  const ran = spawnSync('git', ['merge', '--no-ff', ...message, branch], { cwd: ctx.top, encoding: 'utf8' })
  if (ran.status === 0) return ctx.out('merge: ok')
  const conflicts = (ctx.git('diff', '--name-only', '--diff-filter=U') ?? '').split('\n').filter(Boolean)
  if (ctx.git('rev-parse', '--verify', '--quiet', 'MERGE_HEAD') !== null) {
    spawnSync('git', ['merge', '--abort'], { cwd: ctx.top })
  }
  ctx.out(conflicts.length > 0 ? 'merge: conflict, aborted; nothing is merged' : `merge: failed (exit ${ran.status}), aborted`)
  show(ctx, conflicts.length > 0 ? conflicts : `${ran.stdout}${ran.stderr}`.split('\n').filter(Boolean).slice(-20))
  if (conflicts.length > 0) { // review M3: a conflict goes back to a builder, never a hand merge here
    show(ctx, [`a builder merges ${ref.slice('refs/heads/'.length)} into ${branch} in its worktree, then run this again`])
  }
  throw new Stop('merge')
}

function steps(ctx, { findMerge, integrationRef }) {
  const { epic, id, top } = ctx
  const ref = integrationRef(ctx.git, epic)
  const dir = join(top, 'docs', 'epics', epic, 'stories')
  const file = attempt(() => readdirSync(dir), []).find((name) => name === `STORY-${id}.md` || name.startsWith(`STORY-${id}-`))
  if (file === undefined) refuse(ctx, 'story', `no story file for ${id} in docs/epics/${epic}/stories`)
  const branches = (ctx.git('for-each-ref', '--format=%(refname:short)', `refs/heads/story/${id}`,
    `refs/heads/story/${id}-*`) ?? '').split('\n').filter(Boolean)
  if (branches.length > 1) refuse(ctx, 'story', `more than one branch: ${branches.join(', ')}`)
  if (ctx.branch !== undefined) fixBranch(ctx, branches, ref)
  const branch = ctx.branch !== undefined && ctx.git('rev-parse', '--verify', '--quiet', `refs/heads/${ctx.branch}`) !== null
    ? ctx.branch : ctx.branch === undefined ? branches[0] : undefined
  const tip = branch === undefined ? null : ctx.git('rev-parse', branch)?.trim()
  const mergedAt = () => findMerge(ctx.git, ref, id)?.commit ?? null
  const merged = mergedAt() !== null && (tip === null || ctx.git('merge-base', '--is-ancestor', tip, ref) !== null)
  if (!merged && tip === null) refuse(ctx, 'story', `there is no branch ${ctx.branch ?? `story/${id}-*`} and no merge of it`)

  const args = ['--epic', epic, '--story', id]
  const own = [...args, ...(ctx.branch === undefined ? [] : ['--branch', ctx.branch])] // the scripts that read the branch
  if (merged) ctx.out('merge: already merged; the checks before a merge do not run again')
  else {
    // a missing reply is not kept, so that a later --reply is checked
    if (ctx.reply === undefined) {
      step(ctx, 'return', null, () => ({ code: 3, lines: ['return: no --reply was given'] }), { mayNotCheck: true })
    } else step(ctx, 'return', tip, () => script(ctx, 'builder-return', ['check', ...own, ctx.reply]))
    batchGate(ctx, tip, ref)
    units(ctx, tip, ref)
    ownTests(ctx, tip, ref)
    if (parseScreens(readFileSync(join(dir, file), 'utf8').split(/\r?\n/)).state === 'none') {
      step(ctx, 'screens', tip, () => script(ctx, 'screen-collision', ['none', '--epic', `docs/epics/${epic}`, '--story', id]),
        { mayNotCheck: true })
    }
    const rules = commandsAt(top, ctx.git('rev-parse', ref)?.trim(), ctx.system)
    if (!rules.ok || rules.settings.commands.ruleUnits !== null) {
      step(ctx, 'rule-units', tip, () => script(ctx, 'rule-units', ['units', ...own]))
    }
    step(ctx, 'no-save', tip, () => script(ctx, 'rule-units', ['no-save', ...own]))
    merge(ctx, branch, ref)
  }

  let red = false
  try {
    step(ctx, 'readers', mergedAt(), () => script(ctx, 'merge-check', ['readers', ...args]), { mayNotCheck: true })
  } catch (error) {
    if (!(error instanceof Stop) || ctx.accept === undefined) throw error
    red = true // --accept is about this: clear decides
  }
  const accept = ctx.accept === undefined ? [] : ['--story', id, '--accept', ctx.accept]
  const after = ['clear', '--epic', epic, '--keep-accepted', ...accept]
  // 1.9.2: --next judges the files this merge brought in (a fix/ merge too); a merge-check.mjs without it: the plain clear
  step(ctx, 'clear', null, () => {
    const ran = script(ctx, 'merge-check', [...after, '--next', id])
    return ran.code === 2 ? script(ctx, 'merge-check', after) : ran
  })
  if (red) ctx.notChecked.push('readers (accepted)')
  const ledger = readWorkTreeSettings(top)
  if (!ledger.ok || ledger.settings.optIn.runLedger) {
    step(ctx, 'ledger', null, () => script(ctx, 'run-ledger', ['finish', '--story', id]), { mayNotCheck: true })
  }
}

function parse(args) {
  const opts = {}
  for (let at = 0; at < args.length; at += 2) {
    const key = ['--epic', '--story', '--branch', '--reply', '--accept'].includes(args[at]) ? args[at].slice(2) : null
    if (key === null || args[at + 1] === undefined || Object.hasOwn(opts, key)) return null
    opts[key] = args[at + 1]
  }
  const branch = opts.branch === undefined || FIX_BRANCH.test(opts.branch)
  return branch && EPIC.test(opts.epic ?? '') && STORY.test(opts.story ?? '') ? opts : null
}

/** A fix branch (--branch): its story's file on the integration tip has the fix line (review H2: the batch step checks
 * that it names a red check), and no story branch is beside it. */
function fixBranch(ctx, branches, ref) {
  if (branches.length > 0) refuse(ctx, 'story', `${branches[0]} and ${ctx.branch} are both there: give the story one branch`)
  const git = (...args) => ctx.system.git(ctx.top, args)
  if (!attempt(() => fixIds(git, ctx.git('rev-parse', ref).trim(), ctx.epic).has(storyId(ctx.id)), false)) {
    refuse(ctx, 'story', `${ctx.branch} is a fix branch, and the file of ${ctx.id} on the integration branch has no one ` +
      'line **Fixes batch check**: <first 12 of the red commit>')
  }
}

export async function main(args) {
  const asked = parse(args)
  const err = (text) => process.stderr.write(`${NAME}: ${text}\n`)
  if (asked === null) return err(`the arguments are missing, unknown or badly shaped\n${USAGE}`), 2
  const print = (text) => process.stdout.write(`${text}\n`)
  const ctx = { epic: asked.epic, id: asked.story, branch: asked.branch, accept: asked.accept, notChecked: [], print,
    out: (text) => print(`${NAME}: ${asked.story}: ${text}`) }
  try {
    // imported here: merge-check.mjs imports the kept worktree from this file
    const { findMerge, integrationRef, SYSTEM } = await import('./merge-check.mjs')
    const opened = openRepo(process.cwd())
    if (!opened.ok) throw new Error(opened.error)
    ctx.top = opened.top
    ctx.reply = asked.reply === undefined || asked.reply === '-' ? asked.reply : resolve(asked.reply)
    ctx.system = { ...SYSTEM, cwd: () => ctx.top }
    ctx.git = (...list) => {
      const ran = ctx.system.git(ctx.top, list)
      return ran.status === 0 ? ran.stdout : null
    }
    ctx.stateFile = join(stateDir(ctx.system, NAME), `${repoKey(ctx.system, ctx.top)}-${ctx.epic}-${ctx.id}.json`)
    ctx.state = attempt(() => JSON.parse(readFileSync(ctx.stateFile, 'utf8')), {})
    steps(ctx, { findMerge, integrationRef })
    const code = ctx.notChecked.length === 0 ? 0 : 3
    ctx.out(code === 0 ? 'done' : `done; not checked: ${ctx.notChecked.join(', ')}`)
    if (code === 0) noMapDone(ctx) // 1.9.8: readers owed to the batch check, no map on this machine
    if (code === 0 && ctx.logs !== undefined) rmSync(ctx.logs, { recursive: true, force: true })
    return code
  } catch (error) {
    if (error instanceof Stop) ctx.out(`stopped at ${error.message}; run again after the fix`)
    else err(`an error: ${safeText(error instanceof Error ? error.message : String(error)).slice(0, 300)}`)
    return ctx.exit ?? 1
  }
}

// no await at the top level: merge-check.mjs, which main imports, imports this file
if (process.argv[1] && attempt(() => realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)), false)) {
  main(process.argv.slice(2)).then((code) => (process.exitCode = code))
}
