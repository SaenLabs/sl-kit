/**
 * process-kit-owner-away.test.mjs: kit 1.9.0, story 112.9: a refusal only the owner can pass says so.
 *
 * An approvals refusal ends with the owner-away words and its C1 line has `ownerOnly: true`; any other refusal carries
 * neither; an override of an owner-only refusal passes only with the owner's own words quoted, at the command guard and
 * at story-ready, and is never taken before the check; the check-gate's records guard covers the three guard logs. Each
 * case works in temporary folders; none reads the real home, state folder or session logs.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as lease from '../../kit/core/.saen/require-lease.mjs'
import * as gateFile from '../../kit/core/.saen/check-gate.mjs'

const GUARD = join(__dirname, '..', '..', 'kit', 'guard', '.saen')
const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const timing = await import(join(GUARD, 'guard-timing.mjs'))
const first = await import(join(GUARD, 'override-first.mjs'))
const WORDS = 'Only the owner can pass this. Tell the owner in your next message with this line, then go on with the stories that are not blocked. Do not set SAEN_GUARD_OVERRIDE for the owner.'

const scratch = []
afterAll(() => scratch.forEach((d) => rmSync(d, { recursive: true, force: true })))
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-owner-away-')))
  scratch.push(d)
  return d
}
const helperOf = (verdict, slowPassable = () => null) => ({
  LIMIT_MS: 8000,
  kitModule: async (name) => import(join(name === './override-first.mjs' || name === './guard-records.mjs' ? GUARD : CORE, name)).catch(() => null),
  runWorker: () => Object.assign(Promise.resolve(verdict), { progress: {} }),
  withLimit: (promise) => promise,
  slowPassable,
  settle: async (v, env) => (lease.overrideReason(env) === null ? v.refusals.at(-1).lines : null),
})
const REFUSAL = { refusals: [{ pattern: 'approvals 12-demo', lines: ['command-guard: epic 12-demo is not approved.'] }] }
async function inState(fn, override) {
  const state = temp()
  const saved = [process.env.SAEN_STATE_DIR, process.env.SAEN_GUARD_OVERRIDE]
  process.env.SAEN_STATE_DIR = state
  if (override === undefined) delete process.env.SAEN_GUARD_OVERRIDE
  else process.env.SAEN_GUARD_OVERRIDE = override
  try {
    const result = await fn(state)
    const lines = (name) => (existsSync(join(state, name)) ? readFileSync(join(state, name), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
    return { result, state, overrides: lines('guard-overrides.jsonl'), refusals: lines('guard-refusals.jsonl') }
  } finally {
    for (const [n, name] of ['SAEN_STATE_DIR', 'SAEN_GUARD_OVERRIDE'].entries()) {
      if (saved[n] === undefined) delete process.env[name]
      else process.env[name] = saved[n]
    }
  }
}
const input = { session_id: 'aaaaaaa1-0000-4000-8000-000000000001', cwd: '/nonexistent-repo', hook_event_name: 'PreToolUse' }
const ARGS = { gate: /x/, input, notes: [], slow: 'slow' }
const kept = (helper, result, key) => timing.keepRefusal(helper, input, { guard: 'command-guard', key, ms: 5, line: `command-guard: ${result.text}` })

describe('T4: the owner-away words and ownerOnly (DW-4, DW-5)', () => {
  it('DW-4: an approvals refusal ends with the owner-away words and its C1 line has ownerOnly: true', async () => {
    const helper = helperOf(REFUSAL)
    const { result, refusals } = await inState(async () => {
      const found = await timing.timedVerdict(helper, { kind: 'command' }, ARGS)
      await kept(helper, found, found.key)
      return found
    })
    expect(result.key).toBe('approvals')
    expect(result.text).toBe(`epic 12-demo is not approved.\n${lease.OWNER_PUSH}\n${WORDS}`)
    expect(result.text.endsWith(lease.OWNER_AWAY)).toBe(true)
    expect(refusals.map((one) => [one.key, one.ownerOnly])).toEqual([['approvals', true]])
  })
  it('DW-5: a refusal that is not owner-only has no owner-away words and ownerOnly: false', async () => {
    const helper = helperOf({ slow: true })
    const { result, refusals } = await inState(async () => {
      const found = await timing.timedVerdict({ ...helper, withLimit: async () => ({ slow: true }) }, { kind: 'command' }, ARGS)
      await kept(helper, found, found.key)
      return found
    })
    expect(result.key).toBe('slow')
    expect(JSON.stringify(result)).not.toContain('Only the owner')
    expect(refusals.map((one) => [one.key, one.ownerOnly])).toEqual([['slow', false]])
  })
})

describe('T4: the owner-only override (DW-6, DW-10, DW-11)', () => {
  const OWNER_WORDS = 'go ahead and merge the whole thing now'
  const log = (dir, text, time) => {
    const path = join(dir, 'session.jsonl')
    writeFileSync(path, `${JSON.stringify({ type: 'user', origin: { kind: 'human' }, timestamp: time, message: { role: 'user', content: text } })}\n`)
    return path
  }
  /** The state folder holds one refusal line of `approvals` at `time` for the repo; the transcript holds the owner's words at `said`. */
  async function bar(reason, { said = '2026-12-08T10:05:00.000Z', refused = '2026-12-08T10:00:00.000Z', quoteable = true } = {}) {
    return inState(async (state) => {
      const helper = helperOf(REFUSAL)
      const R = await helper.kitModule('./guard-records.mjs')
      writeFileSync(join(state, 'guard-refusals.jsonl'), `${JSON.stringify({ time: refused, repo: R.repoOf(input.cwd), guard: 'command-guard', key: 'approvals', ms: 1, line: 'command-guard: epic 12-demo is not approved.', ownerOnly: true })}\n`)
      const path = log(state, quoteable ? `Please ${OWNER_WORDS}.` : 'something else entirely', said)
      return first.ownerBar(helper, REFUSAL, { ...input, transcript_path: path }, reason)
    }, reason)
  }
  it('DW-10: a reason that quotes a newer owner message passes, logged with ownerOnly, session and offset', async () => {
    const run = await bar(`the owner wrote: ${OWNER_WORDS}`)
    expect(run.result).toEqual({ pass: true })
    expect(run.overrides).toHaveLength(1)
    expect(run.overrides[0]).toMatchObject({ pattern: 'approvals 12-demo', ownerOnly: true, session: input.session_id })
    expect(typeof run.overrides[0].offset).toBe('number')
  })
  it('DW-10: free text, a quote of an older message, or no earlier refusal gets the owner-away words and logs nothing', async () => {
    for (const run of [await bar('owner said yes to everything here'), await bar(`the owner wrote: ${OWNER_WORDS}`, { said: '2026-12-08T09:00:00.000Z' }),
      await bar('x'.repeat(10), { quoteable: false })]) {
      expect(run.result.text.endsWith(lease.OWNER_AWAY)).toBe(true)
      expect(run.overrides).toEqual([])
    }
  })
  it('DW-10: three words of the owner are not a quote of their sentence', async () => {
    const run = await bar('please merge the whole, said nobody')
    expect(run.result.text.endsWith(lease.OWNER_AWAY)).toBe(true)
    expect(run.overrides).toEqual([])
  })
  it('DW-10: other refusals keep free text (an override outside owner-only quotes nothing)', async () => {
    const run = await inState(() => first.ownerBar(helperOf({ slow: true }), { slow: true }, input, 'free text reason'), 'free text reason')
    expect(run.result).toBeNull()
  })
  it('DW-11: an approvals refusal takes no override before the check: free text is refused after it, nothing logged', async () => {
    const run = await inState(() => timing.timedVerdict(helperOf(REFUSAL, () => ({ dirs: [], refusals: [{ pattern: 'approvals slow check', override: undefined }] })), { kind: 'command' }, ARGS), 'free text reason')
    expect(run.result.key).toBe('approvals')
    expect(run.result.text.endsWith(lease.OWNER_AWAY)).toBe(true)
    expect(run.overrides).toEqual([])
  })
  it('the command guard holds the same owner-away words (its main and epic PR refusals)', () => {
    expect(readFileSync(join(GUARD, 'command-guard.mjs'), 'utf8')).toContain(`const OWNER_AWAY = '${lease.OWNER_AWAY}'`)
  })
})

// ── T6: the check gate's override, the three guard logs ──────────────────────

const { classify } = await import(join(GUARD, 'approvals-git.mjs'))
const EPIC = '12-x'
const BRANCH = `feature/epic-${EPIC}`
const git = (repo, ...args) => {
  const config = ['user.name=kit', 'user.email=kit@example.invalid', 'commit.gpgsign=false', 'core.hooksPath=/dev/null']
  const r = spawnSync('git', [...config.flatMap((c) => ['-c', c]), ...args], { cwd: repo, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
}
/** A repo on the epic's integration branch with one story merged and no light-check record: the batch rule refuses. */
function batchLab() {
  const root = temp()
  const repo = join(root, 'repo')
  mkdirSync(join(repo, '.saen'), { recursive: true })
  mkdirSync(join(repo, 'docs', 'epics', EPIC), { recursive: true })
  writeFileSync(join(repo, '.saen', 'process.json'), JSON.stringify({ layers: ['core', 'guard'] }))
  writeFileSync(join(repo, 'docs', 'epics', EPIC, 'README.md'), '# epic\n')
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'base')
  git(repo, 'checkout', '-q', '-b', BRANCH)
  git(repo, 'checkout', '-q', '-b', 'story/12.1-a')
  writeFileSync(join(repo, 'a.js'), 'a\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'story')
  git(repo, 'checkout', '-q', BRANCH)
  git(repo, 'merge', '-q', '--no-ff', '-m', 'merge story 12.1', 'story/12.1-a')
  const state = join(root, 'state')
  mkdirSync(state, { mode: 0o700 })
  const reads = { n: 0 }
  const records = gateFile.SYSTEM.records
  const system = { ...gateFile.SYSTEM, stateDir: () => state, cwd: () => repo, records: (...args) => (reads.n++, records(...args)) }
  const words = `worktree add ${repo}-12.3 -b story/12.3-x ${BRANCH}`.split(' ').map((value) => ({ value, literal: true }))
  return { gits: [{ cwd: repo, override: undefined, args: words }], system, reads }
}

describe('T6: the check gate (DW-7, DW-1)', () => {
  it('a good override is read before the batch check: no record is read, the pattern says unchecked, and allLogged logs checked: false', async () => {
    const lab = batchLab()
    const run = await inState(async () => {
      const found = gateFile.guardBatch(lab.gits, classify, lab.system)
      const logged = await lease.allLogged(found.pattern, found.overrides.map((o) => o ?? undefined))
      return { found, logged }
    }, 'free text reason')
    expect(run.result.found.pattern).toBe(`checks batch ${EPIC} (unchecked)`)
    expect([run.result.found.lines, run.result.logged, lab.reads.n]).toEqual([[], true, 0])
    expect(run.overrides.map(({ pattern, checked }) => ({ pattern, checked }))).toEqual([{ pattern: `checks batch ${EPIC} (unchecked)`, checked: false }])
  })
  it('without an override the batch check runs as before (the store is read once; the refusal names no owner-away words)', async () => {
    const lab = batchLab()
    const run = await inState(() => gateFile.guardBatch(lab.gits, classify, lab.system), undefined)
    expect(run.result.pattern).toBe(`checks batch ${EPIC}`)
    expect(lab.reads.n).toBe(1)
    expect(JSON.stringify(run.result)).not.toContain('Only the owner')
  })
})

describe('T6: the guard logs are written by the kit only (DW-12)', () => {
  it('recordsWrite covers guard-overrides.jsonl, guard-refusals.jsonl and guard-timing.jsonl, and not a read', async () => {
    const logs = await import(join(GUARD, 'logs-guard.mjs'))
    await logs.loadParser()
    const state = temp()
    const system = { ...gateFile.SYSTEM, stateDir: () => state, home: () => temp() }
    const cwd = temp()
    for (const name of ['guard-overrides.jsonl', 'guard-refusals.jsonl', 'guard-timing.jsonl']) {
      for (const command of [`echo x > ${state}/${name}`, `truncate -s 0 ${state}/${name}`]) {
        expect(gateFile.recordsWrite({ command, input: {}, cwd, logs }, system), command).toBe(true)
      }
      expect(gateFile.recordsWrite({ command: undefined, input: { tool_name: 'Write', tool_input: { file_path: `${state}/${name}` } }, cwd, logs }, system), name).toBe(true)
    }
    for (const command of [`cat ${state}/guard-timing.jsonl`, `echo x > ${state}/notes.txt`]) {
      expect(gateFile.recordsWrite({ command, input: {}, cwd, logs }, system), command).toBe(false)
    }
  })
})

// ── R89: the command guard and story-ready over one real repo ────────────────

describe('an approvals refusal passes only with the owner\'s own words, at the command guard and story-ready', () => {
  const STORY = 'docs/epics/12-demo/stories/STORY-12.1-a.md'
  const WORDS_SAID = 'carry on with the demo building tonight please'
  function lab({ readme = '# Epic 12\n\n## Approvals\n\n', slow = false } = {}) {
    const root = temp()
    const repo = join(root, 'repo')
    mkdirSync(join(repo, '.saen'), { recursive: true })
    for (const from of [CORE, GUARD]) for (const name of readdirSync(from).filter((n) => n.endsWith('.mjs'))) copyFileSync(join(from, name), join(repo, '.saen', name))
    writeFileSync(join(repo, '.saen', 'process.json'), JSON.stringify({ approvals: { since: '2026-12-01' } }))
    git(repo, 'init', '-q', '-b', 'main')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'kit')
    mkdirSync(join(repo, 'docs', 'epics', '12-demo', 'stories'), { recursive: true })
    writeFileSync(join(repo, 'docs', 'epics', '12-demo', 'README.md'), readme)
    writeFileSync(join(repo, STORY), '# Story 12.1: a\n\n## Screens and flow\n\nNo UI\n\n## Done When\n\n- [x] **DW-1** a\n  - → `.saen/process.json`\n')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'epic')
    git(repo, 'branch', 'feature/epic-12-demo')
    git(repo, 'checkout', '-q', '-b', 'story/12.1-a')
    const state = join(root, 'state')
    mkdirSync(state, { mode: 0o700 })
    const logs = join(root, '.claude', 'projects', 'p')
    mkdirSync(logs, { recursive: true })
    const transcript = join(logs, `${input.session_id}.jsonl`)
    writeFileSync(transcript, '')
    const bin = join(root, 'bin')
    if (slow) { // a git that waits 3 s a call: the check is given up after 8 s
      mkdirSync(bin)
      const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
      writeFileSync(join(bin, 'git'), `#!/bin/sh\nsleep 3\nexec '${real}' "$@"\n`, { mode: 0o755 })
    }
    const run = (args, stdin, override) => spawnSync(process.execPath, args, {
      cwd: repo, encoding: 'utf8', input: stdin,
      env: { PATH: slow ? `${bin}:${process.env.PATH}` : process.env.PATH, HOME: root, SAEN_STATE_DIR: state, ...(override ? { SAEN_GUARD_OVERRIDE: override } : {}) },
    })
    const guard = (command, override) => run([join(repo, '.saen', 'command-guard.mjs')],
      JSON.stringify({ ...input, cwd: repo, transcript_path: transcript, tool_name: 'Bash', tool_input: { command } }), override)
    const ready = (override) => run([join(repo, '.saen', 'story-ready.mjs'), '--story', STORY, '--transcript', transcript], '', override)
    const say = (text) => writeFileSync(transcript, `${JSON.stringify({ type: 'user', isSidechain: false, origin: { kind: 'human' }, timestamp: new Date(Date.now() + 1000).toISOString(), message: { role: 'user', content: text } })}\n`)
    const stage = (path) => {
      mkdirSync(join(repo, path, '..'), { recursive: true })
      writeFileSync(join(repo, path), 'x\n')
      git(repo, 'add', path)
    }
    return { guard, ready, say, stage }
  }
  it('an agent\'s own reason is refused at both, from the environment or inside the command', () => {
    const { guard, ready, say } = lab()
    for (const got of [guard('git worktree add ../x -b story/12.1-b', 'the owner said yes to it all'), guard("SAEN_GUARD_OVERRIDE='the owner said yes to it all' git worktree add ../x -b story/12.1-b")]) {
      expect(got.status, got.stderr).toBe(2)
      expect(got.stderr).toContain(lease.OWNER_AWAY)
    }
    say(WORDS_SAID)
    const got = ready('the owner said yes to it all')
    expect(got.stdout).toContain(lease.OWNER_AWAY)
    expect(got.stdout).not.toContain('story-ready: ready')
    expect(got.status).toBe(1)
  }, 60_000)
  it('a real quote of the owner passes at both', () => {
    const { guard, ready, say } = lab()
    expect(guard('git worktree add ../x -b story/12.1-b').status).toBe(2) // the first refusal line: the quote must be newer
    say(WORDS_SAID)
    const passed = guard('git worktree add ../x -b story/12.1-b', `owner: "${WORDS_SAID}"`)
    expect(passed.status, passed.stderr).toBe(0)
    const got = ready(`owner: "${WORDS_SAID}"`)
    expect(got.stdout).toContain('approvals passed by the owner\'s words')
    expect(got.status, got.stdout).toBe(0)
  }, 60_000)
  const SLOW_CREATE = 'git commit -m x'
  it('R93: a slow check of an epic the files do not show approved takes only the owner\'s quote', () => {
    const { guard, say, stage } = lab({ slow: true })
    stage('src.js')
    const own = guard(SLOW_CREATE, 'the owner said yes to it all')
    expect(own.status, own.stderr).toBe(2)
    expect(own.stderr).toContain(lease.OWNER_AWAY)
    say(WORDS_SAID)
    const quoted = guard(SLOW_CREATE, `owner: "${WORDS_SAID}"`)
    expect(quoted.status, quoted.stderr).toBe(0)
  }, 90_000)
  it('R96: a slow commit of the epic\'s docs only needs no quote on an unapproved epic', () => {
    const { guard, stage } = lab({ slow: true })
    stage('docs/epics/12-demo/BRIEF.md')
    const got = guard(SLOW_CREATE, 'a plain reason of the agent')
    expect(got.status, got.stderr).toBe(0)
  }, 90_000)
  it('R93: a slow check of an epic the files show approved passes on free text, as 1.8.6', () => {
    const said = 'approve the demo plan; ready to implement'
    const record = (key) => `- **${key}**: ${new Date(Date.now() + 1000).toISOString().slice(0, 10)}, the owner: "${said}"`
    const readme = ['# Epic 12', '', '## Approvals', '', record('Plan approved'), '- **UI approved**: not needed: no screens', record('Ready to implement'), ''].join('\n')
    const { guard, say } = lab({ slow: true, readme })
    say(said)
    const got = guard(SLOW_CREATE, 'the owner said yes to it all')
    expect(got.status, got.stderr).toBe(0)
  }, 90_000)
})
