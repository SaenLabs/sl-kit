#!/usr/bin/env node
// override-first.mjs: override first, the hard rules and the owner's quote (kit 1.9.0, story 112.9).
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo. Node built-ins only; it is given
// the helper (approvals-guard.mjs: `kitModule`, `slowPassable`, and for the pair rules `KIT_TOP`, `PAIR_FILES`,
// `kitListed`) by guard-timing.mjs, pair-guard.mjs or agent-start-guard.mjs, which loads this file through
// kitModule. Without this file the guards behave as in kit 1.8.7. Importing this file runs nothing.
//
// A refusal that is not owner-only and not hard reads SAEN_GUARD_OVERRIDE before its slow work (the pair rules here). An
// approvals refusal of an epic is owner-only: it passes only after its check, when the reason quotes the owner's own
// words; the agent's own reason never passes it. Failed, internal and fixed refusal lines take no override.
//
// Exports:
//   HARD                 the hard safety rules, one list: { name, rule, holds(request, slowNull) }. No override passes them
//   hardRule(request, slowNull)  the rule of HARD that the request holds, or null
//   hardLine(rule)       `No override passes this refusal: <rule>.`
//   OVERRIDABLE_KEYS     the refusal keys an override may pass, each with its pattern in require-lease.mjs OVERRIDABLE
//   HARD_KEYS            the refusal keys no override passes (a test lists the keys of the four guards and fails when
//                        one is on neither list; 1.9.8, 119.5: `checklist` and `edit-tool-only` too, 119.19: `carried`, and a test of the
//                        command guard lists the new guard files' keys, hyphens too, on one of the three lists)
//   OWNER_KEYS           1.9.8 (119.5): the refusal keys only the owner's own words pass (`wip-push`): ownerKey
//   ownerKey(helper, key, input, override)  a promise: true when the override (the command's, else the hook's
//                        SAEN_GUARD_OVERRIDE) of an OWNER_KEYS refusal quotes an owner message (require-lease.mjs
//                        ownerQuote) newer than the repo's newest refusal of that key in guard-refusals.jsonl, in a
//                        session no driver started; then logged (pattern: the key; ownerOnly, session, offset)
//   pairFirst(helper, request, env)  a promise: true when a good override passes the pair rules before they are checked
//                        (never when the request writes a file the rules guard, holds a sessions.mjs command or an
//                        unreadable text: `file` and `claim` take no override; never when a pair file or the mode cannot
//                        be read). Logged `pair rules not checked` only when a folder of the call is not in single mode
//   slowApprovals(helper, request)  a promise of the approvals refusals of a check given up, read from files (R93; known gap: brief hash and mockups not checked)
//   ownerOnlyPattern(pattern)  whether a refusal's pattern is owner-only
//   hardened(helper, request, gate, result, env)  the refusal `result` with the hard line as its last line when an override
//                        is set and the request holds a hard rule, else the result
//   ownerBar(helper, verdict, input, env)  a promise: null to go on, { pass: true } when the owner's quote passes the
//                        refusals (logged with ownerOnly, session and offset), else { text, before }: the refusal's
//                        last line with the owner-away words, and the lines before it. Kit 1.9.2: in a session a
//                        driver started (SAEN_DRIVE_SESSION in the hook's environment, or the hook's session listed by
//                        sessions.mjs driverOf, or a list that cannot be read) no quote is looked for: refused
//                        (docs/workflow/drive.md); approvals-transcript.mjs never reads such a log either
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import process from 'node:process'

export const HARD = Object.freeze([
  { name: 'dates', rule: 'a commit date set in the command', holds: (r) => Boolean(r.dates) },
  { name: 'gitEnv', rule: 'GIT_DIR= or another git variable set in the command', holds: (r) => Boolean(r.gitEnv) },
  { name: 'logs', rule: 'a write to a session log', holds: (r) => (r.logs ?? []).some((c) => c.writes || c.paths?.length > 0) },
  { name: 'refFiles', rule: 'a write to a ref file', holds: (r) => Boolean(r.refFiles) },
  { name: 'keys', rule: 'keys sent to another terminal', holds: (r) => Boolean(r.keys) },
  { name: 'unreadable', rule: 'text the guard cannot read', holds: (r) => Boolean(r.unreadable || r.big) },
  { name: 'refWrite', rule: 'a ref write on a slow path', holds: (r, slowNull) => slowNull === true },
])

export const hardRule = (request, slowNull = false) => HARD.find((one) => one.holds(request, slowNull))?.rule ?? null
export const hardLine = (rule) => `No override passes this refusal: ${rule}.`

export const OVERRIDABLE_KEYS = Object.freeze({
  approvals: 'approvals <epic>', slow: 'approvals slow check', checks: 'checks batch', pair: 'pair <rule>', broker: 'require-lease', epicPr: 'gh pr create',
})
export const HARD_KEYS = Object.freeze(['payload', 'internal', 'unreadable', 'hooks', 'hooksOff', 'gates', 'main', 'force', 'push', 'verb',
  'kill', 'tmux', 'redefine', 'shell', 'inline', 'records', 'checklist', 'edit-tool-only', 'carried'])
export const OWNER_KEYS = Object.freeze(['wip-push'])

const reasonOf = (lease, value) => lease.overrideReason(value ?? null)

// ── R93: the approvals part of a check given up ──────────────────────────────

const textOr = (path) => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}
const listOf = (dir) => {
  try {
    return readdirSync(dir).sort()
  } catch {
    return []
  }
}
const jsonOr = (path) => {
  try {
    return JSON.parse(textOr(path))
  } catch {
    return null
  }
}

/** Whether the epic folder's records in the work tree `tree` are all there, each found in the owner's messages. */
function approvedIn(kit, tree, folder, epic, transcript, common) {
  const { A, T } = kit
  const at = (path) => textOr(join(tree, path))
  const readme = at(`docs/epics/${folder}/README.md`)
  if (readme === null) return false
  const records = A.parseRecords(readme)
  const dir = `docs/epics/${folder}/stories`
  const stories = listOf(join(tree, dir)).filter((n) => /^STORY-.*\.md$/.test(n)).map((n) => ({ text: at(`${dir}/${n}`) ?? '' }))
  const screens = stories.some((s) => A.hasScreens(s.text) === true)
  const keys = A.isBugLane({ read: at }, folder, stories) ? ['plan', ...(screens ? ['ui'] : [])] : A.RECORDS.map(([key]) => key)
  const main = T.mainTranscript(transcript)
  const logs = new Map()
  return keys.every((key) => {
    const record = records[key]
    if (record?.notNeeded) return !screens
    const path = record?.words && main ? (record.session ? T.sessionPath(main, record.session) : main) : null
    if (!path) return false
    if (!logs.has(path)) logs.set(path, T.ownerMessages(path, { ...T.SYSTEM, cacheDir: join(common, 'saen-approvals') }))
    return (logs.get(path).messages ?? []).some((m) => T.wordsFit(record.words, m) && T.dateFits(record.date, m.time) && T.keyFits(m, key) &&
      !T.refusalStart(m) && !T.namesOtherEpic(m, epic))
  })
}

/** The epics a branch or folder name stands for in the work tree `top`, as approvals.mjs storyOf reads them. */
function epicsOfName(kit, top, name, templates) {
  const { E } = kit
  const onEpic = new RegExp(`^${templates.integration.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace('{NN}', '(\\d{1,4})').replace('{slug}', '[^/]+')}$`).exec(name)
  if (onEpic) return [Number(onEpic[1])]
  const fit = E.patternId(templates.story, name)
  if (fit) return [fit.epic]
  if (E.notStory(name)) return []
  return E.storyIds(name).filter(({ id, epic }) => listOf(join(top, 'docs', 'epics')).filter((n) => Number(/^(\d+)-/.exec(n)?.[1]) === epic)
    .some((folder) => listOf(join(top, 'docs', 'epics', folder, 'stories')).some((file) => file.toLowerCase().startsWith(`story-${id}-`)))).map((one) => one.epic)
}

async function slowRefusalsOf(helper, request) {
  const names = ['./guard-records.mjs', './approvals-git.mjs', './approvals-records.mjs', './approvals-exempt.mjs', './approvals-transcript.mjs']
  const [R, G, A, E, T] = await Promise.all(names.map((name) => helper.kitModule(name)))
  const kit = { A, E, T }
  const ctx = { settings: new Map(), A: await helper.kitModule('./approvals.mjs'), O: await helper.kitModule('./opt-in.mjs'), request }
  const points = (request.gits ?? []).map((g) => ({ g, point: G.classify(g.args, g.xargs) }))
  const stages = request.anyOrder ? points.filter((e) => e.point?.stage !== undefined) : [] // as gatePoints
  const found = new Map()
  const moved = new Map() // top: the branches an earlier switch or checkout of the text names
  for (const { g, point } of points) {
    if (point?.stage !== undefined && !request.anyOrder) stages.push({ g, point })
    if (!point?.create && !point?.branch && !point?.move) continue
    const dir = (point.dirs ?? []).reduce((at, d) => resolve(at, d), g.cwd)
    const git = R.gitOf(dir)
    if (!git) continue
    const settings = jsonOr(join(git.top, '.saen', 'process.json'))
    const exempt = jsonOr(join(git.top, '.saen', 'process-kit.lock.json'))?.approvalsExempt
    if (!settings?.approvals?.since && !Array.isArray(exempt)) continue // the gate is off
    const templates = { story: settings?.approvals?.storyBranch ?? 'story/{story}-*', integration: settings?.integrationBranch || 'feature/epic-{NN}-{slug}' }
    if (point.move) moved.set(git.top, [...(moved.get(git.top) ?? []), ...(point.move.names ?? [])])
    let targets
    if (point.create) targets = [...point.create.names, ...point.create.paths.map((path) => basename(path))]
    else if (point.branch) {
      const branch = /^ref: refs\/heads\/(\S+)$/.exec((textOr(join(git.gitDir, 'HEAD')) ?? '').trim())?.[1]
      targets = [basename(git.top), ...(branch ? [branch] : []), ...(moved.get(git.top) ?? [])]
    } else continue
    const trees = [git.top, ...(basename(git.common) === '.git' ? [dirname(git.common)] : []),
      ...listOf(join(git.common, 'worktrees')).map((n) => dirname((textOr(join(git.common, 'worktrees', n, 'gitdir')) ?? '').trim()))]
    for (const epic of new Set(targets.flatMap((name) => epicsOfName(kit, git.top, name, templates)))) {
      const folders = [...new Set(trees.flatMap((tree) => listOf(join(tree, 'docs', 'epics')).filter((n) => Number(/^(\d+)-/.exec(n)?.[1]) === epic)))]
      const approved = folders.length === 1 && (exempt?.includes(folders[0]) || trees.some((tree) => approvedIn(kit, tree, folders[0], epic, request.transcriptPath, git.common)))
      const folder = folders.length === 1 ? folders[0] : `epic ${epic}`
      // the full check's own docs-only test (approvals-guard.mjs; it asks git for the staged paths)
      const docs = !approved && point.branch?.verb === 'commit' &&
        helper.docsOnly(ctx, git.top, dir, point.branch, epic, stages.map((e) => helper.stageOf(ctx, e.g, e.point)).filter(Boolean))
      if (!approved && !docs && !found.has(folder)) found.set(folder, g.override)
    }
  }
  return [...found].map(([folder, override]) => refusalFor(folder, override))
}

const refusalFor = (folder, override) => ({ pattern: `approvals ${folder}`, override,
  lines: [`command-guard: epic ${folder} is not approved for building (no approval found in its records and the session log; the full check took over 8 s).`] })

/** R93: a refusal for each epic a gated command of the request acts on whose approvals the files do not show; [] when
 * none. Records and log are read from files; a commit of the epic's docs only is exempt, as in the full check (R96).
 * Known gap: the Plan record's brief hash and the story mockups are not checked here. Doubt refuses. */
export const slowApprovals = (helper, request) => slowRefusalsOf(helper, request).catch(() => [refusalFor('unknown', undefined)])

/** True when the files and mode the pair rules need load, as approvals-guard.mjs decidePair asks of them (no git else). */
async function pairLoads(helper) {
  const top = helper.KIT_TOP
  if (!top) return false
  const gone = [...helper.PAIR_FILES, '.saen/approvals.mjs'].filter((path) => !existsSync(join(top, path)))
  if (gone.length > 0 && helper.kitListed(top, gone)) return false
  const [A, roles] = [await helper.kitModule('./approvals.mjs'), await helper.kitModule('./session-roles.mjs')]
  return roles !== null && (A !== null || roles.readMode(top).mode === 'single')
}

/** Whether pair rules may apply to a folder of the request or the kit's own, from files only (no git before the
 * override): the work tree's settings name a mode other than single, or cannot be read, or the repo has a role file.
 * This decides the log line only, never whether the call passes. */
async function pairApplies(helper, request) {
  const { ACTIVE, dirOf, treeOf } = await helper.kitModule('./pair-files.mjs')
  const applies = (tree) => {
    if (tree.main && existsSync(join(tree.main, ACTIVE))) return true
    const file = join(tree.top, '.saen', 'process.json')
    if (textOr(file) === null) return false
    const settings = jsonOr(file)
    if (settings === null) return true
    return settings.sessions !== undefined && (settings.sessions?.mode ?? 'single') !== 'single'
  }
  const own = treeOf(helper.KIT_TOP)
  if (own === null || applies(own)) return true
  const dirs = [request.cwd, ...(request.gits ?? []).map(dirOf)].filter((dir) => typeof dir === 'string')
  return dirs.map(treeOf).some((tree) => tree !== null && applies(tree))
}

/** True when a good override passes the pair rules first (see the top of this file). */
export async function pairFirst(helper, request, env = process.env.SAEN_GUARD_OVERRIDE) {
  if (request.unreadable || request.files.length > 0 || request.added.length > 0 || request.sessions.length > 0) return false
  const lease = await helper.kitModule('./require-lease.mjs')
  if (!lease || reasonOf(lease, env) === null || !(await pairLoads(helper))) return false
  // in single mode the pair rules refuse nothing: the call passes and there is nothing to log
  return (await pairApplies(helper, request)) ? lease.overrideFirst('pair rules not checked', [env], {}) : true
}

/** The refusal with the hard line last, when an override is set and the request holds a hard rule. */
export async function hardened(helper, request, gate, result, env = process.env.SAEN_GUARD_OVERRIDE) {
  const lease = await helper.kitModule('./require-lease.mjs')
  const slowNull = result.key === 'slow' && request.kind === 'command' && helper.slowPassable?.(request, gate) === null
  const rule = hardRule(request, slowNull)
  if (!lease || rule === null || reasonOf(lease, env) === null) return result
  return { ...result, text: hardLine(rule), before: [result.before, result.text].filter(Boolean).join('\n') || undefined }
}

/** The approvals refusals of an epic are owner-only; a check given up (`approvals slow check`) is not. */
export const ownerOnlyPattern = (pattern) => pattern.startsWith('approvals ') && !pattern.startsWith('approvals slow check')

/** True when the hook's session is one a driver started, or the driver's list cannot be read (kit 1.9.2). */
async function driven(helper, input, env = process.env) {
  if (typeof env.SAEN_DRIVE_SESSION === 'string' && env.SAEN_DRIVE_SESSION !== '') return true
  const path = typeof input?.transcript_path === 'string' ? input.transcript_path : ''
  const id = typeof input?.session_id === 'string' ? input.session_id : (/([^/]+)\.jsonl$/.exec(path)?.[1] ?? null)
  const S = await helper.kitModule('./sessions.mjs')
  return Boolean(S?.driverOf?.(id))
}

/** The time (ms) of the newest refusal of `key` for the repo in guard-refusals.jsonl (guard-records.mjs R), or null. */
function newestOf(R, repo, key) {
  const file = join(R.stateDir(), R.FILES.refusals)
  let time = null
  for (const line of (textOr(file) ?? '').split('\n')) {
    let one = null
    try { one = JSON.parse(line) } catch { continue }
    if (one?.key === key && one.repo === repo && Date.parse(one.time) > (time ?? -Infinity)) time = Date.parse(one.time)
  }
  return time
}
/** 1.9.8 (119.5): the owner's own words for an OWNER_KEYS refusal (see the top of this file). */
export async function ownerKey(helper, key, input, override, env = process.env.SAEN_GUARD_OVERRIDE) {
  if (!OWNER_KEYS.includes(key)) return false
  const [lease, R] = [await helper.kitModule('./require-lease.mjs'), await helper.kitModule('./guard-records.mjs')]
  const reason = lease ? reasonOf(lease, override === undefined ? env : override) : null
  if (reason === null || !R || (await driven(helper, input))) return false
  const since = newestOf(R, R.repoOf(input?.cwd), key)
  const found = since === null ? null : await lease.ownerQuote(reason, input?.transcript_path, since)
  return found !== null && lease.logOverride(key, reason, undefined, { ownerOnly: true, session: input?.session_id ?? null, offset: found.offset })
}

/** The owner's quote for an owner-only refusal (see the top of this file). */
export async function ownerBar(helper, verdict, input, env = process.env.SAEN_GUARD_OVERRIDE) {
  const refusals = verdict.refusals ?? []
  const lease = refusals.some((r) => ownerOnlyPattern(r.pattern)) ? await helper.kitModule('./require-lease.mjs') : null
  if (!lease) return null
  const reasons = refusals.map((r) => reasonOf(lease, r.override === undefined ? env : r.override))
  if (reasons.some((reason) => reason === null)) return null // the ordinary refusal: settle
  const refuse = (r) => ({ text: lease.ownerAway(r.lines.at(-1).replace(/^command-guard: /, '')), before: [...lease.unlogged, ...r.lines.slice(0, -1)] })
  if (await driven(helper, input)) return refuse(refusals.find((r) => ownerOnlyPattern(r.pattern))) // never the owner
  const R = await helper.kitModule('./guard-records.mjs')
  const offsets = []
  for (const [n, r] of refusals.entries()) {
    if (!ownerOnlyPattern(r.pattern)) continue
    const found = R ? await lease.ownerPass(R, input?.cwd, r.pattern, reasons[n], input?.transcript_path) : null
    if (found === null) return refuse(r)
    offsets[n] = found.offset
  }
  for (const [n, r] of refusals.entries()) {
    const more = ownerOnlyPattern(r.pattern) ? { ownerOnly: true, session: input.session_id ?? null, offset: offsets[n] } : {}
    if (!(await lease.logOverride(r.pattern, reasons[n], undefined, more))) return refuse(r)
  }
  return { pass: true }
}
