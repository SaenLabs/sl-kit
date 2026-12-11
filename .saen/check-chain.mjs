#!/usr/bin/env node
// check-chain.mjs: the parts of check-gate.mjs's PR rule and batch rule that read the re-run records
// (rerun-records.mjs): the chain after a green full run, the light check a passing re-run gives, and the fail-before
// run of each added test file.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's check-records.mjs, rerun-records.mjs and run-ledger.mjs beside it. It starts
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
// Exports: Doubt, tools, defaultCommands, chainLines, lightLinks, linkCovers, joinsFixes, perFileLines, uncleared.
import { COMMAND_KEYS, commandHashes, readReruns } from './rerun-records.mjs'
import { isTestFile, PROBED } from './check-records.mjs'
import { safeText } from './run-ledger.mjs'

const SETTINGS = '.saen/process.json'
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const short = (sha) => String(sha).slice(0, 12)
const why = (error) => (error instanceof Error ? error.message : String(error))
const FULL = 'run the full check'

/** Git could not answer a question the rule needs: the caller asks for a full run. */
export class Doubt extends Error {}

/** isAncestor, covers (the same code) and firstParent over `git`, each answer kept; they throw a Doubt. */
export function tools(git, allow) {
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
  const docsOnly = (a, b) => once(`d ${a} ${b}`, () => {
    const r = git('diff', '--name-only', '--no-renames', '-z', a, b, '--')
    if (r.status !== 0) throw new Doubt(`git cannot read the change from ${short(a)} to ${short(b)}`)
    return r.stdout.split('\0').filter(Boolean).every((path) => allow.some((folder) => path.startsWith(folder)))
  })
  const covers = (a, b) => a === b || (isAncestor(a, b) && docsOnly(a, b))
  return { isAncestor, covers }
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

/** The re-run records of E, or { line } when the store cannot be read (rule 10). */
function rerunsOf(epic, top, system) {
  try {
    return { reruns: readReruns({ epic }, { ...system, cwd: () => top }) }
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
export function lightLinks({ git, top, epic, allow }, system) {
  try {
    const commands = defaultCommands(git)
    if (commands.off || commands.line) return { links: [] }
    const got = rerunsOf(epic, top, system)
    if (got.line) return { links: [] }
    const t = tools(git, allow)
    return { links: deciding(got.reruns).filter((r) => noLink(r, t, commands.hashes) === null) }
  } catch (error) {
    if (error instanceof Doubt) return { links: [] }
    throw error
  }
}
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
 * index n; hashes: defaultCommands(git).hashes; noRun: the line when there is no full run at all.
 */
export function chainLines({ git, top, epic, head, records, allow, hashes, noRun }, system) {
  try {
    const t = tools(git, allow)
    const onH = (sha) => t.isAncestor(sha, head)
    const runs = records.filter((r) => r.kind === 'full-run')
    const mine = runs.filter((r) => onH(r.commit))
    if (mine.length === 0) return [noRun]
    const later = (a, b) => (Date.parse(a.time) - Date.parse(b.time)) || (a.n - b.n) // > 0: a is the later record
    const newest = mine.filter((r) => !mine.some((o) => o.commit !== r.commit && t.isAncestor(r.commit, o.commit)))
    const F = newest.reduce((a, b) => (later(b, a) > 0 ? b : a))
    const at = short(F.commit)
    const red = (r) => `checks: the full run on ${short(r.commit)} was red`
    const lines = [
      ...mine.filter((r) => !green(r, records) && !t.isAncestor(r.commit, F.commit)).map((r) => `${red(r)} and the ` +
        `full run on ${at} does not hold its commit: ${FULL} on the fixed commit`),
      ...runs.filter((r) => later(r, F) > 0 && !green(r, records) && !onH(r.commit)).map((r) => `${red(r)} and is ` +
        `not in this branch's history: ${FULL} on the fixed commit`),
    ]
    if (defaultRefCommits(git).some((tip) => t.isAncestor(F.commit, tip))) {
      return [`checks: the full run on ${at} is from before the epic's code: ${FULL}`, ...lines]
    }
    if (F.what === 'fail') return [`checks: the full run on ${at} was red: ${FULL} on the fixed commit`, ...lines]
    if (F.what !== 'pass' && F.what !== 'cut') return [`checks: the full run on ${at} is ${F.what}: ${FULL}`, ...lines]
    if (!F.clean) return [`checks: the full run on ${at} ran on a dirty tree: ${FULL}`, ...lines]
    const cut = uncleared(F, records)
    if (cut.length > 0) return [...cut.map((f) => `checks: cut file not cleared: ${safeText(f.path)}`), ...lines]
    const stories = records.filter((r) => r.kind === 'own-tests' && r.epic === epic && r.story !== null &&
      onH(r.commit) && !t.isAncestor(r.commit, F.commit)).map((r) => r.story)
    for (const story of new Set(stories)) {
      lines.push(`checks: story ${safeText(story)} was built after the full run on ${at}: ${FULL}`)
    }
    const got = rerunsOf(epic, top, system)
    if (got.line) return [...lines, got.line]
    const after = (sha) => sha !== F.commit && t.isAncestor(F.commit, sha)
    for (const r of got.reruns.filter((one) => one.verdict === 'full')) {
      if ((r.since === F.commit || after(r.since)) && onH(r.commit)) {
        lines.push(`checks: the re-run on ${short(r.commit)} said FULL since ${short(r.since)}: ${FULL}`)
      }
    }
    const inRange = deciding(got.reruns).filter((r) => onH(r.commit) && after(r.commit))
    const links = inRange.filter((r) => noLink(r, t, hashes) === null)
    const reached = [F.commit]
    for (let i = 0; i < reached.length; i++) {
      const from = reached[i]
      for (const link of links) {
        if (reached.includes(link.commit)) continue
        if (link.since === from || t.covers(from, link.since) || t.covers(link.since, from)) reached.push(link.commit)
      }
    }
    if (reached.some((sha) => t.covers(sha, head))) return [...new Set(lines)]
    const broken = inRange.map((r) => [r, noLink(r, t, hashes)]).filter(([, reason]) => reason !== null)
      .map(([r, reason]) => `checks: the re-run on ${short(r.commit)} ${reason}: ${FULL}`)
    const last = short(reached.at(-1))
    const gap = `checks: no passing re-run continues the chain from ${last} to ${short(head)}: ${FULL}`
    const early = links.filter((r) => !reached.includes(r.commit) && r.since !== F.commit &&
      t.isAncestor(r.since, F.commit)).map((r) => `checks: the re-run on ${short(r.commit)} starts from ` +
      `${short(r.since)}, before the full run on ${at}: run it again with --since ${at}`)
    return [...new Set([...lines, ...(broken.length > 0 ? broken : [gap]), ...early])]
  } catch (error) {
    if (error instanceof Doubt) return [`checks: ${safeText(error.message)}: ${FULL}`]
    throw error
  }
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
