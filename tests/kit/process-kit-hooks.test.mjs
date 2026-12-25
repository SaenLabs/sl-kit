/**
 * process-kit-hooks.test.mjs — story 110.6: `kit/core/.saen/hooks.mjs`, the check of the kit's hook entries in the
 * Claude settings and the owner's `add`.
 *
 * Every repo, home folder and state folder is a temporary folder. The script is imported and given its own system:
 * the working folder, the home folder, the terminal, the answer and the environment are the test's. SAEN_STATE_DIR is
 * set to a temporary folder too, and the system's stateDir reads it.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { main, missingHooks, OLD_WATCH, SYSTEM } from '../../kit/core/.saen/hooks.mjs'
import { entryOf, HOOKS } from '../../kit/core/.saen/watchman-rules.mjs'

const GUARD = ['command-guard', 'agent-start-guard', 'ask-guard', 'session-guard', 'agent-runs', 'agent-lock', 'agent-lock-launch']
const LAUNCH_SOURCE = join(__dirname, '..', '..', 'kit', 'guard', '.saen', 'agent-lock-launch.mjs')
/** Where add writes the watch's launcher: <state dir>/guard/.saen/agent-lock-launch.mjs. */
const launcherAt = () => join(process.env.SAEN_STATE_DIR, 'guard', '.saen', 'agent-lock-launch.mjs')
const installLauncher = () => {
  mkdirSync(join(launcherAt(), '..'), { recursive: true, mode: 0o700 }) // as add makes them: the state folder stays 0700
  writeFileSync(launcherAt(), readFileSync(LAUNCH_SOURCE), { mode: 0o600 })
}
const ALL = [...GUARD, 'brief-warning', 'context-watch']
const REPO_FILE = '.claude/settings.json'
const USER_FILE = '~/.claude/settings.json'

let dirs = []
let state
const temp = (prefix) => { const dir = mkdtempSync(join(tmpdir(), prefix)); dirs.push(dir); return dir }
beforeEach(() => { state = join(temp('kit-hooks-state-'), 'state'); process.env.SAEN_STATE_DIR = state })
afterEach(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); dirs = []; delete process.env.SAEN_STATE_DIR })

/** A repo whose lock lists `.saen/<script>.mjs` for each script, and a home folder. The launcher's script is the kit's
 * own file, and (installed, the default) its copy is in the state folder, as add writes it. */
function world(scripts = ALL, processJson = { layers: ['core', 'guard'] }, { installed = true } = {}) {
  const repo = temp('kit-hooks-repo-')
  const home = temp('kit-hooks-home-')
  mkdirSync(join(repo, '.saen'))
  if (scripts.includes('agent-lock-launch')) {
    writeFileSync(join(repo, '.saen', 'agent-lock-launch.mjs'), readFileSync(LAUNCH_SOURCE))
    if (installed) installLauncher()
  }
  writeFileSync(join(repo, '.saen', 'process.json'), JSON.stringify(processJson))
  const files = Object.fromEntries(['.saen/read-process.mjs', ...scripts.map((s) => `.saen/${s}.mjs`)].map((f) => [f, 'sha256-x']))
  writeFileSync(join(repo, '.saen', 'process-kit.lock.json'), JSON.stringify({ schemaVersion: 1, files }))
  const repoFile = join(repo, '.claude', 'settings.json')
  const localFile = join(repo, '.claude', 'settings.local.json')
  const userFile = join(home, '.claude', 'settings.json')
  return { repo, home, repoFile, localFile, userFile }
}

/** A system for one run; `answer` is what the owner types (a function may act first), `asked` counts the questions. */
function sys(w, over = {}) {
  const lines = []
  const self = {
    ...SYSTEM,
    cwd: () => w.repo,
    home: () => w.home,
    env: () => undefined,
    terminal: () => true,
    stateDir: () => process.env.SAEN_STATE_DIR,
    out: (text) => lines.push(...text.split('\n').filter(Boolean)),
    asked: 0,
    shownBeforeAsk: null,
    ...over,
  }
  self.ask = async () => {
    self.asked += 1
    self.shownBeforeAsk = [...lines]
    const answer = over.answer ?? 'yes'
    return typeof answer === 'function' ? answer() : answer
  }
  self.lines = lines
  return self
}

const put = (file, value) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2)) }
const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
const bytes = (file) => (existsSync(file) ? readFileSync(file) : null)
const rowsOf = (file) => HOOKS.filter((row) => row.file === file)
/** `hooks` with every entry of the given rows. */
const entries = (rows) => {
  const out = {}
  for (const row of rows) out[row.event] = [...(out[row.event] ?? []), entryOf(row)]
  return out
}
const LINE = /^hooks: missing (\S+), matcher (\S+), \.saen\/(\S+\.mjs), in (\S+)$/
const missingLines = (lines) => lines.filter((l) => LINE.test(l)).map((l) => LINE.exec(l).slice(1))

describe('DW-1 check', () => {
  it('a guard repo with no settings file: one line a missing entry, with event, matcher, script and file; exit 1', async () => {
    const w = world()
    const s = sys(w)
    expect(await main(['check'], s)).toBe(1)
    expect(missingLines(s.lines)).toEqual(HOOKS.map((row) =>
      [row.event, row.matcher ?? '(none)', row.script, row.file === 'user' ? USER_FILE : REPO_FILE]))
    expect(missingLines(s.lines)).toHaveLength(17) // 1.9.8 (119.18): the session notice's SessionStart row
  })
  it('every entry present: `hooks: all entries present`, exit 0', async () => {
    const w = world()
    put(w.repoFile, { hooks: entries(rowsOf('repo')) })
    put(w.userFile, { hooks: entries(rowsOf('user')) })
    const s = sys(w)
    expect(await main(['check'], s)).toBe(0)
    expect(s.lines).toEqual(['hooks: all entries present'])
  })
  it('an entry counts in the repo settings, its local settings or the user settings', async () => {
    const w = world()
    const rows = HOOKS
    put(w.repoFile, { hooks: entries(rows.slice(0, 3)) })
    put(w.localFile, { hooks: entries(rows.slice(3, 6)) })
    put(w.userFile, { hooks: entries(rows.slice(6)) })
    const s = sys(w)
    expect(await main(['check'], s)).toBe(0)
  })
  it('the user settings are read from the system home, never $HOME', async () => {
    const w = world()
    const fake = temp('kit-hooks-fake-home-')
    put(join(fake, '.claude', 'settings.json'), { hooks: entries(HOOKS) })
    const old = process.env.HOME
    process.env.HOME = fake
    try {
      expect(missingHooks(w.repo, sys(w)).missing).toHaveLength(17)
    } finally {
      process.env.HOME = old
    }
  })
  it('a narrower matcher: named as missing for the tools it leaves out', async () => {
    const w = world(['command-guard'])
    put(w.repoFile, { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node .saen/command-guard.mjs' }] }] } })
    expect(missingHooks(w.repo, sys(w))).toEqual({
      missing: [{ event: 'PreToolUse', matcher: 'Monitor|Write|Edit|MultiEdit|NotebookEdit', script: 'command-guard.mjs', file: REPO_FILE }],
    })
  })
  it('usage: exit 2', async () => {
    const w = world()
    expect(await main([], sys(w))).toBe(2)
    expect(await main(['check', 'x'], sys(w))).toBe(2)
  })
})

describe('DW-2 one list, read by hooks.mjs; missingHooks', () => {
  it('missingHooks(top, system) gives { missing: [{ event, matcher, script, file }] }, a row of HOOKS each', () => {
    const w = world()
    const got = missingHooks(w.repo, sys(w))
    expect(got.missing).toEqual(HOOKS.map((row) => ({
      event: row.event, matcher: row.matcher ?? null, script: row.script, file: row.file === 'user' ? USER_FILE : REPO_FILE,
    })))
  })
  it('the agent lock is asked for in the user settings: its own entry, the watch\'s three and ConfigChange through the launcher', () => {
    const w = world(['agent-lock', 'agent-lock-launch'])
    expect(missingHooks(w.repo, sys(w)).missing).toEqual([
      { event: 'PreToolUse', matcher: 'Bash|Monitor|Edit|Write|MultiEdit|NotebookEdit', script: 'agent-lock.mjs', file: USER_FILE },
      ...['PreToolUse', 'PostToolUse', 'PostToolUseFailure'].map((event) => ({ event, matcher: '*', script: 'agent-lock-launch.mjs', file: USER_FILE })),
      { event: 'ConfigChange', matcher: 'user_settings|project_settings|local_settings', script: 'agent-lock-launch.mjs', file: USER_FILE },
      { event: 'SessionStart', matcher: 'startup|resume', script: 'agent-lock-launch.mjs', file: USER_FILE }, // 1.9.8: the notice
    ])
  })
  it('settings that cannot be read give { why }', () => {
    const w = world()
    put(w.localFile, '{ // a comment\n}')
    expect(Object.keys(missingHooks(w.repo, sys(w)))).toEqual(['why'])
    expect(missingHooks(w.repo, sys(w)).why).toContain('settings.local.json is not plain JSON')
  })
  it('R6: the ask guard\'s entry is asked for in single mode and with no sessions group', () => {
    for (const processJson of [{ layers: ['core', 'guard'], sessions: { mode: 'single' } }, { layers: ['core', 'guard'] }]) {
      const w = world(GUARD, processJson)
      put(w.repoFile, { hooks: entries(rowsOf('repo').filter((row) => row.script !== 'ask-guard.mjs')) })
      put(w.userFile, { hooks: entries(rowsOf('user')) })
      expect(missingHooks(w.repo, sys(w)).missing.map((one) => one.script)).toEqual(['ask-guard.mjs'])
    }
  })
})

describe('DW-3 only the entries of the layers taken', () => {
  it('a core-only repo is asked for the core layer\'s entry alone', async () => {
    const w = world(['brief-warning'], { layers: ['core'] })
    const s = sys(w)
    expect(await main(['check'], s)).toBe(1)
    expect(missingLines(s.lines)).toEqual([['PostToolUse', 'Write|Edit|MultiEdit', 'brief-warning.mjs', REPO_FILE]])
  })
  it('a repo whose lock lists no hook script reads no settings and misses nothing', async () => {
    const w = world([], { layers: ['core'] })
    put(w.userFile, 'not json')
    const s = sys(w)
    expect(await main(['check'], s)).toBe(0)
    expect(s.lines).toEqual(['hooks: all entries present'])
  })
})

describe('DW-4 add', () => {
  const OTHER = { matcher: 'Read', hooks: [{ type: 'command', command: 'echo other' }] }
  const NARROW = { matcher: 'Bash', hooks: [{ type: 'command', command: 'node .saen/command-guard.mjs' }] }
  it('prints the change for each file, asks for yes, then adds only what is missing; the rest is equal as JSON', async () => {
    const w = world()
    const repoOld = { permissions: { allow: ['Bash(ls)'] }, hooks: { PreToolUse: [OTHER, NARROW], Notification: [OTHER] }, model: 'x' }
    const userOld = { theme: 'light', hooks: {} }
    put(w.repoFile, repoOld)
    put(w.userFile, userOld)
    const s = sys(w)
    expect(await main(['add'], s)).toBe(0)
    expect(s.asked).toBe(1)
    const shown = s.shownBeforeAsk.join('\n')
    expect(shown).toContain(`hooks: ${w.repoFile}: add under "hooks"`)
    expect(shown).toContain(`hooks: ${w.userFile}: add under "hooks"`)
    const repoNew = json(w.repoFile)
    const userNew = json(w.userFile)
    for (const key of ['permissions', 'model']) expect(repoNew[key]).toEqual(repoOld[key])
    expect(Object.keys(repoNew)).toEqual(['permissions', 'hooks', 'model'])
    expect(repoNew.hooks.Notification).toEqual([OTHER])
    expect(repoNew.hooks.PreToolUse.slice(0, 2)).toEqual([OTHER, NARROW])
    expect(repoNew.hooks.PreToolUse[2]).toEqual(entryOf({ ...HOOKS[0], matcher: 'Monitor|Write|Edit|MultiEdit|NotebookEdit' }))
    expect(userNew.theme).toBe('light')
    expect(userNew.hooks).toEqual(entries(rowsOf('user')))
    const after = sys(w)
    expect(await main(['check'], after)).toBe(0)
  })
  it('run twice, the second changes nothing and asks nothing', async () => {
    const w = world()
    expect(await main(['add'], sys(w))).toBe(0)
    const [repoBytes, userBytes] = [bytes(w.repoFile), bytes(w.userFile)]
    const s = sys(w)
    expect(await main(['add'], s)).toBe(0)
    expect(s.asked).toBe(0)
    expect(s.lines).toEqual(['hooks: all entries present; nothing to add'])
    expect(bytes(w.repoFile).equals(repoBytes)).toBe(true)
    expect(bytes(w.userFile).equals(userBytes)).toBe(true)
  })
})

describe('DW-5 the copy before a write', () => {
  it('the old file is copied to the state folder with mode 0600, and its path printed', async () => {
    const w = world(['brief-warning'], { layers: ['core'] })
    put(w.repoFile, { model: 'x' })
    const old = bytes(w.repoFile)
    const s = sys(w)
    expect(await main(['add'], s)).toBe(0)
    const copies = readdirSync(join(state, 'settings-copies'))
    expect(copies).toHaveLength(1)
    const copy = join(state, 'settings-copies', copies[0])
    expect(readFileSync(copy).equals(old)).toBe(true)
    expect(lstatSync(copy).mode & 0o777).toBe(0o600)
    expect(s.lines).toContain(`hooks: copy of ${w.repoFile}: ${copy}`)
  })
  it('a file that did not exist has no copy, and the line says so', async () => {
    const w = world(['agent-lock'])
    const s = sys(w)
    expect(await main(['add'], s)).toBe(0)
    expect(s.lines).toContain(`hooks: ${w.userFile} did not exist; no copy`)
    expect(existsSync(join(state, 'settings-copies'))).toBe(false)
  })
  it('when the copy cannot be made, nothing is written', async () => {
    for (const make of [
      () => { mkdirSync(state, { mode: 0o755 }); chmodSync(state, 0o755) }, // a looser mode than 0700
      () => { process.env.SAEN_STATE_DIR = 'relative/state' },
      () => { writeFileSync(state, 'a file, not a folder') },
    ]) {
      state = join(temp('kit-hooks-state-'), 'state')
      process.env.SAEN_STATE_DIR = state
      make()
      const w = world(['brief-warning'], { layers: ['core'] })
      put(w.repoFile, { model: 'x' })
      const old = bytes(w.repoFile)
      const s = sys(w)
      expect(await main(['add'], s)).toBe(1)
      expect(s.lines.at(-1)).toMatch(/^hooks: refused: the copy of .* could not be made.*; nothing written$/)
      expect(bytes(w.repoFile).equals(old)).toBe(true)
    }
  })
  it('120.1 DW-4 (A-M5): a state folder looser than 700 names its remedy, still followed by ; nothing written', async () => {
    state = join(temp('kit-hooks-state-'), 'state')
    process.env.SAEN_STATE_DIR = state
    mkdirSync(state, { mode: 0o755 })
    chmodSync(state, 0o755)
    const w = world(['brief-warning'], { layers: ['core'] })
    put(w.repoFile, { model: 'x' })
    const old = bytes(w.repoFile)
    const s = sys(w)
    expect(await main(['add'], s)).toBe(1)
    expect(s.lines.at(-1)).toBe(`hooks: refused: the copy of ${w.repoFile} could not be made (${state} has a looser mode than 700: chmod 700 '${state}'); nothing written`)
    expect(bytes(w.repoFile).equals(old)).toBe(true)
  })
})

describe('DW-6 refusals: exit 1, nothing written', () => {
  /** Runs add and checks that it refused with nothing written; returns the system. */
  async function refused(w, over, pattern) {
    const before = [bytes(w.repoFile), bytes(w.userFile), bytes(w.localFile)]
    const s = sys(w, over)
    expect(await main(['add'], s)).toBe(1)
    expect(s.lines.at(-1)).toMatch(pattern)
    expect(s.lines.at(-1)).toMatch(/; nothing written$/)
    expect([bytes(w.repoFile), bytes(w.userFile), bytes(w.localFile)]).toEqual(before)
    expect(existsSync(join(state, 'settings-copies'))).toBe(false)
    return s
  }
  it('any answer but yes', async () => {
    for (const answer of ['no', 'YES', 'y', '', 'yes please']) {
      const w = world()
      const s = await refused(w, { answer }, /the answer was not yes/)
      expect(s.asked).toBe(1)
    }
  })
  it('no terminal', async () => {
    const s = await refused(world(), { terminal: () => false }, /needs a terminal/)
    expect(s.asked).toBe(0)
  })
  it('inside a Claude Code session: CLAUDECODE or CLAUDE_CODE_SESSION_ID set', async () => {
    for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID']) {
      const s = await refused(world(), { env: (key) => (key === name ? '1' : undefined) }, /not a Claude Code session/)
      expect(s.asked).toBe(0)
    }
  })
  it('a settings file that is not JSON: the entries are printed to add by hand', async () => {
    const w = world(['brief-warning'], { layers: ['core'] })
    put(w.repoFile, '{\n  // a comment\n  "model": "x"\n}\n')
    const s = await refused(w, {}, /is not plain JSON/)
    expect(s.lines).toContain(`hooks: add these entries to ${w.repoFile} by hand, under "hooks":`)
    expect(s.lines).toContain(`  PostToolUse: ${JSON.stringify(entryOf(HOOKS.find((row) => row.script === 'brief-warning.mjs')))}`)
    expect(s.asked).toBe(0)
  })
  it('a settings file that is not an object', async () => {
    const w = world()
    put(w.userFile, '[]')
    await refused(w, {}, /is not a JSON object/)
  })
  it('a settings file that is a link', async () => {
    const w = world(['brief-warning'], { layers: ['core'] })
    const real = join(temp('kit-hooks-real-'), 'settings.json')
    put(real, { model: 'x' })
    mkdirSync(join(w.repo, '.claude'))
    symlinkSync(real, w.repoFile)
    const old = bytes(real)
    await refused(w, {}, /is a link/)
    expect(bytes(real).equals(old)).toBe(true)
    expect(lstatSync(w.repoFile).isSymbolicLink()).toBe(true)
  })
  it('another user\'s settings file', async () => {
    const w = world(['brief-warning'], { layers: ['core'] })
    put(w.repoFile, { model: 'x' })
    await refused(w, { uid: SYSTEM.uid + 1 }, /belongs to another user/)
  })
  it('a settings file whose hooks has another shape', async () => {
    for (const hooks of [[], 'x', { PreToolUse: {} }, { PreToolUse: 'x' }]) {
      const w = world()
      put(w.repoFile, { hooks })
      await refused(w, {}, /its hooks is not an object of lists/)
    }
  })
})

describe('DW-7 the write', () => {
  it('is a temporary file renamed over the old one, with the old mode kept', async () => {
    const w = world(['brief-warning'], { layers: ['core'] })
    put(w.repoFile, { model: 'x' })
    chmodSync(w.repoFile, 0o640)
    const inode = lstatSync(w.repoFile).ino
    expect(await main(['add'], sys(w))).toBe(0)
    const after = lstatSync(w.repoFile)
    expect(after.mode & 0o7777).toBe(0o640)
    expect(after.ino).not.toBe(inode) // a new file took the old one's name
    expect(readdirSync(join(w.repo, '.claude'))).toEqual(['settings.json'])
  })
  it('is refused when the file changed after it was shown', async () => {
    const w = world(['brief-warning'], { layers: ['core'] })
    put(w.repoFile, { model: 'x' })
    const theirs = '{ "model": "changed meanwhile" }\n'
    const s = sys(w, { answer: () => { writeFileSync(w.repoFile, theirs); return 'yes' } })
    expect(await main(['add'], s)).toBe(1)
    expect(s.lines.at(-1)).toBe(`hooks: refused: ${w.repoFile} changed after it was shown; nothing written`)
    expect(readFileSync(w.repoFile, 'utf8')).toBe(theirs)
    expect(existsSync(join(state, 'settings-copies'))).toBe(false)
  })
  it('a file that appeared after it was shown is refused too', async () => {
    const w = world(['brief-warning'], { layers: ['core'] })
    const s = sys(w, { answer: () => { put(w.repoFile, { model: 'new' }); return 'yes' } })
    expect(await main(['add'], s)).toBe(1)
    expect(json(w.repoFile)).toEqual({ model: 'new' })
  })
})

// ── the real SYSTEM.ask, through a pseudo terminal ───────────────────────────

const HAS_SCRIPT = spawnSync('script', ['--version'], { encoding: 'utf8' }).status === 0
const PROBE = `import { SYSTEM } from ${JSON.stringify(pathToFileURL(join(__dirname, '..', '..', 'kit', 'core', '.saen', 'hooks.mjs')).href)}
const answer = await SYSTEM.ask('add them? ')
process.stdout.write('GOT ' + JSON.stringify(answer) + '\\n')
`
const quote = (text) => `'${text.replace(/'/g, "'\\''")}'`

describe('SYSTEM.ask in a real terminal', () => {
  // util-linux `script` gives the probe a pseudo terminal; where it is absent (macOS has a BSD script with other
  // arguments), this case cannot drive a terminal and is skipped.
  it.skipIf(!HAS_SCRIPT)('gives the typed answer, not an empty one (util-linux script is needed for a terminal)', async () => {
    const dir = temp('kit-hooks-tty-')
    const probe = join(dir, 'ask-probe.mjs')
    writeFileSync(probe, PROBE)
    const child = spawn('script', ['-qec', `${quote(process.execPath)} ${quote(probe)}`, '/dev/null'], {
      cwd: dir, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, TERM: 'dumb' },
    })
    let out = ''
    let closed = false
    const ended = new Promise((done) => child.on('close', () => { closed = true; done() }))
    const timer = setTimeout(() => child.kill('SIGKILL'), 20_000)
    child.stdout.on('data', (chunk) => { out += chunk })
    const until = (text) => new Promise((done) => {
      const look = () => (out.includes(text) || closed ? done() : setTimeout(look, 50))
      look()
    })
    await until('add them? ')
    child.stdin.write('yes\r')
    await until('GOT ')
    child.stdin.end()
    await ended
    clearTimeout(timer)
    expect(out).toContain('GOT "yes"')
  }, 30_000)
})

describe('the watch\'s launcher (the P8 fix of 1.9.7)', () => {
  it('check counts the launcher missing outside the repo, and notes one that differs', async () => {
    const w = world(GUARD, { layers: ['core', 'guard'] }, { installed: false })
    put(w.repoFile, { hooks: entries(rowsOf('repo')) })
    put(w.userFile, { hooks: entries(rowsOf('user')) })
    const s = sys(w)
    expect(await main(['check'], s)).toBe(1)
    expect(s.lines).toEqual([
      `hooks: missing the watch's launcher ${launcherAt()} (a copy of .saen/agent-lock-launch.mjs, outside the repo)`,
      'hooks: 1 missing; the owner adds them: node .saen/hooks.mjs add, in a terminal',
    ])
    installLauncher()
    writeFileSync(launcherAt(), '// another kit\'s launcher\n')
    const differs = sys(w)
    expect(await main(['check'], differs)).toBe(0)
    expect(differs.lines[0]).toBe(`hooks: the watch's launcher ${launcherAt()} differs from this repo's .saen/agent-lock-launch.mjs; node .saen/hooks.mjs add copies it`)
  })
  it('add writes the launcher first (0600, its folders 0700), shown with its sha256 before the question', async () => {
    const w = world(GUARD, { layers: ['core', 'guard'] }, { installed: false })
    const s = sys(w)
    expect(await main(['add'], s)).toBe(0)
    expect(s.shownBeforeAsk[0]).toMatch(new RegExp(`^hooks: write the watch's launcher ${launcherAt().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: a copy of \\.saen/agent-lock-launch\\.mjs \\(sha256 [0-9a-f]{64}\\)$`))
    expect(readFileSync(launcherAt())).toEqual(readFileSync(LAUNCH_SOURCE))
    expect(lstatSync(launcherAt()).mode & 0o777).toBe(0o600)
    expect(lstatSync(join(launcherAt(), '..')).mode & 0o777).toBe(0o700)
    expect(s.lines.indexOf(`hooks: wrote ${launcherAt()}`)).toBeLessThan(s.lines.indexOf(`hooks: wrote ${w.userFile}`))
  })
  it('an older kit\'s watch entries (they run the repo\'s own agent-lock.mjs) are replaced, not kept beside the launcher\'s', async () => {
    const w = world()
    const old = { matcher: '*', hooks: [{ type: 'command', command: OLD_WATCH, timeout: 10, onFailure: 'block' }] }
    const lockRow = HOOKS.find((row) => row.script === 'agent-lock.mjs')
    put(w.repoFile, { hooks: entries(rowsOf('repo')) })
    put(w.userFile, { hooks: { PreToolUse: [entryOf(lockRow), old], PostToolUse: [old], PostToolUseFailure: [old] } })
    const s = sys(w)
    expect(await main(['check'], s)).toBe(1)
    expect(missingLines(s.lines).map((one) => [one[0], one[2]])).toEqual([['PreToolUse', 'agent-lock-launch.mjs'], ['PostToolUse', 'agent-lock-launch.mjs'], ['PostToolUseFailure', 'agent-lock-launch.mjs'], ['ConfigChange', 'agent-lock-launch.mjs'], ['SessionStart', 'agent-lock-launch.mjs']])
    expect(await main(['add'], sys(w))).toBe(0)
    expect(json(w.userFile).hooks).toEqual(entries(rowsOf('user')))
    expect(JSON.stringify(json(w.userFile))).not.toContain('agent-lock.mjs\\" watch')
    // the old entry beside the new one (added by hand): one to replace
    put(w.userFile, { hooks: { ...entries(rowsOf('user')), PostToolUse: [...entries(rowsOf('user')).PostToolUse, old] } })
    const again = sys(w)
    expect(await main(['check'], again)).toBe(1)
    expect(again.lines).toContain("hooks: replace the old watch entry of PostToolUse in ~/.claude/settings.json: it runs the repo's own .saen/agent-lock.mjs")
    expect(await main(['add'], sys(w))).toBe(0)
    expect(json(w.userFile).hooks).toEqual(entries(rowsOf('user')))
  })
})

describe('the user-level watch entries in a repo on an older kit (final review H1)', () => {
  // An older agent lock has no `watch`: run with it, it refuses after every call. The stub stands in for it.
  const OLD_LOCK = "process.stderr.write('agent-lock: the hook input is not one this lock can check, so the call is refused.\\n'); process.exit(2)\n"
  const run = (repo, row) => spawnSync('sh', ['-c', entryOf(row).hooks[0].command], {
    cwd: repo, env: { ...process.env, CLAUDE_PROJECT_DIR: repo }, input: '{"hook_event_name":"PostToolUse"}', encoding: 'utf8',
  })
  const watchRows = HOOKS.filter((row) => row.args === 'watch')

  it('each watch entry does nothing, quietly, where .saen/lock-sync.mjs is absent; it runs the lock where it is there', () => {
    expect(watchRows.map((row) => row.event)).toEqual(['PreToolUse', 'PostToolUse', 'PostToolUseFailure'])
    const repo = temp('kit-hooks-old-')
    put(join(repo, '.saen', 'agent-lock.mjs'), OLD_LOCK)
    // 1.9.7: the entries run the owner's launcher; with none there they refuse in a repo with the lock, and nowhere else
    const none = run(repo, watchRows[1])
    expect([none.status, none.stderr]).toEqual([2, 'agent-lock: no launcher: run node .saen/hooks.mjs add\n'])
    expect(run(temp('kit-hooks-plain-'), watchRows[1]).status).toBe(0)
    installLauncher()
    for (const row of watchRows) expect([row.event, run(repo, row).status, run(repo, row).stdout, run(repo, row).stderr]).toEqual([row.event, 0, '', ''])
    put(join(repo, '.saen', 'lock-sync.mjs'), '')
    for (const row of watchRows) expect([row.event, run(repo, row).status]).toEqual([row.event, 2])
    // the lock's own entry is unchanged: it never needed the watch
    const own = HOOKS.find((row) => row.script === 'agent-lock.mjs' && row.args === undefined)
    expect(entryOf(own).hooks[0].command).not.toContain('lock-sync.mjs')
  })
})

describe('story 119.18 DW-2: the session notice row (user-level SessionStart, the launcher with notice)', () => {
  const RULES = join(__dirname, '..', '..', 'kit', 'core', '.saen', 'watchman-rules.mjs')
  const ROW_FILE = join(__dirname, '..', '..', 'kit', 'core', '.saen', 'session-notice-row.mjs')
  const notice = () => HOOKS.find((row) => row.event === 'SessionStart' && row.script === 'agent-lock-launch.mjs')
  /** The notice entry's command, run as Claude Code runs it: `sh -c`, the hook input on stdin, a fixture home. */
  const runNotice = (cwd, home) => spawnSync('sh', ['-c', entryOf(notice()).hooks[0].command], {
    cwd, env: { PATH: process.env.PATH, HOME: home, SAEN_STATE_DIR: process.env.SAEN_STATE_DIR }, input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', cwd }), encoding: 'utf8', timeout: 20_000,
  })

  it('HOOKS takes the row of session-notice-row.mjs: matcher startup|resume, the user file, the command ending `notice 2>/dev/null || exit 0`', async () => {
    const { NOTICE_ROWS } = await import(pathToFileURL(ROW_FILE).href)
    expect(NOTICE_ROWS).toHaveLength(1)
    expect(notice()).toBe(NOTICE_ROWS[0])
    expect(notice()).toMatchObject({ matcher: 'startup|resume', layer: 'guard', file: 'user', timeout: 10 })
    const command = entryOf(notice()).hooks[0].command
    expect(command.endsWith('agent-lock-launch.mjs" notice 2>/dev/null || exit 0')).toBe(true)
    expect(command).toContain('"${SAEN_STATE_DIR:-$HOME/.saen-kit}/guard/.saen/agent-lock-launch.mjs"') // the state folder's copy, never the repo's
    expect(command).not.toContain('exec ') // the shell keeps the last word on the exit
    expect(entryOf(notice()).hooks[0]).not.toHaveProperty('onFailure')
    const text = readFileSync(RULES, 'utf8')
    expect(text.match(/session-notice-row\.mjs'/g)).toHaveLength(1) // one import
    expect(text.match(/\.\.\.NOTICE_ROWS/g)).toHaveLength(1) // one spread
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40960)
  })

  it('check names the row while it is missing; add adds it beside the watch entries; then all present', async () => {
    const w = world(['agent-lock', 'agent-lock-launch'])
    put(w.userFile, { hooks: entries(rowsOf('user').filter((row) => row !== notice())) })
    const s = sys(w)
    expect(await main(['check'], s)).toBe(1)
    expect(s.lines).toContain('hooks: missing SessionStart, matcher startup|resume, .saen/agent-lock-launch.mjs, in ~/.claude/settings.json')
    expect(missingLines(s.lines)).toHaveLength(1)
    expect(await main(['add'], sys(w))).toBe(0)
    expect(json(w.userFile).hooks.SessionStart).toEqual([entryOf(notice())])
    const after = sys(w)
    expect(await main(['check'], after)).toBe(0)
    expect(after.lines).toEqual(['hooks: all entries present'])
  })

  it('the entry runs the state folder\'s launcher: the notice in the home folder, nothing in a kit repo; exit 0 both', () => {
    installLauncher()
    const home = temp('kit-hooks-notice-home-')
    const inHome = runNotice(home, home)
    expect([inHome.status, inHome.stderr]).toEqual([0, ''])
    expect(inHome.stdout).toMatch(/^process kit: not loaded here \(.+ has no \.saen\/process\.json up its tree\): no guards, no sl- agents, no token log; open the session in the epic's worktree\n$/)
    const w = world()
    const inRepo = runNotice(w.repo, home)
    expect([inRepo.status, inRepo.stdout, inRepo.stderr]).toEqual([0, '', ''])
  })

  it('B-8: a 1.9.7 launcher copy in the state folder (it answers notice with "bad arguments", exit 2): the session starts, nothing printed', () => {
    mkdirSync(join(launcherAt(), '..'), { recursive: true, mode: 0o700 })
    // the 1.9.7 launcher's answer to a mode it does not know (its main: fail('bad arguments'), exit 2)
    writeFileSync(launcherAt(), "process.stderr.write('agent-lock: the launcher of the judge-file watch failed (bad arguments); the call is refused\\n', () => process.exit(2))\n", { mode: 0o600 })
    const home = temp('kit-hooks-notice-old-')
    const ran = runNotice(home, home)
    expect([ran.status, ran.stdout, ran.stderr]).toEqual([0, '', ''])
    // no launcher copy at all: the same
    rmSync(launcherAt())
    const none = runNotice(home, home)
    expect([none.status, none.stdout, none.stderr]).toEqual([0, '', ''])
  })
})
