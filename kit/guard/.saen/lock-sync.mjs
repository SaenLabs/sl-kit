#!/usr/bin/env node
/**
 * lock-sync.mjs — may a change to the kit lock stand in this worktree? (kit 1.9.0, story 112.29, ruling R104)
 *
 * Part of the process kit (guard layer): identical in every repo, not edited in a repo.
 * It uses Node built-ins, git and the core layer's approvals.mjs; approvals.mjs may update its own cache.
 *
 * agent-lock.mjs's judge-file watch runs it, only when a call changed `.saen/process-kit.lock.json`: it reads
 * { top, ref, transcript, oldLock, lock, changed: [{ path, sha }] } as JSON on stdin (ref: the default ref's commit;
 * oldLock, lock: the lock's text before and after the call; sha: the file's SHA-256 now, null when it is no file) and
 * prints one word, or nothing:
 *   integration  `top` is the linked worktree on the integration branch of an approved epic (approvals.mjs's whole
 *                check) and the result matches the kit source committed there: every change stands.
 *   story        `top` is a story worktree of an approved epic: the lock is put back.
 *   owner        either of those two, in a repo whose default ref holds no kit source: the lock is put back, and the
 *                owner syncs the kit there (adoption), in a terminal.
 *   (nothing)    anything else: the watch does what it did before (story 112.4).
 * A failure prints nothing.
 *
 * THE RESULT is judged, never the command. The kit source is the one folder of `kit/` and `process-kit/` whose
 * kit.json HEAD holds (none, or both: nothing stands), and the default ref holds that kit.json too, so a kit folder
 * an agent commits in a repo that carries no kit is never trusted. Then all of these hold:
 *   - every changed path but the lock is listed in the new lock, is a file whose SHA-256 is the lock's, and is not
 *     .saen/process.json; under .claude/ only the kit's own skills and agents (.claude/skills/sl-*,
 *     .claude/agents/sl-*) may change (ruling R105);
 *   - every lock entry that is new or differs, and every changed path, has the hash of that path's file in the
 *     source as committed at HEAD, in a layer .saen/process.json at HEAD takes and does not exclude;
 *   - an entry gone from the lock is of a path that source no longer syncs;
 *   - kitVersion is the source's, layers are process.json's, and nothing else in the lock differs.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gitEnv, SAFE_GIT } from './opt-in.mjs'
import { gate, readSettings } from './approvals.mjs'

const LOCK = '.saen/process-kit.lock.json'
const SOURCES = ['kit', 'process-kit']
const KIT_CLAUDE = /^\.claude\/(skills|agents)\/sl-/

function git(top, args, encoding = 'utf8') {
  const r = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], { cwd: top, env: gitEnv({ LC_ALL: 'C' }), encoding, timeout: 2000, maxBuffer: 16 * 1024 * 1024 })
  if (r.error || r.status !== 0) throw new Error('git failed')
  return r.stdout
}
const atHead = (top, path) => git(top, ['cat-file', 'blob', `HEAD:${path}`], 'buffer')
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/** True when the call's result is what a sync of the committed kit source writes (THE RESULT above). */
const sources = (top, commit) => git(top, ['ls-tree', '--name-only', commit, '--', ...SOURCES.map((dir) => `${dir}/kit.json`)]).split('\n').filter(Boolean)

function matchesSource(top, onRef, oldLock, lock, changed) {
  const [was, now] = [JSON.parse(oldLock), JSON.parse(lock)]
  const found = sources(top, 'HEAD')
  if (found.length !== 1 || !onRef.includes(found[0])) return false
  const dir = found[0].slice(0, -'/kit.json'.length)
  const kit = JSON.parse(atHead(top, found[0]))
  const config = JSON.parse(atHead(top, '.saen/process.json'))
  const excluded = new Set((config.exclude ?? []).map((e) => e.path))
  const layerOf = new Map()
  for (const layer of config.layers) for (const path of kit.layers[layer]?.files ?? []) if (!excluded.has(path)) layerOf.set(path, layer)
  const sourceHash = (path) => (layerOf.has(path) ? `sha256-${createHash('sha256').update(atHead(top, `${dir}/${layerOf.get(path)}/${path}`)).digest('hex')}` : null)
  const rest = ({ files, kitVersion, layers, ...others }) => Object.entries(others).sort()
  if (now.kitVersion !== kit.kitVersion || !same(now.layers, config.layers) || !same(rest(was), rest(now))) return false
  const listed = (path) => (Object.hasOwn(now.files, path) ? now.files[path] : null)
  for (const { path, sha } of changed) {
    if (path === LOCK) continue
    const folded = path.toLowerCase()
    if (folded === '.saen/process.json' || (folded.startsWith('.claude/') && !KIT_CLAUDE.test(path))) return false
    if (sha === null || listed(path) !== `sha256-${sha}` || listed(path) !== sourceHash(path)) return false
  }
  for (const [path, hash] of Object.entries(now.files)) if (was.files[path] !== hash && sourceHash(path) !== hash) return false
  return Object.keys(was.files).every((path) => listed(path) !== null || !layerOf.has(path))
}

/** `integration`, `story`, `owner` or '' (see the header). */
function verdict({ top, ref, transcript, oldLock, lock, changed }) {
  if (!lstatSync(join(top, '.git')).isFile()) return '' // the main checkout is neither
  const branch = git(top, ['symbolic-ref', '-q', 'HEAD']).trim().replace(/^refs\/heads\//, '')
  const settings = readSettings(top)
  if (settings.error || !settings.on || !settings.integrationBranch.includes('{NN}')) return ''
  const escaped = settings.integrationBranch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const integration = new RegExp(`^${escaped.replace('\\{NN\\}', '([0-9]+)').replace('\\{slug\\}', '[^/]+')}$`)
  const epicOf = (name) => Number(integration.exec(name)?.[1] ?? NaN)
  // an exempt epic, or the gate off, is allowed to build but was not approved
  const approved = (epic) => {
    const result = gate({ repo: top, epic, transcriptPath: transcript })
    return result.allowed && (result.why === 'approved' || result.why === 'bug lane')
  }
  const onRef = () => (typeof ref === 'string' && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(ref) ? sources(top, ref) : [])
  if (Number.isInteger(epicOf(branch))) {
    if (!approved(epicOf(branch))) return ''
    const kits = onRef()
    return kits.length === 0 ? 'owner' : matchesSource(top, kits, oldLock, lock, changed) ? 'integration' : ''
  }
  const id = /^story\/([A-Za-z0-9][A-Za-z0-9.]*)-\S+$/.exec(branch)?.[1]
  if (!id) return ''
  const story = new RegExp(`^docs/epics/\\d+-[^/]+/stories/STORY-${id.replaceAll('.', '\\.')}-[^/]*\\.md$`)
  for (const name of git(top, ['for-each-ref', '--format=%(refname:strip=2)', 'refs/heads/']).split('\n')) {
    const epic = epicOf(name)
    if (Number.isInteger(epic) && git(top, ['ls-tree', '-r', '--name-only', `refs/heads/${name}`, '--', 'docs/epics/']).split('\n').some((path) => story.test(path)) && approved(epic)) return onRef().length ? 'story' : 'owner'
  }
  return ''
}

try {
  process.stdout.write(verdict(JSON.parse(readFileSync(0, 'utf8'))))
} catch {
  // nothing printed: the watch treats the change as any other
}
