// approvals-carried-file.mjs: the carried approvals file and this machine's accept lines (kit 1.9.8, story 119.19;
// design attack A2-H1; lead ruling R31.4). approvals-carry.mjs writes and judges them; plan-gate.mjs reads a carried
// Ready line's design attack (THE CARRIED ATTACK below). Both import this file, which imports neither, so the two can
// load in any order.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins, git
// (from a list of arguments, never a shell), opt-in.mjs, broker-log.mjs (the repo id) and run-ledger.mjs (the state
// folder). Importing it runs nothing.
//
// THE FILE: docs/epics/<folder>/_evidence/approvals-carried.jsonl, one JSON line per record:
// { v: 1, time, epic, record, session, offset, at, quote, sha256, plan, prev }; a Ready to implement line also holds
// `attack` (the review id of the done design attack of its plan on the writing machine) before `prev`. See
// approvals-carry.mjs for each field. `prev` is the sha256 of the line before (its text, no line break), 64 zeros for
// the first; the chain is intact when every line has its shape and its `prev`.
//
// THE ACCEPT LINES: <state folder>/approvals-carried/<repo id>.jsonl, { v: 1, time, epic, record, sha256, plan }
// (run-ledger.mjs: folder 0700, file 0600, this user's regular file, never a link).
//
// THE CARRIED ATTACK (carriedAttack): for the Ready gate's attack rule on a machine with no done design attack of the
// plan: the carried file committed at HEAD has an intact chain and a Ready to implement line of the epic whose `plan`
// is the plan judged and that names an `attack`, and an accept line of this machine has the same epic, record, sha256
// and plan. It covers that plan only: a plan changed after it is not covered.
//
// Exports: CARRIED, ZERO, KEYS, READY_KEYS, carriedPath, committed, chainOf, acceptStore, sameAccept, carriedAttack.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { gitEnv, SAFE_GIT } from './opt-in.mjs'
import { repoOf } from './broker-log.mjs'
import { appendLine, openState, SYSTEM as LEDGER_SYSTEM } from './run-ledger.mjs'

export const CARRIED = '_evidence/approvals-carried.jsonl'
export const ZERO = '0'.repeat(64)
export const KEYS = Object.freeze(['v', 'time', 'epic', 'record', 'session', 'offset', 'at', 'quote', 'sha256', 'plan', 'prev'])
export const READY_KEYS = Object.freeze(['v', 'time', 'epic', 'record', 'session', 'offset', 'at', 'quote', 'sha256', 'plan', 'attack', 'prev'])
const READY = 'Ready to implement'
const ACCEPT_KEYS = ['v', 'time', 'epic', 'record', 'sha256', 'plan']
const MAX_QUOTE = 300
const MAX_FILE = 4 * 1024 * 1024
const NAMES = new Set(['Plan approved', 'UI approved', READY])
const FOLDER = /^\d{1,4}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const HEX = /^[0-9a-f]{64}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/
const ATTACK = /^r[0-9a-f]{12}$/ // review-record.mjs ID
const sha256 = (text) => createHash('sha256').update(text).digest('hex')

/** The carried file of epic `folder`, from the repo top. */
export const carriedPath = (folder) => `docs/epics/${folder}/${CARRIED}`

function git(top, args) {
  const r = spawnSync('git', ['--no-replace-objects', '--literal-pathspecs', ...SAFE_GIT, ...args], {
    cwd: top, env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }),
    stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', maxBuffer: MAX_FILE + 1024, timeout: 30_000,
  })
  return { ok: !r.error && r.status === 0, out: r.stdout ?? '' }
}

/** The carried file at `commit` (git, never the work tree): its text, '' when it is not there, null when git fails. */
export function committed(top, commit, folder) {
  const path = carriedPath(folder)
  const listed = git(top, ['ls-tree', '--name-only', commit, '--', path])
  if (!listed.ok) return null
  if (listed.out.trim() === '') return ''
  const blob = git(top, ['cat-file', 'blob', `${commit}:${path}`])
  return blob.ok ? blob.out : null
}

/** One carried line of good shape, or null. */
function lineShape(one) {
  if (one === null || typeof one !== 'object' || Array.isArray(one)) return null
  if (Object.keys(one).join() !== (one.record === READY ? READY_KEYS : KEYS).join()) return null
  const ok = one.v === 1 && ISO.test(one.time) && FOLDER.test(one.epic) && NAMES.has(one.record) && UUID.test(one.session) &&
    Number.isSafeInteger(one.offset) && one.offset >= 0 && ISO.test(one.at) && Number.isFinite(Date.parse(one.at)) &&
    typeof one.quote === 'string' && one.quote !== '' && [...one.quote].length <= MAX_QUOTE && HEX.test(one.sha256) && HEX.test(one.plan) &&
    HEX.test(one.prev) && (one.record !== READY || ATTACK.test(one.attack))
  return ok ? one : null
}

/** The chain of a carried file's text: { lines, last (the sha256 of the last line, or 64 zeros) } or { broken: <line number> }. */
export function chainOf(text) {
  const raws = String(text).split('\n')
  if (raws.at(-1) !== '') return { broken: raws.length }
  raws.pop()
  const lines = []
  let prev = ZERO
  for (const [i, raw] of raws.entries()) {
    let one = null
    try { one = lineShape(JSON.parse(raw)) } catch { one = null }
    if (one === null || one.prev !== prev) return { broken: i + 1 }
    lines.push(one)
    prev = sha256(raw)
  }
  return { lines, last: prev }
}

/** The state folder's reader and writer of this machine's accept lines for the repo at `top`. */
export function acceptStore(top, system) {
  const id = (system.repoId ?? ((at) => repoOf(at).repo))(top)
  if (typeof id !== 'string' || id === '') throw new Error('the repo id cannot be read')
  const state = openState({ ...LEDGER_SYSTEM, ...(typeof system.stateDir === 'function' ? { stateDir: system.stateDir } : {}) })
  const name = `approvals-carried/${id}.jsonl`
  const read = () => {
    const bytes = state.read(name)
    const out = []
    for (const raw of bytes === null ? [] : bytes.toString('utf8').split('\n').filter(Boolean)) {
      let one = null
      try { one = JSON.parse(raw) } catch { continue }
      if (one?.v === 1 && Object.keys(one).join() === ACCEPT_KEYS.join() && ISO.test(one.time) && HEX.test(one.sha256) && HEX.test(one.plan)) out.push(one)
    }
    return out
  }
  return { read, add: (one) => appendLine(state, name, one), name: join(state.path, ...name.split('/')) }
}
export const sameAccept = (line, one) => one.epic === line.epic && one.record === line.record && one.sha256 === line.sha256 && one.plan === line.plan

/**
 * THE CARRIED ATTACK (top of this file): { attack, accepted } of the accepted carried Ready line of epic `folder` whose
 * plan is `plan`, or null (no such line, a broken chain, nothing accepted, or anything that cannot be read). Never throws.
 */
export function carriedAttack(top, folder, plan, system) {
  try {
    const text = committed(top, 'HEAD', folder)
    if (!text) return null
    const chain = chainOf(text)
    if (chain.broken) return null
    const lines = chain.lines.filter((one) => one.epic === folder && one.record === READY && one.plan === plan)
    if (lines.length === 0) return null
    const accepted = acceptStore(top, system).read()
    for (const one of lines.reverse()) {
      const yes = accepted.filter((a) => sameAccept(one, a)).at(-1)
      if (yes) return { attack: one.attack, accepted: yes.time }
    }
    return null
  } catch {
    return null
  }
}
