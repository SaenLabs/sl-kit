#!/usr/bin/env node
// push-rules.mjs: the guard's rules for a git push of an epic's integration branch or the release branch (kit 1.9.8,
// story 119.5).
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo. Node built-ins, git,
// opt-in.mjs (gitEnv, SAFE_GIT) and rules-198.mjs (readDefaultRelease) beside it; importing this file runs nothing.
// The command guard's one call (checklist-guard.mjs guardWrites) loads it through approvals-guard.mjs kitModule (missing
// while the kit lock lists it: the internal refusal) and gives it the guard's reader and the helper (kitModule). A
// MISTAKE GUARD, NOT A SECURITY BOUNDARY (M3).
//
// wipPush({ command, input, cwd, parser, helper }) -> a promise of { key, text } or null: the guard's one call for a
// push. It reads the pushes of the text once (pushesOf) and runs each rule of RULES on them; the first refusal wins.
// THE EXTENSION POINT: a later push rule is one more entry of RULES, { key, judge(push, ctx) -> a promise of a refusal
// line or null }; its key goes on a list of override-first.mjs, and neither command-guard.mjs nor checklist-guard.mjs
// needs a change.
//
// THE PUSHES (pushesOf): each `git push <remote> <refspec>...` of the text, in every text a shell runs too, as
// command-guard.mjs's own push check reads it (that check has already refused a force push, one to main or master, a
// word that is not literal and an unknown option): the folder is the hook's, then a literal `cd`, then `git -C <dir>`; a
// refspec is `<dst>` or `<src>:<dst>` (`refs/heads/` or `heads/` taken off dst, as git reads both; an empty src, a
// delete, is not read). A push whose
// folder cannot be read (a cd of a variable, a cd that may not run) is refused, as is a text with `push` that the reader
// cannot read: doubt refuses.
//
// THE WIP RULE (key `wip-push`, design attack M1): a push whose dst is an epic's integration branch (it starts with
// the part before the first `{` of integrationBranch, as the work tree, HEAD and each default ref set it; the kit's
// `feature/epic-{NN}-{slug}` when none does), or fits releaseChecks.branch (rules-198.mjs readDefaultRelease; one `*`
// is any text without `/`) when that names a branch other than the default branch (when those settings cannot be read,
// every branch is judged), is refused when a commit of src not on the remote ref (refs/remotes/<remote>/<dst>; else not
// on any of the remote's refs) has a subject that starts with wip, fixup!, squash! or amend! (case and leading spaces
// ignored). The line names the commit (12 hex) and ends with the owner-away words: owner-only, it passes only with
// override-first.mjs ownerKey (the reason quotes the owner's own words, newer than this repo's newest wip-push refusal);
// the agent's own SAEN_GUARD_OVERRIDE never passes it. A push to the default branch keeps 1.9.7's refusal (`main`). Git
// that cannot answer is a refusal.
//
// THE RE-REVIEW RULE (kit 1.9.8, story 119.20, A2-M18; key `wip-push`, owner-only as above): a push whose dst is the
// integration branch of an epic folder under docs/epics/ at the pushed commit (integrationBranch's {NN} and {slug}
// filled) is refused while rereview-gate.mjs rereviewLines(top, epic, pushed commit, system, { push: true }) prints a
// refusing line (it holds rules198 itself: an epic under the 1.9.7 rules gets none; with no final review yet a push gets
// none, as there is no fix pass to re-review: NO_FINAL is the PR gate's), each line printed. rereview-gate.mjs is loaded beside this
// file (both layers install into .saen/) through helper.kitModule; missing while the kit lock lists it (helper.kitListed,
// as command-guard.mjs treats check-gate.mjs), or failing to load: refused.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gitEnv, SAFE_GIT } from './opt-in.mjs'
import { readDefaultRelease } from './rules-198.mjs'

const GIT_MS = 10_000
const MAX_COMMITS = 20_000
export const WIP = /^\s*(?:wip|fixup!|squash!|amend!)/i
const DEFAULT_TEMPLATE = 'feature/epic-{NN}-{slug}'
const DEFAULT_REFS = ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master']
const OWNER_AWAY = 'Only the owner can pass this. Tell the owner in your next message with this line, then go on with the stories that are not blocked. Do not set SAEN_GUARD_OVERRIDE for the owner.' // require-lease.mjs OWNER_AWAY

/** git in `dir`: { ok, out }. */
const git = (dir, ...args) => {
  const r = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], {
    cwd: dir, env: gitEnv({ LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }),
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: GIT_MS, maxBuffer: 64 * 1024 * 1024,
  })
  return { ok: r.status === 0 && !r.error, out: r.stdout ?? '' }
}
const jsonOf = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

// ── the pushes ───────────────────────────────────────────────────────────────

/** The pushes of a text (see the top of this file): [{ dir, remote, src, dst, override }], or null when a push's folder
 * or the text cannot be read. */
export function pushesOf(parser, command, cwd) {
  const scan = { table: [{ words: ['git'] }], found: [], scripts: [], cwd, budget: { work: 0 }, holds: (text) => /git/i.test(text), strictCd: true }
  try {
    parser.brokerList(new parser.Reader(command, 0, scan.budget).list(), null, scan)
  } catch {
    return null
  }
  const pushes = []
  for (const { words, cwd: at, override } of scan.found) {
    const args = words.slice(1).map((w) => w.value)
    let dir = at
    let j = 0
    for (; j < args.length && args[j].startsWith('-'); j++) {
      if (args[j] === '-C') dir = dir === null || args[j + 1] === undefined ? null : resolve(dir, args[++j])
      else if (/^(-c|--config-env)$/.test(args[j])) j++
    }
    if (args[j] !== 'push') continue
    if (dir === null) return null
    const positional = []
    let options = true
    for (const v of args.slice(j + 1)) {
      if (options && v === '--') options = false
      else if (!options || !v.startsWith('-')) positional.push(v)
    }
    const [remote, ...refs] = positional
    for (const ref of refs) {
      const parts = ref.split(':')
      const src = parts[0]
      if (src === '') continue
      pushes.push({ dir: resolve(cwd, dir), remote, src, dst: parts.at(-1).replace(/^(?:refs\/)?heads\//, ''), override })
    }
  }
  return pushes
}

// ── the wip rule ─────────────────────────────────────────────────────────────

const safely = (fn, fallback) => {
  try {
    return fn()
  } catch {
    return fallback
  }
}
/** The integrationBranch templates of the work tree, HEAD and each default ref (the kit's when none sets one). */
function templatesOf(top) {
  const settings = [jsonOf(safely(() => readFileSync(resolve(top, '.saen', 'process.json'), 'utf8'), 'null'))]
  for (const ref of ['HEAD', ...DEFAULT_REFS]) {
    const shown = git(top, 'show', `${ref}:.saen/process.json`)
    if (shown.ok) settings.push(jsonOf(shown.out))
  }
  const templates = settings.map((s) => s?.integrationBranch).filter((t) => typeof t === 'string' && t !== '')
  return templates.length > 0 ? templates : [DEFAULT_TEMPLATE]
}
/** True when `name` is an epic's integration branch in the repo `top` (see the top of this file). */
const integration = (top, name) => templatesOf(top).some((t) => (t.includes('{') ? name.startsWith(t.slice(0, t.indexOf('{'))) : name === t))
/** The epic folder under docs/epics/ at `commit` whose integration branch (a template, {NN} and {slug} filled) is `name`, or null. */
function epicOf(top, name, commit) {
  const listed = git(top, 'ls-tree', '-d', '--name-only', `${commit}:docs/epics`)
  const templates = templatesOf(top)
  for (const folder of listed.ok ? listed.out.split('\n') : []) {
    const m = /^(\d{1,4})-([A-Za-z0-9][A-Za-z0-9._-]{0,99})$/.exec(folder)
    if (m && templates.some((t) => t.replace('{NN}', m[1]).replace('{slug}', m[2]) === name)) return folder
  }
  return null
}
/** The default branch's name: origin/HEAD's target, else main, else master. */
function defaultName(top) {
  const head = git(top, 'symbolic-ref', '-q', 'refs/remotes/origin/HEAD')
  const named = /^refs\/remotes\/origin\/(\S+)$/.exec(head.out.trim())?.[1]
  if (head.ok && named) return named
  return ['refs/remotes/origin/main', 'refs/heads/main'].some((ref) => git(top, 'rev-parse', '--verify', '-q', ref).ok) ? 'main' : 'master'
}
const branchFits = (pattern, name) => new RegExp(`^${pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`).test(name)

/** True when the push's dst is guarded by the wip rule. */
function guarded(push, ctx) {
  if (integration(ctx.top, push.dst)) return true
  const release = readDefaultRelease(ctx.top)
  if (release.error || typeof release.branch !== 'string') return true // doubt: every branch is judged
  return release.branch !== defaultName(ctx.top) && branchFits(release.branch, push.dst)
}

/** The wip rule's line for a push, or null. */
async function wipJudge(push, ctx) {
  if (!safely(() => guarded(push, ctx), true)) return null
  const src = git(ctx.top, 'rev-parse', '--verify', '-q', `${push.src}^{commit}`)
  if (!src.ok) return null // nothing to push: git refuses it itself
  const tracking = `refs/remotes/${push.remote}/${push.dst}`
  const known = git(ctx.top, 'rev-parse', '--verify', '-q', `${tracking}^{commit}`).ok
  const remotes = git(ctx.top, 'remote').out.split('\n').includes(push.remote)
  const not = known ? [tracking] : [remotes ? `--remotes=${push.remote}/*` : '--remotes']
  const log = git(ctx.top, 'log', `--max-count=${MAX_COMMITS}`, '--format=%H%x00%s', src.out.trim(), '--not', ...not, '--')
  if (!log.ok) return 'the commits of this push cannot be read, so it is refused.'
  const wip = log.out.split('\n').map((row) => row.split('\0')).find(([hash, subject]) => /^[0-9a-f]{40,64}$/.test(hash) && WIP.test(subject ?? ''))
  return wip ? `a push of an integration or release branch carries the commit ${wip[0].slice(0, 12)}, whose subject starts with wip, fixup!, squash! or amend!: squash or reword it before this push.` : null
}

/** THE RE-REVIEW RULE's line for a push (119.20 DW-8, see the top of this file), or null. */
async function rereviewJudge(push, ctx) {
  const src = git(ctx.top, 'rev-parse', '--verify', '-q', `${push.src}^{commit}`)
  if (!src.ok) return null // nothing to push: git refuses it itself
  const epic = safely(() => epicOf(ctx.top, push.dst, src.out.trim()), null)
  if (epic === null) return null
  let gate
  try {
    gate = await ctx.helper?.kitModule('./rereview-gate.mjs')
  } catch {
    return 'rereview-gate.mjs cannot be loaded, so the re-review of the fix pass cannot be judged and this push is refused.'
  }
  if (!gate) return safely(() => ctx.helper?.kitListed?.(ctx.top, ['.saen/rereview-gate.mjs']), true) !== false
    ? 'rereview-gate.mjs is missing while the kit lock lists it, so the re-review of the fix pass cannot be judged and this push is refused.' : null
  const lines = safely(() => gate.rereviewLines(ctx.top, epic, src.out.trim(), undefined, { push: true }).filter(gate.refuses), ['re-review: the fix pass cannot be judged'])
  return lines.length > 0 ? `${lines.join('\n')}\n(a push of the integration branch of ${epic} waits for this, as the epic PR does.)` : null
}

/** THE EXTENSION POINT (see the top of this file): each push rule, in order. THE RE-REVIEW RULE keeps the key
 * `wip-push` (owner-only), as the guard refusal keys and override-first.mjs's lists stay as 119.5 set them. */
export const RULES = [{ key: 'wip-push', judge: wipJudge }, { key: 'wip-push', judge: rereviewJudge }]

/** The guard's one call for a push (see the top of this file). */
export async function wipPush({ command, input, cwd, parser, helper }) {
  if (typeof command !== 'string' || !command.toLowerCase().replace(/['"\\]/g, '').includes('push')) return null
  const pushes = pushesOf(parser, command, cwd)
  const away = (await helper?.kitModule('./require-lease.mjs'))?.OWNER_AWAY ?? OWNER_AWAY
  if (pushes === null) return { key: 'wip-push', text: `the folder or the text of this push cannot be read, so it is refused.\n${away}` }
  const first = await helper?.kitModule('./override-first.mjs')
  for (const push of pushes) {
    const top = git(push.dir, 'rev-parse', '--show-toplevel')
    if (!top.ok) continue // not a repo: git refuses the push itself
    for (const rule of RULES) {
      const line = await rule.judge(push, { top: top.out.trim(), input, helper })
      if (line === null) continue
      if (await first?.ownerKey?.(helper, rule.key, input, push.override)) continue
      return { key: rule.key, text: `${line}\n${away}` }
    }
  }
  return null
}
