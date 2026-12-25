// watchman-release.mjs: the watchman's four rules of the 1.9.8 release order (kit 1.9.8, story 119.6; design attack
// H3, H6, H11, M2): an epic merged with no release checklist entry, a full run outside the release and the main run,
// a release tagged and left open, and a hand edit of the checklist; and (story 119.19) an approval carried from another
// machine and accepted on this one. Reports only; it stops nothing.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by watchman.mjs; it
// has no command line, and importing it runs nothing. It uses Node built-ins and the kit's check-chain.mjs,
// check-records.mjs, full-run-rule.mjs, release-checks-file.mjs, review-gate.mjs, review-store.mjs, rules-198.mjs
// and watchman-rules.mjs. It writes no file and starts no program but git, only to read: a lease's HEAD through the
// pass's git (rev-parse); a repo's history through check-records.mjs's git (system.git: rev-parse, cat-file, ls-tree,
// symbolic-ref, log), as rules-198.mjs rules198 and full-run-rule.mjs planRun (called with no ruling, so it reads no
// session log and writes nothing) read it through their own (they also run merge-base and diff).
//
//   release(ctx, known, system)  the pass's check (full passes only): ctx.find(RULES, findings), at most one finding a
//                       rule and subject; a file or store that cannot be read is a note (ctx.notes, one a repo and
//                       store), never a finding
//   RULES, SYSTEM (what tests replace: rules198, planRun, readAll, readLines, git)
//
// THE DEFAULT BRANCH of a known repo: its default refs (check-chain.mjs defaultRefCommits: origin/HEAD's target,
// origin/main, origin/master; with none, local main or master). The rules, each only under the 1.9.8 rules (H11):
//   epic-no-entries  a merge commit M of the last 7 days on the first-parent history of a default ref (at most 200)
//            whose subject names an epic E: E's integration branch (review-gate.mjs integrationName of M's
//            .saen/process.json), or a story id of E (watchman-rules.mjs mergedIds) when M's second parent changed
//            docs/epics/E/; E under rules198 at M's second parent; and M's tree has no docs/releases/checks/next/E.md
//            nor any docs/releases/checks/<v>/E.md (a `--none` entry is a file: not flagged). Subject `epic <E>`
//   full-outside-release (H6)  a live `final` or `release` lease (its worktree's HEAD), or a full-run or release-run
//            check record of the last 24 h, whose commit planRun refuses with no ruling (planRun says `old` for an
//            epic not under the 1.9.8 rules, so those keep 1.9.7's runs), and that was neither a default-ref run (the
//            commit is on a default ref's first-parent history, at most 2000 back: a tip once) nor a release run (a
//            start row's commit, in next/_release.md or a closed <v>/_release.md at a default ref), nor ruled: its
//            label (the lease's, or the broker's `grant` event's for a record's lease) ends `ruling <8 hex>` and the
//            review store has a full-run `ruling` line of the same commit whose run starts with the label's first word
//            (the run id, cut to fit 64 characters). Subject: `run <id>`, `lease <id>` or `full run of <time>`
//   release-open (H3)  a tag refs/tags/v<V> on a commit that is a start row's commit of version V, while the newest
//            release-run record of V is 24 h old or more and no _release.md at a default ref has a close row of V.
//            Subject `release <V>`
//   checklist-hand-edit  a guard-refusals.jsonl line (the state folder's) of the last 24 h with `key: 'checklist'`
//            (119.5, M2), subject `checklist edit refused` in its repo; or release-checks-file.mjs appendOnly refusing
//            the change between the default branch's last two commits that touch docs/releases/checks/, subject
//            `checklist <12 hex>` (the newer commit). appendOnly's lines that say a file cannot be read or parsed are
//            notes, not findings (a hand edit that changes, moves or removes a row is a finding)
//   approval-carried (119.19, A2-H1; any epic: only approvals-carry.mjs accept writes these lines)  each line, whatever
//            its time (a line dated back is not hidden), in <state>/check-records/approvals-carried/<repo>.jsonl (a
//            known repo's id; approvals-carry.mjs accept writes it): `approval-carried: epic <folder> <record> accepted
//            <time>`, subject the same less the rule, so each accepted record is reported once (its incident stays open
//            while the line is in the file)
//
// THE WATCHER ACTS (kit 1.9.2, story 113.5; the doc of watchman-rules.mjs's 1.9.2 rows, moved here in 1.9.8 for room;
// watchman-checks.mjs runs it, and when in doubt it does nothing and reports).
// measures(ctx), each pass: measureFindings; the idle-wait minutes of the day to <state>/watchman/idle-wait.json
// ({ "<repo id>": minutes }, 0600); dead batch leases a pass found to watchman/lost.json for the next full pass.
// lendFits/wake: the head fits the lent room of broker.lend; one file made and removed in leases/.
// epicWork(ctx, known), full passes: each repo's epics with a batch record in 24 h (or a live run), its own
// watchman.fix deciding. On the record's commit: a part with any line that ran red, 10 min old, no fix started (no
// newer fix/ branch, `fix` run or branch holding the commit): `watch: … fix`; then nothing on that commit is run again.
// Parts that never ran, and no part ran red: the same complete check once per commit (`--parts` of the parts that
// ran; after a reboot the whole check), the worktree's own batch-check.mjs, detached, in a clean worktree at that
// commit that is on no story/ or fix/ branch (rerunTrees; none: report only), never beside a running batch check;
// still red 10 min after: `watch: … fix`. A part stopped by a signal: `part-cancelled`, never restarted. Stories at
// the tip of the branch that holds the record's commit (none: nothing):
// storyPlan's `build` lines; `close` for an agent whose records pass on its tip, or whose units record waited 10 min
// in the queue (when its wait is gone and no record of that commit was written since, the same record starts once,
// in a worktree of `git worktree list`, through that worktree's own broker.mjs with the unit command of its HEAD
// settings; never for a record the watchman started). These two starts run a worktree's own script and command, which
// a session there may have changed: unlike the drift's (R56 H1), they are not the watchman's own copies.
// afterSettle(ctx, opened, prompt): each new `watch:` line appended to <state>/drive/<repo>/<epic>/watch when that
// folder (the driver's, story 113.9) is there. Then, full passes with watchman.fix not off and a claude program
// (findClaude: PATH, then <home>/.local/bin), at most one judgement agent (askJudge: judgeArgs, stdin) for this pass's
// JUDGED findings, 48 a day; its answer runs only when judgeFits (stop-idle: broker-idle.mjs review() calls the run
// idle); every answer is logged in watchman/judge.jsonl. startDetached: system.start, detached, no shell.
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { defaultRefCommits } from './check-chain.mjs'
import { readAll, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { NO_EPIC, planRun, SYSTEM as FULL_SYSTEM } from './full-run-rule.mjs'
import { appendOnly, parseFile, readChecklist, ROOT, VERSION } from './release-checks-file.mjs'
import { integrationName } from './review-gate.mjs'
import { readLines } from './review-store.mjs'
import { rules198 } from './rules-198.mjs'
import { safeText } from './run-ledger.mjs'
import { mergedIds } from './watchman-rules.mjs'

export const RULES = Object.freeze(['epic-no-entries', 'full-outside-release', 'release-open', 'checklist-hand-edit', 'approval-carried'])
const [NO_ENTRIES, OUTSIDE, OPEN, HAND_EDIT, CARRIED] = RULES
const DAY_MS = 24 * 60 * 60_000
const [MERGE_DAYS, MAX_MERGES, MAX_FIRST_PARENT, MAX_RUNS, READ_MAX] = [7, 200, 2000, 20, 1024 * 1024]
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const EPIC = /^(\d{1,4})-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const RUN = /^(w[0-9a-f]{12}-\d{8}T\d{9}-[0-9a-f]{8})(?: |$)/ // full-check.mjs's run id, first in its lease's label
const RULED = /^(\S+) (?:\S+ )*ruling [0-9a-f]{8}$/ // full-run-rule.mjs labelOf's ruled labels (R22, R24)
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const why = (error) => safeText(error instanceof Error ? error.message : String(error)).slice(0, 160)
const short = (commit) => String(commit).slice(0, 12)

/** What this file reads through; a test passes its own. */
export const SYSTEM = Object.freeze({ rules198, planRun, readAll, readLines, git: RECORDS_SYSTEM.git })

/** The name of a run: its full-check run id, else its lease, else its commit and time (watchman-review.mjs's). */
function nameOf(label, lease, time) {
  const run = RUN.exec(String(label ?? ''))?.[1]
  if (run !== undefined) return `run ${run}`
  return typeof lease === 'string' && lease !== '' ? `lease ${lease}` : `full run of ${time}`
}

/** system.git in `top` as { status, stdout } (status 1 when it cannot run or throws). */
const gitOf = (system) => (top, args) => {
  const got = attempt(() => system.git(top, args))
  return { status: got?.status === 0 ? 0 : 1, stdout: typeof got?.stdout === 'string' ? got.stdout : '' }
}

/** The last bytes (at most 1 MiB) of a regular file, never through a link: its text, '' when absent, null otherwise. */
function tailOf(path) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = fstatSync(fd)
    if (!info.isFile()) return null
    const bytes = Buffer.alloc(Math.min(READ_MAX, info.size))
    readSync(fd, bytes, 0, bytes.length, info.size - bytes.length)
    const text = bytes.toString('utf8')
    return info.size > READ_MAX ? text.slice(text.indexOf('\n') + 1) : text
  } catch (error) {
    return error?.code === 'ENOENT' ? '' : null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** One repo's release rows at its default refs: { starts: Map commit -> Set of versions, closes: Set } or { error }. */
function releaseRows(top, tips, git) {
  const [starts, closes] = [new Map(), new Set()]
  const add = (rows) => {
    for (const row of rows) {
      if (row.op === 'start') starts.set(row.data.commit, new Set([...(starts.get(row.data.commit) ?? []), row.id]))
      if (row.op === 'close') closes.add(row.id)
    }
  }
  for (const tip of tips) {
    const read = readChecklist(top, tip, { git })
    if (read.error) return { error: read.error }
    add(read.release.rows)
    const listed = git(top, ['ls-tree', '-r', '--name-only', tip, '--', ROOT])
    if (listed.status !== 0) return { error: `git cannot list ${ROOT} at ${short(tip)}` }
    for (const path of listed.stdout.split('\n').filter((one) => /^docs\/releases\/checks\/[^/]+\/_release\.md$/.test(one))) {
      if (!VERSION.test(path.split('/')[3])) continue
      const blob = git(top, ['cat-file', 'blob', `${tip}:${path}`])
      const parsed = blob.status === 0 ? parseFile('_release.md', blob.stdout) : { error: 'cannot be read' }
      if (parsed.error) return { error: `${safeText(path)}: ${parsed.error}` }
      add(parsed.rows)
    }
  }
  return { starts, closes }
}

/** epic-no-entries for one repo (see the top of this file). */
function noEntries(ctx, repo, top, tips, git, system, found) {
  const since = Math.floor((ctx.now - MERGE_DAYS * DAY_MS) / 1000)
  const seen = new Set()
  for (const tip of tips) {
    const log = git(top, ['log', '--merges', '--first-parent', `-n${MAX_MERGES}`, '--format=%H%x09%P%x09%ct%x09%s', tip])
    for (const line of log.status === 0 ? log.stdout.split('\n') : []) {
      const [merge, parents, time, ...rest] = line.split('\t')
      const [first, second] = String(parents ?? '').split(' ')
      if (!COMMIT.test(merge ?? '') || !COMMIT.test(second ?? '') || !(Number(time) >= since) || seen.has(merge)) continue
      seen.add(merge)
      const subject = rest.join('\t')
      const settings = git(top, ['cat-file', 'blob', `${merge}:.saen/process.json`])
      const listed = git(top, ['ls-tree', '--name-only', `${merge}:docs/epics`])
      const ids = [...mergedIds(subject)].filter(Boolean)
      for (const epic of listed.stdout.split('\n').filter((one) => EPIC.test(one))) {
        const number = String(Number(EPIC.exec(epic)[1]))
        const named = subject.includes(integrationName(settings.status === 0 ? settings.stdout : '', epic)) ||
          (ids.some((id) => id.split('.')[0] === number) &&
            git(top, ['log', '-n1', '--format=%H', `${first}..${second}`, '--', `docs/epics/${epic}/`]).stdout.trim() !== '')
        if (!named || found.some((one) => one.rule === NO_ENTRIES && one.repo === repo && one.subject === `epic ${epic}`)) continue
        const files = git(top, ['ls-tree', '-r', '--name-only', merge, '--', ROOT])
        if (files.status !== 0) continue
        const has = files.stdout.split('\n').some((path) => {
          const parts = path.split('/')
          return parts.length === 5 && parts[4] === `${epic}.md` && (parts[3] === 'next' || VERSION.test(parts[3]))
        })
        if (has || !attempt(() => system.rules198(top, epic, second), true)) continue
        found.push({ rule: NO_ENTRIES, subject: `epic ${epic}`, repo,
          action: `${epic} was merged into the default branch in ${short(merge)} with no release checklist file: node .saen/release-checks.mjs add --epic ${epic} ...` })
      }
    }
  }
}

/** Whether `commit` is on a default ref's first-parent history (it was a default tip once). */
function wasDefault(top, commit, tips, git, cache) {
  if (!cache.has(top)) {
    const all = new Set()
    for (const tip of tips) {
      const log = git(top, ['log', '--first-parent', `-n${MAX_FIRST_PARENT}`, '--format=%H', tip])
      for (const one of log.status === 0 ? log.stdout.split('\n') : []) if (COMMIT.test(one)) all.add(one)
    }
    cache.set(top, all)
  }
  return cache.get(top).has(commit)
}

/** Whether the run's label and the review store say an owner ruling started it. */
function ruled(label, commit, lines) {
  const prefix = RULED.exec(String(label ?? ''))?.[1]
  return prefix !== undefined && lines.some((one) => one?.op === 'ruling' && one.kind === undefined && one.commit === commit &&
    typeof one.run === 'string' && one.run.startsWith(prefix))
}

/** The pass's check. See the top of this file. */
export function release(ctx, known, system = SYSTEM) {
  ctx.notes ??= []
  try {
    judge(ctx, known, system)
  } catch (error) { // nothing found and nothing checked: the incidents open stay open
    ctx.notes.push(`${OUTSIDE}: the release rules failed (${why(error)})`)
  }
}
function judge(ctx, known, system) {
  const noted = new Set()
  const note = (repo, store, text) => {
    if (noted.has(`${repo}\0${store}`)) return
    noted.add(`${repo}\0${store}`)
    ctx.notes.push(`${store === 'stores' ? OUTSIDE : store === 'carried' ? CARRIED : HAND_EDIT}: ${text}`)
  }
  const git = gitOf(system)
  const found = []
  const grants = attempt(() => ctx.mods?.log?.history?.({ type: 'grant' }, ctx.sys(ctx.mods.log)), []) ?? []
  const labelOf = new Map(grants.filter((one) => typeof one?.lease === 'string').map((one) => [one.lease, one.what]))
  const since = ctx.now - DAY_MS
  const repos = new Map() // repo -> { top, tips, rows, lines }
  for (const [repo, folders] of known) {
    const top = [...folders].find((path) => isAbsolute(path) && attempt(() => ctx.system.exists(path), false))
    if (top === undefined) continue
    const tips = attempt(() => defaultRefCommits((...args) => git(top, args)), []) ?? []
    if (tips.length === 0) continue
    const own = { ...RECORDS_SYSTEM, stateDir: ctx.system.stateDir, wall: () => ctx.now, cwd: () => top, repo: () => ({ repo }) }
    const entry = { top, tips, lines: [], records: [], stores: true }
    try {
      entry.lines = system.readLines(own)
      entry.records = system.readAll(own).map((one) => one.record)
    } catch (error) {
      entry.stores = false
      note(repo, 'stores', `the review or check records of ${repo} cannot be read (${why(error)})`)
    }
    entry.rows = attempt(() => releaseRows(top, tips, git), { error: 'it cannot be read' })
    if (entry.rows.error) note(repo, 'checklist', `the release checklist of ${repo} cannot be read (${safeText(entry.rows.error).slice(0, 160)})`)
    repos.set(repo, entry)
    attempt(() => noEntries(ctx, repo, top, tips, git, system, found))
  }
  // full-outside-release: the live final and release leases, and the records of the last 24 h
  const runs = []
  for (const lease of ctx.snap?.leases ?? []) {
    if (!['final', 'release'].includes(lease?.class) || !repos.has(lease.repo) || typeof lease.worktree !== 'string' || !isAbsolute(lease.worktree)) continue
    const head = attempt(() => ctx.system.git(lease.worktree, ['rev-parse', '--verify', 'HEAD^{commit}'])) // the pass's git
    const commit = head?.ok ? String(head.text).trim() : ''
    if (COMMIT.test(commit)) runs.push({ name: nameOf(lease.what, lease.id), repo: lease.repo, top: lease.worktree, commit, label: lease.what })
  }
  for (const [repo, entry] of repos) {
    const recent = entry.records.filter((one) => ['full-run', 'release-run'].includes(one?.kind) && Date.parse(one.time) >= since &&
      COMMIT.test(one.commit ?? '')).slice(-MAX_RUNS)
    for (const record of recent) {
      const label = labelOf.get(record.lease)
      runs.push({ name: nameOf(label ?? (record.kind === 'release-run' ? record.run : undefined), record.lease, record.time), repo, top: entry.top, commit: record.commit, label })
    }
  }
  const cache = new Map()
  const planSystem = { ...FULL_SYSTEM, ...(typeof ctx.system.stateDir === 'function' ? { stateDir: ctx.system.stateDir } : {}), wall: () => ctx.now }
  for (const run of runs) {
    const entry = repos.get(run.repo)
    if (entry === undefined || entry.rows.error || !entry.stores || found.some((one) => one.rule === OUTSIDE && one.subject === run.name)) continue
    const plan = attempt(() => system.planRun({ top: run.top, commit: run.commit, system: planSystem }), { refused: 'error' })
    if (plan?.refused === undefined || entry.rows.starts.has(run.commit) || wasDefault(entry.top, run.commit, entry.tips, git, cache) ||
      ruled(run.label, run.commit, entry.lines)) continue
    found.push({ rule: OUTSIDE, subject: run.name, repo: run.repo,
      action: `${run.name} on ${short(run.commit)} is neither a release run, a default-ref run nor ruled` })
  }
  // release-open and checklist-hand-edit, each repo
  for (const [repo, entry] of repos) {
    if (!entry.rows.error && entry.stores) {
      const newest = new Map()
      for (const one of entry.records.filter((r) => r?.kind === 'release-run' && VERSION.test(r.version ?? ''))) {
        if (!newest.has(one.version) || Date.parse(newest.get(one.version).time) < Date.parse(one.time)) newest.set(one.version, one)
      }
      for (const [version, record] of newest) {
        if (entry.rows.closes.has(version) || !(ctx.now - Date.parse(record.time) >= DAY_MS)) continue
        const tag = git(entry.top, ['rev-parse', '--verify', '-q', `refs/tags/v${version}^{commit}`])
        const at = tag.status === 0 ? tag.stdout.trim() : ''
        if (!COMMIT.test(at) || !entry.rows.starts.get(at)?.has(version)) continue
        found.push({ rule: OPEN, subject: `release ${version}`, repo,
          action: `v${version} is tagged on ${short(at)} and the release is not closed 24 h after its release run (${record.time}): node .saen/release-checks.mjs close --version ${version}` })
      }
    }
    const log = git(entry.top, ['log', '-n2', '--format=%H', entry.tips[0], '--', ROOT])
    const [head, base] = log.status === 0 ? log.stdout.split('\n').filter((one) => COMMIT.test(one)) : []
    if (head === undefined || base === undefined) continue
    const lines = attempt(() => appendOnly(entry.top, base, head, { git }), ['checks: the release checklist cannot be read'])
    const unread = (line) => line.includes('cannot be read') || line.includes(` at ${short(head)}: `)
    if (lines.some(unread)) note(repo, 'checklist', `the release checklist of ${repo} cannot be read (${safeText(lines.find(unread)).slice(0, 160)})`)
    const edits = lines.filter((line) => !unread(line))
    if (edits.length > 0) found.push({ rule: HAND_EDIT, subject: `checklist ${short(head)}`, repo, action: `${short(head)}: ${safeText(edits[0]).slice(0, 160)}` })
  }
  // checklist-hand-edit: the guard's refusals of the last 24 h
  const text = typeof ctx.state === 'string' ? tailOf(join(ctx.state, 'guard-refusals.jsonl')) : ''
  if (text === null) note('machine', 'refusals', 'guard-refusals.jsonl cannot be read')
  const refused = new Map()
  for (const line of String(text ?? '').split('\n').filter(Boolean)) {
    const one = attempt(() => JSON.parse(line))
    if (one?.key !== 'checklist' || typeof one.repo !== 'string' || !(Date.parse(one.time) >= since)) continue
    refused.set(one.repo, [...(refused.get(one.repo) ?? []), one])
  }
  for (const [repo, list] of refused) {
    found.push({ rule: HAND_EDIT, subject: 'checklist edit refused', repo,
      action: `${list.length} hand edits of the release checklist refused in 24 h, the last at ${safeText(list.at(-1).time).slice(0, 40)}` })
  }
  carriedFound(ctx, known, found, note)
  ctx.find(RULES, found)
}

/** approval-carried (119.19, A2-H1): each accept line in <state>/check-records/approvals-carried/<repo>.jsonl, whatever
 * its time (PR fix S-H1: a line dated back is reported too). */
function carriedFound(ctx, known, found, note) {
  if (typeof ctx.state !== 'string') return
  for (const repo of known.keys()) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(repo)) continue
    const text = tailOf(join(ctx.state, 'check-records', 'approvals-carried', `${repo}.jsonl`))
    if (text === null) note(repo, 'carried', `the accepted carried approvals of ${repo} cannot be read`)
    for (const line of String(text ?? '').split('\n').filter(Boolean)) {
      const one = attempt(() => JSON.parse(line))
      if (one?.v !== 1 || typeof one.epic !== 'string' || typeof one.record !== 'string' || typeof one.time !== 'string') continue
      const [epic, record, time] = [one.epic, one.record, one.time].map((value) => safeText(value).slice(0, 100))
      found.push({ rule: CARRIED, subject: `epic ${epic} ${record} accepted ${time}`, repo, action: `${CARRIED}: epic ${epic} ${record} accepted ${time}` })
    }
  }
}
