/**
 * process-kit-adopt-grant.test.mjs — an agent adopts a kit release after one owner approval (story 118.11).
 *
 * A product repo (no src/, no kit source) is synced from a copy of the kit at 5.0.0. The new kit, 5.0.1, changes a
 * root copy, a doc and a kit skill and retires a doc; it is packed as `npm pack` packs it. Each case is a call to the
 * judge-file watch (its PreToolUse, what the call did, its PostToolUse), with a fixture session log, home and state
 * folder; the grant itself is read in a child process (findGrant) from a fixture log. Nothing reads the real
 * ~/.claude, ~/.config/saen-kit or /etc.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BIN, cleanup, makeRepo, put, scratch, sha, sync, LOCK } from '../fixtures/cli/helpers.mjs'
import { kitTarball, tarball } from '../fixtures/adopt/tarball.mjs'
import { machinePlaces, readTarball } from '../../kit/guard/.saen/adopt-grant.mjs'

const KIT = fileURLToPath(new URL('../../kit/', import.meta.url))
const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_') && !name.startsWith('SAEN_') && !name.startsWith('CLAUDE')))
const COPY = '.saen/session-guard.mjs'
const DOC = 'docs/WORKFLOW.md'
const RETIRED = 'docs/epics/_retro-template.md'
const SKILL = '.claude/skills/sl-next/SKILL.md'
const OWN_AGENT = '.claude/agents/own.md'
const SESSION = '22222222-2222-4222-8222-222222222222'
const PATHS = [LOCK, COPY, DOC, RETIRED, SKILL, '.saen/process.json', OWN_AGENT]
const DAY = 86_400_000

function g(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, env: ENV, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

let HOME
let REPO
let OTHER // another repo, for "another repo's session"
let NEW // the 5.0.1 kit folder
let TAR // its tarball file
let S // its sha256
let calls = 0

/** A kit folder copied from the real kit, at `version`, changed by `patch(dir, kitJson)`. */
function kitCopy(version, patch = () => {}) {
  const dir = scratch('adopt-kit-')
  cpSync(KIT, dir, { recursive: true })
  const kit = JSON.parse(readFileSync(join(dir, 'kit.json'), 'utf8'))
  kit.kitVersion = version
  patch(dir, kit)
  writeFileSync(join(dir, 'kit.json'), `${JSON.stringify(kit, null, 2)}\n`)
  return dir
}
function writeTar(bytes, name = 'saenlabs-kit.tgz') {
  const file = join(scratch('adopt-tar-'), name)
  writeFileSync(file, bytes)
  return file
}

// ── the session log ─────────────────────────────────────────────────────────
const at = (ms = 0) => new Date(Date.now() - ms).toISOString()
const QUESTION = 'Adopt the new kit release? Type: adopt kit <version> sha256 <the sha256 from the release page>'
const OPTIONS = [{ label: 'Not now', description: 'keep the kit as it is' }]
const box = (options = OPTIONS) => [{ question: QUESTION, header: 'Adopt', options, multiSelect: false }]
const ask = (id, options) => ({ type: 'assistant', timestamp: at(), sessionId: SESSION, message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: box(options) } }] } })
const answer = (id, text, extra = {}, options) => ({
  type: 'user', timestamp: at(), sessionId: SESSION, cwd: REPO,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'answered' }] },
  toolUseResult: { questions: box(options), answers: { [QUESTION]: text } }, ...extra,
})
/** The question box and its answer: the owner's own grant. */
const granted = (text, extra = {}, options) => [ask('ask-1', options), answer('ask-1', text, extra, options)]
function log(lines) {
  const file = join(scratch('adopt-log-'), `${SESSION}.jsonl`)
  writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(''))
  return file
}

// ── a call to the watch ─────────────────────────────────────────────────────
const bytesOf = (top) => PATHS.map((p) => (existsSync(join(top, p)) ? readFileSync(join(top, p), 'utf8') : null))
/** One call in REPO that runs `act`: { status, stderr, ms (the PostToolUse), kept, state }. */
function call(act, { command = `npx saenlabs-kit sync --tarball ${TAR}`, transcript, state = scratch('adopt-state-') } = {}) {
  const id = `call-${++calls}`
  const watch = (name) => {
    const started = Date.now()
    const r = spawnSync(process.execPath, [join(REPO, '.saen', 'agent-lock.mjs'), 'watch'], {
      cwd: REPO, env: { ...ENV, HOME, SAEN_STATE_DIR: state },
      input: JSON.stringify({ hook_event_name: name, tool_name: 'Bash', tool_input: { command }, cwd: REPO, tool_use_id: id, transcript_path: transcript }),
      encoding: 'utf8',
    })
    return { ...r, ms: Date.now() - started }
  }
  expect(watch('PreToolUse').status).toBe(0)
  const before = bytesOf(REPO)
  act()
  const after = bytesOf(REPO)
  const post = watch('PostToolUse')
  const now = bytesOf(REPO)
  const changed = PATHS.filter((_, i) => after[i] !== before[i])
  expect(changed.length).toBeGreaterThan(0)
  for (let i = 0; i < PATHS.length; i++) expect([before[i], after[i]]).toContain(now[i])
  return { status: post.status, stderr: post.stderr, ms: post.ms, kept: PATHS.filter((_, i) => after[i] !== before[i] && now[i] === after[i]), state }
}
/** The real CLI: `sync` with `args` in REPO. */
function cli(...args) {
  const r = spawnSync(process.execPath, [BIN, 'sync', ...args], { cwd: REPO, env: { ...ENV, HOME }, encoding: 'utf8' })
  expect([r.status, r.stderr]).toEqual([0, ''])
}
const adopt = () => cli('--tarball', TAR)
/** Put back whole, and the judge's last refusal line (kit-adopt-refusals.jsonl) says `why`. */
function refused(r, why) {
  expect([r.status, r.kept]).toEqual([2, []])
  const file = join(r.state, 'kit-adopt-refusals.jsonl')
  const last = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8').trim().split('\n').at(-1)) : {}
  expect(last.why).toBe(why)
}
/** Runs `test`, then puts REPO back as committed. */
function inRepo(test) {
  try {
    test()
  } finally {
    g(REPO, 'reset', '-q', '--hard', 'HEAD')
    g(REPO, 'clean', '-qfd')
  }
}
const records = (state) => {
  const file = join(state, 'check-records', 'kit-adopt.jsonl')
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []
}

/** findGrant in a child process (its readers take the state folder and the driver's session from the environment). */
function grantFor(lines, { sha: want = S, env = {}, state = scratch('adopt-state-'), repo = REPO } = {}) {
  const code = `import { findGrant, repoOf } from ${JSON.stringify(pathToFileURL(join(REPO, '.saen', 'adopt-grant.mjs')).href)}
import { readFileSync } from 'node:fs'
const input = JSON.parse(readFileSync(0, 'utf8'))
process.stdout.write(JSON.stringify(await findGrant({ ...input, repo: repoOf(input.repo), now: Date.now() })))`
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    input: JSON.stringify({ transcript: log(lines), sha: want, repo }), env: { ...ENV, HOME, SAEN_STATE_DIR: state, ...env }, encoding: 'utf8',
  })
  if (r.status !== 0) throw new Error(r.stderr)
  return JSON.parse(r.stdout)
}

beforeAll(() => {
  HOME = scratch('adopt-home-')
  const old = kitCopy('5.0.0')
  NEW = kitCopy('5.0.1', (dir, kit) => {
    appendFileSync(join(dir, 'guard', COPY), '// 5.0.1\n')
    appendFileSync(join(dir, 'core', DOC), '\n5.0.1\n')
    appendFileSync(join(dir, 'skills', SKILL), '\n5.0.1\n')
    kit.layers.core.files = kit.layers.core.files.filter((p) => p !== RETIRED)
    kit.retired.push(RETIRED)
  })
  TAR = writeTar(kitTarball(NEW), 'saenlabs-kit-5.0.1.tgz')
  S = sha(readFileSync(TAR))
  REPO = makeRepo(['core', 'guard', 'skills'], (c) => {
    c.approvals = { since: '2026-12-01' }
    c.judgeFiles = ['.claude/agents/**']
  })
  const synced = sync(REPO, [], old)
  if (synced.code !== 0) throw new Error(synced.text)
  g(REPO, 'init', '-q', '-b', 'main')
  g(REPO, 'add', '-A')
  g(REPO, 'commit', '-q', '-m', 'init')
  const origin = scratch('adopt-origin-')
  g(origin, 'init', '-q', '--bare')
  g(REPO, 'remote', 'add', 'origin', origin)
  g(REPO, 'push', '-q', 'origin', 'main')
  g(REPO, 'switch', '-q', '-c', 'feature/adopt', 'main')
  OTHER = scratch('adopt-other-')
  g(OTHER, 'init', '-q', '-b', 'main')
}, 60_000)
afterAll(cleanup)

describe('a granted adopt (118.11)', () => {
  it('stands in a product repo with no src/: the lock, the root copies, a kit skill and a retired doc; each write is logged; the watch answers in time; the grant is used once', () => {
    expect(['src', 'kit'].map((d) => existsSync(join(REPO, d)))).toEqual([false, false])
    const transcript = log(granted(`adopt kit 5.0.1 sha256 ${S}`))
    const state = scratch('adopt-state-')
    inRepo(() => {
      const r = call(adopt, { transcript, state })
      expect([r.status, r.stderr, r.kept]).toEqual([0, '', [LOCK, COPY, DOC, RETIRED, SKILL]])
      expect(existsSync(join(REPO, RETIRED))).toBe(false)
      // measured: the PostToolUse that judged the adopt, well inside the hook's 10 s
      expect(r.ms).toBeLessThan(8000)
      const lines = records(state)
      expect(lines.map((l) => l.path).sort()).toEqual([LOCK, COPY, DOC, RETIRED, SKILL].sort())
      for (const l of lines) {
        expect(l).toMatchObject({ v: 1, version: '5.0.1', tarball: S, session: SESSION, top: REPO })
        expect(l.sha256).toBe(l.path === RETIRED ? null : sha(readFileSync(join(REPO, l.path))))
      }
    })
    inRepo(() => {
      refused(call(adopt, { transcript, state }), 'this grant was used before')
      expect(records(state)).toHaveLength(5)
    })
  }, 120_000)
})

describe('the sync is refused (118.11)', () => {
  const transcript = () => log(granted(`adopt kit 5.0.1 sha256 ${S}`))

  it('with --force or --kit in the command', () => {
    for (const command of [`saenlabs-kit sync --tarball ${TAR} --force`, `saenlabs-kit sync --kit ${NEW} --tarball ${TAR}`]) {
      inRepo(() => refused(call(adopt, { command, transcript: transcript() }), 'the command holds --force or --kit'))
    }
  }, 120_000)

  it('for a version at or below the lock, and for a grant of another version', () => {
    const same = kitCopy('5.0.0', (dir) => appendFileSync(join(dir, 'guard', COPY), '// same version\n'))
    const sameTar = writeTar(kitTarball(same))
    const sameGrant = log(granted(`adopt kit 5.0.0 sha256 ${sha(readFileSync(sameTar))}`))
    inRepo(() => refused(call(() => cli('--kit', same), { command: `saenlabs-kit sync --tarball ${sameTar}`, transcript: sameGrant }), "kit 5.0.0 is not above the lock's 5.0.0"))
    const older = log(granted(`adopt kit 5.0.0 sha256 ${S}`)) // the tarball's sha, an older version named
    inRepo(() => refused(call(adopt, { transcript: older }), 'the tarball is kit 5.0.1, not the kit 5.0.0 the owner named'))
  }, 120_000)

  it('for a tarball whose sha256 the owner did not type: another tarball, or the sha in the question box, the repo or the state folder', () => {
    const twin = writeTar(kitTarball(NEW, [{ path: 'package/README.md', data: 'other bytes' }]))
    const notNamed = "no answer of the owner names this tarball's sha256"
    inRepo(() => refused(call(() => cli('--tarball', twin), { command: `saenlabs-kit sync --tarball ${twin}`, transcript: transcript() }), notNamed))
    const inBox = log(granted(`adopt kit 5.0.1 sha256 ${S}`, {}, [{ label: `adopt kit 5.0.1 sha256 ${S}`, description: 'click' }]))
    inRepo(() => refused(call(adopt, { transcript: inBox }), 'the sha256 is in the question box: the owner types it'))
    const other = 'f'.repeat(64)
    const state = scratch('adopt-state-')
    writeFileSync(join(state, 'kit-adopt-sha256'), S)
    inRepo(() => {
      put(REPO, '.saen/adopt-sha256', S)
      refused(call(adopt, { transcript: log(granted(`adopt kit 5.0.1 sha256 ${other}`)), state }), notNamed)
    })
  }, 120_000)

  it('for a stray write in the same call: .saen/process.json, a repo agent under .claude/, a forged kit file', () => {
    const strays = [
      [() => appendFileSync(join(REPO, '.saen/process.json'), '\n'), '.saen/process.json is never synced'],
      [() => put(REPO, OWN_AGENT, 'own\n'), `${OWN_AGENT} is never synced`],
      [() => appendFileSync(join(REPO, DOC), 'forged\n'), `${DOC} does not hold the tarball's bytes`],
    ]
    for (const [stray, why] of strays) {
      inRepo(() => refused(call(() => (adopt(), stray()), { transcript: transcript() }), why))
    }
  }, 120_000)

  it('for a write over a local edit (what only --force does), and with no grant at all', () => {
    inRepo(() => {
      appendFileSync(join(REPO, COPY), '// a local edit\n') // made before the call: taken as good there
      const forced = () => spawnSync(process.execPath, [BIN, 'sync', '--kit', NEW, '--force'], { cwd: REPO, env: { ...ENV, HOME }, encoding: 'utf8' })
      refused(call(forced, { transcript: transcript() }), `${COPY} was edited or is the repo's own: only --force writes over it`)
    })
    const typed = log([{ type: 'user', origin: { kind: 'human' }, timestamp: at(), cwd: REPO, message: { role: 'user', content: `adopt kit 5.0.1 sha256 ${S}` } }])
    inRepo(() => refused(call(adopt, { transcript: typed }), 'no answer of the owner in the last 24 h grants an adopt'))
  }, 120_000)

  it('when the judge runs out of time: a time-out refuses', () => {
    const code = `import { adopt } from ${JSON.stringify(pathToFileURL(join(REPO, '.saen', 'adopt-grant.mjs')).href)}
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
const { repo, paths, store, bin, tar, transcript, ms } = JSON.parse(readFileSync(0, 'utf8'))
const hash = (b) => createHash('sha256').update(b).digest('hex')
const entries = () => Object.fromEntries(paths.map((p) => [p, existsSync(join(repo, p)) ? { kind: 'file', sha: hash(readFileSync(join(repo, p))), bytes: readFileSync(join(repo, p)) } : { kind: 'absent' }]))
const before = entries()
mkdirSync(join(store, 'blobs'), { recursive: true })
writeFileSync(join(store, 'blobs', before['${LOCK}'].sha), before['${LOCK}'].bytes)
spawnSync(process.execPath, [bin, 'sync', '--tarball', tar], { cwd: repo })
const now = entries()
const changed = paths.filter((p) => before[p].sha !== now[p].sha)
const run = { command: 'saenlabs-kit sync --tarball ' + tar, transcript, cwd: repo }
process.stdout.write(JSON.stringify(adopt({ root: store }, { top: repo }, before, now, changed, run, ms ?? undefined)))`
    const judged = (ms) => {
      const state = scratch('adopt-state-')
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
        input: JSON.stringify({ repo: REPO, paths: PATHS, store: scratch('adopt-store-'), bin: BIN, tar: TAR, transcript: log(granted(`adopt kit 5.0.1 sha256 ${S}`)), ms }),
        env: { ...ENV, HOME, SAEN_STATE_DIR: state }, encoding: 'utf8',
      })
      return [r.stdout, records(state).length]
    }
    inRepo(() => expect(judged(1)).toEqual(['"refused"', 0]))
    inRepo(() => expect(judged(null)).toEqual(['"integration"', 5]))
  }, 120_000)
})

describe('a refused adopt puts every change back at once (final review #7)', () => {
  /** One hook run in REPO; `ms`: killed (SIGKILL) after it, as Claude Code ends a hook past its time. */
  const hook = (name, id, state, command, ms) => spawnSync(process.execPath, [join(REPO, '.saen', 'agent-lock.mjs'), 'watch'], {
    cwd: REPO, env: { ...ENV, HOME, SAEN_STATE_DIR: state }, encoding: 'utf8', timeout: ms, killSignal: 'SIGKILL',
    input: JSON.stringify({ hook_event_name: name, tool_name: 'Bash', tool_input: { command }, cwd: REPO, tool_use_id: id, transcript_path: log([]) }),
  })

  it('before any per-path judging: with a judge of each path that never answers, the hook ends in time and nothing of the tarball stays, a call later too', () => {
    inRepo(() => {
      // the per-path judge (agent-lock-ready.mjs, run once a path when nothing else owns it) hangs: each try costs its 4 s
      put(REPO, '.saen/agent-lock-ready.mjs', 'setTimeout(() => {}, 60_000)\n')
      const state = scratch('adopt-state-')
      const command = `npx saenlabs-kit sync --tarball ${TAR}`
      expect(hook('PreToolUse', 'kill-1', state, command).status).toBe(0)
      const before = bytesOf(REPO)
      // the tarball's writes (no grant in the session log: refused); not the CLI, which refuses a sync over the edit above
      for (const [path, from] of [[COPY, join(NEW, 'guard', COPY)], [DOC, join(NEW, 'core', DOC)], [SKILL, join(NEW, 'skills', SKILL)]]) writeFileSync(join(REPO, path), readFileSync(from))
      rmSync(join(REPO, RETIRED))
      appendFileSync(join(REPO, LOCK), '\n')
      expect(bytesOf(REPO).filter((b, i) => b !== before[i])).toHaveLength(5)
      const post = hook('PostToolUse', 'kill-1', state, command, 9000)
      // the next call: its PreToolUse takes as good whatever the last one left
      expect(hook('PreToolUse', 'kill-2', state, 'echo').status).toBe(0)
      expect(hook('PostToolUse', 'kill-2', state, 'echo').status).toBe(0)
      expect(bytesOf(REPO)).toEqual(before)
      expect([post.status, post.signal]).toEqual([2, null])
    })
  }, 120_000)

  it('a hook killed between the list and the put-back: the next PreToolUse puts the paths back first and logs each; a path changed since stays', async () => {
    const { hold, resume } = await import(pathToFileURL(join(KIT, 'guard', '.saen', 'adopt-grant.mjs')).href)
    const top = scratch('adopt-top-')
    const store = { root: scratch('adopt-store-') }
    mkdirSync(join(store.root, 'blobs'), { recursive: true })
    const file = (rel, text) => (mkdirSync(join(top, rel, '..'), { recursive: true }), writeFileSync(join(top, rel), text))
    const entryOf = (rel) => existsSync(join(top, rel)) ? { kind: 'file', sha: sha(readFileSync(join(top, rel))), mode: 0o644 } : { kind: 'absent' }
    file('a.md', 'old a\n')
    file('b.md', 'old b\n')
    for (const text of ['old a\n', 'old b\n']) writeFileSync(join(store.root, 'blobs', sha(Buffer.from(text))), text)
    const before = { 'a.md': entryOf('a.md'), 'b.md': entryOf('b.md'), 'new.md': entryOf('new.md') }
    file('a.md', 'tarball a\n')
    file('b.md', 'tarball b\n')
    file('new/deep.md', 'tarball new\n')
    const now = { 'a.md': entryOf('a.md'), 'b.md': entryOf('b.md'), 'new/deep.md': entryOf('new/deep.md') }
    before['new/deep.md'] = { kind: 'absent' }
    hold(store, { top }, before, now, ['a.md', 'b.md', 'new/deep.md']) // then the hook is killed
    file('b.md', "the owner's b\n") // changed since: not put back
    expect(resume(store, { top }).sort()).toEqual(['a.md', 'new/deep.md'])
    expect([readFileSync(join(top, 'a.md'), 'utf8'), readFileSync(join(top, 'b.md'), 'utf8'), existsSync(join(top, 'new/deep.md'))]).toEqual(['old a\n', "the owner's b\n", false])
    const logged = readFileSync(join(store.root, 'changes.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(logged.map((l) => [l.path, l.done])).toEqual([['a.md', 'put back: a refused adopt the hook did not finish'], ['new/deep.md', 'put back: a refused adopt the hook did not finish']])
    expect(existsSync(join(store.root, 'adopt-pending'))).toBe(true)
    expect(resume(store, { top })).toEqual([]) // the list is gone
  })

  /** A repo whose working tree holds what a killed refused adopt of kit `version` left (a.md, the lock), the list held
   * at `at`, and HEAD's commit as `committed` says: { top, store, resume, log() }. */
  async function killed({ at = Date.now(), committed = null } = {}) {
    const { hold, resume } = await import(pathToFileURL(join(KIT, 'guard', '.saen', 'adopt-grant.mjs')).href)
    const top = scratch('adopt-top-')
    const store = { root: scratch('adopt-store-') }
    mkdirSync(join(store.root, 'blobs'), { recursive: true })
    mkdirSync(join(top, '.saen'), { recursive: true })
    const lockOf = (version, a) => `${JSON.stringify({ kitVersion: version, layers: ['core'], files: { 'a.md': `sha256-${sha(Buffer.from(a))}` } }, null, 2)}\n`
    const [oldLock, newLock] = [lockOf('5.0.0', 'old a\n'), lockOf('5.0.1', 'tarball a\n')]
    for (const text of ['old a\n', oldLock]) writeFileSync(join(store.root, 'blobs', sha(Buffer.from(text))), text)
    g(top, 'init', '-q', '-b', 'main')
    writeFileSync(join(top, 'a.md'), committed === '5.0.1' ? 'tarball a\n' : 'old a\n')
    writeFileSync(join(top, LOCK), committed === '5.0.1' ? newLock : oldLock)
    g(top, 'add', '-A')
    g(top, 'commit', '-q', '-m', 'kit')
    const file = (text) => ({ kind: 'file', sha: sha(Buffer.from(text)), mode: 0o644, bytes: Buffer.from(text) })
    const before = { 'a.md': file('old a\n'), [LOCK]: file(oldLock) }
    const now = { 'a.md': file('tarball a\n'), [LOCK]: file(newLock) }
    for (const [path, e] of Object.entries(now)) writeFileSync(join(top, path), e.bytes)
    hold(store, { top }, before, now, ['a.md', LOCK], at) // then the hook is killed
    const log = () => (existsSync(join(store.root, 'changes.jsonl')) ? readFileSync(join(store.root, 'changes.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [])
    return { top, store, resume, log, bytes: () => [readFileSync(join(top, 'a.md'), 'utf8'), JSON.parse(readFileSync(join(top, LOCK), 'utf8')).kitVersion] }
  }

  it('a held list over 10 minutes old is not resumed: one line says it expired, the list is removed, nothing is put back', async () => {
    const k = await killed({ at: Date.now() - 11 * 60_000 })
    expect(k.resume(k.store, { top: k.top })).toEqual([])
    expect(k.bytes()).toEqual(['tarball a\n', '5.0.1'])
    expect(k.log().map((l) => l.done)).toEqual([expect.stringMatching(/^not put back: the list of a refused adopt expired \(older than 10 min\)/)])
    expect(existsSync(join(k.store.root, 'adopt-pending')) && readdirSync(join(k.store.root, 'adopt-pending'))).toEqual([])
    const fresh = await killed({ at: Date.now() - 9 * 60_000 }) // inside the 10 minutes: put back
    expect(fresh.resume(fresh.store, { top: fresh.top }).sort()).toEqual(['.saen/process-kit.lock.json', 'a.md'])
    expect(fresh.bytes()).toEqual(['old a\n', '5.0.0'])
  })

  it("a path whose bytes HEAD's committed lock records for the tarball's version (the owner synced and committed it) is left as it is", async () => {
    const k = await killed({ committed: '5.0.1' })
    expect(k.resume(k.store, { top: k.top })).toEqual([])
    expect(k.bytes()).toEqual(['tarball a\n', '5.0.1'])
    expect(k.log().map((l) => [l.path, l.done.split(' (')[0]])).toEqual([['a.md', "not put back: HEAD's committed lock records these bytes for the tarball's kit version"],
      [LOCK, "not put back: HEAD's committed lock records these bytes for the tarball's kit version"]])
    const working = await killed() // only the working tree holds the tarball's lock (a killed refused call): put back
    expect(working.resume(working.store, { top: working.top }).sort()).toEqual(['.saen/process-kit.lock.json', 'a.md'])
    expect(working.bytes()).toEqual(['old a\n', '5.0.0'])
  })
})

describe('the grant is the owner\'s own answer (118.11)', () => {
  const text = () => `adopt kit 5.0.1 sha256 ${S}`
  const why = (lines, options) => grantFor(lines, options).why ?? 'granted'

  it('a question-box answer with the typed sha256 grants; its version, session and line are read', () => {
    const r = grantFor(granted(text()))
    expect(r).toMatchObject({ ok: true, grant: { version: '5.0.1', sha: S, session: SESSION } })
    expect(Number.isSafeInteger(r.grant.answer)).toBe(true)
    expect(why(granted(`Adopt  Kit 5.0.1, SHA256 ${S.toUpperCase()}`))).toBe('granted')
  })

  it.each([
    ['assistant text', () => [{ type: 'assistant', timestamp: at(), message: { role: 'assistant', content: [{ type: 'text', text: text() }] } }], 'no answer of the owner in the last 24 h grants an adopt'],
    ['a sidechain line', () => granted(text(), { isSidechain: true }), 'no answer of the owner in the last 24 h grants an adopt'],
    ['a subagent line', () => granted(text(), { agentId: 'a1' }), 'no answer of the owner in the last 24 h grants an adopt'],
    ['a peer message', () => [{ type: 'user', origin: { kind: 'peer' }, timestamp: at(), cwd: REPO, message: { role: 'user', content: text() } }], 'no answer of the owner in the last 24 h grants an adopt'],
    ['a task notification', () => [{ type: 'user', origin: { kind: 'task-notification' }, timestamp: at(), cwd: REPO, message: { role: 'user', content: text() } }], 'no answer of the owner in the last 24 h grants an adopt'],
    ['a typed message (no question box)', () => [{ type: 'user', origin: { kind: 'human' }, timestamp: at(), cwd: REPO, message: { role: 'user', content: text() } }], 'no answer of the owner in the last 24 h grants an adopt'],
    ['an answer with no matching question', () => [ask('ask-1'), answer('ask-2', text())], 'no answer of the owner in the last 24 h grants an adopt'],
    ["another repo's session", () => granted(text(), { cwd: '' }), "the answer is another repo's session"],
    ['an answer over 24 h old', () => granted(text(), { timestamp: at(DAY + 60_000) }), 'no answer of the owner in the last 24 h grants an adopt'],
    ['another sha256', () => granted(`adopt kit 5.0.1 sha256 ${'a'.repeat(64)}`), "no answer of the owner names this tarball's sha256"],
    ['the sha256 in the question box', () => granted(text(), {}, [{ label: text(), description: 'click' }]), 'the sha256 is in the question box: the owner types it'],
    ['two sha256s', () => granted(`${text()} or ${'b'.repeat(64)}`), 'no answer of the owner in the last 24 h grants an adopt'],
    ['a refusal', () => granted(`do not adopt kit 5.0.1 sha256 ${S}`), 'no answer of the owner in the last 24 h grants an adopt'],
  ])('refused: %s', (_, lines, expected) => {
    const made = lines()
    for (const l of made) if (l.cwd === '') l.cwd = OTHER
    expect(why(made)).toBe(expected)
  })

  it("refused: a driver's log (named by SAEN_DRIVE_SESSION, or listed by drive.mjs)", () => {
    expect(why(granted(text()), { env: { SAEN_DRIVE_SESSION: SESSION } })).toMatch(/^the owner's answers cannot be read \(a driver session's log/)
    const state = scratch('adopt-state-')
    mkdirSync(join(state, 'drive'), { recursive: true })
    writeFileSync(join(state, 'drive', 'sessions.jsonl'), `${JSON.stringify({ session: SESSION, driver: 'd1', epic: '9-x', time: Date.now() })}\n`)
    expect(why(granted(text()), { state })).toMatch(/^the owner's answers cannot be read \(a driver session's log/)
  })
})

describe('the tarball is read in memory (118.11)', () => {
  it('a packed kit is read: only package/kit/ files that kit.json lists; its hashes are kept by its sha256; measured time', () => {
    const bytes = kitTarball(KIT, [{ path: `package/kit/core/${'x'.repeat(120)}.md`, data: 'long' }, { path: 'package/src/cli.mjs', data: 'x' }])
    const started = performance.now()
    const kit = readTarball(bytes)
    const cold = performance.now() - started
    const again = performance.now()
    expect(readTarball(bytes)).toBe(kit) // the same object: kept by the tarball's sha256
    const warm = performance.now() - again
    const listed = JSON.parse(readFileSync(join(KIT, 'kit.json'), 'utf8'))
    expect(kit.version).toBe(listed.kitVersion)
    expect(kit.files.size).toBe(Object.values(listed.layers).reduce((n, l) => n + l.files.length, 0))
    expect(kit.files.get(`guard/${COPY}`).hash).toBe(`sha256-${sha(readFileSync(join(KIT, 'guard', COPY)))}`)
    expect([...kit.files.keys()].some((k) => k.includes('cli.mjs') || k.includes('x'.repeat(120)))).toBe(false)
    expect(cold).toBeLessThan(2000)
    expect(warm).toBeLessThan(cold)
  })

  it.each([
    ['a symbolic link', [{ path: 'package/kit/core/link', type: '2', linkname: '../../../etc/passwd' }], /has a link or a special file/],
    ['a hard link', [{ path: 'package/kit/core/hard', type: '1', linkname: 'package/kit/kit.json' }], /has a link or a special file/],
    ['a device', [{ path: 'package/kit/core/dev', type: '4' }], /has a link or a special file/],
    ['a path with ..', [{ path: 'package/kit/../../x', data: 'x' }], /has a path outside package\//],
    ['an absolute path', [{ path: '/tmp/x', data: 'x' }], /has a path outside package\//],
    ['a path outside package/', [{ path: 'kit/core/x', data: 'x' }], /has a path outside package\//],
    ['an entry given twice', [{ path: 'package/kit/kit.json', data: '{}' }], /twice/],
    ['a bad checksum', [{ path: 'package/kit/core/a.md', data: 'a', badSum: true }], /wrong checksum/],
  ])('refused: %s', (_, extra, message) => {
    expect(() => readTarball(kitTarball(KIT, extra))).toThrow(message)
  })

  it('refused: a kit.json that lists a file the tarball lacks, or a listed path it refuses', () => {
    const json = (patch) => {
      const kit = JSON.parse(readFileSync(join(KIT, 'kit.json'), 'utf8'))
      patch(kit)
      return JSON.stringify(kit)
    }
    expect(() => readTarball(tarball([{ path: 'package/kit/kit.json', data: json(() => {}) }]))).toThrow(/which it does not hold/)
    expect(() => readTarball(tarball([{ path: 'package/kit/kit.json', data: json((k) => k.layers.core.files.unshift('../escape')) }]))).toThrow(/lists a path it refuses/)
    expect(() => readTarball(tarball([{ path: 'package/kit/kit.json', data: json((k) => (k.kitVersion = 'next')) }]))).toThrow(/another shape/)
  })
})

describe('the machine files are judge files of the watch (for 118.12)', () => {
  it('machinePlaces names /etc/saen-kit/machine.json and ~/.config/saen-kit/machine.json', () => {
    expect(machinePlaces(HOME).map((p) => join(p.top, ...p.files))).toEqual(['/etc/saen-kit/machine.json', join(HOME, '.config', 'saen-kit', 'machine.json')])
  })

  it("a change to ~/.config/saen-kit/machine.json during an agent's call is put back", () => {
    const file = join(HOME, '.config', 'saen-kit', 'machine.json')
    mkdirSync(join(HOME, '.config', 'saen-kit'), { recursive: true })
    writeFileSync(file, '{ "reserve": 4 }\n')
    const state = scratch('adopt-state-')
    const watch = (name) => spawnSync(process.execPath, [join(REPO, '.saen', 'agent-lock.mjs'), 'watch'], {
      cwd: REPO, env: { ...ENV, HOME, SAEN_STATE_DIR: state }, encoding: 'utf8',
      input: JSON.stringify({ hook_event_name: name, tool_name: 'Bash', tool_input: { command: 'echo' }, cwd: REPO, tool_use_id: 'machine-1' }),
    })
    expect(watch('PreToolUse').status).toBe(0)
    writeFileSync(file, '{ "reserve": 0 }\n')
    const post = watch('PostToolUse')
    expect([post.status, readFileSync(file, 'utf8')]).toEqual([2, '{ "reserve": 4 }\n'])
    expect(post.stderr).toMatch(/machine\.json/)
    rmSync(join(HOME, '.config'), { recursive: true, force: true })
  }, 60_000)
})
