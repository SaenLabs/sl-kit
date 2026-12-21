// drive-final.mjs: the keeper's part of the epic driver's final gate (kit 1.9.7): the review records around the security
// and the final review and the fix ranges bound to them (review-record.mjs), so the review rule (review-gate.mjs) lets the
// one full run start; and the story file a fix merges with. The contract: docs/workflow/drive.md, "The order".
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Node built-ins and drive-steps.mjs
// only; it starts nothing itself. drive.mjs passes x: { epic, tree (the integration worktree), git(...args) (git in that
// tree), record(...args) (`node .saen/review-record.mjs <args>` there, with a script step's environment) }, each call
// -> { code, text }. Importing it runs nothing; drive.mjs and the tests import it.
//
// THE RECORDS.
//   start  before a security or final review session starts: `start --kind security|final` on the integration tip the
//          review's diff ends at; the step keeps { id, commit }. A start that fails fails the step: no session starts.
//   done   after the session ends with its FINDINGS line: `done --findings` with the finding ids of its reply (findingIds).
//          With the guard layer on (.saen/agent-runs.mjs), done reads the token log for the review agent's run, and the
//          hook keeps a driven session's own line in the state folder with no stage; so the keeper first adds one line to
//          <git common folder>/saen/agent-runs.jsonl: the session's id, its end time, the stage (security-review or
//          final-review), the epic and the model. A done that fails fails the step; its retry is a new review.
//   fixed  when a final fix round has merged (mergefix:final; mergefix:full after a red full run): `fixed --commit <the
//          merge tip>` for each of the two reviews, and before a full run again for any not bound yet.
//   The full run starts only when both reviews are done and each merged round is bound to both (fullWhy); else its step
//   fails with the reason, as a refused full-check.mjs start would. A red full run is fixed and run again, never reviewed again.
//
// Exports: fixStep, findingIds, reviewStart, reviewDone, bindFixes, fullWhy, commitFix.
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { fixStoryText } from './drive-steps.mjs'

const [COMMIT, ID] = [/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/, /^r[0-9a-f]{12}$/]
const KINDS = ['security', 'final']
const ROUNDS = ['mergefix:final', 'mergefix:full']
const STAGE = { security: 'security-review', final: 'final-review' }
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const first = (text) => String(text ?? '').trim().split('\n')[0].slice(0, 200)

/** The fix step a mergefix step merges: `final` and `full` the final gate's two rounds, else a batch fixer. */
export const fixStep = (rest) => ({ final: 'finalfix', full: 'finalfix:full' })[rest] ?? `fixer:${rest}`

/** The finding ids of a review's reply: the ids its finding lines start with (H1, M2, L3), else ids made from its last
 * line `FINDINGS: <high> <medium> <low>`; [] for none. */
export function findingIds(said) {
  const lines = String(said ?? '').trim().split('\n')
  const [, h = 0, m = 0, l = 0] = /^FINDINGS: (\d+) (\d+) (\d+)$/.exec((lines.at(-1) ?? '').trim()) ?? []
  const named = [...new Set(lines.slice(0, -1).map((line) => /^[\s>*_#-]*([HML]\d{1,3})\b/.exec(line)?.[1]).filter(Boolean))]
  const made = [['H', h], ['M', m], ['L', l]].flatMap(([k, n]) => Array.from({ length: Math.min(Number(n), 60) }, (_, i) => `${k}${i + 1}`))
  return (named.length > 0 ? named : made).slice(0, 200)
}

/** `start` for the review `kind` on the integration tip: { id, commit }; throws why not. */
export function reviewStart(x, kind) {
  const head = x.git('rev-parse', 'HEAD')
  const commit = String(head.text ?? '').trim()
  if (head.code !== 0 || !COMMIT.test(commit)) throw new Error('git rev-parse HEAD failed in the integration worktree')
  const ran = x.record('start', '--epic', x.epic, '--commit', commit, '--kind', kind)
  const id = String(ran.text ?? '').split('\n').map((line) => line.trim()).filter((line) => ID.test(line)).at(-1)
  if (ran.code !== 0 || !id) throw new Error(`review-record.mjs start ended ${ran.code}: ${first(ran.text)}`)
  return { id, commit }
}

/** The keeper's token-log line for the review session of `step` (THE RECORDS, done); null, or why it cannot be written. */
function tokenLine(x, kind, step) {
  const common = x.git('rev-parse', '--path-format=absolute', '--git-common-dir')
  const dir = String(common.text ?? '').trim()
  if (common.code !== 0 || !isAbsolute(dir)) return 'git cannot name the common folder of the token log'
  const path = join(dir, 'saen', 'agent-runs.jsonl')
  const line = { time: new Date(step.ended).toISOString(), agentId: step.session, agentType: 'drive', stage: STAGE[kind], epic: x.epic, model: step.model ?? null }
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    if (lstatSync(path, { throwIfNoEntry: false })?.isFile() === false) return `${path} is not a plain file`
    appendFileSync(path, `${JSON.stringify(line)}\n`, { mode: 0o600 })
    return null
  } catch (error) {
    return `the token log cannot be written: ${first(error.message)}`
  }
}

/** `done` for the review of `step` with the finding ids of its reply `said`; null, or why it was not recorded. */
export function reviewDone(x, kind, step, said) {
  if (!step.review) return `the ${kind} review has no start record`
  const why = existsSync(join(x.tree, '.saen', 'agent-runs.mjs')) ? tokenLine(x, kind, step) : null
  if (why) return why
  const ids = findingIds(said)
  const ran = x.record('done', '--id', step.review.id, '--findings', ids.length > 0 ? ids.join(',') : 'none')
  if (ran.code !== 0) return `review-record.mjs done ended ${ran.code}: ${first(ran.text)}`
  step.review.done = true
  return null
}

/** `fixed` for each merged final fix round not yet bound to both reviews (a round's tip: the integration tip when it is
 * first seen, right after its merge); null, or why not. */
export function bindFixes(x, state) {
  for (const round of ROUNDS.map((id) => state.steps[id]).filter((step) => step?.state === 'ok')) {
    round.head ??= String(x.git('rev-parse', 'HEAD').text ?? '').trim()
    if (!COMMIT.test(round.head)) return `the tip of ${round.id} cannot be read`
    round.bound = Array.isArray(round.bound) ? round.bound : []
    for (const review of KINDS.map((kind) => state.steps[kind]?.review).filter((r) => r?.done && !round.bound.includes(r.id))) {
      const ran = x.record('fixed', '--id', review.id, '--commit', round.head)
      if (ran.code !== 0 && !/is bound to review \S+ already/.test(String(ran.text))) return `review-record.mjs fixed ended ${ran.code}: ${first(ran.text)}`
      round.bound.push(review.id)
    }
  }
  return null
}

/** Why the full run may not start yet (THE RECORDS), or null. */
export function fullWhy(state) {
  const missing = KINDS.find((kind) => !state.steps[kind]?.review?.done)
  if (missing) return `the ${missing} review has no done record`
  const ids = KINDS.map((kind) => state.steps[kind].review.id)
  const open = ROUNDS.find((id) => state.steps[id]?.state === 'ok' && !ids.every((r) => state.steps[id].bound?.includes(r)))
  return open ? `the fix round ${open} is not bound to both reviews (review-record.mjs fixed)` : null
}

/** A fix's story file, committed on the integration branch right before its merge (H1), once. what: `final` (the final
 * gate's findings), `full` (a red full run) or a fixer's batch round. */
export function commitFix(x, fix, rest) {
  const what = { final: 'the final gate', full: 'the red full run' }[rest] ?? `the red batch check on ${fix.commit}`
  const text = fixStoryText({ fixId: fix.fixId, batch: fix.batch, commit: fix.commit, what })
  const path = join(x.tree, fix.storyFile)
  const clean = x.git('status', '--porcelain', '--', fix.storyFile)
  if (attempt(() => readFileSync(path, 'utf8')) === text && clean.code === 0 && clean.text.trim() === '') return
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  for (const args of [['add', '--', fix.storyFile], ['commit', '-q', '-m', `docs(${x.epic}): story ${fix.fixId}, a fix of the epic driver`, '--', fix.storyFile]]) {
    if (x.git(...args).code !== 0) throw new Error(`git ${args[0]} of ${fix.storyFile} failed`)
  }
}
