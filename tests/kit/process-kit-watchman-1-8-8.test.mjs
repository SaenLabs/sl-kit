/**
 * process-kit-watchman-1-8-8.test.mjs — story 112.6: the watchman's early warnings (kit 1.8.8).
 *
 * run-lost, guard-slow, refusal-repeat, owner-only, the reading of the guard record files (DW-5), the settings advice
 * line for watchman.enabled (DW-6), hooks-missing through the hooks.mjs survey (DW-7) and the silenced
 * drift-commands-empty (DW-8). A fake system, a fresh state folder per test; the guard records are written here in the
 * shape of guard-records.mjs (story 112.1).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const NOW = Date.parse('2026-12-15T10:00:00Z')
const MIN = 60_000
const ME = 4242
const L1 = '11111111-1111-4111-8111-111111111111'
const L2 = '22222222-2222-4222-8222-222222222222'

const scratch = []
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
const temp = (prefix) => { const d = realpathSync(mkdtempSync(join(tmpdir(), prefix))); scratch.push(d); return d }

let W, C, A
beforeAll(async () => {
  const load = (name) => import(pathToFileURL(join(CORE, name)).href)
  ;[W, C, A] = await Promise.all([load('watchman.mjs'), load('watchman-checks.mjs'), load('settings-advice.mjs')])
})

const lease = (id, extra = {}) => ({ id, pid: 900, bootId: 'old-boot', start: 's900', class: 'builder', what: 'tests', since: NOW - 5 * MIN, repo: 'app', worktree: '/work/112-kit-1.8.8', cpu: { min: 1, max: 4, grant: 2 }, mem: { min: 1, max: 4, grant: 2 }, ...extra })

function world(o = {}) {
  const state = temp('kit-w188-state-')
  const home = temp('kit-w188-home-')
  const w = { state, home, out: [], err: [], now: NOW }
  const settings = { watchman: { enabled: true, fix: 'off' }, broker: {}, commands: {} }
  w.system = {
    here: () => '/nowhere/copy', platform: 'linux', pid: ME, uid: process.getuid(), cwd: () => '/nowhere/app', home: () => home, stateDir: () => state,
    wall: () => w.now, out: (t) => w.out.push(t), err: (t) => w.err.push(t),
    identity: (pid) => (pid === ME ? { is: 'running', pid, bootId: 'new-boot', start: `s${pid}` } : { is: 'gone' }),
    exists: () => true, lstat: (p) => { try { return statSync(p) } catch { return undefined } }, unlink: (p) => rmSync(p),
    settings: () => ({ ok: true, settings }), git: () => ({ ok: false, text: '' }), node: () => ({ status: 0 }),
    module: () => Promise.resolve(null), memory: () => ({ total: 1, available: 1 }), disk: () => ({ free: 500, total: 1000 }),
    processes: () => [], tail: () => null, bootMs: () => o.bootMs ?? null, tmpdir: () => o.tmp ?? state,
  }
  w.run = (...args) => W.main(args, w.system)
  w.text = () => w.out.join('')
  w.incidents = () => { try { return readFileSync(join(state, 'incidents', 'app.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] } }
  w.machine = () => { try { return readFileSync(join(state, 'incidents', 'machine.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] } }
  return w
}
const records = (w, name, list, raw = false) => {
  appendFileSync(join(w.state, name), list.map((l) => (raw ? l : JSON.stringify(l))).join('\n') + '\n')
}
const timing = (extra = {}) => ({ time: new Date(NOW).toISOString(), repo: 'app', guard: 'command-guard', part: 'git', ms: 80, limit: 100, verdict: 'ok', ...extra })
const refusal = (min, extra = {}) => ({ time: new Date(NOW + min * MIN).toISOString(), repo: 'app', guard: 'command-guard', key: 'rm-rf', ms: 5, line: 'x', ownerOnly: false, ...extra })
const leaseFile = (w, name, value) => { mkdirSync(join(w.state, 'leases'), { recursive: true, mode: 0o700 }); writeFileSync(join(w.state, 'leases', name), JSON.stringify(value), { mode: 0o600 }) }

describe('DW-1 run-lost', () => {
  it('a dead lease of a batch part from another boot: one lead incident with the run, its epic and the command', async () => {
    const w = world()
    leaseFile(w, `${L1}.json`, lease(L1, { what: 'batch units' }))
    await w.run('pass')
    const lost = w.incidents().filter((l) => l.rule === 'run-lost')
    expect(lost.map((l) => l.level)).toEqual(['lead'])
    expect(lost[0].action).toContain("builder 'batch units'")
    expect(lost[0].action).toContain('epic 112-kit-1.8.8')
    expect(lost[0].action).toContain('node .saen/batch-check.mjs --epic 112-kit-1.8.8')
    expect(lost[0].action).not.toContain('--parts')
  })
  it('the epic is the docs/epics folder of the worktree for its number, not the worktree folder name', async () => {
    const w = world()
    const tree = join(temp('kit-w188-wt-'), '112-int')
    mkdirSync(join(tree, 'docs', 'epics', '112-kit-x'), { recursive: true })
    leaseFile(w, `${L1}.json`, lease(L1, { what: 'batch units', worktree: tree }))
    await w.run('pass')
    const [lost] = w.incidents().filter((l) => l.rule === 'run-lost')
    expect(lost.action).toContain('node .saen/batch-check.mjs --epic 112-kit-x')
  })
  it('a full, a release and a nightly run name their own command', async () => {
    const w = world()
    leaseFile(w, `${L1}.json`, lease(L1, { class: 'final', what: 'run-1' }))
    leaseFile(w, `${L2}.json`, lease(L2, { class: 'nightly', what: 'nightly' }))
    await w.run('pass')
    const actions = w.incidents().filter((l) => l.rule === 'run-lost').map((l) => l.action).join('\n')
    expect(actions).toContain('node .saen/full-check.mjs')
    expect(actions).toContain('node .saen/nightly.mjs run')
  })
  it('a plain builder run, or a dead lease of this boot, is no run-lost', async () => {
    const w = world()
    leaseFile(w, `${L1}.json`, lease(L1))
    leaseFile(w, `${L2}.json`, lease(L2, { what: 'batch units', bootId: 'new-boot' }))
    await w.run('pass')
    expect(w.incidents().filter((l) => l.rule === 'run-lost')).toEqual([])
  })
  it('a part status with start and no end from before this boot is lost; one with an end, or from this boot, is not', () => {
    const tmp = temp('kit-w188-tmp-')
    const folder = join(tmp, 'saen-batch-abc123')
    mkdirSync(folder)
    writeFileSync(join(folder, 'units.status'), 'start 100 1000\n')
    writeFileSync(join(folder, 'lint.status'), 'start 101 1000\nend 0 1010\n')
    writeFileSync(join(folder, 'e2e.status'), 'start 102 1000\n')
    const old = new Date(NOW - 60 * MIN)
    for (const name of ['units.status', 'lint.status']) utimesSync(join(folder, name), old, old)
    const run = (bootMs) => {
      const w = world({ bootMs, tmp })
      const found = []
      C.runLost({ system: w.system, find: (_r, list) => found.push(...list) })
      return found
    }
    const lost = run(NOW - 10 * MIN)
    expect(lost.map((f) => f.subject)).toEqual(['saen-batch-abc123/units.status'])
    expect(lost[0].action).toContain('node .saen/batch-check.mjs --epic <epic folder>')
    expect(lost[0].action).not.toContain('--parts')
    expect(run(NOW - 120 * MIN)).toEqual([])
    expect(run(null)).toEqual([])
  })
})

describe('DW-2 guard-slow', () => {
  it('a line over half its limit opens one lead incident per guard and part, naming the time', async () => {
    const w = world()
    records(w, 'guard-timing.jsonl', [timing({ ms: 51 }), timing({ ms: 70 }), timing({ part: 'node', ms: 60 }), timing({ ms: 50 }), timing({ part: 'fast', ms: 10 })])
    await w.run('pass')
    const slow = w.incidents().filter((l) => l.rule === 'guard-slow')
    expect(slow.map((l) => [l.level, l.subject])).toEqual([['lead', 'command-guard git'], ['lead', 'command-guard node']])
    expect(slow[0].action).toContain('70 ms')
  })
  it('lines already read are not read again; the next pass closes the incident', async () => {
    const w = world()
    records(w, 'guard-timing.jsonl', [timing({ ms: 90 })])
    await w.run('pass')
    await w.run('pass')
    expect(w.incidents().filter((l) => l.rule === 'guard-slow').map((l) => l.state)).toEqual(['open', 'done'])
  })
})

describe('DW-3 refusal-repeat', () => {
  const rule = (w) => w.incidents().filter((l) => l.rule === 'refusal-repeat')
  it('3 within 15 minutes opens an owner incident', async () => {
    const w = world()
    records(w, 'guard-refusals.jsonl', [refusal(0), refusal(7), refusal(15)])
    await w.run('pass')
    expect(rule(w).map((l) => [l.level, l.state, l.subject])).toEqual([['owner', 'open', 'command-guard rm-rf']])
  })
  it('2 times, or 3 spread over 16 minutes, does not', async () => {
    const a = world()
    records(a, 'guard-refusals.jsonl', [refusal(0), refusal(1)])
    await a.run('pass')
    expect(rule(a)).toEqual([])
    const b = world()
    records(b, 'guard-refusals.jsonl', [refusal(0), refusal(8), refusal(16)])
    await b.run('pass')
    expect(rule(b)).toEqual([])
  })
  it('the count carries over passes, and is per repo and per key', async () => {
    const w = world()
    records(w, 'guard-refusals.jsonl', [refusal(0), refusal(1, { repo: 'other' }), refusal(2, { key: 'other-key' })])
    await w.run('pass')
    records(w, 'guard-refusals.jsonl', [refusal(3), refusal(4, { repo: 'other' })])
    await w.run('pass')
    expect(rule(w)).toEqual([])
    records(w, 'guard-refusals.jsonl', [refusal(5)])
    await w.run('pass')
    expect(rule(w)).toHaveLength(1)
  })
  it('a clock that moved back does not matter: only the records\' own times count', async () => {
    const w = world()
    w.now = NOW - 5 * 24 * 60 * MIN
    records(w, 'guard-refusals.jsonl', [refusal(0), refusal(1), refusal(2)])
    await w.run('pass')
    expect(rule(w)).toHaveLength(1)
  })
  it('a key with control and direction characters is shown as escapes', async () => {
    const w = world()
    records(w, 'guard-refusals.jsonl', [refusal(0, { key: 'a\u001b[31m‮b' }), refusal(1, { key: 'a\u001b[31m‮b' }), refusal(2, { key: 'a\u001b[31m‮b' })])
    await w.run('pass')
    const [line] = rule(w)
    expect(line.subject).not.toMatch(/[\u001b‮]/)
  })
  it('a flood of 500 refusals is one open incident', async () => {
    const w = world()
    records(w, 'guard-refusals.jsonl', Array.from({ length: 500 }, (_, i) => refusal(i / 100)))
    await w.run('pass')
    expect(rule(w)).toHaveLength(1)
  })
})

describe('DW-4 owner-only', () => {
  it('a refusal with ownerOnly: true opens an owner incident naming the guard and the key', async () => {
    const w = world()
    records(w, 'guard-refusals.jsonl', [refusal(0, { ownerOnly: true, guard: 'agent-start-guard', key: 'epic-plan' }), refusal(1)])
    await w.run('pass')
    const own = w.incidents().filter((l) => l.rule === 'owner-only')
    expect(own.map((l) => [l.level, l.subject])).toEqual([['owner', 'agent-start-guard epic-plan']])
    expect(own[0].action).toContain('agent-start-guard')
    expect(own[0].action).toContain('epic-plan')
  })
})

describe('DW-5 reading the C1 files', () => {
  it('a missing file is no finding and no error', async () => {
    const w = world()
    expect(await w.run('pass')).toBe(0)
    expect(w.incidents()).toEqual([])
    expect(w.err.join('')).toBe('')
  })
  it('a line that is not JSON is skipped and counted in the pass line', async () => {
    const w = world()
    records(w, 'guard-timing.jsonl', ['not json', JSON.stringify(timing({ ms: 90 })), '[1]', '{"half'], true)
    await w.run('pass')
    expect(w.text()).toContain('guard records: 3 lines skipped')
    expect(w.incidents().filter((l) => l.rule === 'guard-slow')).toHaveLength(1)
  })
  it('only the last 1 MiB of a large file is read', () => {
    const w = world()
    const big = JSON.stringify(timing({ part: 'old', ms: 99 })) + '\n'
    const filler = JSON.stringify(timing({ part: 'x', ms: 1 })) + '\n'
    writeFileSync(join(w.state, 'guard-timing.jsonl'), big.repeat(3) + filler.repeat(Math.ceil(1048576 / filler.length) + 10) + JSON.stringify(timing({ part: 'new', ms: 99 })) + '\n')
    const found = []
    C.guardRecords({ system: w.system, state: w.state, flags: {}, find: (_r, list) => found.push(...list), io: { readJson: (_p, d) => d, ownDir: () => w.state, writeOwn: () => {} } })
    expect(found.map((f) => f.subject)).toEqual(['command-guard new'])
  })
  it('a line still being written waits for the next pass', async () => {
    const w = world()
    appendFileSync(join(w.state, 'guard-timing.jsonl'), JSON.stringify(timing({ ms: 90 })).slice(0, 30))
    await w.run('pass')
    expect(w.incidents()).toEqual([])
    appendFileSync(join(w.state, 'guard-timing.jsonl'), JSON.stringify(timing({ ms: 90 })).slice(30) + '\n')
    await w.run('pass')
    expect(w.incidents().filter((l) => l.rule === 'guard-slow')).toHaveLength(1)
  })
})

describe('DW-6 settings advice', () => {
  const advice = (settings) => {
    const root = temp('kit-w188-advice-')
    mkdirSync(join(root, '.saen'))
    writeFileSync(join(root, '.saen', 'process.json'), JSON.stringify(settings))
    return A.settingsAdvice(root)
  }
  it('prints a line when watchman.enabled is not true: what is not checked and how to turn it on', () => {
    for (const settings of [{}, { watchman: { enabled: false } }, { watchman: {} }]) {
      const line = advice(settings).find((l) => l.startsWith('watchman.enabled'))
      expect(line).toContain('nothing watches')
      expect(line).toContain('"enabled": true')
      expect(line).toContain('node .saen/watchman.mjs install')
    }
  })
  it('is silent when watchman.enabled is true', () => {
    expect(advice({ watchman: { enabled: true } }).some((l) => l.startsWith('watchman.enabled'))).toBe(false)
  })
})

/** A drift run over one real repo folder; the hook survey reads its files. */
async function driftOf({ hooks, user, process: processJson = { layers: ['core', 'guard'] }, settings = {} }) {
  const top = temp('kit-w188-top-')
  const home = temp('kit-w188-uhome-')
  mkdirSync(join(top, '.saen')), mkdirSync(join(top, '.claude')), mkdirSync(join(home, '.claude'))
  writeFileSync(join(top, '.saen', 'process-kit.lock.json'), JSON.stringify({ files: { '.saen/session-guard.mjs': 'x', '.saen/agent-lock.mjs': 'x', '.saen/agent-lock-launch.mjs': 'x' } }))
  writeFileSync(join(top, '.claude', 'settings.json'), JSON.stringify({ hooks }))
  if (user) writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: user }))
  const files = { '.saen/process.json': JSON.stringify(processJson) }
  const git = (_top, args) => (args[0] === 'rev-parse' ? { ok: false, text: '' } : { ok: files[args[2].slice(5)] !== undefined, text: files[args[2].slice(5)] ?? '' })
  const found = []
  await C.drift({
    system: { exists: () => true, err: () => {}, home: () => home, git, settings: () => ({ ok: true, settings: { watchman: { enabled: true }, broker: { commands: [] }, commands: {}, ...settings } }) },
    now: NOW, flags: { dryRun: true }, state: '/nowhere/state', io: { readJson: (_p, d) => d }, call: async () => [], find: (_r, list) => found.push(...list),
  }, new Map([['app', new Set([top])]]))
  return found
}
const entry = (script, args = '') => ({ hooks: [{ type: 'command', command: `node "$d/.saen/${script}"${args}` }] })
// 112.8 DW-6: the list also wants the agent lock's three `watch` entries; 1.9.7: through the launcher, and ConfigChange
const LOCK_ENTRY = { matcher: 'Bash|Monitor|Edit|Write|MultiEdit|NotebookEdit', ...entry('agent-lock.mjs') }
const launcher = (args) => ({ hooks: [{ type: 'command', command: `node "\${SAEN_STATE_DIR:-$HOME/.saen-kit}/guard/.saen/agent-lock-launch.mjs" ${args}` }] })
const WATCH = { matcher: '*', ...launcher('watch') }
const CONFIG = { matcher: 'user_settings|project_settings|local_settings', ...launcher('config') }
const NOTICE = { matcher: 'startup|resume', ...launcher('notice 2>/dev/null || exit 0') } // 1.9.8 (119.18): the session notice
const LOCK_USER = { PreToolUse: [LOCK_ENTRY, WATCH], PostToolUse: [WATCH], PostToolUseFailure: [WATCH], ConfigChange: [CONFIG], SessionStart: [NOTICE] }

describe('DW-7 hooks-missing uses the hooks.mjs survey', () => {
  const lock = (user) => driftOf({ hooks: { UserPromptSubmit: [entry('session-guard.mjs')], Stop: [entry('session-guard.mjs')], SessionStart: [entry('session-guard.mjs')] }, user })
  it('an entry only in the user file is not missing; one in no file is', async () => {
    const without = (await lock()).filter((f) => f.rule === 'hooks-missing')
    expect(without.map((f) => f.action)).toEqual(['missing: PreToolUse (agent-lock.mjs), PreToolUse (agent-lock-launch.mjs), PostToolUse (agent-lock-launch.mjs), PostToolUseFailure (agent-lock-launch.mjs), ConfigChange (agent-lock-launch.mjs), SessionStart (agent-lock-launch.mjs)'])
    const withUser = (await lock(LOCK_USER)).filter((f) => f.rule === 'hooks-missing')
    expect(withUser).toEqual([])
  })
  it('an entry in the repo\'s local settings file counts as the survey of hooks check counts it', async () => {
    // the repo's file lacks Stop; the user's file holds it
    const found = await driftOf({ hooks: { UserPromptSubmit: [entry('session-guard.mjs')], SessionStart: [entry('session-guard.mjs')] },
      user: { Stop: [entry('session-guard.mjs')], ...LOCK_USER } })
    expect(found.filter((f) => f.rule === 'hooks-missing')).toEqual([])
  })
})

describe('DW-8 drift-commands-empty and its silence', () => {
  const empty = async (silenced) => (await driftOf({
    hooks: {}, process: { layers: ['core', 'guard'], ...(silenced === undefined ? {} : { settingsSilenced: { 'broker.commands': silenced } }) },
  })).filter((f) => f.rule === 'drift-commands-empty')
  it('is reported when empty and not silenced', async () => { expect(await empty()).toHaveLength(1) })
  it('is silent with a reason of 10 to 300 characters', async () => {
    expect(await empty('a repo with no run commands')).toEqual([])
    expect(await empty('x'.repeat(300))).toEqual([])
  })
  it('is still reported with a reason that is too short or too long', async () => {
    expect(await empty('short')).toHaveLength(1)
    expect(await empty('x'.repeat(301))).toHaveLength(1)
  })
})
