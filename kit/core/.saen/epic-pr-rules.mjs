// epic-pr-rules.mjs: the epic PR rule of kit 1.9.8 (story 119.3): the epic's release entries cover what it changed,
// the checklist stays append-only, and the last batch check is green on the PR's code. check-gate.mjs pr and
// release-report.mjs check each print prRules198's lines; under the 1.9.8 rules the PR asks no full run.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's scripts beside it. It starts only git, from a list of arguments and never
// through a shell. It only reads. Importing it runs nothing; it has no command line. No function here throws.
//
// THE RULE, for epic E (its folder under docs/epics/), the PR's base B and head H (commits):
//   coverLines(top, E, B, H) (design attack M4). Each path git diff B H names (renames off, a deletion too) that is not
//     a document (change-map.mjs isDocument) and not a test file (check-records.mjs isTestFile with the default refs'
//     checks.testFiles) is covered when it fits a --paths pattern of an open or ticked entry of E, or when it fits at
//     least one releaseChecks.routeMap pattern (rules-198.mjs readDefaultRelease: the default refs' map, never the
//     branch's own) and every name of every pattern it fits is a --verify item of such an entry. The checklist is read
//     at H (release-checks-file.mjs readChecklist); an entry of another epic never counts. Lines, at most 50:
//       `checks: epic <E> registered no release check` (E has no entry at all, not even --none)
//       `checks: no release entry for <name> (<path>) (node .saen/release-checks.mjs add --epic <E> ...)`
//       `checks: no release entry covers <path>` (a path that fits no route pattern and no --paths pattern)
//     A --none entry covers nothing: it passes only when no such path is left uncovered.
//   appendLines: release-checks-file.mjs appendOnly(top, B, H): no checklist row was edited, moved or removed (DW-2).
//   touchedLines(top, E, H) (design attack H4: no new record kind). Over H's first-parent history after its merge base
//     with the default ref, newest first: the first commit whose batch check is green (batch-records.mjs batchState for
//     the default refs' parts: units, units-shared and screens where the default refs set them, each line counted only
//     when batch-records.mjs lineWhy takes its command, as chain-links.mjs batchFacts reads them) holds the rule when
//     every commit after it changes documents only. The first commit that changes a path that is no document before
//     such a green one: `checks: no green batch check on <sha 12> (node .saen/batch-check.mjs --epic <E>)`. A history
//     with no code commit: nothing to check.
//   prRules198(top, E, B, H, system) -> null when rules-198.mjs rules198(top, E, H) is false (the 1.9.7 rule stays,
//     its full run asked), else the lines of the parts above in order ([] when the rule holds). B null: the merge base
//     of H and the first default ref; H not a full commit id: one line when rules198(top, E) holds, else null.
//     THE PARTS list below is the one place a later rule adds its part. 119.20's re-review part: the refusing lines of
//     rereview-gate.mjs rereviewLines(top, E, H) (its informational lines refuse nothing, so they are not printed here).
//     F-M2's part, reviewLines(top, E, H): the PR asks no full run under the 1.9.8 rules, so the 1.9.7 review rule
//     that judged the full run (review-gate.mjs reviewRule, with H judged as E's integration branch: a done final review
//     on H or an ancestor, with only test files and documents after it or inside a `fixed` range) is judged here:
//       `checks: the final review comes before the epic PR on <E>'s integration branch: <why>; record the review: ...`
//     With no unitAll on any default ref, touchedLines says so (F-M1): `checks: the default branch sets no
//     commands.unitAll, so no batch check can be green: ...`.
//
// Exports: coverLines, touchedLines, reviewLines, prRules198, PARTS.
import { batchState } from './batch-records.mjs'
import { isDocument } from './change-map.mjs'
import { batchFacts } from './chain-links.mjs'
import { defaultRefCommits } from './check-chain.mjs'
import { isTestFile, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { matchesPath, readDefaultChecks } from './opt-in.mjs'
import { appendOnly, readChecklist } from './release-checks-file.mjs'
import { readDefaultRelease, rules198 } from './rules-198.mjs'
import { refuses, rereviewLines } from './rereview-gate.mjs'
import { integrationName, reviewRule } from './review-gate.mjs'
import { safeText } from './run-ledger.mjs'

const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const [MAX_LINES, MAX_COMMITS] = [50, 10_000]
const short = (sha) => String(sha).slice(0, 12)
const why = (error) => safeText(String(error?.message ?? error)).slice(0, 300)
const systemOf = (system) => ({ ...RECORDS_SYSTEM, ...(system ?? {}) })
const gitOf = (top, system) => (...args) => system.git(top, args)
const capped = (lines) => (lines.length > MAX_LINES
  ? [...lines.slice(0, MAX_LINES), `checks: … and ${lines.length - MAX_LINES} more release check lines`] : lines)

/** The merge base of `head` and the first default ref, or null. */
function mergeBase(git, head) {
  const [main] = defaultRefCommits(git)
  if (main === undefined) return null
  const r = git('merge-base', head, main)
  return r.status === 0 && COMMIT.test(r.stdout.trim()) ? r.stdout.trim() : null
}

/** The DW-1 lines: the epic's entries cover every code path changed in base..head (the top of this file). */
export function coverLines(top, epic, base, head, given) {
  try {
    const system = systemOf(given)
    const git = gitOf(top, system)
    const settings = readDefaultRelease(top)
    if (settings.error) return [`checks: the 1.9.8 settings are in error: ${why(settings.error)}`]
    const checks = readDefaultChecks(top)
    if (checks.error) return [`checks: the default branch's .saen/process.json is in error: ${why(checks.error)}`]
    const read = readChecklist(top, head, system)
    if (read.error) return [`checks: the release checklist cannot be read at ${short(head)}: ${why(read.error)}`]
    const diff = git('diff', '--name-only', '--no-renames', '-z', base, head, '--')
    if (diff.status !== 0) return [`checks: git cannot read the files changed since ${short(base)}`]
    const code = diff.stdout.split('\0').filter((path) => path !== '' && !isDocument(path) &&
      !isTestFile(path, checks.checks.testFiles))
    const own = read.entries.filter((entry) => entry.epic === epic)
    const counted = own.filter((entry) => entry.state === 'open' || entry.state === 'ticked')
    const verify = new Set(counted.flatMap((entry) => entry.verify))
    const paths = counted.flatMap((entry) => entry.paths)
    const lines = own.length === 0 ? [`checks: epic ${epic} registered no release check`] : []
    for (const path of code) {
      if (paths.some((pattern) => matchesPath(pattern, path))) continue
      const fits = Object.entries(settings.routeMap).filter(([pattern]) => matchesPath(pattern, path))
      const shown = safeText(path).slice(0, 300)
      if (fits.length === 0) {
        lines.push(`checks: no release entry covers ${shown}`)
        continue
      }
      for (const name of new Set(fits.flatMap(([, names]) => names))) {
        if (verify.has(name)) continue
        lines.push(`checks: no release entry for ${safeText(name)} (${shown}) (node .saen/release-checks.mjs add --epic ` +
          `${epic} --what <text> --verify ${safeText(name)} --evidence <kind>)`)
      }
    }
    return capped(lines)
  } catch (error) {
    return [`checks: the release entries cannot be judged: ${why(error)}`]
  }
}

/** The DW-2 lines: the checklist is append-only from base to head. */
function appendLines(top, epic, base, head, system) {
  try {
    return capped(appendOnly(top, base, head, system))
  } catch (error) {
    return [`checks: the release checklist cannot be compared: ${why(error)}`]
  }
}

/** The DW-3 lines: a green batch check on a commit head holds, with only documents after it (the top of this file). */
export function touchedLines(top, epic, head, given) {
  try {
    const system = systemOf(given)
    const git = gitOf(top, system)
    const base = mergeBase(git, head)
    const range = base === null ? [head] : [`${base}..${head}`]
    const log = git('log', '--first-parent', '--diff-merges=first-parent', '--name-only', `--max-count=${MAX_COMMITS}`,
      '-z', '--format=%x1e%H', ...range, '--')
    if (log.status !== 0) return [`checks: git cannot read the history of ${short(head)}`]
    const history = log.stdout.split('\x1e').filter(Boolean).map((entry) => {
      const [id, ...files] = entry.split('\0').map((one) => one.trim())
      return { id, code: files.some((path) => path !== '' && !isDocument(path)) }
    }) // newest first
    const run = `node .saen/batch-check.mjs --epic ${epic}`
    const facts = batchFacts({ top, epic, refs: defaultRefCommits(git) }, system)
    const line = facts.none ? `checks: the default branch sets no commands.unitAll, so no batch check can be green: set it in the ` +
      `default branch's .saen/process.json, then ${run} (nothing falls back to a full run under the 1.9.8 rules)` : facts.line // F-M1
    for (const commit of history) {
      if (!line && batchState(facts.lines, commit.id, facts.parts).green) return []
      if (!commit.code) continue
      return [line ?? `checks: no green batch check on ${short(commit.id)} (${run})`]
    }
    return []
  } catch (error) {
    return [`checks: the batch check cannot be judged: ${why(error)}`]
  }
}

/** The F-M2 lines: review-gate.mjs reviewRule on head, judged as the epic's integration branch (the top of this file). */
export function reviewLines(top, epic, head, given) {
  try {
    const system = systemOf(given)
    const shown = system.git(top, ['cat-file', 'blob', `${head}:.saen/process.json`])
    const branch = integrationName(shown.status === 0 ? shown.stdout : '', epic)
    const rule = reviewRule({ top, commit: head, branch, via: 'pr' }, system)
    return rule.refused === undefined ? [] : [`checks: ${rule.refused}`]
  } catch (error) {
    return [`checks: the final review cannot be judged: ${why(error)}`]
  }
}

/** THE PARTS, in the order their lines print: ({ top, epic, base, head, system }) -> lines. */
export const PARTS = Object.freeze([
  ({ top, epic, base, head, system }) => coverLines(top, epic, base, head, system),
  ({ top, epic, base, head, system }) => appendLines(top, epic, base, head, system),
  ({ top, epic, head, system }) => touchedLines(top, epic, head, system),
  ({ top, epic, head, system }) => rereviewLines(top, epic, head, system).filter(refuses), // 119.20: the fix pass's re-review
  ({ top, epic, head, system }) => reviewLines(top, epic, head, system), // F-M2: the done final review
])

/** The epic PR rule of kit 1.9.8: null when the epic is not under the 1.9.8 rules, else its lines (the top). */
export function prRules198(top, epic, base, head, given) {
  try {
    if (typeof head !== 'string' || !COMMIT.test(head)) return rules198(top, epic) ? ['checks: git cannot read the PR\'s head commit'] : null
    if (!rules198(top, epic, head)) return null
    const system = systemOf(given)
    const from = base ?? mergeBase(gitOf(top, system), head)
    if (from === null) return [`checks: ${short(head)} has no merge base with the default branch: merge it first`]
    return [...new Set(PARTS.flatMap((part) => part({ top, epic, base: from, head, system })))]
  } catch (error) {
    return [`checks: the 1.9.8 PR rule cannot be judged: ${why(error)}`]
  }
}
