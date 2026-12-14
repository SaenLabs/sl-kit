#!/usr/bin/env node
// check-chain.mjs: the parts of check-gate.mjs's PR rule and batch rule that read the re-run records
// (rerun-records.mjs): the chain after a green full run, the light check a passing re-run gives, and the fail-before
// run of each added test file.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses the kit's check-records.mjs, rerun-records.mjs, chain-links.mjs and run-ledger.mjs beside it. It starts
// only git, through the `git(...args)` function its caller gives ({ status, stdout }; status null when git could not
// run), from a list of arguments. It reads only and writes nothing. Importing it runs nothing; it has no command line.
//
// "The same code" (`covers`): the same commit, or a descendant whose every changed path is under docs/epics/<epic>/ or
// docs/releases/ (the PR rule's allowPaths).
//
// THE COMMANDS (rule 9). commands.failureList, commands.checksForChange and commands.runChecks are read from the
// committed `.saen/process.json` of every default ref (origin/HEAD's target, origin/main, origin/master; local main or
// master only when none resolves). No ref that sets all three: no chain, and the PR rule is today's. A ref that sets
// only some of them while another sets all three, or two refs with different texts: no chain, with a line. Else a
// link's `commands` must hold the sha256 of these three texts.
//
// THE CHAIN, for the PR at head H of epic E when no full run covers H (BATCHES "The chain rule"):
//   F is the full-run record of E on the newest commit of H's history that has one (a commit no other such commit
//   descends from; record time, then store order, breaks ties), clean or not; never the newest in the store. Only a
//   clean F that passed, or was cut with every cut file cleared, starts a chain; any other F starts none and no
//   older run is used in its place. A full run on an ancestor of a default ref's tip (no epic code in it) starts
//   none. Any red full run of E on a commit of H's history that is not an ancestor of F's commit, and a full run of
//   E newer than F, not green, on no ancestor of H (amended or rebased): a full run is asked for.
//   Every own-tests record of a story of E on an ancestor of H must be on an ancestor of F.
//   For each commit the newest re-run record that ends on it decides. A link is such a record of E on an ancestor of
//   H after F, with verdict pass, clean, its since an ancestor of its commit, and the default refs' command hashes.
//   Links chain from F's commit: a link's since is the commit the chain reached, or the same code as it. The chain
//   holds when it reaches H, or the same code as H. A passing link that starts before F's commit is named with the
//   --since it needs. A `full` record whose since is F's commit or after it and whose
//   commit is on an ancestor of H refuses the chain. A store that cannot be read, or git that cannot answer: a line.
//   Every refusal names its reason in one line and asks for the full run.
// UNDER THE 1.8.5 RULES (chain-links.mjs rulesOf; `rules` in chainLines) there is more:
//   A red F may start a chain too, when chain-links.mjs redStart gives its complete list. A link that starts at that F
//   must have run every check of the list.
//   Every link has its line in the links store, and units and units-shared are green on its commit (unitsLines).
//   A story whose own-tests are after F does not refuse when it was built before F (builtBefore), or when F was red and
//   its committed file names F (namedFix).
//   A document of another epic counts as a document when it is as it is on the default branch (tools, `main`).
//   Everything else above holds as it stands.
// THE LIGHT CHECK. A link (as above, with no F needed) is the light check of a first-parent commit c when its since
// is c's first parent or an ancestor of it, and c is an ancestor of its commit, or its commit is the same code as c.
// A merge that only links on both of its sides would cover: `checks: merge <sha> joins fixes no single re-run covers:
// run the re-run on <sha>`.
// The light check never refuses for a doubt about the links (the commands of the default refs, the re-run store, git):
// it then takes no link, and the light-check records alone decide, as in 1.8.3. The doubt refuses only in the chain.
// THE FAIL-BEFORE RUNS. With test files added or changed since the base: for each, the newest fail-before record on
// the base whose only test file is that path, with its sha256 at H, decides. Only a record fail-before.mjs's probe
// wrote (what PROBED) with exit 1 and no signal proves the test fails on the base (the probe gives exit 1 only when
// the command ended with exit 1 and its output named the file); exit 0 passed there; a signal or exit 126 and over
// did not run; anything else is not proven.
//
// Exports: Doubt, tools, defaultRefCommits, defaultCommands, chainLines, lightLinks, newRules, newTipLines, startLines,
// advised, linkCovers, joinsFixes, perFileLines, uncleared; for rerun.mjs rerunFacts, touchedBy.
import { COMMAND_KEYS, commandHashes, epicOf, rerunLines } from './rerun-records.mjs'
import { batchFacts, batchLines, builtBefore, Doubt, fixProblem, later, linkOf, namedFix, newestRun, readLinks,
  redStart, rulesOf, unitsLines } from './chain-links.mjs'
import { findMap, isDocument } from './change-map.mjs'
import { isTestFile, PROBED, read as readRecords } from './check-records.mjs'
import { defaultCommit } from './pr-base.mjs'
import { safeText } from './run-ledger.mjs'

const SETTINGS = '.saen/process.json'
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const short = (sha) => String(sha).slice(0, 12)
const why = (error) => (error instanceof Error ? error.message : String(error))
const FULL = 'run the full check'
/** What to do after a red full run, for check-gate.mjs. */
export const FIX_NEXT = 'fix every check that node .saen/full-check.mjs status names; it also says whether a re-run is enough'

export { Doubt } // git could not answer a question the rule needs: the caller asks for a full run

/** isAncestor, covers (the same code) and isDoc over `git`, each answer kept; they throw a Doubt. main: the default
 * ref's commit under the 1.8.5 rules (R19), or null: another epic's document is then one too while its content is as at
 * the default ref, or as at the merge base with it. */
export function tools(git, allow, main = null) {
  const kept = new Map()
  const once = (key, fn) => (kept.has(key) ? kept.get(key) : (kept.set(key, fn()), kept.get(key)))
  const exists = (sha) => once(`e ${sha}`, () => {
    const r = git('cat-file', '-e', `${sha}^{commit}`)
    if (r.status === null) throw new Doubt('git cannot run')
    return r.status === 0
  })
  const isAncestor = (a, b) => a === b || once(`a ${a} ${b}`, () => {
    const r = git('merge-base', '--is-ancestor', a, b)
    if (r.status === 0 || r.status === 1) return r.status === 0
    if (r.status !== null && (!exists(a) || !exists(b))) return false // a commit that is gone is no ancestor
    throw new Doubt(`git cannot say whether ${short(a)} is an ancestor of ${short(b)}`)
  })
  const entry = (commit, path) => once(`p ${commit} ${path}`, () => { // '' when it is not there
    const r = git('--literal-pathspecs', 'ls-tree', '-z', '--full-tree', commit, '--', path)
    if (r.status !== 0) throw new Doubt(`git cannot read a document in ${short(commit)}`)
    return r.stdout
  })
  const merged = (commit) => once(`m ${commit}`, () => {
    const r = git('merge-base', commit, main)
    if (r.status === 0 && COMMIT.test(r.stdout.trim())) return r.stdout.trim()
    if (r.status === 1) return main
    throw new Doubt(`git cannot compare ${short(commit)} with the default branch`)
  })
  const isDoc = (path, commit) => allow.some((folder) => path.startsWith(folder)) || (main !== null &&
    path.startsWith('docs/epics/') &&
    [main, merged(commit)].some((one) => entry(one, path) === entry(commit, path)))
  const docsOnly = (a, b) => once(`d ${a} ${b}`, () => {
    const r = git('diff', '--name-only', '--no-renames', '-z', a, b, '--')
    if (r.status !== 0) throw new Doubt(`git cannot read the change from ${short(a)} to ${short(b)}`)
    return r.stdout.split('\0').filter(Boolean).every((path) => isDoc(path, b))
  })
  const covers = (a, b) => a === b || (isAncestor(a, b) && docsOnly(a, b))
  return { isAncestor, covers, isDoc }
}

/** The default refs' commits: every remote one that resolves, else local main or master (as opt-in.mjs). */
export function defaultRefCommits(git) {
  const head = git('symbolic-ref', '-q', 'refs/remotes/origin/HEAD')
  const named = head.status === 0 && /^refs\/remotes\/origin\/\S+$/.test(head.stdout.trim()) ? [head.stdout.trim()] : []
  const resolved = (refs) => [...new Set(refs)].flatMap((ref) => {
    const r = git('rev-parse', '--verify', '-q', `${ref}^{commit}`)
    return r.status === 0 && COMMIT.test(r.stdout.trim()) ? [r.stdout.trim()] : []
  })
  const remote = resolved([...named, 'refs/remotes/origin/main', 'refs/remotes/origin/master'])
  return [...new Set(remote.length > 0 ? remote : resolved(['refs/heads/main', 'refs/heads/master']))]
}

/** The three commands of the default refs (rule 9): { hashes }, { off: true } (none sets them) or { line }. */
export function defaultCommands(git) {
  const sets = []
  for (const commit of defaultRefCommits(git)) {
    const r = git('cat-file', 'blob', `${commit}:${SETTINGS}`)
    if (r.status !== 0) continue // no settings file there: it sets none
    let value
    try {
      value = JSON.parse(r.stdout)
    } catch {
      return { line: `checks: the default branch's ${SETTINGS} cannot be read for the re-run commands: ${FULL}` }
    }
    const commands = value !== null && typeof value === 'object' && value.commands !== null &&
      typeof value.commands === 'object' ? value.commands : {}
    const texts = Object.fromEntries(COMMAND_KEYS.map((key) => [key, typeof commands[key] === 'string' &&
      commands[key].trim() !== '' ? commands[key] : null]))
    if (Object.values(texts).some((text) => text !== null)) sets.push(texts)
  }
  const whole = sets.filter((texts) => Object.values(texts).every((text) => text !== null))
  if (whole.length === 0) return { off: true }
  if (whole.length !== sets.length) {
    return { line: `checks: a default branch sets only some of the three re-run commands: ${FULL}` }
  }
  const hashes = whole.map((texts) => commandHashes(texts))
  if (new Set(hashes.map((one) => JSON.stringify(one))).size !== 1) {
    return { line: `checks: the default branches set different re-run commands: ${FULL}` }
  }
  return { hashes: hashes[0] }
}

/** The cut files of a full run (records with their store index n) that no later cut re-run cleared (review A M7). */
export function uncleared(run, records) {
  if (run.what !== 'cut') return []
  const reruns = records.filter((r) => r.n > run.n && r.kind === 'cut-rerun' && r.exit === 0 && r.signal === null &&
    r.clean === true && r.commit === run.commit)
  return run.files.filter((f) => !reruns.some((r) => r.files.some((g) => g.path === f.path && g.sha256 === f.sha256)))
}
const green = (run, records) => run.clean === true && (run.what === 'pass' ||
  (run.what === 'cut' && uncleared(run, records).length === 0))

/** The re-run records of E, each with its stored line's `hash`, or { line } when the store cannot be read (rule 10). */
function rerunsOf(epic, top, system) {
  try {
    return { reruns: rerunLines({ epic }, { ...system, cwd: () => top }) }
  } catch (error) {
    return { line: `checks: the re-run records cannot be read (${safeText(why(error)).slice(0, 300)}): ${FULL}` }
  }
}

/** Why a deciding re-run record is no link, or null when it is one. */
function noLink(r, t, hashes) {
  if (r.verdict === 'fail') return 'failed'
  if (r.verdict === 'empty') return 'ran no check over a code change'
  if (r.verdict === 'full') return 'said FULL (a shared file changed)'
  if (!r.clean) return 'ran on a dirty tree'
  if (!t.isAncestor(r.since, r.commit)) return `starts from ${short(r.since)}, which is not an ancestor of it`
  const other = COMMAND_KEYS.some((key) => r.commands[key] !== hashes[key])
  if (other) return 'ran other commands than the default branch sets'
  return null
}

/** For each commit the newest re-run record that ends on it (rule 6), in store order. */
const deciding = (reruns) => [...new Map(reruns.map((r) => [r.commit, r])).values()]

/** The links of epic E for the light check (no F needed): { links }. [] when the commands are not set, and on any
 * doubt (the commands differ, the store cannot be read, git cannot answer): the light-check records then decide. */
export function lightLinks({ git, top, epic, allow, main = null }, system) {
  try {
    const commands = defaultCommands(git)
    if (commands.off || commands.line) return { links: [] }
    const got = rerunsOf(epic, top, system)
    if (got.line) return { links: [] }
    const t = tools(git, allow, main)
    return { links: deciding(got.reruns).filter((r) => noLink(r, t, commands.hashes) === null) }
  } catch (error) {
    if (error instanceof Doubt) return { links: [] }
    throw error
  }
}
/** The 1.8.5 rules' facts for the epic at `tip`: { now: false } (the 1.8.4 rules), { line }, or { main, facts, links, allow, t,
 * advice } (links: null when the links store cannot be read). advice goes last in every refusal. */
export function newRules({ git, top, epic, tip }, system) {
  const main = defaultCommit(git)
  const found = rulesOf({ git, tip, main })
  if (found.line || !found.now) return found
  const refs = defaultRefCommits(git)
  const moved = 'checks: the default branch moved while it was read: run this again'
  if (!refs.includes(main)) return { ...found, line: moved }
  const facts = batchFacts({ top, epic, refs }, { ...system, git: (_top, args) => git(...args) })
  if (facts.line) return { ...found, line: facts.line }
  const allow = [`docs/epics/${epic}/`, 'docs/releases/']
  let links = null
  try {
    links = readLinks({ top, epic }, system)
  } catch { /* null: the chain refuses, and no link covers a commit */ }
  return { ...found, main, facts, links, allow, t: tools(git, allow, main) }
}
/** The batch rule's lines of the 1.8.5 rules; base: where the commits to judge start. */
export function newTipLines({ git, top, epic, tip, base, rules }, system) {
  try {
    const { t, facts, main, allow } = rules
    const linked = rules.links === null ? [] : lightLinks({ git, top, epic, allow, main }, system).links
      .filter((one) => linkOf(rules.links, one) !== undefined)
    return batchLines({ git, t, tip, base, facts, links: linked })
  } catch (error) {
    if (error instanceof Doubt) return [`checks: ${safeText(error.message)}: no batch check can be read`]
    throw error
  }
}
/** The lines of one tip for a start of the stories `starts`: none when its one story fixes a red batch check. */
export function startLines({ git, tip, rules, starts, lines, hasBranch }) {
  if (lines.length === 0 || starts.length === 0) return lines
  try {
    const found = starts.map((story) => fixProblem({ git, t: rules.t, tip, facts: rules.facts, story,
      hasBranch }))
    if (starts.length === 1 && found[0] === null) return []
    const many = starts.length > 1 && found[0] !== undefined
      ? ['checks: one story at a time may fix a red batch check'] : []
    return [...lines, ...many, ...found.filter(Boolean)]
  } catch (error) {
    if (error instanceof Doubt) return [...lines, `checks: ${safeText(error.message)}`]
    throw error
  }
}
/** The lines, with the advice of the rules last when there are any. */
export const advised = (lines, rules) => (lines.length > 0 && rules.advice ? [...lines, rules.advice] : lines)

/** True when the link is the light check of the first-parent commit c, whose first parent is `parent`. */
export function linkCovers(t, link, c, parent) {
  if (typeof parent !== 'string' || !t.isAncestor(link.since, parent)) return false
  return t.isAncestor(c, link.commit) || t.covers(link.commit, c)
}
/** True when the merge c (first parent `parent`), which no link covers, brought in a link from c's first-parent side:
 * fixes merged one after the other. */
export const joinsFixes = (t, links, c, parent) => typeof parent === 'string' && links.some((l) =>
  t.isAncestor(l.since, parent) && t.isAncestor(l.commit, c) && !t.isAncestor(l.commit, parent))

/**
 * The chain rule's lines for head H when no full run covers it. records: the check records of E with their store
 * index n; hashes: defaultCommands(git).hashes; noRun: the line when there is no full run at all. rules: null for the
 * 1.8.4 rules, else { main, facts (chain-links.mjs batchFacts), links (readLinks, or null when they cannot be read),
 * base (where the PR's commits start) }.
 */
export function chainLines({ git, top, epic, head, records, allow, hashes, noRun, rules = null }, system) {
  try {
    const t = tools(git, allow, rules?.main ?? null)
    const onH = (sha) => t.isAncestor(sha, head)
    const runs = records.filter((r) => r.kind === 'full-run')
    const mine = runs.filter((r) => onH(r.commit))
    if (mine.length === 0) return [noRun]
    const F = newestRun(mine, t)
    const at = short(F.commit)
    const red = (r) => `checks: the full run on ${short(r.commit)} was red`
    const lines = [
      ...mine.filter((r) => !green(r, records) && !t.isAncestor(r.commit, F.commit)).map((r) => `${red(r)} and the ` +
        `full run on ${at} does not hold its commit: ${FULL} on the fixed commit`),
      ...runs.filter((r) => later(r, F) > 0 && !green(r, records) && !onH(r.commit)).map((r) => `${red(r)} and is ` +
        `not in this branch's history: ${FULL} on the fixed commit`),
    ]
    if ([...defaultRefCommits(git), ...(rules?.base ? [rules.base] : [])].some((tip) => t.isAncestor(F.commit, tip))) {
      return [`checks: the full run on ${at} is from before the epic's code: ${FULL}`, ...lines]
    }
    const start = rules !== null && F.what === 'fail'
      ? redStart(F, { top, epic, failureList: hashes.failureList }, system) : null
    if (start?.line) return [start.line, ...lines]
    if (F.what === 'fail' && start === null) return [`checks: the full run on ${at} was red: ${FULL} on the fixed commit`, ...lines]
    if (!['pass', 'cut', 'fail'].includes(F.what)) return [`checks: the full run on ${at} is ${F.what}: ${FULL}`, ...lines]
    if (!F.clean) return [`checks: the full run on ${at} ran on a dirty tree: ${FULL}`, ...lines]
    const cut = uncleared(F, records)
    if (cut.length > 0) return [...cut.map((f) => `checks: cut file not cleared: ${safeText(f.path)}`), ...lines]
    const stories = records.filter((r) => r.kind === 'own-tests' && r.epic === epic && r.story !== null &&
      onH(r.commit) && !t.isAncestor(r.commit, F.commit)).map((r) => r.story)
    for (const story of new Set(stories)) {
      if (rules !== null && (builtBefore(records, story, F, t) ||
        (F.what === 'fail' && namedFix(git, { head, epic, story, full: F })))) continue
      lines.push(`checks: story ${safeText(story)} was built after the full run on ${at}: ${FULL}`)
    }
    const got = rerunsOf(epic, top, system)
    if (got.line) return [...lines, got.line]
    if (rules?.links === null) return [...lines, `checks: the links of the re-runs cannot be read: ${FULL}`]
    const after = (sha) => sha !== F.commit && t.isAncestor(F.commit, sha)
    for (const r of got.reruns.filter((one) => one.verdict === 'full')) {
      if ((r.since === F.commit || after(r.since)) && onH(r.commit)) {
        lines.push(`checks: the re-run on ${short(r.commit)} said FULL since ${short(r.since)}: ${FULL}`)
      }
    }
    const inRange = deciding(got.reruns).filter((r) => onH(r.commit) && after(r.commit))
    const problems = new Map(inRange.map((r) => [r, noLink(r, t, hashes) ?? (rules === null ? null
      : linkOf(rules.links, r) === undefined ? 'left no list of the checks it ran' : null)]))
    const links = inRange.filter((r) => problems.get(r) === null)
    const units = new Map() // under the 1.8.5 rules: the lines of a link whose unit tests are not green
    const noUnits = (link) => {
      if (!units.has(link)) units.set(link, rules === null ? [] : unitsLines(t, rules.facts, link.commit))
      return units.get(link).length > 0
    }
    const out = new Set()
    const leftOut = (link) => { // the first link runs every check that failed in a red F
      const ran = new Set(start === null ? [] : linkOf(rules.links, link).checks)
      const left = start === null ? [] : start.checks.filter((one) => !ran.has(one))
      if (left.length > 0) out.add(`checks: the re-run on ${short(link.commit)} left out ${left.length} of the checks ` +
        `that failed on ${at} (${safeText(left[0]).slice(0, 100)}): ${FULL}, or run it again with --since ${at}`)
      return left.length > 0
    }
    const reached = [F.commit]
    for (let i = 0; i < reached.length; i++) {
      const from = reached[i]
      for (const link of links) {
        if (reached.includes(link.commit)) continue
        if (link.since !== from && !t.covers(from, link.since) && !t.covers(link.since, from)) continue
        if ((from === F.commit && leftOut(link)) || noUnits(link)) continue
        reached.push(link.commit)
      }
    }
    if (reached.some((sha) => t.covers(sha, head))) return [...new Set(lines)]
    const again = `run node .saen/rerun.mjs --since ${at}` // the 1.8.5 rules: never a whole new full run for a fix
    const broken = [...problems].filter(([, reason]) => reason !== null)
      .map(([r, reason]) => `checks: the re-run on ${short(r.commit)} ${reason}: ${rules !== null && reason === 'failed'
        ? `fix what failed, then ${again}` : FULL}`)
    const last = short(reached.at(-1))
    const gap = `checks: no passing re-run continues the chain from ${last} to ${short(head)}: ${rules === null ? FULL : again}`
    const early = links.filter((r) => !reached.includes(r.commit) && r.since !== F.commit &&
      t.isAncestor(r.since, F.commit)).map((r) => `checks: the re-run on ${short(r.commit)} starts from ` +
      `${short(r.since)}, before the full run on ${at}: run it again with --since ${at}`)
    const said = [...broken, ...out, ...[...units.values()].flat()]
    return [...new Set([...lines, ...(said.length > 0 ? said : [gap]), ...early])]
  } catch (error) {
    if (error instanceof Doubt) return [`checks: ${safeText(error.message)}: ${FULL}`]
    throw error
  }
}

// ── rerun.mjs ────────────────────────────────────────────────────────────────
/**
 * What a re-run needs to know at HEAD: null under the 1.8.4 rules, else { head, full (the newest full run in HEAD's
 * history), failed (the failed checks to run, from the saved list) }. Throws a Doubt, the refusal: an epic
 * that is not known; units or units-shared not green on HEAD; no full run; a `since` that is neither the commit of that
 * full run (red with its complete list: every check of it; green: none) nor of a re-run that passed after it (none).
 */
export function rerunFacts({ top, since, epic, commands }, system) {
  const git = (...args) => system.git(top, args)
  const head = git('rev-parse', '--verify', '-q', 'HEAD^{commit}').stdout.trim()
  const found = epicOf(top, epic, system)
  const rules = newRules({ git, top, epic: found.epic ?? '0-none', tip: head }, system)
  const no = (text) => { throw new Doubt(text.replace(/^checks: /, '')) }
  if (rules.now === false) return null
  if (rules.line) no(rules.line)
  if (found.why !== undefined) no(found.why)
  const { t } = rules
  unitsLines(t, rules.facts, head).forEach(no)
  const runs = readRecords({ epic: found.epic }, system).map((r, n) => ({ ...r, n }))
    .filter((r) => r.kind === 'full-run' && t.isAncestor(r.commit, head))
  const F = runs.length === 0 ? null : newestRun(runs, t)
  if (F === null) no(`no full run of the epic is in this branch's history: ${FULL}`)
  if (t.covers(F.commit, since)) {
    if (F.what === 'pass' || F.what === 'cut') return { head, full: F, failed: [] }
    if (F.what !== 'fail') no(`the full run on ${short(F.commit)} is ${F.what}: ${FULL}`)
    const start = redStart(F, { top, epic: found.epic, failureList: commandHashes(commands).failureList }, system)
    if (start.line) no(start.line)
    return { head, full: F, failed: start.checks }
  }
  const last = rerunLines({ epic: found.epic }, system).findLast((r) => r.commit === since)
  const passed = last?.verdict === 'pass' && last.clean && rules.links !== null &&
    linkOf(rules.links, last) !== undefined
  if (passed && t.isAncestor(F.commit, since)) return { head, full: F, failed: [] }
  return no(`--since is neither the newest full run nor a passing re-run after it: use --since ${short(F.commit)}`)
}
/**
 * The checks that the fix touches: a list, or a text: why the full check is needed. ask(env): the answer of
 * commands.checksForChange, 'FULL' or its lines. Under the 1.8.5 rules (chain: rerunFacts) it gets SAEN_MAP_DIR, and no
 * map, an old one, or no check named for changed code needs the full check. SHARED needs it under both sets of rules.
 */
export function touchedBy({ top, since, settings, chain, ask }, system) {
  const said = 'commands.checksForChange'
  const map = chain === null ? {} : findMap({ top, base: since, head: chain.head,
    maxCommits: settings.batchCheck.mapMaxCommits, chain: chain.full.commit }, system)
  if (map.why !== undefined) return `the checks for the fix cannot be told: ${map.why}`
  const all = ask(chain === null ? {} : { SAEN_MAP_DIR: map.dir })
  if (all === 'FULL') return `${said} says FULL: the fix touches a shared file`
  if (all.some((line) => line.replace(/^\uFEFF/, '').trim().toUpperCase() === 'SHARED')) {
    return `${said} says SHARED: the fix touches something every screen uses`
  }
  if (chain === null || all.length > 0) return all
  const diff = system.git(top, ['diff', '--name-only', '--no-renames', '-z', since, chain.head, '--'])
  const isCode = (path) => !isDocument(path) && !isTestFile(path, settings.checks.testFiles)
  const code = diff.status !== 0 || diff.stdout.split('\0').filter(Boolean).some(isCode)
  return code ? `${said} named no check for changed code` : all
}

/**
 * The fail-before lines for the test files added or changed (BATCHES "Fail-before records"). records: the fail-before
 * records on the base, oldest first; tests: those test files; sums: path -> sha256 at H (null when unreadable).
 */
export function perFileLines({ records, tests, sums, epic, patterns }) {
  return tests.flatMap((path) => {
    const shown = safeText(path)
    const only = (r) => {
      const files = r.files.filter((f) => isTestFile(f.path, patterns))
      const sum = sums.get(path)
      return files.length === 1 && files[0].path === path && typeof sum === 'string' && files[0].sha256 === sum
    }
    const newest = records.filter(only).at(-1)
    if (newest === undefined) {
      return [`checks: no fail-before run of ${shown}: run node .saen/fail-before.mjs run --epic ${epic} -- <command>`]
    }
    if (newest.what === PROBED && newest.exit === 1 && newest.signal === null) return []
    if (newest.exit === 0 && newest.signal === null) return [`checks: ${shown} passed on the base`]
    const ended = `exit ${newest.exit}${newest.signal ? ` (${newest.signal})` : ''}`
    if (newest.signal !== null || newest.exit >= 126) {
      return [`checks: the fail-before run of ${shown} ended with ${ended}: the test did not run`]
    }
    return [`checks: the fail-before run of ${shown} is not proven (${ended}; only fail-before.mjs's exit 1 with the ` +
      `file named in the output counts): run node .saen/fail-before.mjs run --epic ${epic} --all -- <command>`]
  })
}
