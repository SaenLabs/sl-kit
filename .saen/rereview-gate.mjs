// rereview-gate.mjs: the fix pass after an epic's final review (kit 1.9.8, story 119.20). The fixes built after the
// final review stay unreviewed, except one case: a fix pass that adds lines in untrusted-input paths owes one more
// Fable review of only those new lines (a `fix-review` record, review-record.mjs) before the epic PR and each push of
// the integration branch. Its findings are fixed once, and that fix is not reviewed again. Also: a story added after
// Ready that sets a limit or accepts a numbered risk owes a design attack before READY (ruling R13).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's scripts beside it. It starts only git, from a list of arguments and never
// through a shell. It only reads. Importing it runs nothing; it has no command line. No function here throws.
//
// untrustedLines(top, epic, from, head, system) -> [{ path, count }] or { off: true } or { error } (A2-M16): the added
//   lines that are not blank of the commits in from..head that no default ref holds (`git log --format= --remerge-diff
//   --no-renames --unified=0 -p <from>..<head> --not <each default ref>`, so a merge of the default branch brings
//   nothing, while a line a merge commit adds itself, a conflict's resolution or more, counts: --remerge-diff shows a
//   merge against git's own re-merge of its parents; it needs git 2.36 or later, and older git is an error naming its
//   version), in files that are code (not a test file by check-records.mjs isTestFile with the default refs'
//   checks.testFiles, not Markdown) and whose path fits a pattern of the default refs' riskyPaths["untrusted input"]
//   (opt-in.mjs readDefaultRiskyPaths), or is a `## Files` path (a backticked path of an item) of a story of the epic,
//   as committed at head, whose `**Risk**:` line holds the words `untrusted input` (case ignored). With no such pattern
//   and no such story: { off: true }. Detection is by path only.
//
// rereviewLines(top, epic, head, system, { push }) -> [line], only for an epic under rules-198.mjs rules198 (else []):
//   `re-review: off (no untrusted-input paths set)`                    informational, refuses nothing
//   `re-review: no final review record on this machine; run the PR check where the review was recorded`  (A2-H5),
//     only when the epic's commits no default ref holds add an untrusted line (none: no line), and never for `push`
//     (push-rules.mjs: a push before the final review has no fix pass to re-review; the PR gate still refuses)
//   `fix-review fix: <n> new untrusted lines not reviewed`             informational (A2-H6)
//   `re-review: <n> new lines in untrusted-input paths (<paths>) since the final review on <from 12>: node
//     .saen/review-record.mjs start --kind fix-review --epic <folder> --base <from> --commit <head>`   (A2-M17)
//   A review counts only when done, and a self-attested one only with no guard layer (no .saen/agent-runs.mjs and no
//   default ref's kit lock listing the guard), as plan-gate.mjs counts a design attack.
//   FROM is the commit of the epic's newest done review of kind final or security that head holds (newest by ancestry:
//   a review whose commit is an ancestor of another's is older; equal or unrelated commits by the done line's time,
//   A2-L7). No untrusted line in from..head: no line. Else the lines are covered only by a done fix-review of the epic
//   with that base whose commit head holds, when no commit after the fix-review's commit up to head adds an untrusted
//   line, its one fixed range <commit>..<fixed> apart; that range's untrusted lines are then counted in the
//   `fix-review fix:` line. refuses(line) tells a refusing line; a line that cannot be judged refuses (fails closed).
//
// attackOwed(top, epic, story, head, system) -> [line] (A2-M26, ruling R13), story-ready.mjs's one call, under
//   rules198: a story (its file path; epic null: the folder two above it) whose file is not in the tree of the epic's
//   Ready record's first commit (plan-gate.mjs readyAt; no Ready record: nothing owed here, the approvals gate refuses)
//   and whose Done When or Risk line holds a number followed by ms, s, min, h, KiB, MiB, GiB, KB, MB, GB, %, lines,
//   bytes or characters; or that changes a row of BATCHES.md's `## Limits shared across stories` table (a row at head
//   that the Ready commit's table does not hold, naming the story id or a path of its `## Files`); or whose text holds
//   `accepted risk` or names a ruling R<n> of BATCHES.md; needs a done design-attack record of the epic whose commit,
//   or its one fixed commit, holds the story file as at head (a self-attested one counts only with no guard layer, as
//   plan-gate.mjs counts it). Else:
//   `design attack owed: story <id> was added after Ready and sets a limit or accepts a numbered risk: node
//     .saen/review-record.mjs start --kind design-attack --epic <folder> --commit <head 12>`
//   Any other added story keeps the 1.9.7 exemptions (ruling R3, as narrowed by R13).
//
// releaseText(top, epics, system) -> a promise of Markdown for release-report.mjs (A2-H1, A2-H6): per epic
//   `carried approvals: <n>` (approvals-carry.mjs carriedCount) and `fix-review fix lines not reviewed: <n>` (the
//   untrusted lines of every done fix-review's fixed range).
//
// Exports: OFF, NO_FINAL, untrustedLines, rereviewLines, refuses, attackOwed, releaseText.
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { guardListed } from './approvals-mockups.mjs'
import { isTestFile, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { matchesPath, readDefaultChecks, readDefaultRiskyPaths } from './opt-in.mjs'
import { readyAt } from './plan-gate.mjs'
import { epicFiles, itemsOf, sectionsOf, STORY_FILE } from './plan-spec.mjs'
import { readLines, reviewsOf, SYSTEM as REVIEW_SYSTEM } from './review-store.mjs'
import { rules198 } from './rules-198.mjs'
import { safeText } from './run-ledger.mjs'

export const OFF = 're-review: off (no untrusted-input paths set)'
export const NO_FINAL = 're-review: no final review record on this machine; run the PR check where the review was recorded'
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const EPIC = /^\d{1,4}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const MARKDOWN = /\.(?:md|markdown)$/i
const UNTRUSTED = /untrusted input/i
const LIMIT = /(?<![\p{L}\p{N}.])\d+(?:[.,]\d+)?\s?(?:ms|s|min|h|KiB|MiB|GiB|KB|MB|GB|%|lines|bytes|characters)(?![\p{L}\p{N}])/u
const MAX_PATHS = 10
const MAX_STORY = 1024 * 1024
const short = (sha) => String(sha).slice(0, 12)
const why = (error) => safeText(String(error?.message ?? error)).slice(0, 300)
const systemOf = (given) => ({ ...RECORDS_SYSTEM, ...(given ?? {}) })
const storeOf = (top, system) => ({ ...REVIEW_SYSTEM, ...Object.fromEntries(['stateDir', 'wall', 'repo']
  .filter((key) => typeof system?.[key] === 'function').map((key) => [key, system[key]])), cwd: () => top })
const gitOf = (top, system) => (...args) => {
  const r = system.git(top, args)
  return { status: r.status, stdout: typeof r.stdout === 'string' ? r.stdout : String(r.stdout ?? '') }
}

/** The default refs' tips (check-chain.mjs defaultRefCommits's steps, copied: that file imports the check chain). */
function defaultTips(git) {
  const head = git('symbolic-ref', '-q', 'refs/remotes/origin/HEAD')
  const named = head.status === 0 && /^refs\/remotes\/origin\/\S+$/.test(head.stdout.trim()) ? [head.stdout.trim()] : []
  const resolved = (refs) => [...new Set(refs)].flatMap((ref) => {
    const r = git('rev-parse', '--verify', '-q', `${ref}^{commit}`)
    return r.status === 0 && COMMIT.test(r.stdout.trim()) ? [r.stdout.trim()] : []
  })
  const remote = resolved([...named, 'refs/remotes/origin/main', 'refs/remotes/origin/master'])
  return [...new Set(remote.length > 0 ? remote : resolved(['refs/heads/main', 'refs/heads/master']))]
}
/** The full id of the commit `name` names, or null. */
function commitOf(git, name) {
  const r = git('rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`)
  return r.status === 0 && COMMIT.test(r.stdout.trim()) ? r.stdout.trim() : null
}
const holds = (git, a, b) => a === b || git('merge-base', '--is-ancestor', a, b).status === 0
/** True when a story's `## Files` entry lists `path` (story-scope.mjs LISTED). */
const lists = (entry, path) => (entry.includes('*') ? matchesPath(entry, path) : entry.endsWith('/') ? path.startsWith(entry) : entry === path)
/** The paths of a story's `## Files` items (as story-scope.mjs lists them, without its parentheses rules): each
 * backticked span with a `/` or a `.` and no space, of every item that does not start `Read only` or `Not`. */
const filesEntries = (text) => (sectionsOf(text).get('Files') ?? []).flatMap((lines) => itemsOf(lines))
  .filter((item) => !/^(?:Read only|Not)\b/i.test(item.text))
  .flatMap((item) => [...item.text.matchAll(/`([^`\s]+)`/g)].map((m) => m[1].replace(/:\d+(?:-\d+)?$/, '')).filter((one) => /[/.]/.test(one)))
/** The first `**Risk**:` line's value, or ''. */
const riskOf = (text) => /^\*\*Risk\*\*:[ \t]*(.*?)[ \t]*\r?$/m.exec(text)?.[1] ?? ''

// ── the untrusted lines ──────────────────────────────────────────────────────

/** What counts as an untrusted-input path for `epic` at `head`: { patterns, entries, testFiles, off } or { error }. */
function scopeOf(top, epic, head) {
  const risky = readDefaultRiskyPaths(top)
  if (risky.error) return { error: `the default refs' riskyPaths are in error: ${why(risky.error)}` }
  const checks = readDefaultChecks(top)
  if (checks.error) return { error: `the default branch's .saen/process.json is in error: ${why(checks.error)}` }
  const patterns = risky.riskyPaths['untrusted input'] ?? []
  const files = epicFiles(top, epic, head) // throws: the caller's line refuses
  const unread = files.stories.find((story) => story.text === null && STORY_FILE.test(story.name))
  if (unread) return { error: `the story ${safeText(unread.name)} cannot be read at ${short(head)}: ${unread.problem}` }
  const entries = files.stories.filter((story) => story.text !== null && UNTRUSTED.test(riskOf(story.text)))
    .flatMap((story) => filesEntries(story.text) ?? [])
  return { patterns, entries, testFiles: checks.checks.testFiles, off: patterns.length === 0 && entries.length === 0 }
}

/** A path as git prints it after `b/`: a C-quoted one unquoted. */
function unquoted(text) {
  if (!text.startsWith('"')) return text
  const bytes = []
  const body = text.slice(1, text.endsWith('"') ? -1 : undefined)
  const escapes = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 }
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== '\\') bytes.push(...Buffer.from(body[i]))
    else if (/[0-7]{3}/.test(body.slice(i + 1, i + 4))) (bytes.push(parseInt(body.slice(i + 1, i + 4), 8)), (i += 3))
    else (bytes.push(escapes[body[i + 1]] ?? body.charCodeAt(i + 1)), (i += 1))
  }
  return Buffer.from(bytes).toString('utf8')
}

/** Why git is too old for --remerge-diff (2.36), or null. */
function oldGit(git) {
  const said = git('version').stdout.trim()
  const [major, minor] = (/^git version (\d+)\.(\d+)/.exec(said) ?? []).slice(1).map(Number)
  if (major === undefined) return `git cannot tell its version (${safeText(said).slice(0, 80)}), and --remerge-diff needs 2.36 or later`
  return major > 2 || (major === 2 && minor >= 36) ? null : `git ${major}.${minor} is older than 2.36, which --remerge-diff needs to read a merge's own lines: update git`
}

/** The counted lines of `range` (git log arguments) with `not` commits left out: [{ path, count }] or { error }. */
function counted(git, scope, range, not = []) {
  const old = oldGit(git)
  if (old !== null) return { error: old }
  const log = git('-c', 'core.quotePath=true', 'log', '--format=', '--remerge-diff', '--no-renames', '--unified=0', '-p',
    '--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '--src-prefix=a/', '--dst-prefix=b/', ...range,
    '--not', ...not, ...defaultTips(git), '--')
  if (log.status !== 0) return { error: `git cannot read the commits of ${range.join(' ')}` }
  const counts = new Map()
  const fits = (path) => path !== null && !MARKDOWN.test(path) && !isTestFile(path, scope.testFiles) &&
    (scope.patterns.some((pattern) => matchesPath(pattern, path)) || scope.entries.some((entry) => lists(entry, path)))
  let [path, inHunk, counts1] = [null, false, false]
  for (const line of log.stdout.split('\n')) {
    if (line.startsWith('diff --git ')) {
      [path, inHunk, counts1] = [null, false, false]
    } else if (!inHunk && line.startsWith('+++ ')) {
      const named = line.slice(4)
      path = named === '/dev/null' ? null : unquoted(named).replace(/^b\//, '')
      counts1 = fits(path)
    } else if (line.startsWith('@@')) {
      inHunk = true
    } else if (inHunk && counts1 && line.startsWith('+') && line.slice(1).trim() !== '') {
      counts.set(path, (counts.get(path) ?? 0) + 1)
    }
  }
  return [...counts].map(([one, count]) => ({ path: one, count })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}
const total = (found) => found.reduce((sum, one) => sum + one.count, 0)

/** The untrusted lines of from..head (the top of this file). */
export function untrustedLines(top, epic, from, head, given) {
  try {
    const system = systemOf(given)
    const scope = scopeOf(top, epic, head)
    if (scope.error) return { error: scope.error }
    if (scope.off) return { off: true }
    return counted(gitOf(top, system), scope, [`${from}..${head}`])
  } catch (error) {
    return { error: why(error) }
  }
}

// ── the gate ─────────────────────────────────────────────────────────────────

/** True when `line` of rereviewLines refuses (the informational lines do not). */
export const refuses = (line) => typeof line === 'string' && line.startsWith('re-review: ') && line !== OFF

/** The newest of `reviews` by ancestry, then by the done line's time (A2-L7). */
function newest(git, reviews) {
  const tops = reviews.filter((one) => !reviews.some((other) => other.commit !== one.commit && holds(git, one.commit, other.commit)))
  return tops.sort((a, b) => Date.parse(a.done.time) - Date.parse(b.done.time)).at(-1)
}

/** The re-review lines of the epic at head (the top of this file). */
export function rereviewLines(top, epic, head, given, { push = false } = {}) {
  try {
    if (!rules198(top, epic, head)) return []
    const system = systemOf(given)
    const git = gitOf(top, system)
    const at = commitOf(git, head)
    if (at === null) return [`re-review: git cannot read the commit ${safeText(String(head)).slice(0, 80)}`]
    const scope = scopeOf(top, epic, at)
    if (scope.error) return [`re-review: the untrusted-input paths cannot be read: ${scope.error}`]
    if (scope.off) return [OFF]
    const store = storeOf(top, system)
    const guard = existsSync(join(top, '.saen', 'agent-runs.mjs')) || guardListed(top) // a self-attested review counts only without it (plan-gate.mjs)
    const reviews = reviewsOf(readLines(store), store.wall()).filter((one) => one.epic === epic && one.state === 'done' &&
      (one.done.attested !== 'self' || !guard))
    const finals = reviews.filter((one) => ['final', 'security'].includes(one.kind) && holds(git, one.commit, at))
    if (finals.length === 0) { // the lines first: an epic with none owes no re-review; a push before the final review has no fix pass
      const any = counted(git, scope, [at])
      if (any.error) return [`re-review: ${any.error}`]
      return any.length === 0 || push ? [] : [NO_FINAL]
    }
    const from = newest(git, finals).commit
    const all = counted(git, scope, [`${from}..${at}`])
    if (all.error) return [`re-review: ${all.error}`]
    if (all.length === 0) return []
    for (const one of reviews.filter((r) => r.kind === 'fix-review' && r.base === from && holds(git, r.commit, at))) {
      const fix = one.fixes[0]
      const after = counted(git, scope, [`${one.commit}..${at}`], fix === undefined ? [] : [fix])
      if (after.error) return [`re-review: ${after.error}`]
      if (after.length > 0) continue
      if (fix === undefined) return []
      const fixed = counted(git, scope, [`${one.commit}..${fix}`])
      return fixed.error ? [`re-review: ${fixed.error}`] : [`fix-review fix: ${total(fixed)} new untrusted lines not reviewed`]
    }
    const paths = all.slice(0, MAX_PATHS).map((one) => safeText(one.path).slice(0, 200)).join(', ') +
      (all.length > MAX_PATHS ? `, and ${all.length - MAX_PATHS} more` : '')
    return [`re-review: ${total(all)} new lines in untrusted-input paths (${paths}) since the final review on ${short(from)}: ` +
      `node .saen/review-record.mjs start --kind fix-review --epic ${epic} --base ${from} --commit ${at}`]
  } catch (error) {
    return [`re-review: the fix pass cannot be judged: ${why(error)}`]
  }
}

// ── the added story's design attack ──────────────────────────────────────────

/** The rulings BATCHES.md names: `- R<n>` or `- **R<n>**` list items and `| R<n> |` table rows. */
const rulingsOf = (text) => new Set([...String(text ?? '').matchAll(/^\s*(?:- (?:\*\*)?|\| )(R\d{1,4}[a-z]?)\b/gm)].map((m) => m[1]))
/** The rows of BATCHES.md's `## Limits shared across stories` table. */
function limitRows(text) {
  const rows = []
  let inside = false
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (/^#{1,2} /.test(line)) inside = /^## Limits shared across stories\s*$/.test(line)
    else if (inside && line.startsWith('|') && !/^\|[\s|:-]*\|\s*$/.test(line)) rows.push(line.trim())
  }
  return rows.slice(1) // the header row
}
/** A text of the work tree's file at `path` (a regular file of at most 1 MiB), or null. */
function treeText(path) {
  try {
    const info = lstatSync(path, { throwIfNoEntry: false })
    return info?.isFile() && info.size <= MAX_STORY ? readFileSync(path, 'utf8') : null
  } catch {
    return null
  }
}

/** Whether the story sets a limit or accepts a numbered risk (the top of this file). */
function setsLimit(text, id, batchesNow, batchesReady) {
  const done = (sectionsOf(text).get('Done When') ?? []).flat().join('\n')
  if (LIMIT.test(done) || LIMIT.test(riskOf(text))) return true
  if (/accepted risk/i.test(text)) return true
  const rulings = rulingsOf(batchesNow)
  if ([...String(text).matchAll(/(?<![A-Za-z0-9])(R\d{1,4}[a-z]?)(?![A-Za-z0-9])/g)].some((m) => rulings.has(m[1]))) return true
  const before = new Set(limitRows(batchesReady))
  const entries = filesEntries(text) ?? []
  const idWord = new RegExp(`(?<![\\d.])${id.replace(/\./g, '\\.')}(?![\\d])`)
  return limitRows(batchesNow).filter((row) => !before.has(row)).some((row) => idWord.test(row) ||
    [...row.matchAll(/`([^`\s]+)`/g)].some((m) => entries.some((entry) => lists(entry, m[1]) || entry === m[1])))
}

/** The design-attack line READY owes for an added story (the top of this file). */
export function attackOwed(top, epic, story, head = 'HEAD', given) {
  try {
    const real = (one) => { try { return realpathSync(one) } catch { return one } }
    const path = isAbsolute(String(story)) ? relative(real(top), real(String(story))) : String(story)
    const folder = epic ?? basename(dirname(dirname(path)))
    const id = /^STORY-(\d{1,4}\.\d{1,3}[a-z]?)-/.exec(basename(path))?.[1]
    if (id === undefined || !EPIC.test(folder) || path.startsWith('..')) return []
    if (!rules198(top, folder, head)) return []
    const system = systemOf(given)
    const git = gitOf(top, system)
    const at = commitOf(git, head)
    if (at === null) return [`design attack owed: git cannot read ${safeText(String(head)).slice(0, 80)}, so story ${id} cannot be judged`]
    const readme = git('cat-file', 'blob', `${at}:docs/epics/${folder}/README.md`)
    const ready = readme.status === 0 ? readyAt(top, folder, at, readme.stdout) : null
    if (ready === null) return []
    if (git('cat-file', '-e', `${ready}:${path}`).status === 0) return []
    const blob = git('rev-parse', '--verify', '-q', `${at}:${path}`)
    const text = blob.status === 0 ? git('cat-file', 'blob', `${at}:${path}`).stdout : treeText(story)
    if (text === null) return [`design attack owed: story ${id} cannot be read`]
    const batches = (commit) => { const r = git('cat-file', 'blob', `${commit}:docs/epics/${folder}/BATCHES.md`); return r.status === 0 ? r.stdout : '' }
    if (!setsLimit(text, id, batches(at), batches(ready))) return []
    const want = blob.status === 0 ? blob.stdout.trim() : null
    const store = storeOf(top, system)
    const guard = existsSync(join(top, '.saen', 'agent-runs.mjs')) || guardListed(top) // a self-attested attack counts only without it (plan-gate.mjs)
    const attacks = reviewsOf(readLines(store), store.wall()).filter((one) => one.kind === 'design-attack' && one.epic === folder &&
      one.state === 'done' && (one.done.attested !== 'self' || !guard))
    const holdsStory = (commit) => want !== null && git('rev-parse', '--verify', '-q', `${commit}:${path}`).stdout.trim() === want
    if (attacks.some((one) => [one.commit, ...one.fixes].some(holdsStory))) return []
    return [`design attack owed: story ${id} was added after Ready and sets a limit or accepts a numbered risk: ` +
      `node .saen/review-record.mjs start --kind design-attack --epic ${folder} --commit ${short(at)}`]
  } catch (error) {
    return [`design attack owed: the added story cannot be judged: ${why(error)}`]
  }
}

// ── the release report ───────────────────────────────────────────────────────

/** release-report.mjs's lines per epic (the top of this file): a promise of Markdown that never rejects. */
export async function releaseText(top, epics, given) {
  const head = '#### Carried approvals and fix-review fixes\n\n'
  const out = []
  for (const epic of epics) {
    let carried
    try {
      const count = given?.carriedCount ?? (await import('./approvals-carry.mjs')).carriedCount
      carried = String(await count(top, epic))
    } catch (error) {
      carried = `cannot be counted (${why(error)})`
    }
    let fixLines
    try {
      const system = systemOf(given)
      const git = gitOf(top, system)
      const store = storeOf(top, system)
      const fixes = reviewsOf(readLines(store), store.wall()).filter((one) => one.kind === 'fix-review' && one.epic === epic &&
        one.state === 'done' && one.fixes.length > 0)
      let sum = 0
      for (const one of fixes) {
        const scope = scopeOf(top, epic, one.fixes[0])
        if (scope.error) throw new Error(scope.error)
        const found = scope.off ? [] : counted(git, scope, [`${one.commit}..${one.fixes[0]}`])
        if (found.error) throw new Error(found.error)
        sum += total(found)
      }
      fixLines = String(sum)
    } catch (error) {
      fixLines = `cannot be counted (${why(error)})`
    }
    out.push(`- \`${epic}\`: carried approvals: ${carried}`, `- \`${epic}\`: fix-review fix lines not reviewed: ${fixLines}`)
  }
  return head + (out.length > 0 ? out.join('\n') : 'None.')
}
