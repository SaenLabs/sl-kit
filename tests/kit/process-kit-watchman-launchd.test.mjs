/**
 * process-kit-watchman-launchd.test.mjs — story 117.2: `node .saen/watchman.mjs install` on macOS writes and loads a
 * launchd LaunchAgent (`kit/core/.saen/watchman-launchd.mjs`, called by `watchman-install.mjs`).
 *
 * No test touches the real ~/Library or the real home: each runs with a test system whose home and state folder are
 * temporary folders, whose platform is `darwin` and whose `run` is a fake /bin/launchctl that keeps a loaded flag and
 * records every call. No real launchctl runs (there is none on Linux); the macOS behaviour itself is proven on a Mac
 * in the release proof.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const SCRIPT = join(CORE, 'watchman-install.mjs')
const LABEL = 'io.saenlabs.kit.watchman'
const LAUNCHCTL = '/bin/launchctl'
const T0 = Date.UTC(2026, 11, 18, 12, 0, 0)
const ON = { watchman: { enabled: true, everyMin: 10 } }
const NO_GUI = { code: 125, text: 'Bootstrap failed: 125: Domain does not support specified action\n' }
const NOT_LOADED = { code: 113, text: 'Could not find service "io.saenlabs.kit.watchman" in domain for user gui: 501\n' }
const IO_ERROR = { code: 5, text: 'Bootstrap failed: 5: Input/output error\nmore' }

const scratch = []
afterAll(() => {
  for (const d of scratch) { try { chmodSync(d, 0o700) } catch {} rmSync(d, { recursive: true, force: true }) }
})
function temp(prefix = 'kit-launchd-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}

let W
let L
beforeAll(async () => {
  W = await import(pathToFileURL(SCRIPT).href)
  L = await import(pathToFileURL(join(CORE, 'watchman-launchd.mjs')).href)
})

/** A .saen folder with every file install copies and a lock of `version`. */
function saenFolder(version = '1.8.0') {
  const here = temp('kit-launchd-here-')
  for (const file of W.COPIES) copyFileSync(join(CORE, file), join(here, file))
  writeFileSync(join(here, 'process-kit.lock.json'), JSON.stringify({ kitVersion: version }))
  return here
}

/**
 * A macOS test system with a fake launchctl that keeps `l.mac.loaded` per label. `l.mac`: gui (false: bootstrap says
 * the domain does not support it), disabled (labels print-disabled lists as disabled), slow (prints that still say
 * loaded after a bootout), stuck (a bootout never ends), runs and lastExit (what print shows). Calls go to `calls`.
 */
function lab({ state = temp('kit-launchd-state-'), node = null, label = undefined, stateDir = true, mac = {} } = {}) {
  const l = { home: temp('kit-launchd-home-'), state, here: saenFolder(), out: [], err: [], calls: [], sleeps: [], now: T0 }
  l.mac = { gui: true, disabled: [], slow: 0, stuck: false, runs: 2, lastExit: '0', loaded: new Set(), ...mac }
  l.node = node ?? temp('kit-launchd-node-')
  writeFileSync(join(l.node, 'node'), '#!/bin/sh\n', { mode: 0o755 })
  const fake = (args) => {
    const m = l.mac
    const target = (args[1] ?? '').split('/').slice(2).join('/')
    if (args[0] === 'bootout') return m.loaded.has(target) ? (m.stuck || m.loaded.delete(target), { code: 0, text: '' }) : NOT_LOADED
    if (args[0] === 'print') {
      if (m.slow > 0) return (m.slow -= 1), { code: 0, text: '' }
      return m.loaded.has(target) ? { code: 0, text: `gui/501/${target} = {\n\tstate = not running\n\truns = ${m.runs}\n\tlast exit code = ${m.lastExit}\n}\n` } : NOT_LOADED
    }
    if (args[0] === 'print-disabled') return { code: 0, text: `disabled services = {\n${m.disabled.map((x) => `\t"${x}" => disabled\n`).join('')}\t"com.example.other" => enabled\n}\n` }
    if (args[0] === 'bootstrap') {
      const name = args[2].split('/').pop().replace(/\.plist$/, '')
      if (!m.gui) return NO_GUI
      if (m.disabled.includes(name) || m.loaded.has(name)) return IO_ERROR
      return m.loaded.add(name), { code: 0, text: '' }
    }
    return { code: 64, text: 'usage' }
  }
  l.system = {
    ...W.SYSTEM,
    platform: 'darwin',
    uid: process.getuid(),
    user: () => 'tester',
    home: () => l.home,
    stateDir: () => (stateDir ? l.state : undefined),
    here: () => l.here,
    headFile: (dir, name) => { try { return readFileSync(join(dir, name)) } catch { return null } },
    top: () => '/work/repo-a',
    execPath: () => join(l.node, 'node'),
    repo: () => 'repo-a',
    now: () => l.now,
    out: (line) => l.out.push(line),
    err: (line) => l.err.push(line),
    sleep: (ms) => l.sleeps.push(ms),
    label: () => label,
    run: (file, args) => (l.calls.push([file, ...args].join(' ')), file === LAUNCHCTL ? fake(args) : { code: 127, text: '' }),
  }
  return l
}
const uid = process.getuid()
const agents = (l) => join(l.home, 'Library', 'LaunchAgents')
const plist = (l, label = LABEL) => join(agents(l), `${label}.plist`)
const installedJson = (l) => join(l.state, 'watchman', 'installed.json')
const listAll = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).sort() : [])
const xml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
const strings = (text, key) => [...(new RegExp(`<key>${key}</key>\\s*<array>([\\s\\S]*?)</array>`).exec(text)?.[1] ?? '').matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1])
const loadCalls = (l, label = LABEL) => [`${LAUNCHCTL} bootout gui/${uid}/${label}`, `${LAUNCHCTL} print gui/${uid}/${label}`, `${LAUNCHCTL} bootstrap gui/${uid} ${plist(l, label)}`]

describe('install on macOS', () => {
  it('writes the plist (0644, this user\'s), the copy and installed.json, then bootout, print until gone, bootstrap in gui/<uid>', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    expect(l.err).toEqual([])
    const copy = join(l.state, 'watchman', '1.8.0')
    const stat = lstatSync(plist(l))
    expect([stat.isFile(), stat.mode & 0o777, stat.uid]).toEqual([true, 0o644, uid])
    expect(statSync(agents(l)).mode & 0o022).toBe(0)
    expect(readdirSync(agents(l))).toEqual([`${LABEL}.plist`]) // no draft left beside it
    expect(readdirSync(copy).sort()).toEqual([...W.COPIES, 'settings.json', 'timer.json'].sort())
    expect(W.COPIES).toContain('watchman-launchd.mjs')
    expect(JSON.parse(readFileSync(join(copy, 'timer.json'), 'utf8'))).toEqual({ kitVersion: '1.8.0', everyMin: 10, nodeDir: l.node, installedAt: new Date(T0).toISOString(), repo: '/work/repo-a' })
    expect(JSON.parse(readFileSync(installedJson(l), 'utf8'))).toEqual({ version: '1.8.0', at: new Date(T0).toISOString() })
    expect(l.calls).toEqual(loadCalls(l))
    expect(l.calls.some((c) => / (load|unload) /.test(c))).toBe(false)
    expect(l.out).toEqual([`watchman: installed: a LaunchAgent every 10 min, kit 1.8.0 copy in ${copy}`])
  })

  it('the plist runs node <copy>/watchman.mjs pass --installed as a list, absolute paths, no shell, at load and every everyMin x 60 s', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    const text = readFileSync(plist(l), 'utf8')
    const copy = join(l.state, 'watchman', '1.8.0')
    expect(text.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"')).toBe(true)
    expect(strings(text, 'ProgramArguments')).toEqual([join(l.node, 'node'), join(copy, 'watchman.mjs'), 'pass', '--installed'])
    expect(text).not.toMatch(/\/bin\/(?:ba|z)?sh|<string>-c<\/string>|\/usr\/bin\/env/)
    expect(text).toContain(`<key>Label</key><string>${LABEL}</string>`)
    expect(text).toContain('<key>StartInterval</key><integer>600</integer>')
    expect(text).toContain('<key>RunAtLoad</key><true/>')
    expect(text).toContain('<key>ProcessType</key><string>Background</string>')
    expect(text).toContain('<key>AbandonProcessGroup</key><true/>')
    expect(text).toContain(`<key>WorkingDirectory</key><string>${copy}</string>`)
    // 1.9.6 review (L1): /usr/local/bin and /opt/homebrew/bin added (docker on a Mac); it was <node>:/usr/bin:/bin:/usr/sbin:/sbin
    expect(text).toContain(`<key>PATH</key><string>${l.node}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>`)
    expect(text).toContain(`<key>SAEN_STATE_DIR</key><string>${l.state}</string>`)
    const log = join(l.state, 'watchman', 'launchd.log')
    expect(text).toContain(`<key>StandardOutPath</key><string>${log}</string>`)
    expect(text).toContain(`<key>StandardErrorPath</key><string>${log}</string>`)
    expect(text).not.toContain(l.here) // the repo's work tree is named nowhere
  })

  it('a state folder that is not overridden: no SAEN_STATE_DIR in the plist, the copy in ~/.saen-kit', () => {
    const l = lab({ stateDir: false })
    expect(W.install(ON, l.system)).toBe(0)
    const text = readFileSync(plist(l), 'utf8')
    expect(text).not.toContain('SAEN_STATE_DIR')
    expect(strings(text, 'ProgramArguments')[1]).toBe(join(l.home, '.saen-kit', 'watchman', '1.8.0', 'watchman.mjs'))
  })

  it('a second install replaces the agent cleanly: bootout, then bootstrap again; another kit version drops the old copy', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    l.calls.length = 0
    expect(W.install({ watchman: { enabled: true, everyMin: 15 } }, l.system)).toBe(0)
    expect(l.calls).toEqual(loadCalls(l))
    expect(readFileSync(plist(l), 'utf8')).toContain('<integer>900</integer>')
    expect(readdirSync(agents(l))).toEqual([`${LABEL}.plist`])
    l.here = saenFolder('1.9.0')
    l.out.length = 0
    expect(W.install(ON, l.system)).toBe(0)
    expect(l.out[0]).toBe('watchman: kit 1.8.0 -> 1.9.0; the agent runs the 1.9.0 copy now')
    expect(readdirSync(join(l.state, 'watchman')).sort()).toEqual(['1.9.0', 'installed.json'])
    expect(W.timerState(l.system)).toMatchObject({ installed: true, on: true, agent: 'loaded', kitVersion: '1.9.0', everyMin: 10, nodeDir: l.node })
  })

  it('a bootout that is not instant: print is polled every 250 ms until the label is gone, then bootstrap', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    l.calls.length = 0
    l.mac.slow = 2
    expect(W.install(ON, l.system)).toBe(0)
    expect(l.sleeps).toEqual([250, 250])
    expect(l.calls.filter((c) => c.includes(' print '))).toHaveLength(3)
    expect(l.calls.at(-1)).toBe(`${LAUNCHCTL} bootstrap gui/${uid} ${plist(l)}`)
  })

  // 1.9.6 review (L3): it went on to a bootstrap that failed and removed the plist and installed.json while the old job
  // stayed loaded ("nothing installed"); now it stops before the bootstrap and keeps both
  it('a bootout that never ends: at most 20 polls (5 s), then exit 1 "still unloading", no bootstrap, the plist and installed.json kept', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    l.mac.stuck = true
    l.err.length = 0
    l.calls.length = 0
    expect(W.install(ON, l.system)).toBe(1)
    expect(l.sleeps).toHaveLength(20)
    expect(l.err).toEqual([`watchman: the agent ${LABEL} is still unloading after 5 s: run install again`])
    expect(l.calls.some((c) => c.includes(' bootstrap '))).toBe(false)
    expect([existsSync(plist(l)), existsSync(installedJson(l))]).toEqual([true, true])
    l.mac.stuck = false
    l.mac.loaded.clear() // the bootout ended later: a retry is a clean install
    expect(W.install(ON, l.system)).toBe(0)
  })

  it('no GUI session (ssh, the login screen): fails closed: the plist and installed.json removed, one line, exit 1', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0) // an earlier install from the desktop left a record
    expect(existsSync(installedJson(l))).toBe(true)
    l.mac.gui = false
    l.mac.loaded.clear()
    l.out.length = 0
    expect(W.install(ON, l.system)).toBe(1)
    expect(l.err).toEqual(["watchman: no desktop session of this user here (ssh or the login screen), so launchd cannot load the agent; run install from Terminal in the Mac's own desktop session; nothing installed"])
    expect(l.out).toEqual([])
    expect([existsSync(plist(l)), existsSync(installedJson(l))]).toEqual([false, false]) // a repo's pass is not silenced by a watcher that does not run
    l.out.length = 0
    expect(W.status(l.system)).toBe(0)
    expect(l.out.slice(0, 2)).toEqual(['watchman: NOT alive: not installed', 'watchman: LaunchAgent not installed, every - min, kit - copy; last pass never'])
  })

  it('a label the user disabled: fails closed with the line that says how to enable it', () => {
    const l = lab({ mac: { disabled: [LABEL] } })
    expect(W.install(ON, l.system)).toBe(1)
    expect(l.err).toEqual([`watchman: the agent ${LABEL} is disabled for this user; enable the item in System Settings > General > Login Items, or run ${LAUNCHCTL} enable gui/${uid}/${LABEL}, then install again; nothing installed`])
    expect([existsSync(plist(l)), existsSync(installedJson(l))]).toEqual([false, false])
  })

  it('XML escaping: a state folder and a node folder with & < > and quotes are escaped and read back the same', () => {
    const state = join(temp(), `st&te <"x'> folder`)
    mkdirSync(state, { mode: 0o700 })
    const node = join(temp(), 'n&de<dir>')
    mkdirSync(node)
    const l = lab({ state, node })
    expect(W.install(ON, l.system)).toBe(0)
    const text = readFileSync(plist(l), 'utf8')
    expect(strings(text, 'ProgramArguments')).toEqual([xml(join(node, 'node')), xml(join(state, 'watchman', '1.8.0', 'watchman.mjs')), 'pass', '--installed'])
    const body = text.replace(/^<\?xml[^\n]*\n<!DOCTYPE[^\n]*\n<!--[^\n]*-->\n/, '').replace(/<\/?[a-zA-Z]+(?: version="1\.0")?\/?>/g, '')
    expect(body).not.toMatch(/[<>]/) // no raw < or > is left outside the tags
    expect(body).not.toMatch(/&(?!amp;|lt;|gt;|quot;|apos;)/)
    expect(W.timerState(l.system)).toMatchObject({ installed: true, kitVersion: '1.8.0', everyMin: 10, nodeDir: node })
  })
})

describe('refusals: links and files the kit did not write', () => {
  it('a plist path that is a link is refused: exit 1, nothing copied, nothing started, the link target untouched', () => {
    const l = lab()
    mkdirSync(agents(l), { recursive: true })
    const target = join(temp(), 'elsewhere.plist')
    writeFileSync(target, 'mine\n')
    symlinkSync(target, plist(l))
    expect(W.install(ON, l.system)).toBe(1)
    expect(l.err).toEqual([`watchman: ~/Library/LaunchAgents/${LABEL}.plist is a link or not this user's own file; nothing installed`])
    expect([listAll(l.state), l.calls]).toEqual([[], []])
    expect(readFileSync(target, 'utf8')).toBe('mine\n')
    expect(W.uninstall(l.system)).toBe(1)
    expect(lstatSync(plist(l)).isSymbolicLink()).toBe(true)
  })

  it('a LaunchAgents folder that is a link is refused, and so is a ~/Library that is a link', () => {
    const l = lab()
    mkdirSync(join(l.home, 'Library'))
    const elsewhere = temp()
    symlinkSync(elsewhere, agents(l))
    expect(W.install(ON, l.system)).toBe(1)
    expect(l.err).toEqual(['watchman: ~/Library/LaunchAgents is a link or not a folder of this user; nothing installed'])
    expect([listAll(elsewhere), listAll(l.state), l.calls]).toEqual([[], [], []])
    const m = lab()
    symlinkSync(temp(), join(m.home, 'Library'))
    expect(W.install(ON, m.system)).toBe(1)
    expect(m.err).toEqual(['watchman: ~/Library is a link or not a folder of this user; nothing installed'])
  })

  it('a plist the kit did not write is never overwritten or removed', () => {
    const l = lab()
    mkdirSync(agents(l), { recursive: true })
    writeFileSync(plist(l), '<?xml version="1.0"?>\n<plist version="1.0"><dict/></plist>\n')
    expect(W.install(ON, l.system)).toBe(1)
    expect(l.err).toEqual([`watchman: ~/Library/LaunchAgents/${LABEL}.plist was not written by the kit; nothing installed`])
    expect(W.uninstall(l.system)).toBe(1)
    expect(readFileSync(plist(l), 'utf8')).toContain('<dict/>')
    expect(l.calls).toEqual([])
  })
})

describe('uninstall and status on macOS', () => {
  it('uninstall: bootout, the plist, the copies and installed.json removed; other state kept; again: nothing installed', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    writeFileSync(join(l.state, 'watchman', 'last-pass'), 'x', { mode: 0o600 })
    writeFileSync(join(agents(l), 'other.plist'), 'mine\n')
    l.calls.length = 0
    l.out.length = 0
    expect(W.uninstall(l.system)).toBe(0)
    expect(l.calls).toEqual([`${LAUNCHCTL} bootout gui/${uid}/${LABEL}`])
    expect(l.mac.loaded.size).toBe(0)
    expect(readdirSync(agents(l))).toEqual(['other.plist'])
    expect(readdirSync(join(l.state, 'watchman'))).toEqual(['last-pass'])
    expect(l.out).toEqual(['watchman: uninstalled: the agent is stopped, its plist and copies removed'])
    l.calls.length = 0
    l.out.length = 0
    expect(W.uninstall(l.system)).toBe(0)
    // 1.9.6 review (L2): bootout runs with no plist too (a job left loaded); it ran nothing then
    expect([l.out, l.calls]).toEqual([['watchman: nothing installed'], [`${LAUNCHCTL} bootout gui/${uid}/${LABEL}`]])
  })

  it('status loaded: print in gui/<uid> exits 0; the last pass time, the runs and the last exit code', () => {
    const l = lab({ mac: { runs: 7, lastExit: '1' } })
    expect(W.install(ON, l.system)).toBe(0)
    writeFileSync(join(l.state, 'watchman', 'last-pass'), '2026-12-18T11:55:00.000Z\n', { mode: 0o600 })
    l.calls.length = 0
    l.out.length = 0
    expect(W.status(l.system)).toBe(0)
    expect(l.out).toEqual(['watchman: NOT alive: last exit code 1', 'watchman: LaunchAgent loaded, every 10 min, kit 1.8.0 copy; last pass 2026-12-18T11:55:00.000Z; runs 7; last exit code 1'])
    expect(l.calls).toEqual([`${LAUNCHCTL} print gui/${uid}/${LABEL}`])
    expect(W.timerState(l.system)).toMatchObject({ installed: true, on: true, agent: 'loaded', runs: 7, lastExit: '1', lastRun: '2026-12-18T11:55:00.000Z', linger: null })
  })

  it('status not loaded, disabled, and not installed (no plist: launchctl not asked)', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    l.mac.loaded.clear() // booted out by hand
    l.out.length = 0
    expect(W.status(l.system)).toBe(0)
    expect(l.out).toEqual(['watchman: NOT alive: agent not loaded', 'watchman: LaunchAgent not loaded, every 10 min, kit 1.8.0 copy; last pass never'])
    l.mac.disabled = [LABEL]
    l.out.length = 0
    expect(W.status(l.system)).toBe(0)
    expect(l.out).toEqual(['watchman: NOT alive: agent not loaded', 'watchman: LaunchAgent disabled, every 10 min, kit 1.8.0 copy; last pass never'])
    const m = lab()
    expect(W.status(m.system)).toBe(0)
    expect(m.out).toEqual(['watchman: NOT alive: not installed', 'watchman: LaunchAgent not installed, every - min, kit - copy; last pass never'])
    expect(m.calls).toEqual([])
  })

  it('status: a node that moved gets its line; a pass log with EPERM gets the privacy line, once', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    rmSync(join(l.node, 'node'))
    writeFileSync(join(l.state, 'watchman', 'launchd.log'), "Error: EPERM: operation not permitted, scandir '~/Documents/repo'\nOperation not permitted\n")
    l.out.length = 0
    expect(W.status(l.system)).toBe(0)
    expect(l.out).toEqual([
      'watchman: NOT alive: no pass yet',
      'watchman: LaunchAgent loaded, every 10 min, kit 1.8.0 copy; last pass never; runs 2; last exit code 0',
      `watchman: node moved: ${join(l.node, 'node')} is gone; run node .saen/watchman.mjs install again`,
      'watchman: the watcher cannot read repos in Documents/Desktop/Downloads: grant node access in System Settings > Privacy & Security > Files and Folders / Full Disk Access, or keep the repos elsewhere',
    ])
    writeFileSync(join(l.state, 'watchman', 'launchd.log'), 'watchman: pass done\n')
    writeFileSync(join(l.node, 'node'), '#!/bin/sh\n', { mode: 0o755 })
    l.out.length = 0
    expect(W.status(l.system)).toBe(0)
    expect(l.out).toHaveLength(2) // the alive line and the agent line
  })

  it('the timer state watchman.mjs status prints carries the agent word on macOS and none on Linux (its linger stays)', () => {
    const l = lab()
    expect(W.install(ON, l.system)).toBe(0)
    expect(W.timerState(l.system).agent).toBe('loaded')
    l.system.platform = 'linux'
    l.system.run = () => ({ code: 1, text: '' })
    expect('agent' in W.timerState(l.system)).toBe(false)
  })
})

describe('SAEN_WATCHMAN_LABEL: a test label for scenes, validated', () => {
  it('a valid override names the plist file, its Label and every launchctl target; nothing else carries it', () => {
    const label = `${LABEL}.scene-1`
    const l = lab({ label })
    expect(W.install(ON, l.system)).toBe(0)
    expect(l.err).toEqual([])
    expect(listAll(l.home)).toEqual(['Library', join('Library', 'LaunchAgents'), join('Library', 'LaunchAgents', `${label}.plist`)])
    expect(readFileSync(plist(l, label), 'utf8')).toContain(`<key>Label</key><string>${label}</string>`)
    expect(l.calls).toEqual(loadCalls(l, label))
    for (const name of listAll(l.state)) expect(name).not.toContain('scene-1')
    expect(W.status(l.system)).toBe(0)
    expect(l.calls.at(-1)).toBe(`${LAUNCHCTL} print gui/${uid}/${label}`)
    expect(W.uninstall(l.system)).toBe(0)
    expect(l.calls.at(-1)).toBe(`${LAUNCHCTL} bootout gui/${uid}/${label}`)
    expect(readdirSync(agents(l))).toEqual([])
  })

  it.each([['../../escape'], ['com.example.other'], [`${LABEL}.UPPER`], [`${LABEL}.a/b`], [`${LABEL}.a.b`], [`${LABEL}.${'x'.repeat(33)}`], [`${LABEL}.x; rm -rf ~`], [`${LABEL}.`]])('an invalid override %j: one line, the constant used', (label) => {
    const l = lab({ label })
    expect(W.install(ON, l.system)).toBe(0)
    expect(l.err).toEqual([`watchman: SAEN_WATCHMAN_LABEL is not ${LABEL} or ${LABEL}.<a-z, 0-9, ->; the label ${LABEL} is used`])
    expect(readdirSync(agents(l))).toEqual([`${LABEL}.plist`])
    expect(l.calls).toEqual(loadCalls(l))
    expect(listAll(l.home).some((name) => name.includes('escape'))).toBe(false)
  })

  it('without a test system it reads the environment variable', () => {
    const before = process.env.SAEN_WATCHMAN_LABEL
    try {
      const sys = { err: () => {} }
      process.env.SAEN_WATCHMAN_LABEL = `${LABEL}.env`
      expect(L.labelOf(sys)).toBe(`${LABEL}.env`)
      process.env.SAEN_WATCHMAN_LABEL = 'bad label'
      expect(L.labelOf(sys)).toBe(LABEL)
      delete process.env.SAEN_WATCHMAN_LABEL
      expect(L.labelOf(sys)).toBe(LABEL)
    } finally {
      if (before === undefined) delete process.env.SAEN_WATCHMAN_LABEL
      else process.env.SAEN_WATCHMAN_LABEL = before
    }
  })
})

describe('story 119.18 DW-3: on macOS the first status line says whether the watchman is alive', () => {
  const pass = (l, minutes) => {
    const at = new Date(l.now - minutes * 60_000).toISOString()
    writeFileSync(join(l.state, 'watchman', 'last-pass'), `${at}\n`, { mode: 0o600 })
    return at
  }
  const statusOf = (l) => {
    l.out.length = 0
    expect(W.status(l.system)).toBe(0)
    return l.out
  }

  it('loaded, two passes, the last 4 min ago with exit 0: `watchman: alive` with the next pass within one interval; the agent line follows unchanged', () => {
    const l = lab({ mac: { runs: 2, lastExit: '0' } })
    expect(W.install(ON, l.system)).toBe(0)
    const at = pass(l, 4)
    expect(statusOf(l)).toEqual([
      `watchman: alive: last pass 4 min ago (${at}), next in about 6 min`,
      `watchman: LaunchAgent loaded, every 10 min, kit 1.8.0 copy; last pass ${at}; runs 2; last exit code 0`,
    ])
  })

  it('a last exit code other than 0, a pass over 3 intervals old, a pass in the future, the agent not loaded: NOT alive', () => {
    const l = lab({ mac: { lastExit: '78' } })
    expect(W.install(ON, l.system)).toBe(0)
    pass(l, 4)
    expect(statusOf(l)[0]).toBe('watchman: NOT alive: last exit code 78')
    l.mac.lastExit = '0'
    const old = pass(l, 45)
    expect(statusOf(l)[0]).toBe(`watchman: NOT alive: last pass 45 min ago (${old}), over 3 intervals`)
    const ahead = pass(l, -120)
    expect(statusOf(l)[0]).toBe(`watchman: NOT alive: a last pass time in the future (${ahead})`)
    l.mac.loaded.clear()
    pass(l, 4)
    expect(statusOf(l)[0]).toBe('watchman: NOT alive: agent not loaded')
  })

  it('the real `watchman.mjs status` on macOS starts with the alive line, then its 1.9.7 timer line; a last exit code 78 is NOT alive (live row 39)', async () => {
    const M = await import(pathToFileURL(join(CORE, 'watchman.mjs')).href)
    const mods = { 'watchman-install.mjs': W, 'watchman-alive.mjs': await import(pathToFileURL(join(CORE, 'watchman-alive.mjs')).href) }
    const l = lab({ mac: { runs: 2, lastExit: '0' } })
    expect(W.install(ON, l.system)).toBe(0)
    const at = pass(l, 4)
    const run = async (out = []) => [await M.main(['status'], { ...M.SYSTEM, ...l.system, wall: () => l.now, out: (t) => out.push(t), err: (t) => out.push(`err ${t}`), module: (name) => Promise.resolve(mods[name] ?? null) }), ...out.join('').split('\n').slice(0, 2)]
    expect(await run()).toEqual([0, `watchman: alive: last pass 4 min ago (${at}), next in about 6 min`, `watchman: timer installed, every 10 min, loaded, last run ${at}`])
    l.mac.lastExit = '78'
    expect(await run()).toEqual([0, 'watchman: NOT alive: last exit code 78', `watchman: timer installed, every 10 min, loaded, last run ${at}`])
  })

  it('watchman-launchd.mjs takes it by one import and one call (agentLines)', () => {
    const text = readFileSync(join(CORE, 'watchman-launchd.mjs'), 'utf8')
    expect(text.match(/from '\.\/watchman-alive\.mjs'/g)).toHaveLength(1)
    expect(text.match(/aliveLine\(/g)).toHaveLength(1)
  })
})

describe('Linux is unchanged', () => {
  it('a Linux install still writes the two systemd units, starts only systemctl and loginctl, and writes no plist', () => {
    const l = lab()
    l.system.platform = 'linux'
    l.system.run = (file, args) => (l.calls.push([file, ...args].join(' ')), file === 'loginctl' ? { code: 0, text: 'Linger=yes\n' } : { code: 0, text: args[1] === 'is-active' ? 'active\n' : '' })
    expect(W.install(ON, l.system)).toBe(0)
    expect(l.calls).toEqual(['systemctl --user show-environment', 'systemctl --user daemon-reload', 'systemctl --user enable --now saen-watchman.timer', 'loginctl show-user tester --property=Linger'])
    expect(readdirSync(join(l.home, '.config', 'systemd', 'user')).sort()).toEqual(['saen-watchman.service', 'saen-watchman.timer'])
    expect(existsSync(join(l.home, 'Library'))).toBe(false)
  })
})
