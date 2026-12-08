#!/usr/bin/env node
// approvals-guard.mjs: the approval gate of the command guard and of the agent-start guard (kit 1.8.1).
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, git, and the core layer's approvals.mjs, approvals-transcript.mjs and opt-in.mjs beside it.
// Without approvals.mjs nothing of this applies. Importing this file runs nothing, except in the worker it starts.
//
// decide(request) gives the verdict; runWorker(request) gives it from a worker thread, so withLimit(promise, ms) can
// give up on a slow system (LIMIT_MS, 8 s) while git or a long session log is still being read.
//
// A request is { kind, cwd, transcriptPath, ... }:
//   command  gits: [{ cwd, args: [{ value, literal }], override }] (the words after `git`; cwd null when a `cd`
//            before it cannot be read), dates (GIT_COMMITTER_DATE= or GIT_AUTHOR_DATE= in the text), gitEnv
//            (GIT_DIR=, GIT_WORK_TREE= or GIT_COMMON_DIR= in the text), unreadable (the text could not be read),
//            logs: [{ program, values, writes }] (the commands that name the session logs' folder).
//   agent    toolInput: the Agent or Task tool's input.
// The verdict is {} (nothing to refuse), { key } (a fixed reason of the guard), { line } (a fixed line), { refusals:
// [{ lines, pattern, override }] } (each epic not approved: 107.1's lines; the caller takes a logged override), or
// { failed: true }.
//
// GATE POINTS, with the gate on (approvals.since, else the kit lock's date) in the repo the git command runs in:
//   (a) a story branch or story worktree made: `git worktree add` (-b, -B, --orphan, the commit-ish, the path),
//       `git branch <name>` (also -c, -C, -m, -M: the new name), `git switch -c|-C|--create|--force-create|--orphan`,
//       `git checkout -b|-B|--orphan`;
//   (b) on a story branch, in a story worktree, or on the epic's integration branch (R-Q1): `git commit` unless every
//       path it commits (staged, pathspecs, --amend's commit) is under docs/epics/<NN>-*/ of that epic; merge,
//       cherry-pick, revert, am, rebase and pull, except --abort and --quit.
//       R5: the index is read before the command runs, so a staging step earlier in the same text (`git add`, `rm`,
//       `mv`, `checkout <paths>`, `restore --staged`) adds the paths it names; one whose paths can't be known (`.` and
//       other folders outside the epic's, globs, `-A`, `-u`, no path, a variable; `reset`, `stash pop|apply`, `apply
//       --cached|--index`, `update-index`, `read-tree`; `commit -a|--all`) makes the commit count as code.
// The repo and branch are those of the hook's cwd, then each `cd <dir>`, then each `git -C <dir>`.
import { spawnSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, relative, resolve } from 'node:path'
import process from 'node:process'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'

export const LIMIT_MS = 8000
const GIT_MS = 5000
const STORY_REF = /STORY-(\d{1,4}\.\d{1,3})(?!\d|\.\d)/g
const HAS_ID = /(?<![\d.])\d{1,4}\.\d{1,3}(?![\d.])/
const GLOBAL_VALUE = new Set(['-c', '--config-env', '--namespace', '--super-prefix', '--attr-source', '--shallow-file', '--exec-path'])
const OTHER_REPO = /^--(git-dir|work-tree|namespace)(=|$)/
const STAGES = new Set(['add', 'rm', 'mv', 'restore'])
const MAKES_COMMITS = new Set(['merge', 'cherry-pick', 'revert', 'am', 'rebase', 'pull'])
const STOPS = new Set(['--abort', '--quit'])
const NOT_CREATE = /^(-d|-D|--delete|-l|--list|-a|--all|-r|--remotes|-v|-vv|--verbose|--show-current|--contains|--no-contains|--merged|--no-merged|--points-at|--format|--sort|--edit-description|--set-upstream-to|-u|--unset-upstream|--column|--no-column|-i|--ignore-case)(=|$)/
const RENAME = /^(-m|-M|--move|-c|-C|--copy)$/
const COMMIT_LONG_VALUE = /^--(message|file|author|date|template|reuse-message|reedit-message|fixup|squash|cleanup|trailer)$/
const READ_ONLY = new Set(['cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'ls', 'wc', 'jq', 'stat', 'file', 'du', 'diff', 'cmp',
  'uniq', 'cut', 'tr', 'nl', 'readlink', 'realpath', 'test', '[', 'echo', 'printf', 'cd', 'pwd', 'less', 'more', 'find', 'sort', 'basename', 'dirname'])
const WRITES_FROM_READ = /^(-delete|-exec|-execdir|-ok|-okdir|-fprint.*|-fls|-o|--output(=.*)?)$/

export const LINES = Object.freeze({
  dates: 'GIT_COMMITTER_DATE and GIT_AUTHOR_DATE are not set for git while approvals are on: an epic starts at its commit dates.',
  logs: 'the session logs (~/.claude/projects) are not written or edited while approvals are on: the approvals check reads them.',
  builder: 'agent-start-guard: a builder start must name its story (STORY-<id>)',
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

/** True when approvals.mjs is beside this file: without it nothing of the gate applies, and nothing need be read. */
export async function available() {
  return (await kitModule('./approvals.mjs')) !== null
}

// ── the repo ─────────────────────────────────────────────────────────────────

function gitIn(top, args, gitEnv, safe) {
  const r = spawnSync('git', ['--no-replace-objects', ...safe, ...args], {
    cwd: top, env: gitEnv({ LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' }), stdio: ['ignore', 'pipe', 'pipe'], timeout: GIT_MS, maxBuffer: 16 * 1024 * 1024,
  })
  return { ok: r.status === 0 && !r.error, out: r.stdout ? r.stdout.toString('utf8') : '' }
}

/** The settings of the repo `dir` is in: { top, since, ... }, { error, top } or { noRepo: true }; read once per folder. */
function settingsOf(ctx, dir) {
  if (ctx.settings.has(dir)) return ctx.settings.get(dir)
  let found
  if (!ctx.O.findTop(dir).ok) found = { noRepo: true }
  else {
    const opened = ctx.O.openRepo(dir)
    found = opened.ok ? { ...ctx.A.readSettings(opened.top), top: opened.top } : { error: opened.error, top: dir }
  }
  ctx.settings.set(dir, found)
  return found
}
const isOn = (s) => !s.noRepo && (Boolean(s.error) || s.since !== null)

// ── the git command ──────────────────────────────────────────────────────────

const valueOf = (args, j) => (args[j]?.literal ? args[j].value : null)

/** What a git command is, for the gate: null (not a gate point), { unreadable }, { dirs, create } or { dirs, branch }. */
export function classify(args) {
  const dirs = []
  let otherRepo = false
  let i = 0
  for (; i < args.length; i++) {
    if (!args[i].literal) return { unreadable: true }
    const v = args[i].value
    if (!v.startsWith('-')) break
    if (v === '-C') {
      if (valueOf(args, i + 1) === null) return { unreadable: true }
      dirs.push(args[++i].value)
    } else if (OTHER_REPO.test(v)) {
      otherRepo = true
      if (!v.includes('=')) i++
    } else if (GLOBAL_VALUE.has(v)) i++
  }
  if (i >= args.length) return null
  const verb = args[i].value
  const rest = args.slice(i + 1)
  const point = pointOf(verb, rest)
  if (point === null) return null
  return otherRepo || point.unreadable ? { unreadable: true } : { dirs, ...point }
}

function pointOf(verb, rest) {
  if (verb === 'worktree') return rest[0]?.literal === false ? { unreadable: true } : rest[0]?.value === 'add' ? worktreeAdd(rest.slice(1)) : null
  if (verb === 'branch') return branchCreate(rest)
  if (verb === 'switch') return switchCreate(rest, /^(-c|-C|--create|--force-create|--orphan)$/)
  if (verb === 'checkout') return switchCreate(rest, /^(-b|-B|--orphan)$/) ?? staging(verb, rest)
  if (verb === 'commit') return commitPaths(rest)
  if (STAGES.has(verb)) return staging(verb, rest)
  if (verb === 'reset' || verb === 'update-index' || verb === 'read-tree') return { stage: null }
  if (verb === 'stash') return rest[0]?.literal === false || /^(pop|apply)$/.test(rest[0]?.value) ? { stage: null } : null
  if (verb === 'apply') return rest.some((a) => !a.literal || /^--(cached|index)$/.test(a.value)) ? { stage: null } : null
  if (MAKES_COMMITS.has(verb)) return rest.some((a) => a.literal && STOPS.has(a.value)) ? null : { branch: { verb } }
  return null
}

/** A staging step (R5): { stage: [paths as written] }, { stage: null } (paths not known), or null (stages nothing). */
function staging(verb, args) {
  const before = []
  const specs = []
  let dashes = false
  let staged = verb !== 'restore'
  for (const a of args) {
    if (!a.literal) return { stage: null }
    const v = a.value
    if (dashes || !v.startsWith('-')) (dashes ? specs : before).push(v)
    else if (v === '--') dashes = true
    else if (/^--(all|update|interactive|pathspec-from-file|no-ignore-removal)(=|$)/.test(v) || /^-[^-]*[Aui]/.test(v)) return { stage: null }
    else if (v === '--staged' || /^-[^-]*S/.test(v)) staged = true
  }
  if (!staged) return null
  if (verb !== 'checkout') specs.unshift(...before)
  else if (dashes ? before.length === 0 : before.length < 2) return null // from the index, or a branch switch
  else if (!dashes) specs.push(...before.slice(1))
  return specs.length === 0 ? { stage: null } : { stage: specs }
}

function worktreeAdd(args) {
  const names = []
  const positionals = []
  let after = false
  for (let j = 0; j < args.length; j++) {
    if (!args[j].literal) return { unreadable: true }
    const v = args[j].value
    if (after || !v.startsWith('-')) positionals.push(v)
    else if (v === '--') after = true
    else if (/^(-b|-B|--orphan)$/.test(v)) {
      if (valueOf(args, j + 1) === null) return { unreadable: true }
      names.push(args[++j].value)
    } else if (/^-[bB]./.test(v)) names.push(v.slice(2))
    else if (v === '--reason') j++
  }
  return { create: { names: [...names, ...positionals.slice(1, 2)], paths: positionals.slice(0, 1) } }
}

function branchCreate(args) {
  if (args.some((a) => !a.literal)) return { unreadable: true }
  const values = args.map((a) => a.value)
  if (values.some((v) => NOT_CREATE.test(v))) return null
  const positionals = values.filter((v) => !v.startsWith('-'))
  const name = values.some((v) => RENAME.test(v)) ? positionals.at(-1) : positionals[0]
  return name === undefined ? null : { create: { names: [name], paths: [] } }
}

function switchCreate(args, flag) {
  for (let j = 0; j < args.length; j++) {
    const v = args[j].literal ? args[j].value : ''
    const long = /^(--create|--force-create|--orphan)=(.+)$/.exec(v)
    const short = /^-([cCbB])(.+)$/.exec(v)
    let name
    if (flag.test(v)) name = valueOf(args, j + 1) ?? false
    else if (long && flag.test(long[1])) name = long[2]
    else if (short && flag.test(`-${short[1]}`)) name = short[2]
    if (name === false) return { unreadable: true }
    if (name !== undefined) return { create: { names: [name], paths: [] } }
  }
  return null
}

/** `git commit`: { branch: { verb, all, include, amend, pathspecs } } (the paths it may commit). */
function commitPaths(args) {
  const c = { verb: 'commit', all: false, include: false, amend: false, pathspecs: [] }
  let after = false
  for (let j = 0; j < args.length; j++) {
    const a = args[j]
    if (after || !(a.literal ? a.value : '-').startsWith('-')) {
      if (!a.literal) return { unreadable: true }
      c.pathspecs.push(a.value)
      continue
    }
    if (!a.literal) continue // a value-less flag cannot be unknown; a message's value is skipped below
    const v = a.value
    if (v === '--') after = true
    else if (/^--pathspec-from-file/.test(v)) return { unreadable: true }
    else if (v === '--all' || v === '--interactive' || v === '--patch') c.all = true
    else if (v === '--include') c.include = true
    else if (v === '--amend') c.amend = true
    else if (COMMIT_LONG_VALUE.test(v)) j++
    else if (/^-[^-]/.test(v)) {
      for (let k = 1; k < v.length; k++) {
        const f = v[k]
        if (f === 'a' || f === 'p') c.all = true
        else if (f === 'i') c.include = true
        else if ('mFCct'.includes(f)) {
          if (k === v.length - 1) j++
          break
        } else if (f === 'S' || f === 'u') break
      }
    }
  }
  return { branch: c }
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

/** (b): the story or epic whose branch or worktree `top` is on, when the command makes a commit that counts. */
function onBranch(ctx, s, dir, point, stages) {
  const { A } = ctx
  const head = gitIn(s.top, ['symbolic-ref', '--quiet', '--short', 'HEAD'], ctx.O.gitEnv, ctx.O.SAFE_GIT)
  const branch = head.ok ? head.out.trim() : ''
  const target = (branch && A.storyOf(branch, s.top, s)) || A.storyOf(s.top, s.top, s) || (branch && integrationEpic(s, branch))
  if (!target) return []
  if (point.verb === 'commit' && docsOnly(ctx, s.top, dir, point, target.epic, stages)) return []
  return [target]
}

/** True when every path the commit may hold is under docs/epics/<NN>-*\/ of epic `epic` (stages: R5, earlier steps). */
function docsOnly(ctx, top, dir, point, epic, stages) {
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
  if (point.all || here === null) return false
  for (const step of stages) if (step.top === null || (step.top === top && (step.specs === null || !named(step.here, step.specs)))) return false
  if (point.pathspecs.length > 0) {
    if (!named(here, point.pathspecs)) return false
    if (point.include) paths.push(...(staged() ?? ['?']))
  } else paths.push(...(staged() ?? ['?']))
  if (point.amend) paths.push(...(run(['diff-tree', '-r', '--root', '--no-commit-id', '--name-only', '-z', '--no-renames', 'HEAD']) ?? ['?']))
  return paths.every((p) => {
    const m = /^docs\/epics\/(\d{1,4})-[^/]+(\/|$)/.exec(p)
    return m !== null && Number(m[1]) === epic && !p.split('/').includes('..')
  })
}

function realOf(dir) {
  try {
    return realpathSync(dir)
  } catch {
    return null
  }
}

/** A staging step's repo and paths: { top: null } when its repo can't be known (it then counts for every commit). */
function stageOf(ctx, g, point) {
  const dir = g.cwd === null ? null : point.dirs.reduce((at, d) => resolve(at, d), g.cwd)
  const s = dir !== null && existsSync(dir) ? settingsOf(ctx, dir) : { error: true }
  if (s.noRepo) return null
  const here = s.error ? null : realOf(dir)
  return here === null ? { top: null } : { top: s.top, here, specs: point.stage }
}

/** (a): the stories a branch or worktree made by the command belongs to. */
function created(ctx, s, dir, point) {
  const { A } = ctx
  return [...point.names.map((name) => A.storyOf(name, s.top, s)), ...point.paths.map((path) => A.storyOf(resolve(dir, path), s.top, s))]
}

function refusalOf(ctx, s, target, prefix, override) {
  const result = ctx.A.gate({ repo: s.top, story: target.story, epic: target.story ? undefined : target.epic, transcriptPath: ctx.transcript })
  if (result.allowed) return null
  return { lines: ctx.A.refusalLines(result, prefix), pattern: `approvals ${result.epic ?? `epic ${target.epic ?? '?'}`}`, override }
}

function decideCommand(ctx, home) {
  const r = ctx.request
  const homeOn = isOn(home)
  if (homeOn && r.dates && r.gits.length > 0) return { line: `command-guard: ${LINES.dates}` }
  if (homeOn && r.logs.some((cmd) => writesLogs(cmd, r.logs))) return { line: `command-guard: ${LINES.logs}` }
  if (homeOn && r.unreadable) return { key: 'unreadable' }
  const refusals = []
  const stages = []
  for (const g of r.gits) {
    const point = classify(g.args)
    if (point === null) continue
    if (point.stage !== undefined) {
      stages.push({ g, point }) // read only when a commit follows
      continue
    }
    if (g.cwd === null || point.unreadable) {
      if (homeOn) return { key: 'unreadable' }
      continue
    }
    const dir = (point.dirs ?? []).reduce((at, d) => resolve(at, d), g.cwd)
    if (!existsSync(dir)) {
      if (homeOn) return { key: 'unreadable' }
      continue
    }
    const s = settingsOf(ctx, dir)
    if (!isOn(s)) continue
    if (r.gitEnv) return { key: 'unreadable' }
    const targets = s.error ? [{}] : unique(point.create ? created(ctx, s, dir, point.create) : onBranch(ctx, s, dir, point.branch, stages.map((e) => stageOf(ctx, e.g, e.point)).filter(Boolean)))
    for (const target of targets) {
      const refusal = refusalOf(ctx, s, target, 'command-guard', g.override)
      if (refusal) refusals.push(refusal)
    }
  }
  return { refusals }
}

/** True when a command that names the logs' folder may write there (any command after a `cd` into it counts too). */
function writesLogs(cmd, all) {
  const after = all.slice(0, all.indexOf(cmd)).some((c) => c.program === 'cd' && c.names)
  if (!cmd.names && !after) return false
  if (cmd.writes || !READ_ONLY.has(cmd.program)) return true
  return cmd.values.some((v) => WRITES_FROM_READ.test(v)) && ['find', 'sort'].includes(cmd.program)
}

// ── the agent start ──────────────────────────────────────────────────────────

/** The stories an Agent or Task start names (Gate points, in BATCHES): [{ story, epic }], or { line }. */
function startTargets(ctx, s, input) {
  const { A } = ctx
  const texts = [input.prompt, input.description].filter((t) => typeof t === 'string')
  const named = [...new Set(texts.flatMap((t) => [...t.matchAll(STORY_REF)].map((m) => m[1])))]
  const byName = named.map((story) => ({ story, epic: Number(story.split('.')[0]) }))
  const targets = []
  if (input.subagent_type === 'sl-builder') {
    if (byName.length === 0) return { line: LINES.builder }
    targets.push(...byName)
  }
  if (input.isolation === 'worktree') targets.push(...byName)
  const prompt = typeof input.prompt === 'string' ? input.prompt : ''
  for (const raw of prompt.split(/[\s`"'()<>[\]{},;|*]+/)) {
    const token = raw.replace(/[.:!?]+$/, '')
    if (!token || token.includes('://')) continue
    const last = basename(token.replace(/\/+$/, ''))
    if (/^STORY-/i.test(last) || /\.[A-Za-z]\w*$/.test(last)) continue
    if (!token.includes('/')) {
      if (fitsPattern(s, token)) targets.push(A.storyOf(token, s.top, s))
      continue
    }
    if (!HAS_ID.test(token)) continue
    if (/^(\.{0,2}\/|~\/)/.test(token)) {
      const abs = token.startsWith('~/') ? resolve(homedir(), token.slice(2)) : resolve(ctx.request.cwd, token)
      targets.push(A.storyOf(abs, s.top, s))
    } else targets.push(A.storyOf(token, s.top, s))
  }
  return unique(targets)
}

/** True when a name fits approvals.storyBranch itself (a name with no slash is a branch only then). */
function fitsPattern(s, name) {
  const body = s.storyBranch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('\\{story\\}', '\\d{1,4}\\.\\d{1,3}').replaceAll('\\*', '[^/]*')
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

/** The verdict for a request (see the top of this file). */
export async function decide(request) {
  const A = await kitModule('./approvals.mjs')
  if (A === null) return {}
  const O = await kitModule('./opt-in.mjs')
  const T = await kitModule('./approvals-transcript.mjs')
  const ctx = { A, O, request, settings: new Map(), transcript: T.mainTranscript(request.transcriptPath) }
  const home = settingsOf(ctx, request.cwd)
  return request.kind === 'agent' ? decideAgent(ctx, home) : decideCommand(ctx, home)
}

/** The verdict from a worker thread, so a slow check can be given up (withLimit). */
export function runWorker(request) {
  return new Promise((done) => {
    const worker = new Worker(kitUrl('approvals-guard.mjs'), { workerData: { approvalsGuard: request } })
    worker.unref()
    worker.once('message', done)
    worker.once('error', () => done({ failed: true }))
    worker.once('exit', () => done({ failed: true }))
  })
}

/** The promise's value, or { slow: true } after `ms`. */
export function withLimit(promise, ms = LIMIT_MS) {
  let timer
  const late = new Promise((done) => {
    timer = setTimeout(() => done({ slow: true }), ms)
  })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

/** Each refusal passes only with a good override, logged with the pattern `approvals <folder>`; else its lines. */
export async function settle(verdict, envOverride) {
  const refusals = verdict.refusals ?? []
  if (refusals.length === 0) return null
  const lease = await kitModule('./require-lease.mjs')
  const reasons = refusals.map((r) => lease?.overrideReason(r.override === undefined ? envOverride : r.override) ?? null)
  const unmet = reasons.findIndex((reason) => reason === null)
  if (unmet >= 0) return refusals[unmet].lines
  // Every override is logged before the call passes; one that cannot be is a refusal.
  for (const [n, refusal] of refusals.entries()) if (!(await lease.logOverride(refusal.pattern, reasons[n]))) return refusal.lines
  return null
}

if (!isMainThread && workerData?.approvalsGuard) {
  decide(workerData.approvalsGuard).then((v) => parentPort.postMessage(v), () => parentPort.postMessage({ failed: true }))
}
