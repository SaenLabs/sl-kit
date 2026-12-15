import { describe, it, expect, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setCommand, SET_KEYS } from '../../src/commands/process.mjs'
import { BIN, cleanup, scratch } from '../fixtures/cli/helpers.mjs'

// Story 112.5: `saenlabs-kit set <key> <json value>`, the owner's one way to change an allowed setting in
// .saen/process.json. Every repo and state folder here is a mkdtempSync folder; the command gets its terminal, its
// answer, the environment, the git user and the state folder from the test (deps), so nothing of this computer's
// is read or written.

afterEach(cleanup)

const PROCESS_JSON = '.saen/process.json'
const BASE = { schemaVersion: 1, layers: ['core'], watchman: { enabled: false, everyMin: 10 }, other: { keep: [1, 2] } }

function repoWith(text = `${JSON.stringify(BASE, null, 2)}\n`) {
  const repo = scratch('saenlabs-kit-set-repo-')
  mkdirSync(join(repo, '.saen'))
  writeFileSync(join(repo, PROCESS_JSON), text)
  return repo
}

const readSettings = (repo) => readFileSync(join(repo, PROCESS_JSON), 'utf8')

async function set(repo, argv, opts = {}) {
  const { answer = 'yes', env = {}, terminal = true, user = 'Owner Name', onAsk } = opts
  const state = opts.state ?? scratch('saenlabs-kit-set-state-')
  const lines = []
  const asked = []
  const code = await setCommand(argv, {
    cwd: repo,
    out: (l) => lines.push(l),
    env: (name) => env[name],
    terminal: () => terminal,
    ask: async (prompt) => {
      asked.push(prompt)
      if (onAsk) onAsk()
      return answer
    },
    user: () => user,
    now: Date.parse('2026-12-15T12:00:00.000Z'),
    stateSystem: { stateDir: () => state, home: () => state, uid: process.getuid() },
  })
  return { code, lines, text: lines.join('\n'), asked, state }
}

const logLines = (state) =>
  readFileSync(join(state, 'settings-changes.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))

// ---- DW-1 -------------------------------------------------------------------
describe('set: only the owner in a terminal (DW-1)', () => {
  it.each(['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID'])('refused inside a Claude Code session (%s set), exit 1', async (name) => {
    const repo = repoWith()
    const before = readSettings(repo)
    const r = await set(repo, ['watchman.everyMin', '15'], { env: { [name]: '1' } })
    expect(r.code).toBe(1)
    expect(r.text).toMatch(/refused: set is for the owner in a terminal, not a Claude Code session; nothing written/)
    expect(r.asked).toEqual([])
    expect(readSettings(repo)).toBe(before)
    expect(readdirSync(r.state)).toEqual([])
  })

  it('refused when stdin or stdout is not a terminal, exit 1', async () => {
    const repo = repoWith()
    const before = readSettings(repo)
    const r = await set(repo, ['watchman.everyMin', '15'], { terminal: false })
    expect(r.code).toBe(1)
    expect(r.text).toMatch(/refused: set needs a terminal to ask the owner; nothing written/)
    expect(r.asked).toEqual([])
    expect(readSettings(repo)).toBe(before)
  })

  it('the bin refuses with piped stdio, and refuses a session even then; nothing written', () => {
    const repo = repoWith()
    const before = readSettings(repo)
    const env = { ...process.env, SAEN_STATE_DIR: scratch('saenlabs-kit-set-state-') }
    delete env.CLAUDECODE
    delete env.CLAUDE_CODE_SESSION_ID
    const piped = spawnSync(process.execPath, [BIN, 'set', 'watchman.everyMin', '15'], { cwd: repo, env, encoding: 'utf8', input: 'yes\n' })
    expect(piped.status).toBe(1)
    expect(piped.stdout).toMatch(/set needs a terminal/)
    const session = spawnSync(process.execPath, [BIN, 'set', 'watchman.everyMin', '15'], {
      cwd: repo, env: { ...env, CLAUDECODE: '1' }, encoding: 'utf8', input: 'yes\n',
    })
    expect(session.status).toBe(1)
    expect(session.stdout).toMatch(/not a Claude Code session/)
    expect(readSettings(repo)).toBe(before)
  })

  it('a --yes flag does not exist: three arguments are a usage error, exit 2', async () => {
    const repo = repoWith()
    const r = await set(repo, ['watchman.everyMin', '15', '--yes'])
    expect(r.code).toBe(2)
    expect(r.asked).toEqual([])
    expect(readSettings(repo)).toBe(`${JSON.stringify(BASE, null, 2)}\n`)
  })
})

// ---- DW-2 -------------------------------------------------------------------
describe('set: one line, then a typed yes (DW-2)', () => {
  it('shows <key>: <old> -> <new> and asks for yes', async () => {
    const repo = repoWith()
    const r = await set(repo, ['watchman.everyMin', '15'])
    expect(r.code).toBe(0)
    expect(r.lines).toContainEqual(expect.stringContaining('watchman.everyMin: 10 -> 15'))
    expect(r.asked).toEqual(['set: type yes to write this change: '])
    expect(JSON.parse(readSettings(repo)).watchman.everyMin).toBe(15)
  })

  it('shows (not set) for a key the file does not hold', async () => {
    const repo = repoWith()
    const r = await set(repo, ['watchman.fix', '"off"'])
    expect(r.code).toBe(0)
    expect(r.lines).toContainEqual(expect.stringContaining('watchman.fix: (not set) -> "off"'))
  })

  it.each(['no', '', 'YES', 'y', 'yes please'])('the answer %j writes nothing, exit 1', async (answer) => {
    const repo = repoWith()
    const before = readSettings(repo)
    const r = await set(repo, ['watchman.everyMin', '15'], { answer })
    expect(r.code).toBe(1)
    expect(r.text).toMatch(/refused: the answer was not yes; nothing written/)
    expect(readSettings(repo)).toBe(before)
    expect(readdirSync(r.state)).toEqual([])
  })
})

// ---- DW-3 -------------------------------------------------------------------
describe('set: the allow-list and the settings check (DW-3)', () => {
  it('the allow-list is exactly the five keys', () => {
    expect([...SET_KEYS]).toEqual([
      'watchman.enabled', 'watchman.everyMin', 'watchman.fix', 'watchman.sessionIdleMinutes', 'checks.batch',
    ])
  })

  const CASES = [
    ['watchman.enabled', 'true', true, '"true"'],
    ['watchman.everyMin', '30', 30, '0'],
    ['watchman.fix', '"all"', 'all', '"maybe"'],
    ['watchman.sessionIdleMinutes', '45', 45, '1'],
    ['checks.batch', 'false', false, '"yes"'],
  ]

  it.each(CASES)('%s takes %s and writes only that key', async (key, good, parsed) => {
    const repo = repoWith()
    const r = await set(repo, [key, good])
    expect(r.code, r.text).toBe(0)
    const [group, leaf] = key.split('.')
    const want = structuredClone(BASE)
    want[group] = { ...(want[group] ?? {}), [leaf]: parsed }
    expect(JSON.parse(readSettings(repo))).toEqual(want)
  })

  it.each(CASES)('%s refuses a value the settings check refuses, naming the key', async (key, _good, _parsed, bad) => {
    const repo = repoWith()
    const before = readSettings(repo)
    const r = await set(repo, [key, bad])
    expect(r.code).toBe(1)
    expect(r.text).toContain(`refused: ${key}: ${bad} fails the kit's settings check`)
    expect(r.asked).toEqual([])
    expect(readSettings(repo)).toBe(before)
  })

  it.each(['__proto__.x', 'constructor', 'watchman.enabled.x', 'watchman', 'Watchman.enabled', ' watchman.fix',
    'optIn.runLedger', 'checks.pr', '--yes'])('the key %j is not on the list: refused', async (key) => {
    const repo = repoWith()
    const before = readSettings(repo)
    const r = await set(repo, [key, 'true'])
    expect(r.code).toBe(1)
    expect(r.text).toContain('is not a key set can change')
    expect(r.asked).toEqual([])
    expect(readSettings(repo)).toBe(before)
  })

  it('a value that is not JSON is refused naming the key', async () => {
    const repo = repoWith()
    const r = await set(repo, ['watchman.fix', 'off'])
    expect(r.code).toBe(1)
    expect(r.text).toContain('refused: watchman.fix: the value off is not JSON')
  })
})

// ---- DW-4 -------------------------------------------------------------------
describe('set: that key only, checked again, renamed, a copy kept (DW-4)', () => {
  it.each([['four spaces', 4], ['a tab', '\t']])('keeps the file indent (%s) and every other key', async (_n, indent) => {
    const text = `${JSON.stringify(BASE, null, indent)}\n`
    const repo = repoWith(text)
    const r = await set(repo, ['watchman.enabled', 'true'])
    expect(r.code, r.text).toBe(0)
    const want = structuredClone(BASE)
    want.watchman.enabled = true
    expect(readSettings(repo)).toBe(`${JSON.stringify(want, null, indent)}\n`)
  })

  it('refuses when the file changed after it was shown (two runs at once)', async () => {
    const repo = repoWith()
    const other = `${JSON.stringify({ ...BASE, schemaVersion: 1, watchman: { enabled: true } }, null, 2)}\n`
    const r = await set(repo, ['watchman.everyMin', '15'], { onAsk: () => writeFileSync(join(repo, PROCESS_JSON), other) })
    expect(r.code).toBe(1)
    expect(r.text).toContain('refused: .saen/process.json changed after it was shown; nothing written')
    expect(readSettings(repo)).toBe(other)
    expect(readdirSync(r.state)).toEqual([])
  })

  it('keeps a copy of the old file in the state folder, keeps the mode and leaves no temporary file', async () => {
    const repo = repoWith()
    chmodSync(join(repo, PROCESS_JSON), 0o640)
    const before = readFileSync(join(repo, PROCESS_JSON))
    const r = await set(repo, ['watchman.everyMin', '15'])
    expect(r.code, r.text).toBe(0)
    const copies = readdirSync(join(r.state, 'settings-copies'))
    expect(copies).toHaveLength(1)
    expect(copies[0]).toMatch(/^20261215T120000000Z-process-[0-9a-f]{8}\.json$/)
    expect(readFileSync(join(r.state, 'settings-copies', copies[0])).equals(before)).toBe(true)
    expect(statSync(join(repo, PROCESS_JSON)).mode & 0o777).toBe(0o640)
    expect(readdirSync(join(repo, '.saen'))).toEqual(['process.json'])
  })

  it('the same value again changes nothing and asks nothing', async () => {
    const repo = repoWith()
    const before = readSettings(repo)
    const r = await set(repo, ['watchman.everyMin', '10'])
    expect(r.code).toBe(0)
    expect(r.asked).toEqual([])
    expect(readSettings(repo)).toBe(before)
  })
})

// ---- DW-5 -------------------------------------------------------------------
describe('set: every change is logged (DW-5)', () => {
  it('appends one line { time, user, key, old, new } per change', async () => {
    const repo = repoWith()
    const state = scratch('saenlabs-kit-set-state-')
    expect((await set(repo, ['watchman.everyMin', '15'], { state })).code).toBe(0)
    expect((await set(repo, ['watchman.fix', '"off"'], { state, user: 'Second Person' })).code).toBe(0)
    expect(logLines(state)).toEqual([
      { time: '2026-12-15T12:00:00.000Z', user: 'Owner Name', key: 'watchman.everyMin', old: 10, new: 15 },
      { time: '2026-12-15T12:00:00.000Z', user: 'Second Person', key: 'watchman.fix', old: null, new: 'off' },
    ])
  })

  it('no git user.name: refused, nothing written', async () => {
    const repo = repoWith()
    const before = readSettings(repo)
    const r = await set(repo, ['watchman.everyMin', '15'], { user: '' })
    expect(r.code).toBe(1)
    expect(r.text).toContain('git user.name is not set')
    expect(readSettings(repo)).toBe(before)
  })

  it('a change that cannot be logged is not made', async () => {
    const repo = repoWith()
    const state = scratch('saenlabs-kit-set-state-')
    mkdirSync(join(state, 'settings-changes.jsonl')) // a folder where the log file goes
    const before = readSettings(repo)
    const r = await set(repo, ['watchman.everyMin', '15'], { state })
    expect(r.code).toBe(1)
    expect(r.text).toContain('the change could not be logged')
    expect(readSettings(repo)).toBe(before)
    expect(readdirSync(join(repo, '.saen'))).toEqual(['process.json'])
  })

  it('a state folder that cannot be used is refused before the question', async () => {
    const repo = repoWith()
    const state = scratch('saenlabs-kit-set-state-')
    chmodSync(state, 0o755)
    const r = await set(repo, ['watchman.everyMin', '15'], { state })
    expect(r.code).toBe(1)
    expect(r.text).toContain('the state folder cannot be used')
    expect(r.asked).toEqual([])
  })
})

// ---- DW-6 -------------------------------------------------------------------
describe('set: a file it will not touch (DW-6)', () => {
  it('a process.json that is a link is refused', async () => {
    const outside = scratch('saenlabs-kit-set-outside-')
    writeFileSync(join(outside, 'p.json'), `${JSON.stringify(BASE, null, 2)}\n`)
    const repo = scratch('saenlabs-kit-set-repo-')
    mkdirSync(join(repo, '.saen'))
    symlinkSync(join(outside, 'p.json'), join(repo, PROCESS_JSON))
    const r = await set(repo, ['watchman.everyMin', '15'])
    expect(r.code).toBe(1)
    expect(r.text).toContain('refused: .saen/process.json is a symbolic link; nothing written')
    expect(lstatSync(join(repo, PROCESS_JSON)).isSymbolicLink()).toBe(true)
    expect(JSON.parse(readFileSync(join(outside, 'p.json'), 'utf8'))).toEqual(BASE)
  })

  it('a .saen folder that is a link is refused', async () => {
    const outside = scratch('saenlabs-kit-set-outside-')
    writeFileSync(join(outside, 'process.json'), `${JSON.stringify(BASE, null, 2)}\n`)
    const repo = scratch('saenlabs-kit-set-repo-')
    symlinkSync(outside, join(repo, '.saen'))
    const r = await set(repo, ['watchman.everyMin', '15'])
    expect(r.code).toBe(1)
    expect(r.text).toContain('.saen is a link')
  })

  it.each([['not JSON', '{ "watchman": '], ['a list', '[1, 2]\n']])('a process.json that is %s is refused', async (_n, text) => {
    const repo = repoWith(text)
    const r = await set(repo, ['watchman.everyMin', '15'])
    expect(r.code).toBe(1)
    expect(r.text).toMatch(/refused: \.saen\/process\.json is not (JSON|a JSON object); nothing written/)
    expect(readSettings(repo)).toBe(text)
  })

  it('a process.json over 1 MiB is refused', async () => {
    const big = `${JSON.stringify({ ...BASE, pad: 'x'.repeat(1024 * 1024) })}\n`
    const repo = repoWith(big)
    const r = await set(repo, ['watchman.everyMin', '15'])
    expect(r.code).toBe(1)
    expect(r.text).toContain('refused: .saen/process.json is over 1 MiB')
  })

  it('no repo found is refused', async () => {
    const empty = scratch('saenlabs-kit-set-empty-')
    const r = await set(empty, ['watchman.everyMin', '15'])
    expect(r.code).toBe(1)
    expect(r.text).toContain('refused: no repo found')
    expect(readdirSync(empty)).toEqual([])
  })
})
