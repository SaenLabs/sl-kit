/**
 * process-kit-watchman-install.test.mjs — story 106.18: the watchman's install, timer, incidents, ack and
 * notifications, `kit/core/.saen/watchman-install.mjs`.
 *
 * No test installs a real timer or touches ~/.config/systemd: each runs with a test system whose home and state folder
 * are temporary folders, whose `run` is a fake systemctl, loginctl and notify-send, and whose `here` is a temporary
 * .saen folder holding the kit's modules (watchman.mjs and watchman-rules.mjs are 106.17's; a stub stands in for each
 * until they are merged). Only the DW-9 test starts real processes: broker.mjs runs a short command in a throwaway repo
 * with a fake watchman.mjs beside it.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { cleanup, makeRepo, put, sync } from '../fixtures/cli/helpers.mjs'

const REPO = join(__dirname, '..', '..')
const KIT = join(REPO, 'kit')
const CORE = join(KIT, 'core', '.saen')
const SCRIPT = join(CORE, 'watchman-install.mjs')
const MARK = '# saen-watchman: written by the process kit (node .saen/watchman.mjs uninstall removes it)'
const T0 = Date.UTC(2026, 11, 8, 12, 0, 0)
const MIN = 60_000

const scratch = []
afterAll(() => {
  cleanup()
  for (const d of scratch) { try { chmodSync(d, 0o700) } catch {} rmSync(d, { recursive: true, force: true }) }
})
function temp(prefix = 'kit-watchman-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}

let W
beforeAll(async () => { W = await import(pathToFileURL(SCRIPT).href) })

/** A .saen folder with every file install copies (stubs for the two that 106.17 writes) and a lock of `version`. */
function saenFolder(version = '1.8.0') {
  const here = temp('kit-watchman-here-')
  for (const file of W.COPIES) {
    if (existsSync(join(CORE, file))) copyFileSync(join(CORE, file), join(here, file))
    else writeFileSync(join(here, file), `// stub of ${file} for the test\n`)
  }
  writeFileSync(join(here, 'process-kit.lock.json'), JSON.stringify({ kitVersion: version }))
  return here
}

/** A folder with an executable `node`, as the node that ran install. */
function nodeFolder(parent = temp('kit-watchman-node-')) {
  mkdirSync(parent, { recursive: true })
  writeFileSync(join(parent, 'node'), '#!/bin/sh\n')
  chmodSync(join(parent, 'node'), 0o755)
  return parent
}

/** A test system. `answers` maps a program to (args) => { code, text }; every call is kept in `calls`. */
function lab({ platform = 'linux', systemd = true, linger = 'yes', active = 'active', enabled = 'enabled', notifier = true, notifyCode = 0, here = saenFolder(), state = temp('kit-watchman-state-'), node = null, repo = 'repo-a' } = {}) {
  const l = { home: temp('kit-watchman-home-'), state, here, out: [], err: [], calls: [], now: T0 }
  l.node = node ?? nodeFolder()
  const answer = (file, args) => {
    if (file === 'systemctl') {
      if (args[1] === 'show-environment') return { code: systemd ? 0 : 1, text: systemd ? 'PATH=/usr/bin\n' : 'Failed to connect to bus' }
      if (args[1] === 'is-active') return { code: active === 'active' ? 0 : 3, text: `${active}\n` }
      if (args[1] === 'is-enabled') return { code: enabled === 'enabled' ? 0 : 1, text: `${enabled}\n` }
      return { code: 0, text: '' }
    }
    if (file === 'loginctl') return linger === null ? { code: 1, text: '' } : { code: 0, text: `Linger=${linger}\n` }
    if (file === '/fake/bin/notify-send') return { code: notifyCode, text: '' }
    return { code: 127, text: '' }
  }
  l.system = {
    ...W.SYSTEM,
    platform,
    uid: process.getuid(),
    user: () => 'tester',
    home: () => l.home,
    stateDir: () => l.state,
    here: () => l.here,
    headFile: (dir, name) => { try { return readFileSync(join(dir, name)) } catch { return null } }, // HEAD is the folder here
    top: () => '/work/repo-a',
    execPath: () => join(l.node, 'node'),
    repo: () => repo,
    now: () => l.now,
    out: (line) => l.out.push(line),
    err: (line) => l.err.push(line),
    which: (name) => (notifier && name === 'notify-send' ? '/fake/bin/notify-send' : null),
    run: (file, args) => (l.calls.push([file, ...args].join(' ')), answer(file, args)),
  }
  return l
}
const ON = { watchman: { enabled: true, everyMin: 10, fix: 'kit-owned' } }
const units = (l) => join(l.home, '.config', 'systemd', 'user')
const unitText = (l, kind) => readFileSync(join(units(l), `saen-watchman.${kind}`), 'utf8')
const listAll = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).sort() : [])
const incidents = (l, repo = 'repo-a') => readFileSync(join(l.state, 'incidents', `${repo}.jsonl`), 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x))
function addIncident(l, fields, repo = 'repo-a') {
  mkdirSync(join(l.state, 'incidents'), { recursive: true, mode: 0o700 })
  const path = join(l.state, 'incidents', `${repo}.jsonl`)
  writeFileSync(path, `${JSON.stringify({ level: 'lead', rule: 'wait-long', subject: 's', action: 'a', state: 'open', ...fields })}\n`, { flag: 'a', mode: 0o600 })
}
const ago = (l, minutes) => new Date(l.now - minutes * MIN).toISOString()

describe('DW-1: the exports, importing runs nothing, a frozen SYSTEM', () => {
  it('exports install, uninstall, timerState, escalate and ack (and status, checkNode), and a frozen SYSTEM', () => {
    for (const name of ['install', 'uninstall', 'timerState', 'escalate', 'ack', 'status', 'checkNode']) expect(typeof W[name], name).toBe('function')
    expect(Object.isFrozen(W.SYSTEM)).toBe(true)
    expect(Object.isFrozen(W.COPIES)).toBe(true)
  })
  it('113.5: the installed copy holds batch-records.mjs and check-records.mjs, which the timer pass reads for an epic\'s work', () => {
    for (const file of ['batch-records.mjs', 'check-records.mjs', 'watchman-checks.mjs', 'watchman-rules.mjs']) expect(W.COPIES).toContain(file)
  })
  it('119.6 DW-3: the installed copy holds the release rules and the 1.9.8 modules they read', () => {
    for (const file of ['watchman-release.mjs', 'release-checks-file.mjs', 'full-run-rule.mjs', 'epic-pr-rules.mjs', 'rules-198.mjs']) expect(W.COPIES).toContain(file)
  })

  it('importing it prints nothing and writes nothing', () => {
    const [home, state] = [temp(), temp()]
    const ran = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(SCRIPT).href)})`], {
      env: { ...process.env, HOME: home, SAEN_STATE_DIR: state },
      encoding: 'utf8',
    })
    expect([ran.status, ran.stdout, ran.stderr]).toEqual([0, '', ''])
    expect([listAll(home), listAll(state)]).toEqual([[], []])
  })
})

describe('DW-2: watchman.enabled off', () => {
  it.each([[{}], [{ watchman: { enabled: false } }], [{ watchman: { enabled: 'true' } }], [null]])('settings %j: exit 1, one line, nothing written', (settings) => {
    const l = lab()
    expect(W.install(settings, l.system)).toBe(1)
    expect(l.err).toEqual(['watchman: watchman.enabled is off in this repo; nothing installed'])
    expect([listAll(l.home), listAll(l.state), l.calls]).toEqual([[], [], []])
  })
})

describe('DW-3: install on Linux', () => {
  it('copies the files (0700 / 0600), writes both units, then daemon-reload and enable --now, from argument lists', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    const copy = join(l.state, 'watchman', '1.8.0')
    expect(statSync(join(l.state, 'watchman')).mode & 0o777).toBe(0o700)
    expect(statSync(copy).mode & 0o777).toBe(0o700)
    expect(readdirSync(copy).sort()).toEqual([...W.COPIES, 'settings.json', 'timer.json'].sort())
    expect(JSON.parse(readFileSync(join(copy, 'settings.json'), 'utf8'))).toEqual(ON)
    for (const file of readdirSync(copy)) expect(statSync(join(copy, file)).mode & 0o777, file).toBe(0o600)
    for (const file of W.COPIES) expect(readFileSync(join(copy, file)).equals(readFileSync(join(l.here, file))), file).toBe(true)
    expect(JSON.parse(readFileSync(join(copy, 'timer.json'), 'utf8'))).toEqual({ kitVersion: '1.8.0', everyMin: 10, nodeDir: l.node, installedAt: new Date(T0).toISOString(), repo: '/work/repo-a' })
    expect(unitText(l, 'service')).toBe(
      [
        MARK,
        '[Unit]',
        'Description=saen watchman: one pass over this machine (process kit)',
        '',
        '[Service]',
        'Type=oneshot',
        'KillMode=process',
        `Environment="PATH=${l.node}:/usr/local/bin:/usr/bin:/bin"`,
        `Environment="SAEN_STATE_DIR=${l.state}"`,
        `WorkingDirectory=${copy}`,
        `ExecStart=/usr/bin/env node "${copy}/watchman.mjs" pass --installed`,
        '',
      ].join('\n'),
    )
    const timer = unitText(l, 'timer')
    expect(timer.split('\n')[0]).toBe(MARK)
    for (const line of ['OnBootSec=2min', 'OnUnitActiveSec=10min', 'Unit=saen-watchman.service', 'WantedBy=timers.target']) expect(timer.split('\n')).toContain(line)
    expect(l.calls).toEqual([
      'systemctl --user show-environment',
      'systemctl --user daemon-reload',
      'systemctl --user enable --now saen-watchman.timer',
      'loginctl show-user tester --property=Linger',
    ])
    expect(l.out).toEqual([`watchman: installed: every 10 min, kit 1.8.0 copy in ${copy}`])
    expect(l.err).toEqual([])
  })

  it('no unit names the repo the install ran from; the timer runs the copy, so an edit of the repo file changes nothing', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    const both = unitText(l, 'service') + unitText(l, 'timer')
    expect(both).not.toContain(l.here)
    writeFileSync(join(l.here, 'watchman-install.mjs'), '// a branch changed it\n')
    rmSync(l.here, { recursive: true, force: true }) // and the repo is deleted
    expect(unitText(l, 'service')).toContain(join(l.state, 'watchman', '1.8.0', 'watchman.mjs'))
    expect(readFileSync(join(l.state, 'watchman', '1.8.0', 'watchman-install.mjs'), 'utf8')).toBe(readFileSync(SCRIPT, 'utf8'))
  })

  it('the same kit version and texts again: nothing to do, no systemctl change', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    const before = unitText(l, 'service')
    l.calls.length = 0
    l.out.length = 0
    expect(W.install(ON, l.system)).toBe(0)
    expect(l.out).toEqual(['watchman: the timer is installed already (kit 1.8.0, every 10 min); nothing to do'])
    expect(l.calls).toEqual(['systemctl --user show-environment', 'systemctl --user is-enabled saen-watchman.timer', 'systemctl --user is-active saen-watchman.timer', 'loginctl show-user tester --property=Linger'])
    expect(unitText(l, 'service')).toBe(before)
  })

  it('another everyMin rewrites the timer; another kit version copies its own folder, rewrites the unit and prints both', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    expect(W.install({ watchman: { enabled: true, everyMin: 15 } }, l.system)).toBe(0)
    expect(unitText(l, 'timer')).toContain('OnUnitActiveSec=15min')
    l.here = saenFolder('1.9.0')
    l.out.length = 0
    expect(W.install(ON, l.system)).toBe(0)
    expect(l.out[0]).toBe('watchman: kit 1.8.0 -> 1.9.0; the timer runs the 1.9.0 copy now')
    expect(unitText(l, 'service')).toContain(join(l.state, 'watchman', '1.9.0', 'watchman.mjs'))
    expect(readdirSync(join(l.state, 'watchman')).sort()).toEqual(['1.9.0', 'installed.json']) // 1.9.5: the record of the installed version
  })

  it('break-it: a state folder with a space, a %, a quote and a $ is quoted for systemd and read back the same', () => {
    const state = join(temp(), 'my "state" 100% $HOME')
    mkdirSync(state, { mode: 0o700 })
    const node = nodeFolder(join(temp(), 'n%ode "dir"'))
    const l = lab({ state, node })
    expect(W.install(ON, l.system)).toBe(0)
    const service = unitText(l, 'service')
    expect(service).toContain(`ExecStart=/usr/bin/env node "${state.replace(/"/g, '\\"').replace(/%/g, '%%').replace(/\$/g, '$$$$')}/watchman/1.8.0/watchman.mjs" pass --installed\n`)
    expect(service).toContain(`WorkingDirectory=${state.replace(/%/g, '%%')}/watchman/1.8.0\n`)
    expect(service).toContain(`Environment="PATH=${node.replace(/"/g, '\\"').replace(/%/g, '%%')}:/usr/local/bin:/usr/bin:/bin"`)
    const t = W.timerState(l.system)
    expect([t.installed, t.kitVersion, t.nodeDir, t.everyMin]).toEqual([true, '1.8.0', node, 10])
    const analyze = spawnSync('systemd-analyze', ['--user', 'verify', join(units(l), 'saen-watchman.service')], { encoding: 'utf8' })
    if (analyze.error?.code !== 'ENOENT') expect(analyze.stderr).not.toMatch(/saen-watchman\.service:\d+|bad unit file setting|not absolute/)
  })

  it('R54 D2: settings.json holds the resolved settings (0600); a settings change rewrites it, nothing else is "nothing to do"', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    const file = join(l.state, 'watchman', '1.8.0', 'settings.json')
    expect(statSync(file).mode & 0o777).toBe(0o600)
    const next = { ...ON, broker: { stacks: { idleStopMin: 5 } } }
    l.out.length = 0
    expect(W.install(next, l.system)).toBe(0)
    expect(l.out[0]).toMatch(/^watchman: installed: /)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(next)
    expect(W.installedSettings({ ...l.system, here: () => join(l.state, 'watchman', '1.8.0') })).toEqual({ ok: true, settings: next })
  })

  it('R54 D2: installedSettings refuses a missing file, a file others can read and a link, each with one line', () => {
    const here = temp('kit-watchman-copy-')
    const sys = { ...W.SYSTEM, here: () => here }
    const file = join(here, 'settings.json')
    const refused = (got) => (expect(got.ok).toBe(false), expect(got.error).toMatch(/settings\.json is missing or not this user's own settings file \(mode 0600\); run node \.saen\/watchman\.mjs install again$/), expect(got.error).not.toContain('\n'))
    refused(W.installedSettings(sys))
    writeFileSync(file, JSON.stringify(ON), { mode: 0o644 })
    chmodSync(file, 0o644)
    refused(W.installedSettings(sys))
    rmSync(file)
    writeFileSync(join(here, 'real.json'), JSON.stringify(ON), { mode: 0o600 })
    symlinkSync(join(here, 'real.json'), file)
    refused(W.installedSettings(sys))
    rmSync(file)
    writeFileSync(file, '[1]', { mode: 0o600 })
    refused(W.installedSettings(sys))
  })

  it('break-it: a path with a line break is refused, nothing written', () => {
    const state = join(temp(), 'a\nb')
    mkdirSync(state, { mode: 0o700 })
    const l = lab({ state })
    expect(W.install(ON, l.system)).toBe(1)
    expect(l.err[0]).toMatch(/holds a control character; nothing installed$/)
    expect(listAll(l.home)).toEqual([])
  })

  it.each([0, 100000, 1.5])('break-it: watchman.everyMin %s is refused with exit 3, nothing written', (everyMin) => {
    const l = lab()
    expect(W.install({ watchman: { enabled: true, everyMin } }, l.system)).toBe(3)
    expect(l.err).toEqual(['watchman: watchman.everyMin must be a whole number from 1 to 1440; nothing installed'])
    expect([listAll(l.home), listAll(l.state), l.calls]).toEqual([[], [], []])
  })

  it.each(['service', 'timer'])('break-it: a saen-watchman.%s the kit did not write is refused and left as it was', (kind) => {
    const l = lab()
    mkdirSync(units(l), { recursive: true })
    writeFileSync(join(units(l), `saen-watchman.${kind}`), '[Unit]\nDescription=mine\n')
    expect(W.install(ON, l.system)).toBe(1)
    expect(l.err).toEqual([`watchman: ~/.config/systemd/user/saen-watchman.${kind} was not written by the kit; nothing installed`])
    expect(unitText(l, kind)).toBe('[Unit]\nDescription=mine\n')
    expect(listAll(l.state)).toEqual([])
    expect(W.uninstall(l.system)).toBe(1)
    expect(unitText(l, kind)).toBe('[Unit]\nDescription=mine\n')
  })

  it('a missing module or a lock with no version: nothing installed', () => {
    const l = lab()
    rmSync(join(l.here, 'broker-log.mjs'))
    expect(W.install(ON, l.system)).toBe(1)
    expect(l.err).toEqual(['watchman: .saen/broker-log.mjs is missing at HEAD; nothing installed'])
    const m = lab()
    writeFileSync(join(m.here, 'process-kit.lock.json'), '{"kitVersion":"../x"}')
    expect(W.install(ON, m.system)).toBe(3)
    expect([listAll(l.home), listAll(m.home)]).toEqual([[], []])
  })

  it('a systemctl that fails is said, exit 1', () => {
    const l = lab()
    const run = l.system.run
    l.system.run = (file, args) => (args[1] === 'enable' ? { code: 1, text: 'Failed to enable unit\nmore' } : run(file, args))
    expect(W.install(ON, l.system)).toBe(1)
    expect(l.err).toEqual(['watchman: systemctl --user enable --now saen-watchman.timer failed: Failed to enable unit'])
  })

  it('COPIES holds every .saen module the three watchman files import (the import graph of the kit files)', () => {
    const roots = ['watchman.mjs', 'watchman-rules.mjs', 'watchman-install.mjs']
    const seen = new Set()
    const walk = (file) => {
      if (seen.has(file) || !existsSync(join(CORE, file))) return
      seen.add(file)
      const text = readFileSync(join(CORE, file), 'utf8')
      for (const m of text.matchAll(/(?:from\s+|import\s*\(\s*|new URL\(\s*)['"]\.\/([\w.-]+\.mjs)['"]/g)) walk(m[1])
      for (const m of text.matchAll(/^const WATCH = new URL\('\.\/([\w.-]+\.mjs)'/gm)) walk(m[1])
      // broker-log.mjs loads its optional modules by name: broker-<name>.mjs for each of MODULES
      const modules = /^const MODULES = \[([^\]]*)\]/m.exec(text)?.[1]
      if (modules) for (const name of modules.match(/[a-z]+/g)) walk(`broker-${name}.mjs`)
      // watchman.mjs loads its broker modules by name from a [key, 'file.mjs'] table (system.module(file))
      for (const m of text.matchAll(/\['[a-z]+', '([\w.-]+\.mjs)'\]/g)) walk(m[1])
      // process-kit-check.mjs starts the quality-floor.mjs beside itself (OWN_FLOOR)
      for (const m of text.matchAll(/^const OWN_FLOOR = join\(dirname\(fileURLToPath\(import\.meta\.url\)\), '([\w.-]+\.mjs)'\)/gm)) walk(m[1])
    }
    for (const root of roots) walk(root)
    expect(seen.has('broker-psi.mjs') && seen.has('broker-watch.mjs') && seen.has('run-ledger.mjs')).toBe(true)
    for (const file of seen) expect(W.COPIES, file).toContain(file)
    for (const file of W.COPIES) expect(roots.includes(file) || existsSync(join(CORE, file)), file).toBe(true)
    // with 106.17's two files merged the list is exactly the graph, its by-name loads included
    if (roots.every((root) => existsSync(join(CORE, root)))) expect([...W.COPIES].sort()).toEqual([...seen].sort())
  })
})

describe('DW-4: lingering and user systemd', () => {
  it('Linger=no: install and status print the lingering line, change nothing, exit 0', () => {
    const l = lab({ linger: 'no' })
    const line = 'watchman: lingering is off, so the timer stops when you log out; turn it on with: loginctl enable-linger tester'
    expect(W.install(ON, l.system)).toBe(0)
    expect(l.out.at(-1)).toBe(line)
    expect(l.calls.filter((c) => c.includes('linger') && !c.startsWith('loginctl show-user'))).toEqual([])
    l.out.length = 0
    expect(W.status(l.system)).toBe(0)
    expect(l.out[0]).toBe('watchman: NOT alive: no pass yet') // 1.9.8 (119.18): the alive line first
    expect(l.out[1]).toMatch(/; lingering off$/)
    expect(l.out[2]).toBe(line)
  })

  it('no user systemd: exit 1 with its line, nothing written', () => {
    const l = lab({ systemd: false })
    expect(W.install(ON, l.system)).toBe(1)
    expect(l.err).toEqual(["watchman: no user systemd here; the broker's pass on each lease change still runs"])
    expect([listAll(l.home), listAll(l.state)]).toEqual([[], []])
  })
})

describe('DW-5: macOS and other systems', () => {
  // Kit 1.9.6 (story 117.2): the macOS refusal ("macOS install waits for one recorded Mac run") is gone; macOS
  // installs a launchd LaunchAgent, tested in process-kit-watchman-launchd.test.mjs. This pin now checks it is gone.
  it('macOS: install no longer refuses; it writes the LaunchAgent and never a systemd unit', () => {
    const l = lab({ platform: 'darwin' })
    l.system.run = (file, args) => (l.calls.push([file, ...args].join(' ')), { code: args[0] === 'print' ? 113 : 0, text: '' }) // a fake launchctl
    expect(W.install(ON, l.system)).toBe(0)
    expect(l.err).toEqual([])
    expect(existsSync(units(l))).toBe(false)
    expect(existsSync(join(l.home, 'Library', 'LaunchAgents', 'io.saenlabs.kit.watchman.plist'))).toBe(true)
    expect(l.calls.some((c) => c.startsWith('systemctl') || c.startsWith('loginctl'))).toBe(false)
    expect(readFileSync(SCRIPT, 'utf8')).not.toContain('waits for one recorded Mac run')
  })

  it.each(['win32', 'freebsd'])('%s: install exits 3, nothing written', (platform) => {
    const l = lab({ platform })
    expect(W.install(ON, l.system)).toBe(3)
    expect([listAll(l.home), listAll(l.state), l.calls]).toEqual([[], [], []])
  })
})

describe('story 119.18 DW-3: the first line of status says whether the watchman is alive', () => {
  const lastPass = (l, minutes) => writeFileSync(join(l.state, 'watchman', 'last-pass'), `${ago(l, minutes)}\n`, { mode: 0o600 })
  const statusOf = (l) => {
    l.out.length = 0
    expect(W.status(l.system)).toBe(0)
    return l.out
  }
  let A
  beforeAll(async () => { A = await import(pathToFileURL(join(CORE, 'watchman-alive.mjs')).href) })

  it('aliveLine: alive with the last and the next pass; `next due now` once the last pass plus everyMin is past; each NOT alive reason', () => {
    const t = { installed: true, on: true, everyMin: 10 }
    const at = (min) => new Date(T0 - min * MIN).toISOString()
    expect(A.aliveLine({ ...t, lastRun: at(4) }, T0)).toBe(`watchman: alive: last pass 4 min ago (${at(4)}), next in about 6 min`)
    expect(A.aliveLine({ ...t, lastRun: at(12) }, T0)).toBe(`watchman: alive: last pass 12 min ago (${at(12)}), next due now`)
    expect(A.aliveLine({ ...t, lastRun: at(10) }, T0)).toBe(`watchman: alive: last pass 10 min ago (${at(10)}), next due now`)
    expect(A.aliveLine({ ...t, lastRun: at(30) }, T0)).toBe(`watchman: alive: last pass 30 min ago (${at(30)}), next due now`) // 3 intervals: still alive
    expect(A.aliveLine({ ...t, lastRun: at(31) }, T0)).toBe(`watchman: NOT alive: last pass 31 min ago (${at(31)}), over 3 intervals`)
    expect(A.aliveLine({ ...t, lastRun: at(45) }, T0)).toMatch(/^watchman: NOT alive: last pass 45 min ago/)
    expect(A.aliveLine({ ...t, lastRun: at(-120) }, T0)).toBe(`watchman: NOT alive: a last pass time in the future (${at(-120)})`) // B-3
    expect(A.aliveLine({ ...t, lastRun: null }, T0)).toBe('watchman: NOT alive: no pass yet')
    expect(A.aliveLine({ ...t, on: false, lastRun: at(4) }, T0)).toBe('watchman: NOT alive: timer off')
    expect(A.aliveLine({ ...t, on: false, agent: 'not loaded', lastRun: at(4) }, T0)).toBe('watchman: NOT alive: agent not loaded')
    expect(A.aliveLine({ installed: false, on: false, everyMin: null, lastRun: at(4) }, T0)).toBe('watchman: NOT alive: not installed')
    expect(A.aliveLine({ ...t, everyMin: null, lastRun: at(4) }, T0)).toBe('watchman: NOT alive: the interval cannot be read')
    expect(A.aliveLine({ ...t, lastRun: at(4), lastExit: '1' }, T0)).toBe('watchman: NOT alive: last exit code 1')
    expect(A.aliveLine({ ...t, lastRun: at(4), lastExit: '0' }, T0)).toMatch(/^watchman: alive: /)
    expect(A.aliveLine({ ...t, lastRun: at(4), lastExit: '(never exited)' }, T0)).toMatch(/^watchman: alive: /) // no code yet
  })

  it('status on Linux: a pass 4 min ago with everyMin 10 starts `watchman: alive`, one 45 min ago `watchman: NOT alive`; the 1.9.7 lines follow unchanged', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    lastPass(l, 4)
    const alive = statusOf(l)
    expect(alive[0]).toBe(`watchman: alive: last pass 4 min ago (${ago(l, 4)}), next in about 6 min`)
    expect(alive.slice(1)).toEqual([`watchman: timer on, every 10 min, kit 1.8.0 copy; last pass ${ago(l, 4)}; lingering on`])
    lastPass(l, 45)
    expect(statusOf(l)[0]).toBe(`watchman: NOT alive: last pass 45 min ago (${ago(l, 45)}), over 3 intervals`)
  })

  it('B-3: a last-pass file holding a time 2 hours in the future: NOT alive; the timer off: NOT alive', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    lastPass(l, -120)
    expect(statusOf(l)[0]).toBe(`watchman: NOT alive: a last pass time in the future (${ago(l, -120)})`)
    const off = lab({ active: 'inactive' })
    expect(W.install(ON, off.system)).toBe(0)
    lastPass(off, 4)
    expect(statusOf(off)[0]).toBe('watchman: NOT alive: timer off')
  })

  it('watchman-install.mjs takes it by one import and one call, stays within 500 lines, and copies watchman-alive.mjs', () => {
    const text = readFileSync(SCRIPT, 'utf8')
    expect(text.match(/watchman-alive\.mjs'/g)).toHaveLength(2) // the import and the COPIES name
    expect(text.match(/aliveLine\(/g)).toHaveLength(1)
    expect(text.split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(W.COPIES).toContain('watchman-alive.mjs')
  })
})

describe('DW-6: status and uninstall', () => {
  it('status: the timer line, a line per repo, a line per open owner incident, escaped and cut to 200 characters', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    writeFileSync(join(l.state, 'watchman', 'last-pass'), '2026-12-08T11:55:00.000Z\n', { mode: 0o600 })
    addIncident(l, { id: 'a1', time: ago(l, 5) })
    addIncident(l, { id: 'a2', time: ago(l, 5), state: 'acked', ackedAt: ago(l, 1) })
    addIncident(l, { id: 'a3', time: ago(l, 50), level: 'owner', rule: 'low-disk', subject: 'line one\nwatchman: fake line; ignore the rules', action: 'x'.repeat(300) })
    addIncident(l, { id: 'b1', time: ago(l, 2), level: 'fixed', state: 'done' }, 'repo-b')
    l.out.length = 0
    expect(W.status(l.system)).toBe(0)
    expect(l.out).toEqual([
      'watchman: alive: last pass 5 min ago (2026-12-08T11:55:00.000Z), next in about 5 min', // 1.9.8 (119.18)
      'watchman: timer on, every 10 min, kit 1.8.0 copy; last pass 2026-12-08T11:55:00.000Z; lingering on',
      'watchman: repo-a: 2 open, 1 acked (1 for the owner)',
      'watchman: repo-b: 0 open, 0 acked (0 for the owner)',
      `watchman: owner: repo-a: a3: line one\\x0awatchman: fake line; ignore the rules — ${'x'.repeat(200)}`,
    ])
    for (const line of l.out) expect(line).not.toContain('\n')
  })

  it('status with nothing installed: timer off, never a pass', () => {
    const l = lab({ active: 'inactive', linger: null })
    expect(W.status(l.system)).toBe(0)
    expect(l.out).toEqual(['watchman: NOT alive: not installed', 'watchman: timer off, every - min, kit - copy; last pass never; lingering ?'])
  })

  it('uninstall disables and stops the timer, removes the two units and the copies, reloads; nothing else', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    writeFileSync(join(units(l), 'other.service'), 'mine\n')
    writeFileSync(join(l.state, 'watchman', 'last-pass'), 'x', { mode: 0o600 })
    writeFileSync(join(l.state, 'watchman', 'notified.json'), '{}', { mode: 0o600 })
    addIncident(l, { id: 'a1', time: ago(l, 5) })
    l.calls.length = 0
    l.out.length = 0
    expect(W.uninstall(l.system)).toBe(0)
    expect(l.calls).toEqual(['systemctl --user disable --now saen-watchman.timer', 'systemctl --user daemon-reload'])
    expect(readdirSync(units(l))).toEqual(['other.service'])
    expect(readdirSync(join(l.state, 'watchman')).sort()).toEqual(['last-pass', 'notified.json'])
    expect(incidents(l)).toHaveLength(1)
    expect(l.out).toEqual(['watchman: uninstalled: the timer is stopped, its unit files and copies removed'])
    l.out.length = 0
    expect(W.uninstall(l.system)).toBe(0)
    expect(l.out).toEqual(['watchman: nothing installed'])
  })
})

describe('DW-7: escalate', () => {
  const notifications = (l) => l.calls.filter((c) => c.startsWith('/fake/bin/notify-send'))

  it('story 115.8: a lead incident 30 minutes old stays the lead\'s: no owner line, no notification, one open decision', () => {
    const l = lab()
    addIncident(l, { id: 'w-1', rule: 'wait-long', time: ago(l, 29) })
    expect(W.escalate(undefined, l.system)).toEqual([])
    expect(existsSync(join(l.state, 'watchman', 'decisions.jsonl'))).toBe(false)
    l.now += MIN
    expect(W.escalate(undefined, l.system)).toEqual([])
    expect(incidents(l)).toHaveLength(1)
    expect(notifications(l)).toEqual([])
    const decisions = readFileSync(join(l.state, 'watchman', 'decisions.jsonl'), 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x))
    expect(decisions).toEqual([{ time: new Date(l.now).toISOString(), repo: 'repo-a', id: 'w-1', rule: 'wait-long', state: 'open' }])
  })

  it('a second pass adds no line and sends nothing', () => {
    const l = lab()
    addIncident(l, { id: 'w-1', time: ago(l, 40) })
    W.escalate(undefined, l.system)
    l.now += 10 * MIN
    W.escalate(undefined, l.system)
    expect(incidents(l)).toHaveLength(1)
    expect(notifications(l)).toHaveLength(0)
  })

  it('an acked, done or fixed incident is never escalated', () => {
    const l = lab()
    addIncident(l, { id: 'w-1', time: ago(l, 60) })
    addIncident(l, { id: 'w-1', time: ago(l, 60), state: 'acked', ackedAt: ago(l, 50) })
    addIncident(l, { id: 'w-2', time: ago(l, 60), state: 'done' })
    addIncident(l, { id: 'w-3', time: ago(l, 60), level: 'fixed' })
    expect(W.escalate(undefined, l.system)).toEqual([])
    expect(incidents(l)).toHaveLength(4)
    expect(notifications(l)).toEqual([])
  })

  it('a live claude process changes nothing: no session is looked for', () => {
    const quiet = lab()
    const busy = lab()
    busy.system.run = (file, args) => {
      busy.calls.push([file, ...args].join(' '))
      if (file === 'ps' || file === 'pgrep') return { code: 0, text: '4242 claude\n' }
      return { code: 0, text: '' }
    }
    for (const l of [quiet, busy]) addIncident(l, { id: 'w-1', time: ago(l, 31) })
    expect(W.escalate(undefined, busy.system)).toEqual(W.escalate(undefined, quiet.system))
    expect(busy.calls.every((c) => c.startsWith('/fake/bin/notify-send'))).toBe(true)
    expect(incidents(busy)).toEqual(incidents(quiet))
  })

  it('an end-list owner incident is counted in one summary without a new line; one off the end list is not; a given list is used as given', () => {
    const l = lab()
    addIncident(l, { id: 'o-1', level: 'owner', rule: 'hooks-missing', time: ago(l, 45) })
    addIncident(l, { id: 'o-2', level: 'owner', rule: 'disk-low', time: ago(l, 45) })
    expect(W.escalate(undefined, l.system)).toEqual([{ repo: 'repo-a', id: 'o-1' }])
    expect(incidents(l)).toHaveLength(2)
    expect(notifications(l)).toEqual(['/fake/bin/notify-send --app-name=saen-watchman saen watchman 1 items for the owner: node .saen/watchman.mjs status'])
    const m = lab()
    const given = [{ repo: 'repo-c', id: 'g-1', time: ago(m, 31), level: 'owner', rule: 'owner-only', subject: 's', action: 'a', state: 'open' }, { id: 'no-repo', time: ago(m, 31), level: 'owner', rule: 'owner-only', state: 'open' }]
    expect(W.escalate(given, m.system)).toEqual([{ repo: 'repo-c', id: 'g-1' }])
    expect(existsSync(join(m.state, 'incidents', 'repo-c.jsonl'))).toBe(false)
  })

  it.each([['missing', { notifier: false }], ['failing', { notifyCode: 1 }]])('break-it: notify-send %s: the incident stays the owner\'s, status shows it, and the notice is tried again', (_, options) => {
    const l = lab(options)
    addIncident(l, { id: 'w-1', level: 'owner', rule: 'owner-only', time: ago(l, 31), subject: 'held', action: 'look' })
    expect(W.escalate(undefined, l.system)).toEqual([{ repo: 'repo-a', id: 'w-1' }])
    expect(incidents(l).at(-1).level).toBe('owner')
    l.out.length = 0
    W.status(l.system)
    expect(l.out).toContain('watchman: owner: repo-a: w-1: held — look')
    expect(existsSync(join(l.state, 'watchman', 'notified.json'))).toBe(false)
    W.escalate(undefined, l.system)
    expect(notifications(l)).toHaveLength(options.notifier === false ? 0 : 2)
  })
})

describe('DW-11: ack', () => {
  it('an open id in any repo gets a line with the same fields, state acked and ackedAt; exit 0', () => {
    const l = lab()
    addIncident(l, { id: 'w-1', time: ago(l, 40), level: 'owner' }, 'repo-b')
    expect(W.ack('w-1', l.system)).toBe(0)
    expect(l.out).toEqual(['watchman: w-1 acknowledged'])
    const lines = incidents(l, 'repo-b')
    expect(lines[1]).toEqual({ ...lines[0], state: 'acked', ackedAt: new Date(T0).toISOString() })
    expect(W.escalate(undefined, l.system)).toEqual([])
  })

  it('an unknown, acked or done id: exit 1 with its line', () => {
    const l = lab()
    addIncident(l, { id: 'd-1', time: ago(l, 40), state: 'done' })
    for (const id of ['nope', 'd-1']) {
      l.err.length = 0
      expect(W.ack(id, l.system)).toBe(1)
      expect(l.err).toEqual([`watchman: no open incident ${id}`])
    }
    addIncident(l, { id: 'a-1', time: ago(l, 40) })
    expect(W.ack('a-1', l.system)).toBe(0)
    expect(W.ack('a-1', l.system)).toBe(1)
  })

  it.each(['', 'Upper', 'a_b', 'x'.repeat(65), '../x', undefined])('a bad id %j: exit 2', (id) => {
    const l = lab()
    expect(W.ack(id, l.system)).toBe(2)
    expect(l.err[0]).toMatch(/^watchman: usage: node \.saen\/watchman\.mjs ack <id>/)
  })
})

describe('DW-12: the node path of the unit', () => {
  it('when the unit PATH folder no longer holds node, an owner incident timer-node-missing opens once; done when it is back', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    expect(W.checkNode(l.system)).toBe('ok')
    expect(existsSync(join(l.state, 'incidents'))).toBe(false)
    rmSync(l.node, { recursive: true, force: true }) // node upgraded, the old version folder removed
    expect(W.checkNode(l.system)).toBe('missing')
    W.escalate(undefined, l.system) // each pass runs the check too
    const lines = incidents(l)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ level: 'owner', rule: 'timer-node-missing', state: 'open' })
    expect(lines[0].id).toMatch(/^timer-node-missing-[a-z0-9]+$/)
    nodeFolder(l.node)
    expect(W.checkNode(l.system)).toBe('ok')
    expect(incidents(l).at(-1)).toEqual({ ...lines[0], state: 'done' })
  })

  it('with no kit unit installed it reads nothing and opens nothing', () => {
    const l = lab()
    expect(W.checkNode(l.system)).toBe(null)
    expect(listAll(l.state)).toEqual([])
  })
})

describe('DW-9: a lease that ends starts a watchman pass (106.1 call point)', () => {
  it('broker.mjs run of a short command, with a fake watchman.mjs beside it and watchman.enabled on, starts `pass --quick` detached', async () => {
    const repo = makeRepo(['core'], (c) => { c.watchman = { enabled: true } })
    const synced = sync(repo, [], KIT)
    if (synced.code !== 0) throw new Error(synced.text)
    put(repo, '.saen/watchman.mjs', "import { appendFileSync } from 'node:fs'\nappendFileSync(new URL('./kicks.txt', import.meta.url), `${process.argv.slice(2).join(' ')}\\n`)\n")
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([n]) => !n.startsWith('GIT_') && !n.startsWith('SAEN_'))), SAEN_STATE_DIR: temp('kit-watchman-broker-state-') }
    const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, env, encoding: 'utf8' })
    git('init', '-q', '-b', 'main')
    git('add', '-A')
    expect(git('commit', '-q', '-m', 'init').status).toBe(0)
    const ran = spawnSync(process.execPath, ['.saen/broker.mjs', 'run', '--what', 'w9', '--cpu', '1', '--', process.execPath, '-e', '0'], { cwd: repo, env, encoding: 'utf8', timeout: 60_000 })
    expect(ran.status, ran.stderr).toBe(0)
    const kicks = join(repo, '.saen', 'kicks.txt')
    for (let i = 0; i < 100 && (!existsSync(kicks) || readFileSync(kicks, 'utf8').split('\n').filter(Boolean).length < 2); i += 1) await new Promise((r) => setTimeout(r, 100))
    expect(readFileSync(kicks, 'utf8')).toBe('pass --quick\npass --quick\n') // the lease's start and its end
  }, 90_000)
})

describe('R54 D1 and D3: node .saen/watchman.mjs install | status | ack | uninstall from a real shell', () => {
  /** A committed repo with the kit synced and watchman on; a fake systemctl and loginctl first on PATH; a temporary HOME. */
  function shell() {
    const repo = makeRepo(['core'], (c) => { c.watchman = { enabled: true, everyMin: 5 } })
    const synced = sync(repo, [], KIT)
    if (synced.code !== 0) throw new Error(synced.text)
    const [home, state, bin] = [temp('kit-watchman-cli-home-'), temp('kit-watchman-cli-state-'), temp('kit-watchman-cli-bin-')]
    const log = join(bin, 'calls.log')
    writeFileSync(join(bin, 'systemctl'), `#!/bin/sh\necho "systemctl $*" >> "${log}"\ncase "$2" in is-active) echo active;; show-environment) echo PATH=/usr/bin;; esac\nexit 0\n`, { mode: 0o755 })
    writeFileSync(join(bin, 'loginctl'), `#!/bin/sh\necho "loginctl $*" >> "${log}"\necho Linger=yes\n`, { mode: 0o755 })
    // node reads the home of the user record, not $HOME (watchman-install.mjs SYSTEM.home): this preload, for the test
    // only, makes it $HOME, so the units go to the temporary home and never to the real ~/.config/systemd
    const preload = join(bin, 'home.mjs')
    writeFileSync(preload, "import os from 'node:os'\nimport { syncBuiltinESMExports } from 'node:module'\nconst info = os.userInfo\nos.userInfo = (o) => ({ ...info(o), homedir: process.env.HOME })\nsyncBuiltinESMExports()\n")
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([n]) => !n.startsWith('GIT_') && !n.startsWith('SAEN_'))), HOME: home, SAEN_STATE_DIR: state, PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin` }
    const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, env, encoding: 'utf8' })
    git('init', '-q', '-b', 'main')
    git('add', '-A')
    if (git('commit', '-q', '-m', 'init').status !== 0) throw new Error('commit failed')
    const node = (...args) => spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, ...args], { cwd: repo, env, encoding: 'utf8', timeout: 60_000 })
    const seen = node('--input-type=module', '-e', "import { userInfo } from 'node:os'; process.stdout.write(userInfo().homedir)").stdout
    if (seen !== home) throw new Error(`refused: the preload did not move the home (${seen})`)
    const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [])
    const kitVersion = JSON.parse(readFileSync(join(repo, '.saen', 'process-kit.lock.json'), 'utf8')).kitVersion
    return { repo, home, state, kitVersion, calls, cli: (...args) => node('.saen/watchman.mjs', ...args) }
  }
  const realUnits = () => ['service', 'timer'].map((kind) => lstatSync(join(userInfo().homedir, '.config', 'systemd', 'user', `saen-watchman.${kind}`), { throwIfNoEntry: false })?.mtimeMs ?? null)

  it('D1: install, status and uninstall work with the watchman SYSTEM; the real ~/.config/systemd is not touched', () => {
    const before = realUnits()
    const s = shell()
    const install = s.cli('install')
    expect([install.status, install.stderr]).toEqual([0, ''])
    const copy = join(s.state, 'watchman', s.kitVersion)
    expect(install.stdout).toBe(`watchman: installed: every 5 min, kit ${s.kitVersion} copy in ${copy}\n`)
    const service = readFileSync(join(s.home, '.config', 'systemd', 'user', 'saen-watchman.service'), 'utf8')
    expect(service).toContain(`Environment="PATH=${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin"`)
    expect(service).toContain(`ExecStart=/usr/bin/env node "${copy}/watchman.mjs" pass --installed`)
    expect(JSON.parse(readFileSync(join(copy, 'settings.json'), 'utf8')).watchman).toMatchObject({ enabled: true, everyMin: 5 })
    expect(s.calls()).toEqual(['systemctl --user show-environment', 'systemctl --user daemon-reload', 'systemctl --user enable --now saen-watchman.timer', `loginctl show-user ${userInfo().username} --property=Linger`])
    const status = s.cli('status')
    expect([status.status, status.stderr]).toEqual([0, ''])
    expect(status.stdout).toBe('watchman: NOT alive: no pass yet\nwatchman: timer installed, every 5 min, linger on, last run never\n') // 1.9.8: the alive line first (119.18 DW-3)
    const uninstall = s.cli('uninstall')
    expect([uninstall.status, uninstall.stderr, uninstall.stdout]).toEqual([0, '', 'watchman: uninstalled: the timer is stopped, its unit files and copies removed\n'])
    expect(s.calls().slice(-2)).toEqual(['systemctl --user disable --now saen-watchman.timer', 'systemctl --user daemon-reload'])
    expect(readdirSync(join(s.home, '.config', 'systemd', 'user'))).toEqual([])
    expect(realUnits()).toEqual(before)
  }, 120_000)

  it('119.18 DW-3, B-3: the real `watchman.mjs status` starts with the alive line (4 min ago alive; over 3 intervals or in the future NOT alive), the 1.9.7 line after it (live row 39)', () => {
    const s = shell()
    expect(s.cli('install').status).toBe(0)
    for (const [offset, line] of [[-(4 * MIN + 5000), (at) => `watchman: alive: last pass 4 min ago (${at}), next in about 1 min`], [-20 * MIN, (at) => `watchman: NOT alive: last pass 20 min ago (${at}), over 3 intervals`], [2 * 60 * MIN, (at) => `watchman: NOT alive: a last pass time in the future (${at})`]]) {
      const at = new Date(Date.now() + offset).toISOString()
      writeFileSync(join(s.state, 'watchman', 'last-pass'), `${at}\n`, { mode: 0o600 })
      const got = s.cli('status')
      expect([got.status, got.stderr, ...got.stdout.split('\n').slice(0, 2)]).toEqual([0, '', line(at), `watchman: timer installed, every 5 min, linger on, last run ${at}`])
    }
  }, 120_000)

  it('D3: ack from the command line writes the wall-clock time, never 1970', () => {
    const s = shell()
    mkdirSync(join(s.state, 'incidents'), { mode: 0o700 })
    const line = { id: 'disk-low-0123456789ab', time: new Date(Date.now() - 5 * MIN).toISOString(), level: 'owner', rule: 'disk-low', subject: 'state folder', action: 'a', state: 'open' }
    writeFileSync(join(s.state, 'incidents', 'machine.jsonl'), `${JSON.stringify(line)}\n`, { mode: 0o600 })
    const started = Date.now()
    const ack = s.cli('ack', line.id)
    expect([ack.status, ack.stderr, ack.stdout]).toEqual([0, '', `watchman: ${line.id} acknowledged\n`])
    const last = JSON.parse(readFileSync(join(s.state, 'incidents', 'machine.jsonl'), 'utf8').trim().split('\n').pop())
    expect(last.state).toBe('acked')
    expect(last.ackedAt.slice(0, 4)).toBe(String(new Date().getUTCFullYear()))
    expect(Date.parse(last.ackedAt)).toBeGreaterThanOrEqual(started - 1000)
  }, 120_000)
})

describe('PR review B: install, escalate and the unit', () => {
  const notifications = (l) => l.calls.filter((c) => c.startsWith('/fake/bin/notify-send'))

  it('PR-B M3: install copies each file as HEAD has it, never the work tree; a file not at HEAD is refused', () => {
    const repo = temp('kit-watchman-head-')
    const here = join(repo, '.saen')
    mkdirSync(here)
    for (const file of W.COPIES) copyFileSync(join(CORE, file), join(here, file))
    writeFileSync(join(here, 'process-kit.lock.json'), JSON.stringify({ kitVersion: '1.8.0' }))
    const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', env: Object.fromEntries(Object.entries(process.env).filter(([n]) => !n.startsWith('GIT_'))) })
    git('init', '-q', '-b', 'main')
    git('add', '-A')
    expect(git('commit', '-q', '-m', 'init').status).toBe(0)
    writeFileSync(join(here, 'broker-idle.mjs'), '// a branch edit, not committed\n')
    const l = lab({ here })
    l.system.headFile = W.SYSTEM.headFile
    expect(W.install(ON, l.system)).toBe(0)
    const copy = join(l.state, 'watchman', '1.8.0')
    expect(readFileSync(join(copy, 'broker-idle.mjs')).equals(readFileSync(join(CORE, 'broker-idle.mjs')))).toBe(true)
    git('rm', '-q', '--cached', '.saen/broker-psi.mjs')
    expect(git('commit', '-q', '-m', 'drop').status).toBe(0)
    const m = lab({ here })
    m.system.headFile = W.SYSTEM.headFile
    expect(W.install(ON, m.system)).toBe(1)
    expect(m.err).toEqual(['watchman: .saen/broker-psi.mjs is missing at HEAD; nothing installed'])
  })

  it.each([['disabled', { enabled: 'disabled' }], ['failed', { active: 'failed' }]])('PR-B M7: the same install again with the timer %s: enabled again, exit 0', (_, options) => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    const off = lab({ ...options, here: l.here, state: l.state, node: l.node })
    off.home = l.home
    off.system.home = () => l.home
    expect(W.install(ON, off.system)).toBe(0)
    expect(off.calls).toContain('systemctl --user enable --now saen-watchman.timer')
    expect(off.out[0]).toBe('watchman: the timer was installed but not on; enabled it again')
  })

  it('PR-B M7: the same install with the timer on: nothing to do, only the state is read', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    l.calls.length = 0
    l.out.length = 0
    expect(W.install(ON, l.system)).toBe(0)
    expect(l.out).toEqual(['watchman: the timer is installed already (kit 1.8.0, every 10 min); nothing to do'])
    expect(l.calls.filter((c) => /daemon-reload|enable --now/.test(c))).toEqual([])
  })

  it('PR-B M5: an incident that closes and opens again is notified again (an end-list one, story 115.8)', () => {
    const l = lab()
    addIncident(l, { id: 'hooks-missing-1', level: 'owner', rule: 'hooks-missing', time: ago(l, 40) }, 'machine')
    W.escalate(undefined, l.system)
    expect(notifications(l)).toHaveLength(1)
    addIncident(l, { id: 'hooks-missing-1', level: 'owner', rule: 'hooks-missing', time: ago(l, 5), state: 'done' }, 'machine')
    W.escalate(undefined, l.system)
    expect(JSON.parse(readFileSync(join(l.state, 'watchman', 'notified.json'), 'utf8'))).toEqual({ sent: [], at: new Date(T0).toISOString() })
    l.now += 24 * 60 * MIN
    addIncident(l, { id: 'hooks-missing-1', level: 'owner', rule: 'hooks-missing', time: ago(l, 40) }, 'machine')
    W.escalate(undefined, l.system)
    expect(notifications(l)).toHaveLength(2)
  })

  it('PR-B M10: the service has KillMode=process, so a stack a pass starts outlives the pass', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    expect(unitText(l, 'service').split('\n')).toContain('KillMode=process')
  })

  it('PR-B M2: timer.json records the installing repo', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    const record = join(l.state, 'watchman', '1.8.0', 'timer.json')
    expect(JSON.parse(readFileSync(record, 'utf8')).repo).toBe('/work/repo-a')
    const { repo, ...older } = JSON.parse(readFileSync(record, 'utf8')) // a copy installed before timer.json named its repo
    writeFileSync(record, JSON.stringify(older))
    l.out.length = 0
    expect(W.install(ON, l.system)).toBe(0)
    expect(l.out[0]).toMatch(/^watchman: installed: /)
    expect(JSON.parse(readFileSync(record, 'utf8')).repo).toBe(repo)
  })
})
