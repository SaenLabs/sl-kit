// red-cut.mjs: a full run that was both red and cut (kit 1.9.5, story 116.1, ruling R6): the rules that let it start a
// chain of re-runs without a second full run, and never count a cut check as run. For full-check-results.mjs (the
// second store), chain-links.mjs (redStart, redRuns), check-chain.mjs (the chain, rerunFacts, touchedBy), owed.mjs,
// full-check-plan.mjs and rerun.mjs. Its own file because chain-links.mjs and check-chain.mjs have no room left.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses nothing but plain
// JavaScript; it starts nothing, reads and writes nothing. Importing it runs nothing; it has no command line.
//
// A RED AND CUT RUN: a red full run that ended by itself and would have had its complete list (full-check-results.mjs
// AFTER THE RUN) but for files a time limit cut, each a path (never a `group:` line) that can be named to
// commands.runChecks. Its list stays `complete: false` in the store every reader reads, so kit 1.9.2 to 1.9.4 refuse a
// chain from it; the cut files go in a second store (CUT_SUFFIX, `{ of, cut }`: of the sha256 of the list's stored
// line, cut the cut files, sorted, each once) that those readers never read. Its full-run record names the same files.
// WHAT IT PROVES. Only the checks that ran: until every cut file is cleared (uncleared: a cut-rerun record on the run's
// very commit, clean, exit 0, of the same bytes), the run covers no batch commit (redRuns), pays no owed line (owed.mjs)
// and starts no chain. Every re-run of its chain runs every cut file again (rerun.mjs), and the gate takes a link only
// when its line in the links store names every cut file (cutLeft), so a cut file is proven on the chain's last code,
// not on the unfixed commit. Its map was partial, so it is never kept: a re-run's commands.checksForChange gets the
// map of the chain's own code (change-map.mjs findMap without the chain's map), and the cut files are added by name.
// A change to a shared file (FULL or SHARED) still asks for a full run.
//
// Exports: CUT_SUFFIX, cutNames(lines), isCutList(value), listWhy(list, run), uncleared(run, records),
// cutLeft(cut, ran).

export const CUT_SUFFIX = '.fullfails.v195.jsonl'
const MAX_NAMES = 5000 // as full-check-results.mjs saves a list
// a name runChecks can take: no `group:` line, no leading dash, no control, line-break or direction character
const NAME = /^(?!group:)(?!-)[^\u0000-\u001f\u007f-\u009f؜‎‏‧-‮⁦-⁩]{1,500}$/ // eslint-disable-line no-control-regex
const HEX64 = /^[0-9a-f]{64}$/
const same = (a, b) => a.length === b.length && a.every((one, at) => one === b[at])

/** The cut files of a red run as its second line holds them (sorted, each once), or null when they cannot be named
 * to commands.runChecks: none, a `group:` line, a leading dash, a control character, or too many. */
export function cutNames(lines) {
  if (!Array.isArray(lines) || lines.length === 0 || lines.length > MAX_NAMES) return null
  const names = [...new Set(lines)].sort()
  return names.every((one) => typeof one === 'string' && NAME.test(one) && one.trim() === one) ? names : null
}

/** True when `value` is a line of the second store: exactly { of, cut }. */
export const isCutList = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).join() === 'of,cut' && typeof value.of === 'string' && HEX64.test(value.of) &&
  Array.isArray(value.cut) && cutNames(value.cut) !== null && same(cutNames(value.cut), value.cut)

/** Why a red full run's saved list (readList, with `cut` when it has a second line) starts no chain, or null. run: its
 * full-run record. A complete list needs a run with no cut file; a red and cut one the very files its record names. */
export function listWhy(list, run) {
  const cut = list.cut ?? []
  const files = (run.files ?? []).map((one) => one.path).sort()
  if (list.checks.length === 0 || (!list.complete && cut.length === 0)) return 'its list of failed checks is not complete'
  if (list.complete ? files.length > 0 || cut.length > 0 : !same(cut, files)) {
    return 'its cut files are not the ones its full run names'
  }
  return null
}

/** The cut files of a full run (records with their store index n) that no later cut re-run cleared (review A M7): a
 * cut run's, and from kit 1.9.5 a red one's too. */
export function uncleared(run, records) {
  if (run.what !== 'cut' && run.what !== 'fail') return []
  const reruns = records.filter((r) => r.n > run.n && r.kind === 'cut-rerun' && r.exit === 0 && r.signal === null &&
    r.clean === true && r.commit === run.commit)
  return (run.files ?? []).filter((f) => !reruns.some((r) => r.files.some((g) => g.path === f.path &&
    g.sha256 === f.sha256)))
}

/** The cut files of a red and cut run that a re-run did not run: `ran`, the checks its links-store line names. */
export function cutLeft(cut, ran) {
  if (cut.length === 0) return []
  const names = new Set(ran ?? [])
  return cut.filter((one) => !names.has(one))
}
