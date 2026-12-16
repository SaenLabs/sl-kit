#!/usr/bin/env node
// approvals-guard.mjs: the approval gate of the command guard and of the agent-start guard (kit 1.8.1).
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, git, approvals-git.mjs (how the words after `git` are read) and the core layer's
// approvals.mjs, approvals-transcript.mjs and opt-in.mjs beside it. Without approvals.mjs nothing of this applies,
// unless the repo's kit lock lists it (M6: then every check fails closed). Importing this file runs nothing, except in
// the worker it starts.
//
// decide(request) gives the verdict; runWorker(request) gives it from a worker thread, so withLimit(promise, ms) can
// give up on a slow system (LIMIT_MS, 8 s) while git or a long session log is still being read; settleSlow (1.8.6).
// 1.8.8, with guard-records.mjs beside it: the worker names its parts (the promise's `progress`) and stores an approved
// command verdict; slowPassable says where a stored verdict may stand in.
//
// A request is { kind, cwd, transcriptPath, ... }:
//   command  gits: [{ cwd, args: [{ value, literal }], override, xargs }] (the words after `git`; cwd null when a
//            `cd` before it cannot be read; xargs: run by xargs), dates (GIT_COMMITTER_DATE= or GIT_AUTHOR_DATE= in the
//            text), gitEnv (GIT_DIR=, GIT_WORK_TREE= or GIT_COMMON_DIR= in the text), unreadable (the text could not
//            be read, or runs git where it can't be followed), keys (tmux send-keys or screen -X stuff: R7), anyOrder
//            (a function or a loop: M2), logs: [{ writes, paths }] (each command's write into the logs' folder, and the
//            paths it writes that a link may turn into a log's: R17, M1), big (a text over 64 KiB, not read: M2),
//            refFiles (a write under .git/refs/remotes or to .git/packed-refs: review D M1), repos (plain absolute
//            paths of the text, tried as repos when no folder is known: review C L11).
//   agent    toolInput: the Agent or Task tool's input.
// The verdict is {} (nothing to refuse), { key } (a fixed reason of the guard), { line } (a fixed line), { refusals:
// [{ lines, pattern, override }] } (each epic not approved: 107.1's lines; the caller takes a logged override), or
// { failed: true }.
//
// GATE POINTS, with the gate on (the kit lock's approvalsExempt, or approvals.since) in the repo the git command runs
// in:
//   (a) a story branch or story worktree made: `git worktree add` (-b, -B, --orphan, the commit-ish, the path),
//       `git branch <name>` (also -c, -C, -m, -M: the new name), `git switch -c|-C|--create|--force-create|--orphan`,
//       `git checkout -b|-B|--orphan`; short flags in a group and long ones by a unique prefix (M3);
//   (b) on a story branch, in a story worktree, or on the epic's integration branch (R-Q1): `git commit` unless every
//       path it commits (staged, pathspecs, --amend's commit) is under docs/epics/<NN>-*/ of that epic; merge,
//       cherry-pick, revert, am, rebase and pull, except --abort and --quit.
//       R5: the index is read before the command runs, so a staging step earlier in the same text (`git add`, `rm`,
//       `mv`, `checkout <paths>`, `restore --staged`) adds the paths it names; one whose paths can't be known (`.` and
//       other folders outside the epic's, globs, `-A`, `-u`, no path, a variable; `reset`, `stash pop|apply`, `apply
//       --cached|--index`, `update-index`, `read-tree`; `commit -a|--all`) makes the commit count as code.
//       H1: a `git switch` or `git checkout <branch>` earlier in the text is the branch the commit is judged on (an
//       ambiguous `checkout <name>` keeps the branch before too); one that can't be known (`-`, a variable) refuses.
//       H2: a commit word that can't be known (a glob, a variable) is code unless it is a value glued to its flag.
//   (c) M5: `git remote set-head`, and `symbolic-ref` or `update-ref` under refs/remotes/, refuse with a fixed line;
//       so do (review D M1) `git config` of remote.origin, `git remote add|remove|rename origin`, a fetch or push from
//       this repo or a path into refs/remotes/origin/, and a Bash write under .git/refs/remotes or to .git/packed-refs;
//       no default ref while the work tree's lock lists approvalsExempt or its settings set approvals.since is a
//       settings error (the internal line).
// The repo and branch are those of the hook's cwd, then each `cd <dir>`, then each `git -C <dir>`. The fixed refusals
// (dates, logs, keys, an unreadable text, a text over 64 KiB) hold when the gate is on there, in any repo a git
// command acts on, or in the repo whose .saen/ holds this file (L3); with no folder known, in a repo a plain absolute
// path of the text is in (review C L11).
//
// THE PAIR RULES (kit 1.8.3) are pair-guard.mjs's, beside this file. It reads a start and the gate points with this
// file's startTargets and gatePoints. decide() asks it first for an agent start, and for a request of kind `pair`;
// checkPair() is the command guard's call. A pair file the kit lock lists and that is not there is a refusal (M6).
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { classify, globals, slowRefusals, writesOneOf } from './approvals-git.mjs'

export const LIMIT_MS = 8000
const GIT_MS = 5000
/** A story named in a start's text: STORY-12.1, Story-12.1, story 12.1 (M9: any case; review C L10: 12.2A is 12.2a). */
const STORY_WORD = /\bstory[-_ ]?(\d{1,4}\.\d{1,3}(?:[a-z](?![a-z]))?)(?!\d|\.\d)/gi
const HAS_ID = /(?<![\d.])\d{1,4}\.\d{1,3}[a-z]?(?![\d.])/
/** The folder above this file's .saen/: the repo whose kit runs the guard (L3). */
export const KIT_TOP = fileURLToPath(new URL('..', import.meta.url))
const BUILDER = /(^|:)sl-builder$/i
const LOCK = '.saen/process-kit.lock.json'
/** The scripts the pair rules need (session-roles.mjs PAIR_FILES, which may be the one that is missing). */
export const PAIR_FILES = ['session-roles', 'sessions', 'pair-guard', 'approvals-sessions', 'ask-guard']
  .map((n) => `.saen/${n}.mjs`)
/** On lower-case text: what the pair rules may be about, read only when pair-guard.mjs is missing. */
const PAIR_WORD = new RegExp('(broker|full-check|local-gate|parallel-suite|nightly|rerun|sessions)\\.mjs|session-active|' +
  '\\b(claude|worktree|branch|switch|checkout|commit|merge|cherry-pick|revert|am|rebase|pull)\\b')
const DEFAULT_REFS = ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master']

export const LINES = Object.freeze({
  dates: 'GIT_COMMITTER_DATE and GIT_AUTHOR_DATE are not set for git while approvals are on: an epic starts at its commit dates.',
  logs: 'the session logs (~/.claude/projects) are not written or edited while approvals are on: the approvals check reads them.',
  defaultRef: "the default branch's refs (origin/HEAD, refs/remotes/origin/) are not moved while approvals are on: the approvals check reads its settings there.",
  defaultWrite: 'the default branch and its remote-tracking ref (main, master, origin/HEAD and its branch) are not written by a fetch or push refspec, branch -f/-m/-c, switch -C, checkout -B, update-ref or symbolic-ref while approvals are on: the approvals check reads its settings there. A plain git fetch or git pull is fine.',
  keys: "keys are not sent to another terminal (tmux send-keys, screen -X stuff) while approvals are on: the approvals check reads the owner's typed words.",
  builder: 'agent-start-guard: a builder start must name its story (STORY-<id>)',
  big: 'a command over 64 KiB is not read for the approvals check while approvals are on: split it into smaller commands.',
})

const kitUrl = (name) => new URL(name, import.meta.url)
/** A kit file beside this one, or null when it is not there (the guard layer without the core layer). */
export async function kitModule(name) {
  const url = kitUrl(name)
  try {
    return await import(url.href)
  } catch (error) {
    const missing = error?.code === 'ERR_MODULE_NOT_FOUND' && (error.url === url.href || String(error.message).includes(decodeURIComponent(url.pathname)))
    if (missing) return null
    throw error
  }
}
/** logs-guard.mjs beside this file (the session-logs scan, 1.8.2), or null: command-guard.mjs loads it through here. */
export const logsGuard = () => kitModule('./logs-guard.mjs')
/** True when approvals.mjs is beside this file: without it nothing of the gate applies, and nothing need be read. */
export const available = async () => (await kitModule('./approvals.mjs')) !== null

// ── the repo ─────────────────────────────────────────────────────────────────

function gitIn(top, args, gitEnv, safe) {
  const r = spawnSync('git', ['--no-replace-objects', ...safe, ...args], {
    cwd: top, env: gitEnv({ LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' }), stdio: ['ignore', 'pipe', 'pipe'], timeout: GIT_MS, maxBuffer: 16 * 1024 * 1024,
  })
  return { ok: r.status === 0 && !r.error, out: r.stdout ? r.stdout.toString('utf8') : '' }
}

/** The settings of the repo `dir` is in: { top, on, exempt, ... }, { error, top } or { noRepo: true }; read once per work tree. */
export function settingsOf(ctx, dir) {
  if (ctx.settings.has(dir)) return ctx.settings.get(dir)
  const tree = ctx.O.findTop(dir)
  let found = tree.ok ? ctx.settings.get(tree.top) : { noRepo: true }
  if (found === undefined) {
    const opened = ctx.O.openRepo(dir)
    found = opened.ok ? { ...ctx.A.readSettings(opened.top), top: opened.top } : { error: opened.error, top: dir }
    // M5: no default ref to read, while the work tree's lock or settings turn the gate on: a settings error, not "off".
    if (!found.error && found.ref === null && gateSet(found.top)) found = { error: 'no default ref', noRef: true, top: found.top }
    ctx.settings.set(tree.top, found)
  }
  ctx.settings.set(dir, found)
  return found
}
const isOn = (s) => !s.noRepo && (Boolean(s.error) || s.on)

const jsonAt = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return null } }
const gateSet = (top) => Array.isArray(jsonAt(resolve(top, LOCK))?.approvalsExempt) || Boolean(jsonAt(resolve(top, '.saen/process.json'))?.approvals?.since)

/** M6: true when this file runs from the .saen/ of the repo `dir` is in, and that repo's kit lock (the work tree's, or
 * a default ref's) lists the approvals gate: a missing approvals.mjs is then an error, not "nothing applies". With
 * `names` (1.8.2 review A M8: ['.saen/check-gate.mjs']), true when the lock lists one of those files instead. */
export function kitListed(dir, names) {
  const run = (args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: GIT_MS })
  const top = existsSync(dir) ? run(['rev-parse', '--show-toplevel']) : { status: 1 }
  if (top.status !== 0 || realOf(resolve(top.stdout.trim(), '.saen')) !== realOf(fileURLToPath(new URL('.', import.meta.url)))) return false
  const locks = [jsonAt(resolve(top.stdout.trim(), LOCK))]
  for (const ref of DEFAULT_REFS) {
    try {
      locks.push(JSON.parse(run(['show', `${ref}:${LOCK}`]).stdout || 'null'))
    } catch {
      // not JSON: not a lock that lists it
    }
  }
  const listed = (l, files) => files.some((f) => Object.hasOwn(l?.files ?? {}, f))
  if (names !== undefined) return locks.some((l) => listed(l, names))
  return locks.some((l) => Array.isArray(l?.approvalsExempt) || listed(l, ['.saen/approvals.mjs', '.saen/approvals-guard.mjs']))
}

// ── the gate points ──────────────────────────────────────────────────────────

const unique = (targets) => [...new Map(targets.filter(Boolean).map((t) => [t.story ?? `epic ${t.epic}`, t])).values()]

/** The epic of an integration branch, or null. */
function integrationEpic(s, branch) {
  const template = s.integrationBranch ?? 'feature/epic-{NN}-{slug}'
  if (!template.includes('{NN}')) return null
  const body = template.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('\\{NN\\}', '(\\d{1,4})').replace('\\{slug\\}', '[^/]+')
  const m = new RegExp(`^${body}$`).exec(branch)
  return m ? { epic: Number(m[1]) } : null
}

/** (b): the stories or epics whose branch or worktree `top` is on, when the command makes a commit that counts. moved
 * (H1): where an earlier switch or checkout in the text left HEAD: { names, head } (head: the branch now stays possible). */
function onBranch(ctx, s, dir, point, stages, moved) {
  const { A } = ctx
  const head = moved && !moved.head ? null : gitIn(s.top, ['symbolic-ref', '--quiet', '--short', 'HEAD'], ctx.O.gitEnv, ctx.O.SAFE_GIT)
  const branches = [head?.ok ? head.out.trim() : '', ...(moved?.names ?? [])].filter(Boolean)
  const targets = unique([A.storyOf(s.top, s.top, s), ...branches.flatMap((b) => [A.storyOf(b, s.top, s), integrationEpic(s, b)])])
  const epicOf = (t) => (ctx.anyEpic ? null : t.epic) // the pair rules: any epic's docs
  return point.verb === 'commit' ? targets.filter((t) => !docsOnly(ctx, s.top, dir, point, epicOf(t), stages)) : targets
}

/** Where HEAD may be after a move (H1), from where it may have been before. */
function moveTo(before = { head: true, names: [] }, move) {
  if (move.unknown || before.unknown) return { unknown: true }
  return move.head ? { head: before.head, names: [...before.names, ...move.names] } : { head: false, names: move.names }
}

/** True when every path the commit may hold is under docs/epics/<NN>-*\/ of epic `epic` (stages: R5, earlier steps);
 * with `epic` null, under docs/epics/ at all (the pair rules). */
export function docsOnly(ctx, top, dir, point, epic, stages) {
  const run = (args) => {
    const r = gitIn(top, args, ctx.O.gitEnv, ctx.O.SAFE_GIT)
    return r.ok ? r.out.split('\0').filter(Boolean) : null
  }
  const paths = []
  const staged = () => run(['diff', '--cached', '--name-only', '-z', '--no-renames'])
  const named = (here, specs) => {
    for (const spec of specs) {
      if (/^:|[*?[\]]/.test(spec)) return false
      paths.push(relative(top, resolve(here, spec)))
    }
    return true
  }
  const here = realOf(dir)
  if (point.all || point.unknown || here === null) return false
  for (const step of stages) if (step.top === null || (step.top === top && (step.specs === null || !named(step.here, step.specs)))) return false
  if (point.pathspecs.length > 0) {
    if (!named(here, point.pathspecs)) return false
    if (point.include) paths.push(...(staged() ?? ['?']))
  } else paths.push(...(staged() ?? ['?']))
  if (point.amend) paths.push(...(run(['diff-tree', '-r', '--root', '--no-commit-id', '--name-only', '-z', '--no-renames', 'HEAD']) ?? ['?']))
  if (epic === null && paths.length === 0) return false // the pair rules: an empty commit is no commit of docs
  return paths.every((p) => {
    if (epic === null) return p.startsWith('docs/epics/') && !p.split('/').includes('..')
    const m = /^docs\/epics\/(\d{1,4})-[^/]+(\/|$)/.exec(p)
    return m !== null && Number(m[1]) === epic && !p.split('/').includes('..')
  })
}

const realOf = (dir) => { try { return realpathSync(dir) } catch { return null } }

/** A staging step's repo and paths: { top: null } when its repo can't be known (it then counts for every commit). */
export function stageOf(ctx, g, point) {
  const dir = g.cwd === null ? null : point.dirs.reduce((at, d) => resolve(at, d), g.cwd)
  const s = dir !== null && existsSync(dir) ? settingsOf(ctx, dir) : { error: true }
  if (s.noRepo) return null
  const here = s.error ? null : realOf(dir)
  return here === null ? { top: null } : { top: s.top, here, specs: point.stage }
}

/** Review D M1: the refs the gate reads its settings from, or would fall back to, in lower case: origin/HEAD, its
 * target, origin/main and origin/master, and the local branches of the same names. */
function defaultNames(ctx, top) {
  const head = gitIn(top, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'], ctx.O.gitEnv, ctx.O.SAFE_GIT)
  const target = head.ok ? /^refs\/remotes\/origin\/(\S+)$/.exec(head.out.trim())?.[1] : undefined
  const branches = ['main', 'master', ...(target ? [target] : [])]
  return new Set(['refs/remotes/origin/HEAD', ...branches.flatMap((b) => [`refs/remotes/origin/${b}`, `refs/heads/${b}`])].map((n) => n.toLowerCase()))
}

/** (a): the stories a branch or worktree made by the command belongs to. */
function created(ctx, s, dir, point) {
  const { A } = ctx
  return [...point.names.map((name) => A.storyOf(name, s.top, s)), ...point.paths.map((path) => A.storyOf(resolve(dir, path), s.top, s))]
}

function refusalOf(ctx, s, target, prefix, override, point) {
  const result = ctx.A.gate({ repo: s.top, story: target.story, epic: target.story ? undefined : target.epic, transcriptPath: ctx.transcript })
  if (result.allowed && point) records?.keepVerdict({ s, target, point, transcript: ctx.transcript, why: result.why }) // 1.8.8
  if (result.allowed) return null
  const n = target.epic ?? '?', lines = ctx.A.refusalLines(result, prefix) // M1: with no folder the line names `epic <n> ` for the owner's quote
  return { lines: result.epic ? lines : lines.map((l) => l.replace('the approvals cannot', `the approvals of epic ${n} cannot`)), pattern: `approvals ${result.epic ?? `epic ${n}`}`, override }
}

/** L3: true when the gate is on where the hook runs, in the repo whose kit runs this guard, or in a repo a git command
 * of the text acts on (its folder, then each -C); read only when a fixed refusal is in question. */
function anyOn(ctx, home) {
  if (isOn(home) || (existsSync(KIT_TOP) && isOn(settingsOf(ctx, realOf(KIT_TOP) ?? KIT_TOP)))) return true
  return ctx.request.gits.some((g) => {
    const before = g.cwd === null ? { unreadable: true } : globals(g.args)
    const dir = before.unreadable ? null : before.dirs.reduce((at, d) => resolve(at, d), g.cwd)
    return dir !== null && existsSync(dir) && isOn(settingsOf(ctx, dir))
  }) || (ctx.request.repos ?? []).some((dir) => existsSync(dir) && isOn(settingsOf(ctx, realOf(dir) ?? dir)))
}

function decideCommand(ctx, home) {
  const r = ctx.request
  let on = null
  const homeOn = () => (on ??= anyOn(ctx, home))
  if (r.big && homeOn()) return { line: `command-guard: ${LINES.big}` }
  if (r.dates && r.gits.length > 0 && homeOn()) return { line: `command-guard: ${LINES.dates}` }
  const paths = r.logs.flatMap((cmd) => cmd.paths)
  const linked = () => (ctx.L ? ctx.L.linkedIn(paths, r.folders) : paths.length > 0) // no logs-guard.mjs: fail closed
  if ((r.logs.some((cmd) => cmd.writes) || linked()) && homeOn()) return { line: `command-guard: ${LINES.logs}` }
  if (r.refFiles && homeOn()) return { line: `command-guard: ${LINES.defaultRef}` }
  if (r.keys && homeOn()) return { line: `command-guard: ${LINES.keys}` }
  if (r.unreadable && homeOn()) return { key: 'unreadable' }
  return gatePoints(ctx, {
    any: homeOn,
    on: isOn,
    fixed: (s, point) => {
      if (point.defaultRef) return LINES.defaultRef
      if (point.writes && writesOneOf(point.writes, () => defaultNames(ctx, s.top))) return LINES.defaultWrite
      return point.tracking ? LINES.defaultRef : null // review D M1: from `.` or a path
    },
    judge: (s, target, override, point) => refusalOf(ctx, s, target, 'command-guard', override, point),
  })
}

/** Reads the git commands of ctx.request at gate points (a) and (b) and gives the verdict of a rule: any() (does it
 * hold where a folder is not known), on(s) (does it hold in the repo of settings s), fixed(s, point) (a fixed line, or null)
 * and judge(s, target, override) (a refusal for a story or epic, or null). */
export function gatePoints(ctx, rule) {
  const r = ctx.request
  const refusals = []
  const points = r.gits.map((g) => ({ g, point: classify(g.args, g.xargs) }))
  // M2: in a text that defines a function or loops, a staging step anywhere counts; else only those before the commit.
  const stages = r.anyOrder ? points.filter((e) => e.point?.stage !== undefined) : []
  const moves = new Map()
  let lost = false // a move in a folder that can't be known
  for (const { g, point } of points) {
    if (point === null) continue
    if (point.stage !== undefined && !r.anyOrder) stages.push({ g, point })
    if (point.stage !== undefined && !point.move) continue
    if (g.cwd === null || point.unreadable) {
      if (rule.any()) return { key: 'unreadable' }
      lost ||= Boolean(point.move)
      continue
    }
    const dir = (point.dirs ?? []).reduce((at, d) => resolve(at, d), g.cwd)
    if (!existsSync(dir)) {
      if (rule.any()) return { key: 'unreadable' }
      continue
    }
    const s = settingsOf(ctx, dir)
    if (!rule.on(s)) continue
    if (s.noRef) return { key: 'internal' }
    if (r.gitEnv) return { key: 'unreadable' }
    const line = rule.fixed(s, point)
    if (line !== null) return { line: `command-guard: ${line}` }
    if (!point.create && !point.branch && !point.move) continue
    let targets = []
    if (point.create) targets = created(ctx, s, dir, point.create)
    else if (point.branch) {
      if (lost || moves.get(s.top)?.unknown) return { key: 'unreadable' }
      targets = onBranch(ctx, s, dir, point.branch, stages.map((e) => stageOf(ctx, e.g, e.point)).filter(Boolean), moves.get(s.top))
    } else {
      if (!s.error) moves.set(s.top, moveTo(moves.get(s.top), point.move)) // a switch only: nothing to refuse
      continue
    }
    if (point.move && !s.error) moves.set(s.top, moveTo(moves.get(s.top), point.move))
    for (const target of s.error ? [{}] : unique(targets)) {
      const refusal = rule.judge(s, target, g.override, point)
      if (refusal) refusals.push(refusal)
    }
  }
  return { refusals }
}

// ── the agent start ──────────────────────────────────────────────────────────

/** The stories an Agent or Task start names (Gate points, in BATCHES): [{ story, epic }], or { line }. */
export function startTargets(ctx, s, input) {
  const { A } = ctx
  const texts = [input.prompt, input.description].filter((t) => typeof t === 'string')
  const named = [...new Set(texts.flatMap((t) => [...t.matchAll(STORY_WORD)].map((m) => m[1].toLowerCase())))]
  const byName = named.map((story) => ({ story, epic: Number(story.split('.')[0]) }))
  const targets = []
  if (BUILDER.test(typeof input.subagent_type === 'string' ? input.subagent_type : '')) {
    if (byName.length === 0) return { line: LINES.builder }
    targets.push(...byName)
  }
  if (input.isolation === 'worktree' || texts.some((t) => /\bimplement/i.test(t))) targets.push(...byName)
  // M9: branches and paths in the description too; a path is tested with each folder above it (a file in a worktree).
  for (const raw of texts.join('\n').split(/[\s`"'()<>[\]{},;|*]+/)) {
    const token = raw.replace(/[.:!?]+$/, '').replace(/\/+$/, '')
    if (!token || token.includes('://')) continue
    if (!token.includes('/')) {
      if (fitsPattern(s, token)) targets.push(A.storyOf(token, s.top, s))
      continue
    }
    const parts = token.split('/')
    for (let n = parts.length; n > 0; n--) {
      const path = parts.slice(0, n).join('/')
      const last = parts[n - 1]
      if (!path || !HAS_ID.test(path) || /^STORY-/i.test(last) || /\.[A-Za-z]\w*$/.test(last)) continue
      if (/^(\.{0,2}\/|~\/|\/)/.test(path)) {
        targets.push(A.storyOf(path.startsWith('~/') ? resolve(homedir(), path.slice(2)) : resolve(ctx.request.cwd, path), s.top, s))
      } else targets.push(A.storyOf(path, s.top, s))
    }
  }
  return unique(targets)
}

/** True when a name fits approvals.storyBranch itself (a name with no slash is a branch only then). */
function fitsPattern(s, name) {
  const body = s.storyBranch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('\\{story\\}', '\\d{1,4}\\.\\d{1,3}[a-z]?').replaceAll('\\*', '[^/]*')
  return new RegExp(`^${body}$`).test(name)
}

function decideAgent(ctx, home) {
  if (!isOn(home)) return {}
  const input = ctx.request.toolInput
  if (home.error) return { refusals: [refusalOf(ctx, home, {}, 'agent-start-guard')] }
  const targets = startTargets(ctx, home, input)
  if (targets.line) return { line: targets.line }
  return { refusals: targets.map((t) => refusalOf(ctx, home, t, 'agent-start-guard')).filter(Boolean) }
}

// ── the verdict ──────────────────────────────────────────────────────────────

/** What every verdict reads with: the kit's files, the request, and the settings read so far. */
async function contextOf(request, settings, A, L = null) {
  const [O, T] = [await kitModule('./opt-in.mjs'), await kitModule('./approvals-transcript.mjs')]
  return { A, O, L, request, settings, transcript: T.mainTranscript(request.transcriptPath) }
}

/** The pair rules' verdict (pair-guard.mjs); failed when a file it needs is gone and the kit lock lists it, or the mode
 * is not single (review A M4: approvals.mjs moved away); without pair-guard.mjs or session-roles.mjs {}. */
async function decidePair(request, settings) {
  const pair = await kitModule('./pair-guard.mjs')
  const gone = [...PAIR_FILES, '.saen/approvals.mjs'].filter((path) => !existsSync(resolve(KIT_TOP, path)))
  if (gone.length > 0 && kitListed(KIT_TOP, gone)) return { failed: true }
  const [A, roles] = [await kitModule('./approvals.mjs'), await kitModule('./session-roles.mjs')]
  if (pair === null || roles === null) return {}
  if (A === null) return roles.readMode(KIT_TOP).mode === 'single' ? {} : { failed: true }
  return pair.decidePair(await contextOf(request, settings, A), roles)
}

/** The command guard's call for the pair rules: null, { key } or { text } (pair-guard.mjs checkCommand). */
export async function checkPair(command, input, parser, lease) {
  const pair = await kitModule('./pair-guard.mjs')
  if (pair !== null) return pair.checkCommand(command, input, parser, lease)
  const text = String(command ?? input.tool_input?.file_path ?? input.tool_input?.notebook_path ?? '')
  return PAIR_WORD.test(text.toLowerCase()) && kitListed(KIT_TOP, PAIR_FILES) ? { key: 'internal' } : null
}

/** The verdict for a request (see the top of this file). An agent start has the pair rules' refusals first. */
export async function decide(request, settings = new Map()) {
  if (request.kind === 'pair') return decidePair(request, settings)
  if (request.kind !== 'agent') return decideGate(request, settings)
  const pair = await decidePair(request, settings)
  if (pair.failed) return pair
  const gate = await decideGate(request, settings)
  return pair.refusals?.length > 0 ? { ...gate, refusals: [...pair.refusals, ...(gate.refusals ?? [])] } : gate
}

async function decideGate(request, settings) {
  const A = await kitModule('./approvals.mjs')
  if (A === null) return kitListed(request.cwd) ? { failed: true } : {} // M6: a kit file the lock lists is missing
  const L = request.logs?.some((cmd) => cmd.paths.length > 0) ? await logsGuard() : null // linkedIn
  const ctx = await contextOf(request, settings, A, L)
  const home = settingsOf(ctx, request.cwd)
  if (request.kind === 'agent' && home.noRef) return { key: 'internal' }
  return request.kind === 'agent' ? decideAgent(ctx, home) : decideCommand(ctx, home)
}

let [kept, records] = [null, null]
/** The verdict from a worker thread, so a slow check can be given up (withLimit). With `keep` (the command guard, one
 * hook call) the next request goes to the same worker, which reads each repo's settings once for both. The promise's
 * `progress` ({ started, parts, part, at, seen }) follows the parts the worker names (1.8.8). */
export function runWorker(request, keep = false, progress = { started: Date.now(), parts: {}, part: 'start', at: Date.now(), seen: false }) {
  const promise = new Promise((done) => {
    const worker = (keep && kept) || new Worker(kitUrl('approvals-guard.mjs'), { workerData: { approvalsGuard: request, keep } })
    if (worker === kept) worker.postMessage(request)
    if (keep) kept = worker
    worker.unref()
    const hear = (m) => (typeof m?.guardPart !== 'string' ? (worker.off('message', hear), done(m)) : Object.assign(progress, {
      parts: { ...progress.parts, [progress.part]: (progress.parts[progress.part] ?? 0) + m.at - progress.at }, part: m.guardPart, at: m.at, seen: true }))
    worker.on('message', hear)
    for (const event of ['error', 'exit']) worker.once(event, () => done({ failed: true }))
  })
  return Object.assign(promise, { progress })
}

/** The promise's value, or { slow: true } after `ms`. */
export function withLimit(promise, ms = LIMIT_MS) {
  let timer
  const late = new Promise((done) => (timer = setTimeout(() => done({ slow: true }), ms)))
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

/** Each refusal passes only with a good override, logged; else its lines. An `approvals <folder>` one never passes here:
 * it is owner-only, and only override-first.mjs ownerBar passes it (kit 1.9.0). */
export async function settle(verdict, envOverride) {
  const refusals = verdict.refusals ?? []
  if (refusals.length === 0) return null
  const lease = await kitModule('./require-lease.mjs')
  const reasons = refusals.map((r) => lease?.overrideReason(r.override === undefined ? envOverride : r.override) ?? null)
  const unmet = reasons.findIndex((reason, n) => reason === null || /^approvals (?!slow check)/.test(refusals[n].pattern))
  if (unmet >= 0) return refusals[unmet].lines
  // Every override is logged before the call passes; one that cannot be is a refusal.
  for (const [n, refusal] of refusals.entries()) if (!(await lease.logOverride(refusal.pattern, reasons[n]))) return [...lease.unlogged, ...refusal.lines]
  return null
}

/** 1.8.7: what a command check given up may pass by override (slowRefusals), or null; 1.8.8: and by a stored verdict. */
export function slowPassable(request, gate) {
  const { kind, unreadable, gitEnv, dates, keys, big, refFiles, logs = [], gits = [] } = request
  if (kind !== 'command' || unreadable || gitEnv || dates || keys || big || refFiles) return null
  if (logs.some((c) => c.writes || c.paths.length > 0)) return null
  const slow = slowRefusals(gits, gate) // 1.8.7: only what the not-approved path passes with an override
  return slow === null || slow.dirs.some((dir) => !existsSync(dir)) ? null : slow
}

/** 1.8.6: whether a check given up (withLimit's { slow }) passes by a logged override (docs/reference.md; 1.8.7). */
export async function settleSlow(request, gate, env = process.env.SAEN_GUARD_OVERRIDE) {
  const slow = slowPassable(request, gate)
  return slow !== null && (await settle({ refusals: slow.refusals }, env)) === null
}

if (!isMainThread && workerData?.approvalsGuard) {
  records = await kitModule('./guard-records.mjs')
  await records?.ready() // a stored verdict needs the core files; the parts do not
  records?.watchParts((m) => parentPort.postMessage(m))
  const settings = new Map()
  const answer = (request) => decide(request, settings).then((v) => parentPort.postMessage(v), () => parentPort.postMessage({ failed: true }))
  if (workerData.keep) parentPort.on('message', answer)
  answer(workerData.approvalsGuard)
}
