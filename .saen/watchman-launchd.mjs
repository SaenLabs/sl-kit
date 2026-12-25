// watchman-launchd.mjs: the watchman's launchd LaunchAgent on macOS, the counterpart of the user systemd timer on Linux.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by
// watchman-install.mjs, whose install, uninstall, timerState and status call it on macOS (`system.platform` darwin);
// it has no command line, and importing it runs nothing. It uses Node built-ins and watchman-alive.mjs (1.9.8). It starts only /bin/launchctl,
// from a list of arguments and never through a shell. The system argument of each function is watchman-install.mjs's.
//
// THE AGENT (kit 1.9.6): `~/Library/LaunchAgents/<LABEL>.plist`, mode 0644, the user's own file, written through a
// draft in the same folder and a rename. Its third line is MARK; a plist without it is never overwritten or removed.
// The folder is made (0755) when missing; a plist or a folder (the LaunchAgents folder or ~/Library) that is a link or
// not this user's own is refused. The plist runs ProgramArguments [<the node that ran install>, <copy>/watchman.mjs,
// pass, --installed]: absolute paths, no shell, no PATH lookup; EnvironmentVariables PATH is the node's folder, then
// /usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin, and SAEN_STATE_DIR only when the state folder is overridden (as the Linux unit);
// StartInterval everyMin x 60 seconds, RunAtLoad true (a first pass at once and after each login), ProcessType
// Background, AbandonProcessGroup true (a stack a pass starts outlives it, as KillMode=process on Linux),
// StandardOutPath and StandardErrorPath <state folder>/watchman/launchd.log (not rotated). Every value is escaped for XML.
//
//   LABEL                       the agent's fixed label (no user input in it)
//   labelOf(system)             LABEL, or, for tests and scenes only, SAEN_WATCHMAN_LABEL when it is LABEL plus one
//                               `.<1 to 32 of a-z, 0-9, ->` part (anything else: one line, LABEL). Used only for the
//                               plist's file name in ~/Library/LaunchAgents, its Label and the launchctl target
//   plistText(facts)            the plist for { node, copy, state: { path, overridden }, everyMin }
//   agentInstall(ctx, system)   ctx: { everyMin, kitVersion, nodePath, copy, state, write, copied, recorded,
//                               removeOld }. Checks the folders and the plist, then copied() (the copy and timer.json,
//                               as on Linux), writes the plist, then `launchctl bootout gui/<uid>/<label>` (its failure
//                               is "not loaded": fine), then `launchctl print gui/<uid>/<label>` every 250 ms until it
//                               fails (bootout is not instant; at most 5 s: still loaded then, one line "still
//                               unloading: run install again", exit 1, the plist and installed.json kept), then
//                               `launchctl bootstrap gui/<uid> <plist>`. Loaded: recorded() (installed.json) and the copies of other versions removed.
//                               A bootstrap that fails closes the install: the plist and installed.json removed, one
//                               line (a label the user disabled, from `launchctl print-disabled gui/<uid>`: enable it;
//                               no GUI session, over ssh or at the login screen: run install from Terminal in the
//                               Mac's own desktop session; else launchctl's first line), exit 1
//   agentUninstall(ctx, system) ctx: { removeCopies, installedPath }. bootout (always, a plist gone too), the plist, the copies and installed.json
//                               removed. The machine has no watcher until install runs again. The exit code
//   agentState(system)          { installed, on: loaded (`launchctl print gui/<uid>/<label>` exit 0), everyMin,
//                               kitVersion, nodeDir, agent: 'loaded', 'not loaded' or 'disabled', runs, lastExit }
//   agentNode(system)           { nodeDir } of the kit's plist (its ProgramArguments' node; null when unreadable), or
//                               null when no kit plist is there: watchman-install.mjs checkNode's facts on macOS
//   agentLines(t, statePath, now)  status's lines for agentState t plus lastRun: the alive line (watchman-alive.mjs,
//                               kit 1.9.8; now in ms); the agent line; `node moved` when the
//                               plist's node is gone; one line when the pass log (its last 64 KiB) shows EPERM, which
//                               a launchd-started node gets in ~/Documents, ~/Desktop and ~/Downloads (no consent)
//
// Exit codes: 0 done; 1 refused (a link or another user's folder or plist, a plist the kit did not write, a launchctl
// that failed). macOS facts this file is written against: launchctl bootstrap needs the user's GUI session; a loaded
// label cannot be bootstrapped again until bootout ends; a disabled label cannot be bootstrapped; `launchctl print`
// shows `runs = N` and `last exit code = C`; StartInterval does not fire while the Mac sleeps (the next one runs
// after wake); a launchd-started process has no privacy consent for ~/Documents, ~/Desktop or ~/Downloads.
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, statSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { aliveLine } from './watchman-alive.mjs'

const NAME = 'watchman'
export const LABEL = 'io.saenlabs.kit.watchman'
export const LAUNCHCTL = '/bin/launchctl'
export const MARK = '<!-- saen-watchman: written by the process kit (node .saen/watchman.mjs uninstall removes it) -->'
const SYSTEM_PATH = '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin' // docker and Homebrew's tools: Intel, Apple silicon
const NO_GUI = /Domain does not support specified action|Could not find domain|Bootstrap failed: 125\b/i
const SHOWN_MAX = 200
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const xml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
const unxml = (text) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
const plain = (text) => String(text ?? '').replace(/[\u0000-\u001f\u007f]/g, '?').slice(0, SHOWN_MAX) // eslint-disable-line no-control-regex

const OVERRIDE = /^io\.saenlabs\.kit\.watchman(\.[a-z0-9-]{1,32})?$/

/** See the top of this file. The test label, or LABEL (with one line when the override is not one). */
export function labelOf(system) {
  const given = typeof system.label === 'function' ? system.label() : process.env.SAEN_WATCHMAN_LABEL
  if (given === undefined || given === '') return LABEL
  if (typeof given === 'string' && OVERRIDE.test(given)) return given
  system.err(`${NAME}: SAEN_WATCHMAN_LABEL is not ${LABEL} or ${LABEL}.<a-z, 0-9, ->; the label ${LABEL} is used`)
  return LABEL
}

const agentsDir = (system) => join(system.home(), 'Library', 'LaunchAgents')
export const plistPath = (system, label = LABEL) => join(agentsDir(system), `${label}.plist`)
const domain = (system) => `gui/${system.uid}`

/** See the top of this file. */
export function plistText({ node, copy, state, everyMin, label = LABEL }) {
  const string = (value) => `<string>${xml(value)}</string>`
  const env = [['PATH', `${dirname(node)}:${SYSTEM_PATH}`], ...(state.overridden ? [['SAEN_STATE_DIR', state.path]] : [])]
  const log = join(state.path, NAME, 'launchd.log')
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    MARK,
    '<plist version="1.0">',
    '<dict>',
    `  <key>Label</key>${string(label)}`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...[node, join(copy, 'watchman.mjs'), 'pass', '--installed'].map((arg) => `    ${string(arg)}`),
    '  </array>',
    `  <key>WorkingDirectory</key>${string(copy)}`,
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    ...env.map(([key, value]) => `    <key>${key}</key>${string(value)}`),
    '  </dict>',
    `  <key>StartInterval</key><integer>${everyMin * 60}</integer>`,
    '  <key>RunAtLoad</key><true/>',
    `  <key>ProcessType</key>${string('Background')}`,
    '  <key>AbandonProcessGroup</key><true/>',
    `  <key>StandardOutPath</key>${string(log)}`,
    `  <key>StandardErrorPath</key>${string(log)}`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n')
}

/** What a kit plist says: { kitVersion, everyMin, nodeDir }, each null when it cannot be read. */
function plistFacts(text) {
  const args = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(text ?? '')?.[1] ?? ''
  const [node, script] = [...args.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => unxml(m[1]))
  const every = /<key>StartInterval<\/key><integer>(\d+)<\/integer>/.exec(text ?? '')?.[1]
  return {
    kitVersion: /\/watchman\/([^/]+)\/watchman\.mjs$/.exec(script ?? '')?.[1] ?? null,
    everyMin: every && Number(every) % 60 === 0 ? Number(every) / 60 : null,
    nodeDir: node ? dirname(node) : null,
  }
}

/** The plist's text: null when there is none; throws when it is a link, not a file or not this user's. */
function readPlist(system, label) {
  const path = plistPath(system, label)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat === undefined) return null
  if (!stat.isFile() || stat.uid !== system.uid) throw new Error(`~/Library/LaunchAgents/${label}.plist is a link or not this user's own file`)
  return readFileSync(path, 'utf8')
}

const isOurs = (text) => typeof text === 'string' && text.split('\n')[2] === MARK

/** ~/Library and ~/Library/LaunchAgents: folders of this user, not links; made when missing. Throws otherwise. */
function agentFolders(system) {
  for (const [path, mode, shown] of [[join(system.home(), 'Library'), 0o700, '~/Library'], [agentsDir(system), 0o755, '~/Library/LaunchAgents']]) {
    let stat = lstatSync(path, { throwIfNoEntry: false })
    if (stat === undefined) {
      mkdirSync(path, { mode })
      stat = lstatSync(path)
    }
    if (!stat.isDirectory() || stat.uid !== system.uid) throw new Error(`${shown} is a link or not a folder of this user`)
  }
}

function launchctl(args, system) {
  const ran = attempt(() => system.run(LAUNCHCTL, args), { code: null, text: '', error: 'not started' })
  return { ok: ran.code === 0, why: plain(String(ran.text ?? '').trim().split('\n')[0] || ran.error || `exit ${ran.code}`), text: String(ran.text ?? '') }
}

const pause = (system, ms) => (system.sleep ? system.sleep(ms) : Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms))
const POLL_MS = 250
const POLL_MAX = 20

/** Whether `launchctl print-disabled gui/<uid>` lists the label as disabled (`=> disabled`, or `=> true` on older macOS). */
function disabled(system, label) {
  const ran = launchctl(['print-disabled', domain(system)], system)
  return ran.ok && ran.text.split('\n').some((line) => line.trim() === `"${label}" => disabled` || line.trim() === `"${label}" => true`)
}

/** The one line a failed bootstrap gets. */
function bootstrapFailed(system, label, loaded) {
  if (disabled(system, label)) return `${NAME}: the agent ${label} is disabled for this user; enable the item in System Settings > General > Login Items, or run ${LAUNCHCTL} enable ${domain(system)}/${label}, then install again; nothing installed`
  if (NO_GUI.test(loaded.text)) return `${NAME}: no desktop session of this user here (ssh or the login screen), so launchd cannot load the agent; run install from Terminal in the Mac's own desktop session; nothing installed`
  return `${NAME}: launchctl bootstrap ${domain(system)} failed: ${loaded.why}; nothing installed`
}

/** See the top of this file. */
export function agentInstall({ everyMin, kitVersion, nodePath, copy, state, write, copied, recorded, removeOld, installedPath }, system) {
  if (!Number.isSafeInteger(system.uid) || system.uid < 0) return system.err(`${NAME}: no user id here; nothing installed`), 1
  const label = labelOf(system)
  let before
  try {
    agentFolders(system)
    before = readPlist(system, label)
  } catch (error) {
    return system.err(`${NAME}: ${plain(error.message)}; nothing installed`), 1
  }
  if (before !== null && !isOurs(before)) return system.err(`${NAME}: ~/Library/LaunchAgents/${label}.plist was not written by the kit; nothing installed`), 1
  copied()
  const path = plistPath(system, label)
  write(path, plistText({ node: nodePath, copy, state, everyMin, label }), 0o644)
  launchctl(['bootout', `${domain(system)}/${label}`], system) // fails when not loaded: that is fine
  let busy = true
  for (let i = 0; i < POLL_MAX && (busy = launchctl(['print', `${domain(system)}/${label}`], system).ok); i += 1) pause(system, POLL_MS)
  if (busy) return system.err(`${NAME}: the agent ${label} is still unloading after ${(POLL_MAX * POLL_MS) / 1000} s: run install again`), 1 // the plist and installed.json kept: the old job still runs; a retry is a clean install
  const loaded = launchctl(['bootstrap', domain(system), path], system)
  if (!loaded.ok) { // closed: no plist and no record of a watcher that does not run
    attempt(() => unlinkSync(path))
    attempt(() => unlinkSync(installedPath))
    return system.err(bootstrapFailed(system, label, loaded)), 1
  }
  recorded()
  const was = plistFacts(before).kitVersion
  removeOld()
  if (was !== null && was !== kitVersion) system.out(`${NAME}: kit ${plain(was)} -> ${kitVersion}; the agent runs the ${kitVersion} copy now`)
  system.out(`${NAME}: installed: a LaunchAgent every ${everyMin} min, kit ${kitVersion} copy in ${plain(copy)}`)
  return 0
}

/** See the top of this file. */
export function agentUninstall({ removeCopies, installedPath }, system) {
  const label = labelOf(system)
  let text
  try {
    text = readPlist(system, label)
  } catch (error) {
    return system.err(`${NAME}: ${plain(error.message)}; nothing removed`), 1
  }
  if (text !== null && !isOurs(text)) return system.err(`${NAME}: ~/Library/LaunchAgents/${label}.plist was not written by the kit; nothing removed`), 1
  // always: a job still loaded after its plist was deleted fails every interval; its failure is "not loaded": fine
  const stopped = launchctl(['bootout', `${domain(system)}/${label}`], system).ok
  if (text !== null) unlinkSync(plistPath(system, label))
  removeCopies()
  attempt(() => unlinkSync(installedPath))
  system.out(text !== null || stopped ?`${NAME}: uninstalled: the agent is stopped, its plist and copies removed` : `${NAME}: nothing installed`)
  return 0
}

/** See the top of this file. */
export function agentState(system) {
  const label = labelOf(system)
  const text = attempt(() => readPlist(system, label))
  const installed = isOurs(text)
  const facts = installed ? plistFacts(text) : { kitVersion: null, everyMin: null, nodeDir: null }
  const shown = installed ? launchctl(['print', `${domain(system)}/${label}`], system) : { ok: false, text: '' }
  const runs = /^\s*runs = (\d+)\s*$/m.exec(shown.ok ? shown.text : '')?.[1]
  const lastExit = /^\s*last exit code = (.+?)\s*$/m.exec(shown.ok ? shown.text : '')?.[1]
  const agent = shown.ok ? 'loaded' : installed && disabled(system, label) ? 'disabled' : 'not loaded'
  return { installed, on: shown.ok, ...facts, agent, runs: runs === undefined ? null : Number(runs), lastExit: lastExit === undefined ? null : plain(lastExit).slice(0, 40) }
}

/** See the top of this file. */
export function agentNode(system) {
  const text = attempt(() => readPlist(system, labelOf(system)))
  return isOurs(text) ? { nodeDir: plistFacts(text).nodeDir } : null
}

const EPERM = /\bEPERM\b|Operation not permitted/
const LOG_TAIL = 64 * 1024

/** The last LOG_TAIL bytes of the pass log (it is not rotated: only its tail is read), as text. Throws when unread. */
function logTail(path) {
  const fd = openSync(path, 'r')
  try {
    const size = fstatSync(fd).size
    const buf = Buffer.alloc(Math.min(size, LOG_TAIL))
    return buf.subarray(0, readSync(fd, buf, 0, buf.length, size - buf.length)).toString('utf8')
  } finally {
    closeSync(fd)
  }
}

/** See the top of this file. */
export function agentLines(t, statePath, now = Date.now()) {
  const extra = `${t.runs === null || t.runs === undefined ? '' : `; runs ${t.runs}`}${t.lastExit ? `; last exit code ${t.lastExit}` : ''}`
  const lines = [aliveLine(t, now), `${NAME}: LaunchAgent ${t.installed ? t.agent : 'not installed'}, every ${t.everyMin ?? '-'} min, kit ${t.kitVersion ? plain(t.kitVersion) : '-'} copy; last pass ${t.lastRun ?? 'never'}${extra}`]
  if (t.installed && t.nodeDir !== null && !attempt(() => statSync(join(t.nodeDir, 'node')).isFile(), false)) lines.push(`${NAME}: node moved: ${plain(join(t.nodeDir, 'node'))} is gone; run node .saen/watchman.mjs install again`)
  const log = t.installed ? attempt(() => logTail(join(statePath, NAME, 'launchd.log')), null) : null
  if (log !== null && EPERM.test(log)) {
    lines.push(`${NAME}: the watcher cannot read repos in Documents/Desktop/Downloads: grant node access in System Settings > Privacy & Security > Files and Folders / Full Disk Access, or keep the repos elsewhere`)
  }
  return lines
}
