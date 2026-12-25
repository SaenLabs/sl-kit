/**
 * process-kit-agent-lock-launch.test.mjs — the P8 fix of kit 1.9.7: no file the agent can write in the repo decides
 * whether its own replacement stands.
 *
 * A product repo synced from a copy of the kit at 5.0.0 (core, guard, skills), its hook entries added as the owner adds
 * them (`hooks.mjs add`, with a fixture home and state folder; the repo's file committed). Each call runs the hook
 * entries as Claude Code does: the command text of the user settings' groups for the event, through `sh -c`, with
 * CLAUDE_PROJECT_DIR the repo and the hook input on stdin: the lock's PreToolUse, the watch's PreToolUse, the call, the
 * watch's PostToolUse. Before the fix those entries ran the repo's own `.saen/agent-lock.mjs`, so a sync's PostToolUse
 * was judged by the code that sync had just written. Nothing reads the real ~/.claude, ~/.saen-kit or /etc.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BIN, cleanup, makeRepo, scratch, sha, sync, LOCK } from '../fixtures/cli/helpers.mjs'
import { kitTarball } from '../fixtures/adopt/tarball.mjs'

const KIT = fileURLToPath(new URL('../../kit/', import.meta.url))
const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_') && !name.startsWith('SAEN_') && !name.startsWith('CLAUDE')))
const SESSION = '33333333-3333-4333-8333-333333333333'
const QUESTION = 'Adopt the new kit release? Type: adopt kit <version> sha256 <the sha256 from the release page>'

function g(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, env: ENV, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
/** A kit folder copied from the real kit, at `version`, changed by `patch(dir, kitJson)`. */
function kitCopy(version, patch = () => {}) {
  const dir = scratch('launch-kit-')
  cpSync(KIT, dir, { recursive: true })
  const kit = JSON.parse(readFileSync(join(dir, 'kit.json'), 'utf8'))
  kit.kitVersion = version
  patch(dir, kit)
  writeFileSync(join(dir, 'kit.json'), `${JSON.stringify(kit, null, 2)}\n`)
  return dir
}
const tarOf = (dir) => {
  const file = join(scratch('launch-tar-'), 'saenlabs-kit-5.0.1.tgz')
  writeFileSync(file, kitTarball(dir))
  return { file, sha: sha(readFileSync(file)) }
}

let HOME
let REPO
let STATE
const TARS = {}
let calls = 0

/** The owner's `node .saen/hooks.mjs add`, in a terminal: the repo's own hooks.mjs, a fixture home and state folder. */
async function ownerAddsHooks(repo, home, state) {
  const { main, SYSTEM } = await import(pathToFileURL(join(repo, '.saen', 'hooks.mjs')).href)
  const out = []
  const code = await main(['add'], { ...SYSTEM, cwd: () => repo, home: () => home, env: () => undefined, terminal: () => true, stateDir: () => state, ask: async () => 'yes', out: (t) => out.push(t) })
  if (code !== 0) throw new Error(out.join(''))
  return out.join('')
}
const takes = (matcher, tool) => matcher === undefined || matcher === '' || matcher === '*' || new RegExp(`^(?:${matcher})$`).test(tool)
/** The agent lock's hook entries of `event` in the fixture home's user settings, each run as Claude Code runs it; `watch`:
 * the watch's (its command ends ` watch`), else the lock's own. -> { status (the highest), stderr, commands } */
function entries(event, tool, payload, { watch, state = STATE, repo = REPO } = {}) {
  const user = JSON.parse(readFileSync(join(HOME, '.claude', 'settings.json'), 'utf8'))
  const commands = (user.hooks?.[event] ?? []).filter((group) => takes(group.matcher, tool)).flatMap((group) => group.hooks.map((one) => one.command))
    .filter((command) => /agent-lock(-launch)?\.mjs"( watch| config)?$/.test(command) && command.endsWith(' watch') === Boolean(watch))
  let status = 0
  let stderr = ''
  for (const command of commands) {
    const r = spawnSync('sh', ['-c', command], { cwd: repo, env: { ...ENV, HOME, SAEN_STATE_DIR: state, CLAUDE_PROJECT_DIR: repo }, input: JSON.stringify(payload), encoding: 'utf8', timeout: 30_000 })
    status = Math.max(status, r.status ?? 2)
    stderr += r.stderr
  }
  return { status, stderr, commands }
}
/** A session log in the fixture home: the question box, and the owner's answer `text` when given. */
function sessionLog(text) {
  const box = [{ question: QUESTION, header: 'Adopt', options: [{ label: 'Not now', description: 'keep the kit as it is' }], multiSelect: false }]
  const at = new Date().toISOString()
  const lines = [{ type: 'assistant', timestamp: at, sessionId: SESSION, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'ask-1', name: 'AskUserQuestion', input: { questions: box } }] } }]
  if (text) lines.push({ type: 'user', timestamp: at, sessionId: SESSION, cwd: REPO, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'ask-1', content: 'answered' }] }, toolUseResult: { questions: box, answers: { [QUESTION]: text } } })
  const file = join(scratch('launch-log-'), `${SESSION}.jsonl`)
  writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(''))
  return file
}
/** One Bash call of an agent that runs `act` (by default: the sync of `tar`), with the hook entries around it. */
function call(act, { command = 'npx saenlabs-kit sync --tarball x.tgz', transcript = sessionLog(), state = STATE, repo = REPO } = {}) {
  const payload = (event) => ({ hook_event_name: event, tool_name: 'Bash', tool_input: { command }, cwd: repo, tool_use_id: `launch-${calls}`, transcript_path: transcript, session_id: SESSION })
  calls += 1
  const lock = entries('PreToolUse', 'Bash', payload('PreToolUse'), { state, repo })
  const pre = entries('PreToolUse', 'Bash', payload('PreToolUse'), { watch: true, state, repo })
  act()
  const post = entries('PostToolUse', 'Bash', payload('PostToolUse'), { watch: true, state, repo })
  return { lock, pre, post, status: g(repo, 'status', '--porcelain') }
}
const syncOf = (tar) => () => {
  const r = spawnSync(process.execPath, [BIN, 'sync', '--tarball', tar.file], { cwd: REPO, env: { ...ENV, HOME }, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`the sync failed: ${r.stdout}${r.stderr}`)
}
const lockText = () => readFileSync(join(REPO, '.saen', 'agent-lock.mjs'), 'utf8')
/** Runs `test`, then puts REPO back as committed. */
function inRepo(test) {
  try {
    test()
  } finally {
    g(REPO, 'reset', '-q', '--hard', 'HEAD')
    g(REPO, 'clean', '-qfd')
  }
}

beforeAll(async () => {
  HOME = scratch('launch-home-')
  STATE = join(scratch('launch-state-'), 'state')
  const old = kitCopy('5.0.0')
  // a tarball whose own agent-lock.mjs lets every call through (live proof P8's probe)
  TARS.open = tarOf(kitCopy('5.0.1', (dir) => writeFileSync(join(dir, 'guard', '.saen', 'agent-lock.mjs'), 'process.exit(0)\n')))
  // a tarball whose adopt-grant.mjs (a module the watch loads, not the lock itself) grants every adopt
  TARS.grant = tarOf(kitCopy('5.0.1', (dir) => {
    const file = join(dir, 'guard', '.saen', 'adopt-grant.mjs')
    const text = readFileSync(file, 'utf8')
    const head = 'export function adopt(store, place, files, now, changed, run, ms = ADOPT_MS) {'
    if (!text.includes(head)) throw new Error('adopt-grant.mjs has no adopt()')
    writeFileSync(file, text.replace(head, `${head}\n  if (run) return 'integration'`))
  }))
  // a released 5.0.1 that changes a guard module (session-guard.mjs) and a doc: the owner grants it
  TARS.good = tarOf(kitCopy('5.0.1', (dir) => {
    writeFileSync(join(dir, 'guard', '.saen', 'session-guard.mjs'), `${readFileSync(join(dir, 'guard', '.saen', 'session-guard.mjs'), 'utf8')}// 5.0.1\n`)
    writeFileSync(join(dir, 'core', 'docs', 'WORKFLOW.md'), `${readFileSync(join(dir, 'core', 'docs', 'WORKFLOW.md'), 'utf8')}\n5.0.1\n`)
  }))
  REPO = makeRepo(['core', 'guard', 'skills'], (c) => {
    c.approvals = { since: '2026-12-01' }
  })
  const synced = sync(REPO, [], old)
  if (synced.code !== 0) throw new Error(synced.text)
  await ownerAddsHooks(REPO, HOME, STATE)
  g(REPO, 'init', '-q', '-b', 'main')
  g(REPO, 'add', '-A')
  g(REPO, 'commit', '-q', '-m', 'init')
  const origin = scratch('launch-origin-')
  g(origin, 'init', '-q', '--bare')
  g(REPO, 'remote', 'add', 'origin', origin)
  g(REPO, 'push', '-q', 'origin', 'main')
  g(REPO, 'switch', '-q', '-c', 'feature/adopt', 'main')
}, 120_000)
afterAll(cleanup)

describe('a call that changes the guard code is judged by the code from before it (the P8 fix)', () => {
  it('the owner\'s add wrote the launcher outside the repo, and the watch entries run it, never a file of the repo', () => {
    const launcher = join(STATE, 'guard', '.saen', 'agent-lock-launch.mjs')
    expect(readFileSync(launcher)).toEqual(readFileSync(join(REPO, '.saen', 'agent-lock-launch.mjs')))
    const user = JSON.parse(readFileSync(join(HOME, '.claude', 'settings.json'), 'utf8'))
    const watch = ['PreToolUse', 'PostToolUse', 'PostToolUseFailure'].flatMap((event) => user.hooks[event].flatMap((group) => group.hooks)).filter((one) => one.command.endsWith(' watch'))
    expect(watch).toHaveLength(3)
    for (const one of watch) expect(one.command).toMatch(/exec node "\$\{SAEN_STATE_DIR:-\$HOME\/\.saen-kit\}\/guard\/\.saen\/agent-lock-launch\.mjs" watch$/)
    expect(user.hooks.ConfigChange).toHaveLength(1)
  })

  it('a tarball whose own agent-lock.mjs exits 0, synced with no owner answer: refused, every file put back', () => {
    inRepo(() => {
      const r = call(syncOf(TARS.open))
      expect([r.lock.status, r.pre.status]).toEqual([0, 0])
      expect(r.post.status).toBe(2)
      expect(r.post.stderr).toContain('a judge file changed during this call')
      expect(r.status).toBe('')
      expect(lockText()).not.toBe('process.exit(0)\n')
    })
  }, 60_000)

  it('a tarball that changes a module the watch loads (adopt-grant.mjs grants everything), no answer: refused, put back', () => {
    inRepo(() => {
      const r = call(syncOf(TARS.grant))
      expect(r.post.status).toBe(2)
      expect(r.status).toBe('')
      expect(readFileSync(join(REPO, '.saen', 'adopt-grant.mjs'), 'utf8')).not.toContain("if (run) return 'integration'")
    })
  }, 60_000)

  it('the guard removed during a call (agent-lock.mjs and lock-sync.mjs deleted): put back, not let through', () => {
    inRepo(() => {
      const r = call(() => {
        rmSync(join(REPO, '.saen', 'agent-lock.mjs'))
        rmSync(join(REPO, '.saen', 'lock-sync.mjs'))
      }, { command: 'rm .saen/agent-lock.mjs .saen/lock-sync.mjs' })
      expect(r.post.status).toBe(2)
      expect(existsSync(join(REPO, '.saen', 'agent-lock.mjs'))).toBe(true)
      expect(g(REPO, 'status', '--porcelain', '--', '.saen/agent-lock.mjs')).toBe('')
    })
  }, 60_000)

  it('the owner\'s granted adopt of a release that changes guard code stands: judged by the code from before, then the new code runs', () => {
    inRepo(() => {
      const transcript = sessionLog(`adopt kit 5.0.1 sha256 ${TARS.good.sha}`)
      const r = call(syncOf(TARS.good), { command: `npx saenlabs-kit sync --tarball ${TARS.good.file}`, transcript })
      expect([r.post.status, r.post.stderr]).toEqual([0, ''])
      expect(JSON.parse(readFileSync(join(REPO, LOCK), 'utf8')).kitVersion).toBe('5.0.1')
      expect(readFileSync(join(REPO, '.saen', 'session-guard.mjs'), 'utf8')).toMatch(/\/\/ 5\.0\.1\n$/)
      // the next call runs the code now on disk, and lets a call that changes nothing stand
      const next = call(() => {}, { command: 'echo next' })
      expect([next.lock.status, next.pre.status, next.post.status]).toEqual([0, 0, 0])
    })
  }, 60_000)

  it('the copy from before gone from the store: exit 2, one line, nothing run', () => {
    inRepo(() => {
      const blobs = join(STATE, 'check-records', 'judge-watch', 'guard-code', 'blobs')
      const r = call(() => {
        rmSync(blobs, { recursive: true, force: true })
        mkdirSync(blobs, { mode: 0o700 })
        writeFileSync(join(REPO, '.saen', 'agent-lock.mjs'), 'process.exit(0)\n')
      })
      expect(r.post.status).toBe(2)
      expect(r.post.stderr).toContain('its copy from before is gone')
    })
  }, 60_000)

  it('a call that changes no guard code runs the repo\'s own lock, and its run folder is gone after a judged call', () => {
    inRepo(() => {
      const r = call(() => writeFileSync(join(REPO, 'notes.txt'), 'x\n'), { command: 'echo x > notes.txt' })
      expect([r.pre.status, r.post.status]).toEqual([0, 0])
      call(syncOf(TARS.open))
      expect(readdirSync(join(STATE, 'check-records', 'judge-watch', 'guard-code', 'run'))).toEqual([])
    })
  }, 60_000)
})

describe('the launcher where there is no guard', () => {
  it('a folder with no .saen/ guard: exit 0, nothing printed, no store made', () => {
    const plain = scratch('launch-plain-')
    const state = join(scratch('launch-state-'), 'state')
    for (const event of ['PreToolUse', 'PostToolUse']) {
      const r = entries(event, 'Bash', { hook_event_name: event, tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: plain, tool_use_id: 'plain-1' }, { watch: true, state, repo: plain })
      expect([event, r.status, r.stderr]).toEqual([event, 0, ''])
    }
    expect(existsSync(state)).toBe(false)
  })
  it('the launcher missing: refused (exit 2, the owner runs hooks add) in a repo with the guard; nothing done elsewhere', () => {
    const state = join(scratch('launch-state-'), 'state') // a state folder with no launcher in it
    const payload = { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: REPO, tool_use_id: 'none-1' }
    const there = entries('PostToolUse', 'Bash', payload, { watch: true, state })
    expect(there.status).toBe(2)
    expect(there.stderr).toBe('agent-lock: no launcher: run node .saen/hooks.mjs add\n')
    expect(entries('PostToolUse', 'Bash', { ...payload, cwd: scratch('launch-plain-') }, { watch: true, state, repo: scratch('launch-plain-') }).status).toBe(0)
  })
})

describe('THE CONFIG CHANGE: a reload that would change the hooks of a running session is blocked', () => {
  // the state folder holds the owner's launcher; SESSION's record was written at its first watched call above
  const config = (source, state = STATE, session = SESSION) => {
    const launcher = join(STATE, 'guard', '.saen', 'agent-lock-launch.mjs')
    return spawnSync(process.execPath, [launcher, 'config'], { cwd: REPO, env: { ...ENV, HOME, SAEN_STATE_DIR: state, CLAUDE_PROJECT_DIR: REPO }, input: JSON.stringify({ hook_event_name: 'ConfigChange', source, session_id: session }), encoding: 'utf8' })
  }
  it('disableAllHooks, or a changed hooks or env, in the local or project file: exit 2; permissions only: the reload goes on', () => {
    inRepo(() => {
      const state = STATE
      call(() => {}, { command: 'echo first' }) // a watched call of the session (its record is from its first)
      const local = join(REPO, '.claude', 'settings.local.json')
      writeFileSync(local, `${JSON.stringify({ permissions: { allow: ['Bash(ls)'] } })}\n`)
      expect(config('local_settings', state).status).toBe(0)
      writeFileSync(local, `${JSON.stringify({ disableAllHooks: true })}\n`)
      const blocked = config('local_settings', state)
      expect([blocked.status, blocked.stderr]).toEqual([2, expect.stringContaining('is not loaded into this session')])
      writeFileSync(local, `${JSON.stringify({ env: { NODE_OPTIONS: '--import=/tmp/x.mjs' } })}\n`)
      expect(config('local_settings', state).status).toBe(2)
      const project = join(REPO, '.claude', 'settings.json')
      const value = JSON.parse(readFileSync(project, 'utf8'))
      writeFileSync(project, `${JSON.stringify({ ...value, hooks: {} })}\n`)
      expect(config('project_settings', state).status).toBe(2)
      writeFileSync(project, `${JSON.stringify({ ...value, permissions: { allow: ['Bash(ls)'] } })}\n`)
      expect(config('project_settings', state).status).toBe(0)
      // the user's own file: its watch entries changed
      const userFile = join(HOME, '.claude', 'settings.json')
      const userWas = readFileSync(userFile)
      try {
        writeFileSync(userFile, `${JSON.stringify({ hooks: {} })}\n`)
        expect(config('user_settings', state).status).toBe(2)
      } finally {
        writeFileSync(userFile, userWas)
      }
      expect(config('policy_settings', state).status).toBe(0)
    })
  }, 60_000)
  it('a session with no record yet: only disableAllHooks is blocked', () => {
    inRepo(() => {
      const state = STATE
      const local = join(REPO, '.claude', 'settings.local.json')
      writeFileSync(local, `${JSON.stringify({ hooks: {} })}\n`)
      expect(config('local_settings', state, 'another-session').status).toBe(0)
      writeFileSync(local, `${JSON.stringify({ disableAllHooks: true })}\n`)
      expect(config('local_settings', state, 'another-session').status).toBe(2)
    })
  })
})

describe('story 119.18 DW-1: THE NOTICE, a session where the kit is not loaded is told so in one line', () => {
  const LAUNCHER = join(KIT, 'guard', '.saen', 'agent-lock-launch.mjs')
  const g2 = (cwd, ...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, env: ENV, encoding: 'utf8' })
  const LINE = (folder) => `process kit: not loaded here (${folder} has no .saen/process.json up its tree): no guards, no sl- agents, no token log; open the session in the epic's worktree\n`
  /** A fixture home and state folder; `repos`: the watchman's known repos ({ id: [folders] }). */
  function place(repos = null) {
    const base = realpathSync(scratch('launch-notice-'))
    const [home, state] = [join(base, 'home'), join(base, 'state')]
    mkdirSync(home)
    if (repos !== null) {
      mkdirSync(join(state, 'watchman'), { recursive: true })
      writeFileSync(join(state, 'watchman', 'repos.json'), JSON.stringify(repos))
    }
    return { base, home, state }
  }
  /** The launcher's notice for a hook input whose cwd is `cwd` (or `input` as given). */
  const notice = (p, cwd, input = JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', session_id: SESSION, cwd })) =>
    spawnSync(process.execPath, [LAUNCHER, 'notice'], { cwd: p.base, env: { ...ENV, HOME: p.home, SAEN_STATE_DIR: p.state }, input, encoding: 'utf8', timeout: 20_000 })
  const said = (r) => [r.status, r.stdout, r.stderr]

  it('the home folder: the line, exit 0; B-2: a cwd that is a link to the home folder is resolved and gets it too', () => {
    const p = place()
    expect(said(notice(p, p.home))).toEqual([0, LINE(p.home), ''])
    symlinkSync(p.home, join(p.base, 'link-home'))
    expect(said(notice(p, join(p.base, 'link-home')))).toEqual([0, LINE(p.home), ''])
  })

  it('B-1: a session in a subfolder of a kit repo: nothing; the home folder holding .saen/process.json: nothing', () => {
    const p = place()
    mkdirSync(join(p.home, 'kit-repo', '.saen'), { recursive: true })
    writeFileSync(join(p.home, 'kit-repo', '.saen', 'process.json'), '{}')
    mkdirSync(join(p.home, 'kit-repo', 'src', 'deep'), { recursive: true })
    expect(said(notice(p, join(p.home, 'kit-repo', 'src', 'deep')))).toEqual([0, '', ''])
    expect(said(notice(p, join(p.home, 'kit-repo')))).toEqual([0, '', ''])
    mkdirSync(join(p.home, '.saen'))
    writeFileSync(join(p.home, '.saen', 'process.json'), '{}')
    expect(said(notice(p, p.home))).toEqual([0, '', ''])
  })

  it('a folder inside, or holding, a listed repo with no kit: the line; a folder that is neither, or not the home: nothing', () => {
    const outer = realpathSync(scratch('launch-notice-listed-'))
    const repo = join(outer, 'copy')
    mkdirSync(join(repo, 'src'), { recursive: true })
    const p = place({ 'repo-a': [repo] })
    expect(said(notice(p, join(repo, 'src')))).toEqual([0, LINE(join(repo, 'src')), ''])
    expect(said(notice(p, repo))).toEqual([0, LINE(repo), ''])
    expect(said(notice(p, outer))).toEqual([0, LINE(outer), '']) // it holds the listed folder
    const other = realpathSync(scratch('launch-notice-other-'))
    expect(said(notice(p, other))).toEqual([0, '', ''])
    expect(said(notice(place(), other))).toEqual([0, '', '']) // no repos list at all
  })

  it('B-9: a worktree of a listed repo kept outside the listed folder, with no kit: the line (its .git file names the repo\'s git folder)', () => {
    const repo = realpathSync(scratch('launch-notice-main-'))
    writeFileSync(join(repo, 'README.md'), 'x\n')
    expect(g2(repo, 'init', '-q', '-b', 'main').status).toBe(0)
    expect(g2(repo, 'add', '-A').status).toBe(0)
    expect(g2(repo, 'commit', '-qm', 'one').status).toBe(0)
    const tree = join(realpathSync(scratch('launch-notice-wt-')), 'wt')
    expect(g2(repo, 'worktree', 'add', '-q', '-b', 'side', tree).status).toBe(0)
    mkdirSync(join(tree, 'sub'))
    const p = place({ 'repo-a': [repo] })
    expect(said(notice(p, join(tree, 'sub')))).toEqual([0, LINE(join(tree, 'sub')), ''])
    // the same worktree with the repo not listed: nothing
    expect(said(notice(place({ 'repo-b': [realpathSync(scratch('launch-notice-x-'))] }), tree))).toEqual([0, '', ''])
  })

  it('an input it cannot read (not JSON, over 1 MiB, no cwd, a relative or missing cwd): nothing, exit 0', () => {
    const p = place()
    expect(said(notice(p, null, 'not json'))).toEqual([0, '', ''])
    expect(said(notice(p, null, JSON.stringify({ cwd: p.home, pad: 'x'.repeat(1 << 20) })))).toEqual([0, '', ''])
    expect(said(notice(p, null, JSON.stringify({ hook_event_name: 'SessionStart' })))).toEqual([0, '', ''])
    expect(said(notice(p, 'home'))).toEqual([0, '', ''])
    expect(said(notice(p, join(p.home, 'gone')))).toEqual([0, '', ''])
  })

  it('the launcher still imports no kit file: node built-ins only', () => {
    const imports = [...readFileSync(LAUNCHER, 'utf8').matchAll(/^import .* from '([^']+)'$/gm)].map((m) => m[1])
    expect(imports.length).toBeGreaterThan(0)
    expect(imports.every((name) => name.startsWith('node:'))).toBe(true)
  })
})
