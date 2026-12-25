#!/usr/bin/env node
// skipped-tests.mjs: the tests a recorded run skipped. A run that writes a check record asks the repo's
// commands.skipList for the names of the tests it skipped; it passes only when each one is allowed, with a reason, in
// the epic's skips-allowed.json. Each verdict leaves a skip line beside the record it belongs to.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's check-records.mjs, known-failures.mjs and run-ledger.mjs beside it. It starts
// git, from a list of arguments, and /bin/bash with the repo's own commands.skipList (never with any other text).
// Importing it runs nothing; it has no command line. The system argument of each function is for tests.
//
// RUNS CHECKED: own-tests, light-check and cut-rerun (`broker.mjs run --record`, through check-records.mjs
// recorded), full-run (full-check.mjs) and rerun (rerun.mjs, whose commands.runChecks gets the folder). Not
// fail-before or live-call: skipCheck gives null for them.
// SAEN_REPORT_DIR: a new empty private folder (0700) in the temp folder, made for the run before its command and
// removed once commands.skipList has read it; the repo's command writes its test reports there. Made only when
// commands.skipList is set at the commit: with none, no folder is made and nothing can fail for it.
// commands.skipList (an open key of `commands`, read from `.saen/process.json` at the run's commit; when a default ref
// (origin/HEAD's target, origin/main, origin/master; local main or master only when none resolves) sets it, the
// run's commit must hold the same text, else `refused` (`commands.skipList differs from the default branch's`), so
// a branch cannot turn its own skip check off): run with
// /bin/bash -c in the top folder, no input, the caller's environment without GIT_* and SAEN_REPORT_DIR set. It
// prints one `<check><TAB><test name>` line a skipped test of the run, checked as known-failures.mjs
// parseFailureList checks a failure list, and exits non-zero when it cannot read the run.
// THE ALLOW LIST: docs/epics/<epic>/skips-allowed.json at the run's commit, for the epic the record names. Strict
// JSON, exactly { "v": 1, "allowed": [{ "check", "test", "reason" }] }; check and test as skipList prints them,
// matched exactly; reason 10 to 300 characters, no control character; no pair twice; at most 500 entries and
// 256 KiB; a regular file, not a link. Missing (or no epic): an empty list.
// THE PLATFORM LIST (1.9.8): a skip not in it that the default refs' .saen/skips-by-platform.json allows for this
// platform is allowed too, in every epic (skips-by-platform.mjs skipsByPlatform, which also says what a file in error does).
// THE VERDICT, when the command exited 0: no skip `none`; every skip allowed `allowed`; a skip not allowed, a
// skipList that failed or printed a bad line, a bad allow list or settings that cannot be read `refused`: the run
// fails. A command that exited non-zero: `not-checked` (`the run failed`). No commands.skipList at the commit:
// `not-checked` (`commands.skipList is not set`). A run where no test ran (a re-run with nothing to run):
// `not-checked` (`no test ran`). An allowed entry that matched nothing: one line, no refusal.
// The lines: `skipped: <check> <test> is not in skips-allowed.json` per refused name (20, then `and <n> more`), and
// last one `skipped tests: ...` line.
// THE SKIP LINE: `<state folder>/check-records/<repo id>.skips.jsonl`, with the check records' folder, modes, lock,
// size limit and `prev` chain (check-records.mjs appendChained). Keys exactly: v 1, time, kind `skips`, of (the
// record's kind, or `rerun`), record (the sha256 of the record's stored line, as append returns it), commit, state,
// skipped, allowed, refused (counts, null when not known), why (null or one line), prev. No test name is stored.
//
// Exports: SYSTEM, CHECKED, STATES, SUFFIX, isSkipLine, readAllowList, skipCheck, writeSkips, closeSkips, skipStates,
// skippedInLog (the names a log shows as skipped, for a report only: batch-report.mjs).
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendChained, chained, storeName } from './check-records.mjs'
import { parseFailureList } from './known-failures.mjs'
import { skipsByPlatform } from './skips-by-platform.mjs'
import { openState, safeText } from './run-ledger.mjs'

export const CHECKED = Object.freeze(['own-tests', 'light-check', 'cut-rerun', 'full-run', 'rerun'])
export const STATES = Object.freeze(['none', 'allowed', 'refused', 'not-checked'])
export const SUFFIX = '.skips.jsonl'
const KEYS = ['v', 'time', 'kind', 'of', 'record', 'commit', 'state', 'skipped', 'allowed', 'refused', 'why']
const ALLOW_FILE = 'skips-allowed.json'
const EPIC = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const HEX64 = /^[0-9a-f]{64}$/
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/
const MAX_ALLOW_BYTES = 256 * 1024
const MAX_ENTRIES = 500
const MAX_SHOWN = 20
const MAX_OUTPUT = 16 * 1024 * 1024
const MAX_GIT_BYTES = 64 * 1024 * 1024
const NO_LIST = 'commands.skipList is not set'
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isCount = (n) => Number.isSafeInteger(n) && n >= 0
const utf8 = (bytes) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
const oneLine = (text) => safeText(String(text)).slice(0, 300)
const pairOf = (check, test) => `${check}\t${test}`

/** What this file reaches outside itself. A test passes its own. */
export const SYSTEM = Object.freeze({
  tmp: () => tmpdir(),
  wall: () => Date.now(),
  /** git in `top`, from a list of arguments: { status, stdout } (bytes; status null when it could not run). */
  git: (top, args) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
    const ran = spawnSync('git', ['--no-replace-objects', '-c', 'safe.bareRepository=explicit', ...args], {
      cwd: top, env: { ...env, LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0' },
      maxBuffer: MAX_GIT_BYTES, stdio: ['ignore', 'pipe', 'ignore'],
    })
    return { status: ran.error ? null : ran.status, stdout: ran.stdout ?? Buffer.alloc(0) }
  },
  /** commands.skipList with /bin/bash -c: { status, signal, stdout, error }. */
  run: (command, top, env) => {
    const ran = spawnSync('/bin/bash', ['-c', command], {
      cwd: top, env, shell: false, maxBuffer: MAX_OUTPUT, stdio: ['ignore', 'pipe', 'inherit'],
    })
    const stdout = ran.stdout ?? Buffer.alloc(0)
    return { status: ran.status, signal: ran.signal, stdout, error: ran.error?.code ?? null }
  },
})

/** True when `value` is a skip line of the shape at the top of this file (without prev), with exactly its keys. */
export function isSkipLine(value) {
  const keys = isObject(value) && Object.keys(value).length === KEYS.length
  if (!keys || !KEYS.every((key) => Object.hasOwn(value, key))) return false
  const { v, time, kind, of, record, commit, state, skipped, allowed, refused, why } = value
  const count = (n) => n === null || isCount(n)
  return v === 1 && typeof time === 'string' && TIME.test(time) && !Number.isNaN(Date.parse(time)) &&
    kind === 'skips' && CHECKED.includes(of) && typeof record === 'string' && HEX64.test(record) &&
    typeof commit === 'string' && COMMIT.test(commit) && STATES.includes(state) && count(skipped) && count(allowed) && count(refused) &&
    (why === null || (typeof why === 'string' && why !== '' && why.length <= 300 && !CONTROL.test(why)))
}

/** The first key that is in one object twice, or null; `text` is valid JSON (as known-failures.mjs reads it). */
function repeatedKey(text) {
  const open = []
  for (const [token, colon] of text.matchAll(/"[^"\\]*(?:\\.[^"\\]*)*"(\s*:)?|[{}[\]]/g)) {
    if (token === '{' || token === '[') open.push(new Set())
    else if (token === '}' || token === ']') open.pop()
    else if (colon) {
      const key = JSON.parse(token.slice(0, -colon.length))
      if (open.at(-1).has(key)) return key
      open.at(-1).add(key)
    }
  }
  return null
}

/** The bytes of a regular file at the commit: { bytes }, { missing: true } or { why }. */
function blobAt(top, commit, path, most, system) {
  const listed = system.git(top, ['--literal-pathspecs', 'ls-tree', '-z', '-l', '--full-tree', commit, '--', path])
  if (listed.status !== 0) return { why: `git cannot read ${path} at ${commit.slice(0, 12)}` }
  const text = Buffer.from(listed.stdout).toString('utf8')
  if (text === '') return { missing: true }
  const match = /^(\d{6}) (\w+) ([0-9a-f]{40,64}) +(\d+|-)\t([^\0]*)\0$/.exec(text)
  if (match === null || match[5] !== path) return { why: `git cannot read ${path} at ${commit.slice(0, 12)}` }
  if (match[1] === '120000') return { why: 'it is a link' }
  if (match[2] !== 'blob' || !/^1006[0-7]{2}$/.test(match[1])) return { why: 'it is not a regular file' }
  if (Number(match[4]) > most) return { why: `it is over ${most / 1024} KiB` }
  const blob = system.git(top, ['cat-file', 'blob', match[3]])
  return blob.status === 0 ? { bytes: Buffer.from(blob.stdout) } : { why: `git cannot read ${path}` }
}

/** The allow list of an epic at the commit: { entries: Map(pair -> entry) } or { why }. See the top of this file. */
export function readAllowList(top, commit, epic, system = SYSTEM) {
  if (typeof epic !== 'string' || !EPIC.test(epic)) return { entries: new Map() }
  const found = blobAt(top, commit, `docs/epics/${epic}/${ALLOW_FILE}`, MAX_ALLOW_BYTES, system)
  if (found.missing) return { entries: new Map() }
  if (found.why !== undefined) return { why: `${ALLOW_FILE}: ${found.why}` }
  const bad = (text) => ({ why: `${ALLOW_FILE}: ${text}` })
  let text
  let value
  try {
    text = utf8(found.bytes)
    value = JSON.parse(text)
  } catch {
    return bad('not strict JSON')
  }
  const repeated = repeatedKey(text)
  if (repeated !== null) return bad(`the key "${oneLine(repeated).slice(0, 60)}" is in one object twice`)
  const keys = (object, list) => isObject(object) && Object.keys(object).length === list.length &&
    list.every((key) => Object.hasOwn(object, key))
  if (!keys(value, ['v', 'allowed']) || value.v !== 1 || !Array.isArray(value.allowed)) {
    return bad('not of the shape { "v": 1, "allowed": [{ "check", "test", "reason" }] }')
  }
  if (value.allowed.length > MAX_ENTRIES) return bad(`more than ${MAX_ENTRIES} entries`)
  const entries = new Map()
  for (const [at, entry] of value.allowed.entries()) {
    const where = `entry ${at + 1}`
    if (!keys(entry, ['check', 'test', 'reason'])) return bad(`${where} is not { "check", "test", "reason" }`)
    const { check, test, reason } = entry
    if (typeof check !== 'string' || check.trim() === '' || CONTROL.test(check)) return bad(`${where}: a bad check`)
    if (typeof test !== 'string' || test.trim() === '' || /[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/.test(test)) {
      return bad(`${where}: a bad test`)
    }
    if (typeof reason !== 'string' || reason.length < 10 || reason.length > 300 || CONTROL.test(reason)) {
      return bad(`${where}: the reason must be 10 to 300 characters, with no control character`)
    }
    if (entries.has(pairOf(check, test))) return bad(`${where}: the pair is in the list twice`)
    entries.set(pairOf(check, test), { check, test })
  }
  return { entries }
}

/** The commits of the default refs: every remote one that resolves, else local main or master. */
function defaultCommits(top, system) {
  const text = (r) => Buffer.from(r.stdout ?? '').toString('utf8').trim()
  const head = system.git(top, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'])
  const named = head.status === 0 && /^refs\/remotes\/origin\/\S+$/.test(text(head)) ? [text(head)] : []
  const resolved = (refs) => [...new Set(refs)].flatMap((ref) => {
    const r = system.git(top, ['rev-parse', '--verify', '-q', `${ref}^{commit}`])
    return r.status === 0 && COMMIT.test(text(r)) ? [text(r)] : []
  })
  const remote = resolved([...named, 'refs/remotes/origin/main', 'refs/remotes/origin/master'])
  return [...new Set(remote.length > 0 ? remote : resolved(['refs/heads/main', 'refs/heads/master']))]
}

/** commands.skipList at the commit, tied to the default refs' text: { command }, { none: true } or { why }. */
function skipListAt(top, commit, system) {
  const own = listAt(top, commit, system)
  const wanted = defaultCommits(top, system).map((tip) => listAt(top, tip, system)).filter((one) => !one.none)
  if (wanted.length === 0) return own
  if (wanted.some((one) => one.why !== undefined)) return { why: "the default branch's commands.skipList cannot be read" }
  const same = wanted.every((one) => one.command !== undefined && one.command === own.command)
  return same ? own : { why: "commands.skipList differs from the default branch's" }
}

/** commands.skipList at one commit: { command }, { none: true } or { why }. */
function listAt(top, commit, system) {
  const found = blobAt(top, commit, '.saen/process.json', MAX_OUTPUT, system)
  if (found.missing) return { none: true }
  if (found.why !== undefined) return { why: `the settings at ${commit.slice(0, 12)} cannot be read` }
  const value = attempt(() => JSON.parse(utf8(found.bytes)))
  if (!isObject(value)) return { why: `the settings at ${commit.slice(0, 12)} cannot be read` }
  const commands = isObject(value.commands) ? value.commands : {}
  if (!Object.hasOwn(commands, 'skipList')) return { none: true }
  const command = commands.skipList
  const good = typeof command === 'string' && command.trim() !== ''
  return good ? { command } : { why: 'commands.skipList is not a command' }
}

/** The summary line of a verdict. */
function summary({ state, skipped, refused, why }) {
  if (state === 'none') return 'skipped tests: none'
  if (state === 'allowed') return `skipped tests: ${skipped}, all allowed`
  if (state === 'not-checked') return `skipped tests: not checked (${why})`
  if (refused !== null) return `skipped tests: ${skipped}, ${refused} not in ${ALLOW_FILE}`
  return `skipped tests: refused (${why})`
}

/** The verdict once the command ended with `code` (null: no test ran). See THE VERDICT at the top of this file. */
function judge({ top, commit, epic, env }, folder, code, list, system) {
  const verdict = (state, why, counts = {}, lines = []) => {
    const said = why === null ? null : oneLine(why)
    const out = { state, why: said, skipped: null, allowed: null, refused: null, ...counts }
    return { ...out, lines: [...lines, summary(out)] }
  }
  if (code === null) return verdict('not-checked', 'no test ran')
  if (code !== 0) return verdict('not-checked', 'the run failed')
  if (list.none) return verdict('not-checked', NO_LIST)
  if (list.why !== undefined) return verdict('refused', list.why)
  if (folder === null) return verdict('refused', 'the run had no report folder')
  const clean = Object.fromEntries(Object.entries(env ?? {}).filter(([name]) => !name.startsWith('GIT_')))
  const ran = system.run(list.command, top, { ...clean, SAEN_REPORT_DIR: folder })
  if (ran.error === 'ENOBUFS') return verdict('refused', 'commands.skipList printed more than 16 MiB')
  if (ran.error !== null || ran.status !== 0) {
    const how = ran.error ?? (ran.signal ? `signal ${ran.signal}` : `exit ${ran.status}`)
    return verdict('refused', `commands.skipList failed (${how})`)
  }
  const parsed = parseFailureList(Buffer.from(ran.stdout))
  if (parsed.errors.length > 0) return verdict('refused', `commands.skipList printed a bad line: ${parsed.errors[0]}`)
  const skips = new Map(parsed.failures.map(({ check, line }) => [pairOf(check, line), { check, test: line }]))
  const allow = readAllowList(top, commit, epic, system)
  if (allow.why !== undefined) return verdict('refused', allow.why, { skipped: skips.size })
  const outside = [...skips.entries()].filter(([pair]) => !allow.entries.has(pair)).map(([, skip]) => skip)
  const platform = skipsByPlatform({ top, commit, epic, not: outside }, system)
  if (platform.refused !== null) return verdict('refused', platform.refused, { skipped: skips.size })
  const { not } = platform
  const unused = [...allow.entries.entries()].filter(([pair]) => !skips.has(pair)).map(([, entry]) => entry)
  const show = (list, text) => [...list.slice(0, MAX_SHOWN).map(({ check, test }) => `skipped: ${safeText(check)} ` +
    `${safeText(test)} ${text}`), ...(list.length > MAX_SHOWN ? [`and ${list.length - MAX_SHOWN} more`] : [])]
  const lines = [...show(unused, `is allowed in ${ALLOW_FILE} but was not skipped`), ...platform.lines,
    ...show(not, `is not in ${ALLOW_FILE}`)]
  const counts = { skipped: skips.size, allowed: skips.size - not.length, refused: not.length }
  if (not.length > 0) return verdict('refused', `${not.length} not in ${ALLOW_FILE}`, counts, lines)
  return verdict(skips.size === 0 ? 'none' : 'allowed', null, counts, lines)
}

/**
 * The skip check of one run, made before its command: null for a kind that is not checked (fail-before, live-call),
 * else { env(): { SAEN_REPORT_DIR } (the folder, made on the first call), finish(code): the verdict, with the folder
 * removed }. facts: { top, commit, epic (or null), of, env (the caller's environment) }. The verdict: { state, why,
 * skipped, allowed, refused, lines }; `finish` never throws.
 */
export function skipCheck(facts, system = SYSTEM) {
  if (!CHECKED.includes(facts.of)) return null
  let folder = null
  let failed = null
  let list = null // commands.skipList at the commit, read once: with none, no folder is made
  const listOf = () => (list ??= attempt(() => skipListAt(facts.top, facts.commit, system), null) ??
    { why: 'the settings cannot be read' })
  return {
    env: () => {
      if (listOf().command !== undefined && folder === null && failed === null) {
        try {
          folder = mkdtempSync(join(system.tmp(), 'saen-report-'))
          chmodSync(folder, 0o700)
        } catch (error) {
          failed = error instanceof Error ? error.message : String(error)
        }
      }
      return folder === null ? {} : { SAEN_REPORT_DIR: folder }
    },
    finish: (code) => {
      try {
        if (failed !== null && code === 0) return judgeFailed(failed)
        return judge(facts, folder, Number.isSafeInteger(code) ? code : code === null ? null : 1, listOf(), system)
      } catch (error) {
        return judgeFailed(error instanceof Error ? error.message : String(error))
      } finally {
        if (folder !== null) attempt(() => rmSync(folder, { recursive: true, force: true }))
      }
    },
  }
}
const judgeFailed = (why) => {
  const text = oneLine(`the skip check failed: ${why}`)
  const lines = [`skipped tests: refused (${text})`]
  return { state: 'refused', why: text, skipped: null, allowed: null, refused: null, lines }
}

// node:test (TAP, spec), Vitest and Playwright's list reporter, each as it marks a skipped test
const SKIPPED = [
  /^\s*(?:not )?ok \d+(?: -)? (.*?)\s*# SKIP\b/i,
  /^\s*﹣ (?!.*# TODO)(.*?)(?: \([\d.]+m?s\))?(?: # SKIP.*)?$/,
  /^\s*↓ (?!.*\(\d+ tests?\b)(.*?)(?: \[skipped\])?(?: \d+ms)?$/,
  /^\s*-\s+\d+ (?:\[[^\]]*\] › )?(\S+:\d+:\d+ › .*?)(?: \([\d.]+m?s\))?$/,
]

/** The names of the skipped tests a test log shows, each once, in the log's order. */
export function skippedInLog(text) {
  const names = new Set()
  for (const line of String(text).replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').split(/\r?\n/)) {
    const name = SKIPPED.map((pattern) => pattern.exec(line.slice(0, 2048))?.[1]).find(Boolean)
    if (name !== undefined) names.add(oneLine(name).slice(0, 200))
  }
  return [...names]
}

/** Adds the skip line of a verdict; null when written, else why not. facts: { of, record, commit }. */
export function writeSkips(verdict, { of, record, commit }, system) {
  try {
    const line = {
      v: 1, time: new Date((system.wall ?? Date.now)()).toISOString(), kind: 'skips', of, record, commit,
      state: verdict.state, skipped: verdict.skipped, allowed: verdict.allowed, refused: verdict.refused,
      why: verdict.why,
    }
    if (typeof record !== 'string' || !HEX64.test(record)) return 'no check record to name'
    if (!isSkipLine(line)) return 'the skip line is not of its shape'
    appendChained(line, system, storeName(system, SUFFIX), isSkipLine)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/** The lines to print for a verdict, after its skip line is written (one more line when it is not). */
export function closeSkips(verdict, facts, system) {
  const notWritten = writeSkips(verdict, facts, system)
  return notWritten === null ? verdict.lines : [...verdict.lines, `skip line: not written (${oneLine(notWritten)})`]
}

/** The skip lines of the working folder's repo: Map(record sha256 -> state). Throws when the store cannot be read. */
export function skipStates(system) {
  const lines = chained(openState(system), storeName(system, SUFFIX), isSkipLine)
  return new Map(lines.map(({ record }) => [record.record, record.state]))
}
