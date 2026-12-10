#!/usr/bin/env node
// Process-kit check, with no dependencies: it needs only node.
//
// Run it with node from the repo, or from any folder inside it. It walks up from
// the current folder to the first folder that holds .saen/process.json.
//
// It reads three things and nothing else: .saen/process.json, the lock at
// .saen/process-kit.lock.json, and the files the lock lists. It needs no copy of
// the kit; it runs git only for the approvals exemption list (below). It starts one more file: when the lock lists
// .saen/quality-floor.mjs (kit 1.5.0 on), and that file and .saen/opt-in.mjs both
// match the lock, it runs `quality-floor.mjs check` (the copy next to itself, see
// THE FLOOR IT STARTS) in the repo's top folder (that script starts git) and adds
// each of its lines as a problem, in the same words. An exit 2 or 3, a crash, a timeout or a line
// that is not its own is one problem, `quality floor: not checked (<reason>)`; so
// is a folder that is not a git repo, where the floor cannot read the settings.
// A drifted or missing quality-floor.mjs or opt-in.mjs is already a problem line,
// and is never run. The trigger is the lock's file list; and a lock whose
// kitVersion is 1.5.0 or later (or not a version at all) that does not list
// quality-floor.mjs is one problem, `quality floor: not checked
// (.saen/quality-floor.mjs is not in the lock)`, so that taking the entry out of
// the lock does not turn the floor off. A lock below 1.5.0 without it is fine
// when the repo is below 1.5.0 too.
// The lock alone cannot switch the floor off: whether the floor is required is
// judged from the settings and the files on disk as well as the lock. It is
// required when one of the .saen scripts that kit 1.5.0 added (FLOOR_CLAIMS) is
// in the repo, whatever the lock's kitVersion and layers say; otherwise when the
// layers in .saen/process.json (the lock's, if the settings cannot be read)
// include core and the lock's kitVersion is 1.5.0 or later (or not a version).
// So a repo that takes only optional layers (guard alone) has no floor, and a
// repo still on a kit below 1.5.0 (none of those scripts) is checked as before.
// The floor cannot be excluded: a repo whose exclude lists quality-floor.mjs
// gets the same `not in the lock` line.
// The floor's notice lines (`quality floor: exception <key> added|changed on
// this branch: ...`) are printed after the other lines and are not problems.
// THE APPROVALS EXEMPTION LIST (kit 1.8.2, review D M2), in the words of
// `saenlabs-kit check`; for it this script runs git (log, show, rev-parse) with
// --no-replace-objects:
//   - a lock at kit 1.8.1 or later (or not a version) that lists
//     .saen/approvals.mjs and has no approvalsExempt is a problem;
//   - in a shallow clone (a CI checkout at depth 1) the history is not there to
//     read: a `note:` line says so and how to check it, and it is not a problem;
//   - a name the list holds that the first commit on HEAD's first-parent
//     history holding the field did not, and approvalsExemptLog does not, is an
//     `approvalsExempt grew` problem;
//   - each approvalsExemptLog entry (an owner's `saenlabs-kit exempt`) is a
//     `note:` line; a list or log not of the kit's shape makes the lock invalid.
// THE FLOOR IT STARTS is the quality-floor.mjs in this script's own folder, not
// the repo's: run from the repo's .saen they are the same file, and a copy that
// `judge-check.mjs run` starts from the base's scripts starts the base's floor
// (with the base's opt-in.mjs next to it), never the branch's. The repo's copy
// must still match the lock, or it is drift and no floor runs.
// Exit 0 only when
//   - .saen/process.json and the lock are regular files, neither a symbolic link
//     nor in a .saen folder that is one (a link is refused unread),
//   - every required key of .saen/process.json is present,
//   - the lock's layers equal the layers in .saen/process.json,
//   - every locked file exists, spelled exactly as the lock spells it, with the
//     locked SHA-256, and is neither a symbolic link nor under one, and
//   - no locked path is one that .saen/process.json now excludes, and
//   - the quality floor, where the lock lists it, is met.
// Otherwise it prints one line per problem and exits 1.
//
// The saenlabs-kit command line tool runs the same check (saenlabs-kit check) and also
// compares the lock's file list with the kit's. The lines printed here use the
// same words as that command, so the two can be read side by side.
import { spawnSync } from 'node:child_process'
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PROCESS_JSON = '.saen/process.json'
const LOCK = '.saen/process-kit.lock.json'
const REQUIRED = [
  'schemaVersion',
  'layers',
  'integrationBranch',
  'worktreeRoot',
  'commands.verifyCommit',
  'commands.verifyPr',
  'productRules',
]
const HASH_RE = /^sha256-[0-9a-f]{64}$/
const FLOOR_SCRIPT = '.saen/quality-floor.mjs'
const FLOOR_READER = '.saen/opt-in.mjs'
const FLOOR_TIMEOUT_MS = 120_000
/** The .saen scripts that kit 1.5.0 added to the core layer: one in the repo says its kit files are 1.5.0 or later. */
const FLOOR_CLAIMS = [
  'checks-ran.mjs', 'deps-gate.mjs', 'frozen-tests.mjs', 'judge-check.mjs', 'known-failures.mjs', 'local-gate.mjs',
  'nightly.mjs', 'quality-floor.mjs', 'ratchet.mjs', 'release-report.mjs', 'rerun.mjs', 'turn.mjs',
]
/** The quality-floor.mjs next to this script: the one it starts (see THE FLOOR IT STARTS). */
const OWN_FLOOR = join(dirname(fileURLToPath(import.meta.url)), 'quality-floor.mjs')
/** A line of the floor's that is a notice, not a problem. */
const FLOOR_NOTICE = /^quality floor: exception [a-z]+ (?:added|changed) on this branch: it counts once the owner merges$/
const EXEMPT_NAME = /^\d{1,4}-[^/\\\0-\x1f\x7f]{1,200}$/
const APPROVALS_SCRIPT = '.saen/approvals.mjs'

function findRoot(start) {
  let dir = resolve(start)
  for (;;) {
    // a link at the settings path counts as found, so it is refused rather than skipped for a folder above
    if (anythingAt(join(dir, '.saen', 'process.json'))) return dir
    const up = dirname(dir)
    if (up === dir) return resolve(start)
    dir = up
  }
}

function getKey(data, key) {
  let cur = data
  for (const part of key.split('.')) {
    if (cur && typeof cur === 'object' && !Array.isArray(cur) && Object.prototype.hasOwnProperty.call(cur, part)) {
      cur = cur[part]
    } else {
      return undefined
    }
  }
  return cur
}

function isSafeRelPath(p) {
  if (typeof p !== 'string' || p === '') return false
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.includes('\\') || p.includes('\0')) return false
  return p.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}

// True when rel exists with exactly this spelling. Each part is compared against
// the folder listing, so a disk that ignores letter case cannot hide a rename.
function existsExact(root, rel) {
  let dir = root
  for (const part of rel.split('/')) {
    let names
    try {
      names = readdirSync(dir)
    } catch {
      return false
    }
    if (!names.includes(part)) return false
    dir = join(dir, part)
  }
  return true
}

// The first part of rel (as a path from the repo root) that is a symbolic link,
// or null. Every existing part is checked from the repo root down.
function symlinkOnPath(root, rel) {
  let cur = root
  const seen = []
  for (const part of rel.split('/')) {
    cur = join(cur, part)
    seen.push(part)
    try {
      if (lstatSync(cur).isSymbolicLink()) return seen.join('/')
    } catch {
      return null
    }
  }
  return null
}

// Text read from the repo's files (a path in the lock, a layer name, a version)
// can hold a newline or terminal control codes that would hide or fake another
// line. Every control character (C0, DEL, C1) is printed as a visible \xHH escape,
// and every Unicode mark that reorders the text around it or breaks a line
// (U+061C, U+200E, U+200F, U+2028, U+2029, U+202A to U+202E, U+2066 to U+2069)
// as a visible \uXXXX escape, as the saenlabs-kit command line tool prints them.
function safeText(s) {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, (c) => {
    const code = c.charCodeAt(0)
    return code <= 0xff ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`
  })
}

function sha(path) {
  return `sha256-${createHash('sha256').update(readFileSync(path)).digest('hex')}`
}

// True when something is at path, a symbolic link that leads nowhere included.
function anythingAt(path) {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

// Reads .saen/<name> only when it is a regular file in a .saen folder that is not a
// symbolic link. A link could lead out of the repo or to a device that never ends
// (/dev/zero), and a pipe could wait forever, so each is refused before it is read;
// the file is opened without following a link or waiting, and checked again once open.
// Returns { state: 'absent' | 'refused' | 'unreadable' | 'ok', reason, text }.
function readSaenFile(root, name) {
  const dir = join(root, '.saen')
  const file = join(dir, name)
  let st
  try {
    if (lstatSync(dir).isSymbolicLink()) {
      return { state: 'refused', reason: 'behind a symbolic link; .saen must be a folder in the repo' }
    }
    st = lstatSync(file)
  } catch (e) {
    return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? { state: 'absent' } : { state: 'unreadable' }
  }
  if (st.isSymbolicLink()) return { state: 'refused', reason: 'a symbolic link; it must be a regular file' }
  if (!st.isFile()) return { state: 'refused', reason: 'not a regular file' }
  let fd
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    if (!fstatSync(fd).isFile()) return { state: 'refused', reason: 'not a regular file' }
    return { state: 'ok', text: readFileSync(fd, 'utf8') }
  } catch (e) {
    if (e.code === 'ELOOP') return { state: 'refused', reason: 'a symbolic link; it must be a regular file' }
    return { state: 'unreadable' }
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function sameSet(a, b) {
  const x = [...new Set(a)].sort()
  const y = [...new Set(b)].sort()
  return x.length === y.length && x.every((v, i) => v === y[i])
}

// True when the lock must list the floor (see the top of this file): one of
// FLOOR_CLAIMS is in the repo's .saen folder, or the settings' layers (the
// lock's when the settings cannot be read) include core and the lock's
// kitVersion is 1.5.0 or later, or not a version that can be read (so a
// made-up one cannot turn the floor off).
function floorRequired(root, lock, layers) {
  if (FLOOR_CLAIMS.some((name) => anythingAt(join(root, '.saen', name)))) return true
  const taken = layers ?? lock.layers
  if (Array.isArray(taken) && !taken.includes('core')) return false
  const m = /^(\d+)\.(\d+)\.\d+/.exec(String(lock.kitVersion))
  if (!m) return true
  const [major, minor] = [Number(m[1]), Number(m[2])]
  return major > 1 || (major === 1 && minor >= 5)
}

// The quality floor's lines, notices among them: none when the lock does not
// list it and the floor is not required (floorRequired), or when it or its settings reader does not
// match the lock (that is already a problem line). The same words as the
// saenlabs-kit command line tool.
function qualityFloor(root, lock, layers, excluded, matched) {
  if (!Object.prototype.hasOwnProperty.call(lock.files, FLOOR_SCRIPT)) {
    return floorRequired(root, lock, layers) ? [`quality floor: not checked (${FLOOR_SCRIPT} is not in the lock)`] : []
  }
  if (excluded.has(FLOOR_SCRIPT)) return []
  if (!matched.has(FLOOR_SCRIPT)) return []
  const notChecked = (reason) => [`quality floor: not checked (${reason})`]
  if (!Object.prototype.hasOwnProperty.call(lock.files, FLOOR_READER) || excluded.has(FLOOR_READER)) {
    return notChecked(`${FLOOR_READER} is not locked`)
  }
  if (!matched.has(FLOOR_READER)) return []
  const r = spawnSync(process.execPath, [OWN_FLOOR, 'check'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: FLOOR_TIMEOUT_MS,
    maxBuffer: 1024 * 1024,
  })
  const firstLine = (text) => (text || '').split('\n').map((l) => l.replace(/^quality-floor: /, '').trim()).find(Boolean)
  if (r.error) return notChecked(r.error.code === 'ETIMEDOUT' ? 'it did not finish in time' : `it could not run: ${r.error.message}`)
  const lines = r.stdout.split('\n').filter((l) => l !== '')
  if (r.status === 0) return lines.filter((l) => FLOOR_NOTICE.test(l))
  if (r.status === 1 && lines.some((l) => !FLOOR_NOTICE.test(l)) && lines.every((l) => l.startsWith('quality floor: '))) {
    return lines
  }
  if (r.status === 2) return notChecked(`bad arguments: ${firstLine(r.stderr) ?? 'no reason given'}`)
  if (r.status === 3) return notChecked(`the settings are in error: ${firstLine(r.stderr) ?? 'no reason given'}`)
  const how = r.status === null ? `it was stopped by ${r.signal}` : `it crashed with exit ${r.status}`
  return notChecked(`${how}: ${firstLine(r.stderr) ?? 'no reason given'}`)
}

// The approvals exemption list and its log (see THE APPROVALS EXEMPTION LIST).
const isExemptList = (v) =>
  Array.isArray(v) && v.length <= 10000 && v.every((n) => typeof n === 'string' && EXEMPT_NAME.test(n))
const isExemptLog = (v) => Array.isArray(v) && v.length <= 10000 && v.every((e) => e !== null &&
  typeof e === 'object' && !Array.isArray(e) && Object.keys(e).length === 3 &&
  typeof e.folder === 'string' && EXEMPT_NAME.test(e.folder) &&
  typeof e.who === 'string' && /^[^\0-\x1f\x7f]{1,200}$/.test(e.who) && typeof e.when === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(e.when) && Number.isFinite(Date.parse(e.when)))

// True when a version is 1.8.1 or later, or not a version at all (so a made-up one cannot hide the list).
function fromApprovals(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(version))
  if (!m) return true
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (a !== 1) return a > 1
  if (b !== 8) return b > 8
  return c > 1 || (c === 1 && !m[4])
}

function gitIn(root, args) {
  return spawnSync('git', ['--no-replace-objects', '-c', 'core.fsmonitor=false', ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10_000,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' },
  })
}

function exemptLines(root, lock) {
  const problems = []
  const notes = []
  const list = lock.approvalsExempt
  if (list === undefined) {
    if (fromApprovals(lock.kitVersion) && Object.prototype.hasOwnProperty.call(lock.files, APPROVALS_SCRIPT)) {
      problems.push(`approvalsExempt: missing from ${LOCK} (kit ${lock.kitVersion} lists ${APPROVALS_SCRIPT}, ` +
        'and without the list the approvals gate is off); restore it from git')
    }
    return { problems, notes }
  }
  const logged = lock.approvalsExemptLog ?? []
  for (const e of logged) {
    notes.push(`note: approvalsExempt: ${e.folder} added by ${e.who} on ${e.when} (saenlabs-kit exempt)`)
  }
  const shallow = gitIn(root, ['rev-parse', '--is-shallow-repository'])
  if (shallow.status !== 0) return { problems, notes } // not a git repo: no history to compare with
  if (shallow.stdout.trim() === 'true') {
    notes.push('note: approvalsExempt: not checked (shallow history); to check it, run git fetch --unshallow')
    return { problems, notes }
  }
  const log = gitIn(root, ['log', '--first-parent', '--topo-order', '--reverse', '--format=%H',
    '-S', '"approvalsExempt"', 'HEAD', '--', LOCK])
  const first = log.status === 0 ? /^[0-9a-f]{40,64}$/m.exec(log.stdout) : null
  let was = null
  try {
    if (first) was = JSON.parse(gitIn(root, ['show', `${first[0]}:${LOCK}`]).stdout).approvalsExempt
  } catch {
    // not JSON then: nothing to compare with
  }
  if (!isExemptList(was)) return { problems, notes }
  const added = list.filter((n) => !was.includes(n) && !logged.some((e) => e.folder === n))
  if (added.length > 0) {
    problems.push(`approvalsExempt grew: ${LOCK} lists ${added.join(', ')}, which the first sync at kit 1.8.1 ` +
      'did not record; restore it from git')
  }
  return { problems, notes }
}

function check(root) {
  const problems = []
  const notices = []

  // .saen/process.json
  let config = null
  const configRead = readSaenFile(root, 'process.json')
  if (configRead.state === 'absent') {
    problems.push(`missing: ${PROCESS_JSON}`)
  } else if (configRead.state === 'refused') {
    problems.push(`invalid: ${PROCESS_JSON} (${configRead.reason})`)
  } else {
    let parsed = false
    try {
      if (configRead.state !== 'ok') throw new Error('unreadable')
      config = JSON.parse(configRead.text)
      parsed = true
    } catch {
      problems.push(`invalid JSON: ${PROCESS_JSON}`)
    }
    // a file that parses to null, a number, a string or a list is not a settings object
    if (parsed && (config === null || typeof config !== 'object' || Array.isArray(config))) {
      problems.push(`invalid: ${PROCESS_JSON} (must be a JSON object)`)
      config = null
    }
  }
  let layers = null
  const excluded = new Set()
  if (config !== null) {
    for (const key of REQUIRED) {
      const v = getKey(config, key)
      if (v === undefined || v === null || v === '') {
        problems.push(`missing key: ${key} in ${PROCESS_JSON}`)
      } else if (key === 'schemaVersion') {
        if (v !== 1) problems.push(`invalid key: ${key} in ${PROCESS_JSON} (must be 1, found ${JSON.stringify(v)})`)
      } else if (key === 'layers') {
        if (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string' && x !== '')) {
          layers = v
        } else {
          problems.push(`invalid key: ${key} in ${PROCESS_JSON} (must be a non-empty list of layer names)`)
        }
      } else if (typeof v !== 'string') {
        problems.push(`invalid key: ${key} in ${PROCESS_JSON} (must be a string)`)
      }
    }
    if (config.exclude !== undefined) {
      if (!Array.isArray(config.exclude)) {
        problems.push(`invalid key: exclude in ${PROCESS_JSON} (must be a list)`)
      } else {
        config.exclude.forEach((entry, i) => {
          const e = entry && typeof entry === 'object' ? entry : {}
          if (!isSafeRelPath(e.path)) {
            problems.push(`invalid exclude entry: #${i} (path is required and must be a relative path)`)
          } else if (typeof e.reason !== 'string' || e.reason.trim() === '') {
            problems.push(`invalid exclude entry: ${e.path} (reason is required)`)
          } else {
            excluded.add(e.path)
          }
        })
      }
    }
  }

  // the lock
  let lock = null
  const lockRead = readSaenFile(root, 'process-kit.lock.json')
  if (lockRead.state === 'absent') {
    problems.push(`missing: ${LOCK}`)
  } else {
    let reason = lockRead.state === 'refused' ? lockRead.reason : ''
    let data = null
    if (!reason) {
      try {
        if (lockRead.state !== 'ok') throw new Error('unreadable')
        data = JSON.parse(lockRead.text)
      } catch {
        reason = 'not valid JSON'
      }
    }
    if (!reason) {
      if (!data || typeof data !== 'object' || Array.isArray(data)) reason = 'not a JSON object'
      else if (data.schemaVersion !== 1) reason = 'schemaVersion must be 1'
      else if (typeof data.kitVersion !== 'string' || data.kitVersion === '') reason = 'kitVersion must be a string'
      else if (!Array.isArray(data.layers) || !data.layers.every((x) => typeof x === 'string')) {
        reason = 'layers must be a list of names'
      } else if (!data.files || typeof data.files !== 'object' || Array.isArray(data.files)) {
        reason = 'files must be an object'
      } else if (!Object.entries(data.files).every(([p, h]) => isSafeRelPath(p) && typeof h === 'string' && HASH_RE.test(h))) {
        reason = 'files must map relative paths to sha256 hashes'
      } else if (data.approvalsExempt !== undefined && !isExemptList(data.approvalsExempt)) {
        reason = 'approvalsExempt must be a list of epic folder names'
      } else if (data.approvalsExemptLog !== undefined && !isExemptLog(data.approvalsExemptLog)) {
        reason = 'approvalsExemptLog must be a list of { folder, who, when }'
      }
    }
    if (reason) problems.push(`invalid: ${LOCK} (${reason})`)
    else lock = data
  }

  let checked = 0
  const matched = new Set()
  if (lock) {
    const exempt = exemptLines(root, lock)
    problems.push(...exempt.problems)
    notices.push(...exempt.notes)
    if (layers && !sameSet(lock.layers, layers)) {
      problems.push(`layers differ: lock ${lock.layers.join(',')} process.json ${layers.join(',')}`)
    }
    for (const path of Object.keys(lock.files).sort()) {
      if (excluded.has(path)) {
        // the repo excluded a path the last sync wrote; the next sync takes it out of the lock
        problems.push(`excluded but still locked: ${path}; run saenlabs-kit sync`)
        continue
      }
      checked++
      if (!existsExact(root, path)) {
        problems.push(`missing: ${path}`)
        continue
      }
      // a link is drift even when its target holds the locked bytes
      const link = symlinkOnPath(root, path)
      if (link !== null) {
        problems.push(`drift: ${path} (${link === path ? 'symbolic link' : 'passes through a symbolic link'})`)
        continue
      }
      let same = false
      try {
        const abs = join(root, ...path.split('/'))
        same = statSync(abs).isFile() && sha(abs) === lock.files[path]
      } catch {
        same = false
      }
      if (!same) problems.push(`drift: ${path}`)
      else matched.add(path)
    }
    for (const line of qualityFloor(root, lock, layers, excluded, matched)) {
      if (FLOOR_NOTICE.test(line)) notices.push(line)
      else problems.push(line)
    }
  }

  if (problems.length > 0) return { lines: [...problems, ...notices], failed: true }
  return {
    lines: [`ok: ${checked} files match the lock (kit ${lock.kitVersion}, layers ${lock.layers.join(',')})`, ...notices],
    failed: false,
  }
}

const result = check(findRoot(process.cwd()))
for (const line of result.lines) console.log(safeText(line))
process.exitCode = result.failed ? 1 : 0
