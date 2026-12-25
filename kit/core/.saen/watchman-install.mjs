// watchman-install.mjs: installs the watchman's user timer, shows it, and settles old incidents (watchman-notify.mjs).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. watchman.mjs calls it (its
// install, uninstall, ack and status commands, and escalate at the end of each pass); it has no command line. It uses
// Node built-ins and the kit's run-ledger.mjs (the state folder, its checks and its line writer) and broker-log.mjs
// (the repo id a lease carries). It starts only systemctl, loginctl and notify-send, each from a list of arguments and
// never through a shell. Importing it runs nothing; the system argument of each function is for tests.
//
//   install(settings, system)   copies COPIES, as HEAD of the repo of this file's folder has them (never the work tree,
//                               R56 M3; one not at HEAD refuses the install), into <state folder>/watchman/<kitVersion>/
//                               (the kitVersion of HEAD's lock; folders 0700, files 0600), with timer.json there
//                               ({ kitVersion, everyMin, nodeDir, installedAt, repo: the top folder of the working
//                               folder, R56 M2 }) and settings.json (that repo's resolved settings, 0600, R54), writes
//                               ~/.config/systemd/user/saen-watchman.service and saen-watchman.timer, then runs
//                               `systemctl --user daemon-reload` and `systemctl --user enable --now saen-watchman.timer`.
//                               The service runs `/usr/bin/env node <copy>/watchman.mjs pass --installed` in the copy
//                               folder (WorkingDirectory) with PATH set to the folder of the node that ran install, then
//                               /usr/local/bin:/usr/bin:/bin, and KillMode=process, so a stack a pass starts outlives
//                               it (R56 M10); it names no repo's work tree. The same kit version, texts and settings:
//                               nothing to do when `systemctl --user is-enabled` and `is-active` say the timer is on;
//                               else daemon-reload and enable --now again (R56 M7). Another kit version:
//                               its own folder, the units rewritten, the old copies folder removed, both versions
//                               printed. A unit file without the kit's MARK line is never overwritten. Each install
//                               that ends with the timer on writes watchman/installed.json (watchman-version.mjs). The exit code
//   uninstall(system)           `systemctl --user disable --now saen-watchman.timer`, removes the two unit files,
//                               the copies folders (watchman/<version>/) and watchman/installed.json, then daemon-reload;
//                               nothing else. The exit code
//   timerState(system)          { installed, on, everyMin, kitVersion, nodeDir, linger, lastRun } (linger true, false
//                               or null when unknown; lastRun the ISO time in watchman/last-pass, or null)
//   status(system)              prints the alive line (watchman-alive.mjs, 1.9.8), the timer line, a line per repo with incidents and a line per open owner
//                               incident (subject and action escaped, each cut to 200 characters). The exit code (0)
//   escalate(incidents, system) the node check (checkNode), then each incident `open`, of level `lead` or `owner`, not
//                               acked: a Ready epic's repo, watchman-ready.mjs afterReady (1.9.4); else, 30 minutes old
//                               or more, a lead one is recorded as an open decision and never moved to the owner, and an
//                               owner one on the end list counts for the one summary notice at most an hour, unless
//                               watchman.notify is `off` (watchman-notify.mjs, 1.9.5). `incidents`: the newest line per
//                               id, each with its `repo`; not an array: every incidents/<repo>.jsonl. Returns the
//                               [{ repo, id }] the notice counts
//   ack(id, system)             an id open in any repo's incidents file gets a line with the same fields, `state: acked`
//                               and `ackedAt`. The exit code: 0, 1 (no open incident of that id) or 2 (a bad id)
//   checkNode(system)           when the service unit (macOS: the plist) is the kit's: its node's folder must hold an executable
//                               `node`; when it does not, an `owner` incident `timer-node-missing` in the repo of the
//                               working folder (one open at a time; `done` once node is back). 'ok', 'missing' or null
//   installedSettings(system)   { ok: true, settings } from settings.json beside this file when it is this user's own
//                               regular file, mode 0600, holding a JSON object; else { ok: false, error } (one line)
//   COPIES                      the files install copies: the watchman's four, every .saen module they import, and the
//                               scripts the drift check runs (watchman-checks.mjs SCRIPTS) with what they start
//
// macOS (kit 1.9.6): install, uninstall, timerState and status use a launchd LaunchAgent instead of the two units
// (watchman-launchd.mjs); the copy, timer.json, settings.json and installed.json are the same as on Linux.
// Exit codes: 0 done (also nothing to do); 1 refused (watchman.enabled off, no user systemd, a foreign unit file, a
// missing file, a systemctl that failed); 2 usage (ack); 3 settings in error, or a system neither Linux nor macOS. Incidents are `{ id, time, level, rule, subject, action, state, ackedAt? }`,
// the newest line per id wins (BATCHES.md "State files"); only their last MAX_READ bytes are read.
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, chmodSync, constants, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { repoOf } from './broker-log.mjs'
import { gitEnv, openRepo, SAFE_GIT } from './opt-in.mjs'
import { appendLine, openState, safeText } from './run-ledger.mjs'
import { leadDecision, notifyMode, ownerItem, summarize } from './watchman-notify.mjs'
import { afterReady } from './watchman-ready.mjs'
import { INSTALLED, installedText } from './watchman-version.mjs'
import { agentInstall, agentLines, agentNode, agentState, agentUninstall } from './watchman-launchd.mjs'
import { aliveLine } from './watchman-alive.mjs'

const NAME = 'watchman'
export const COPIES = Object.freeze([
  'watchman.mjs',
  'watchman-rules.mjs',
  'watchman-install.mjs',
  'watchman-checks.mjs',
  'watchman-sessions.mjs', 'hooks.mjs', 'attention.mjs', 'watchman-status.mjs', // hooks.mjs: watchman-checks.mjs's hook survey (kit 1.9.0, R13)
  'broker.mjs',
  'broker-builder.mjs', 'broker-caps.mjs', 'broker-escape.mjs', 'broker-full-only.mjs', 'broker-run.mjs',
  'broker-idle.mjs',
  'broker-log.mjs',
  'broker-names.mjs', 'broker-ports.mjs',
  'broker-psi.mjs',
  'broker-stacks.mjs', 'stack-fresh.mjs', // 1.9.8 (119.17): broker-stacks.mjs imports it
  'broker-status.mjs',
  'broker-watch.mjs',
  'batch-records.mjs', 'check-records.mjs', 'check-records-next.mjs', 'fail-before-moves.mjs', 'fail-before-pairs.mjs', 'known-failures.mjs', 'test-summary.mjs', // batch-records.mjs: 113.5's epicWork
  'opt-in.mjs', 'run-ledger.mjs', 'prod-guard.mjs', // prod-guard.mjs: the broker's modules and attention.mjs import it (118.12)
  'session-roles.mjs', 'skipped-tests.mjs', 'skips-by-platform.mjs', // skips-by-platform.mjs: skipped-tests and known-failures (119.16)
  'stage.mjs',
  'process-kit-check.mjs',
  'quality-floor.mjs', 'require-lease.mjs',
  'stack-doctor.mjs', 'unit-match.mjs', 'work-state.mjs', 'watchman-ready.mjs', 'watchman-notify.mjs', 'approvals.mjs', 'approvals-transcript.mjs', 'approvals-records.mjs', 'approvals-carry.mjs', 'approvals-carried-file.mjs', 'approvals-carried-rule.mjs', // 1.9.4: the Ready check; 1.9.8 (119.19): its carried records
  'approvals-exempt.mjs', 'approvals-mockups.mjs', 'approvals-after-ready.mjs', 'approvals-spec.mjs', 'approvals-sessions.mjs', 'sessions.mjs', 'mockup-links.mjs', 'plan-page-mockups.mjs',
  'watchman-version.mjs', 'watchman-launchd.mjs', 'watchman-alive.mjs', 'session-notice-row.mjs', // 1.9.5: the installed version; 1.9.6: the macOS agent; 1.9.8: the alive line, the notice row
  'watchman-review.mjs', 'watchman-prod.mjs', 'review-gate.mjs', 'review-store.mjs', 'change-map.mjs', // 1.9.7: full-before-review, prod-touched
  'plan-gate.mjs', 'plan-spec.mjs', 'rules-198.mjs', 'model-check.mjs', 'review-fix.mjs', 'rereview-gate.mjs', // 1.9.8: the Ready gate approvals.mjs and review-store.mjs load; 119.20: review-store.mjs and epic-pr-rules.mjs load the last two
  'full-run-rule.mjs', 'epic-pr-rules.mjs', 'release-checks-file.mjs', 'watchman-release.mjs', // 1.9.8 (119.4): review-gate.mjs, broker-run.mjs and full-check.mjs load it; it loads 119.3's; 119.6: the release rules
  // 1.9.7: what review-gate.mjs loads by import() for the pre-push run and the pass record (never in a pass)
  'local-gate.mjs', 'workers.mjs', 'full-check.mjs', 'full-check-plan.mjs', 'full-check-results.mjs', 'full-check-time.mjs', 'chain-links.mjs',
  'check-chain.mjs', 'rerun.mjs', 'rerun-records.mjs', 'pr-base.mjs', 'red-cut.mjs', 'failure-log.mjs', 'kit-feedback.mjs', 'owed.mjs',
  'size-check.mjs', 'review-tier.mjs', 'story-ready.mjs', 'story-ready-records.mjs', 'builder-return.mjs', 'usage.mjs', 'usage-lines.mjs',
  'token-collect.mjs', 'token-sessions.mjs', 'file-times.mjs', 'shard-demand.mjs', 'worktree-setup.mjs', 'tool-check.mjs', // 1.9.7: full-check-results.mjs imports them (118.6, 118.10); 119.15: broker-builder.mjs, owed.mjs
])
const UNIT = 'saen-watchman'
const MARK = '# saen-watchman: written by the process kit (node .saen/watchman.mjs uninstall removes it)'
const ID = /^[a-z0-9-]{1,64}$/
const FILE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.-]{1,32})?$/
const LEVELS = ['lead', 'owner']
const OWNER_MIN = 30
const MAX_EVERY = 1440
const MAX_READ = 1024 * 1024
const SHOWN_MAX = 200
const NODE_RULE = 'timer-node-missing'
const SAFE_PATH = /^\/[^\u0000-\u001f\u007f]*$/ // eslint-disable-line no-control-regex
const NO_SYSTEMD = `${NAME}: no user systemd here; the broker's pass on each lease change still runs`
const lingerLine = (user) =>
  `${NAME}: lingering is off, so the timer stops when you log out; turn it on with: loginctl enable-linger ${user}`
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }

/** Everything this file asks of the system. A test passes its own; nothing else can swap it. */
export const SYSTEM = Object.freeze({
  platform: process.platform,
  uid: process.getuid ? process.getuid() : -1,
  user: () => userInfo().username,
  home: () => userInfo().homedir, // from the user record: node does not read $HOME for it
  stateDir: () => process.env.SAEN_STATE_DIR,
  here: () => dirname(fileURLToPath(import.meta.url)),
  execPath: () => process.execPath,
  /** The bytes of `<dir>/<name>` as HEAD has them (`git show HEAD:./<name>` in dir), or null. */
  headFile: (dir, name, ran = spawnSync('git', [...SAFE_GIT, 'show', `HEAD:./${name}`], { cwd: dir, env: gitEnv({}), stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000, maxBuffer: 8 * 1024 * 1024 })) => (ran.status === 0 ? ran.stdout : null),
  top: () => openRepo(process.cwd()).top ?? null,
  repo: () => repoOf(process.cwd()).repo ?? null,
  now: () => Date.now(),
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
  /** A program on PATH, by its file name: its full path, or null. */
  which: (name) => {
    for (const folder of (process.env.PATH ?? '').split(delimiter)) {
      if (!isAbsolute(folder)) continue
      if (attempt(() => (accessSync(join(folder, name), constants.X_OK), true), false)) return join(folder, name)
    }
    return null
  },
  /** A program from a list of arguments, no shell, no input: { code, text, error }. */
  run: (file, args) => {
    const ran = spawnSync(file, args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 30_000, maxBuffer: 1024 * 1024 })
    return { code: ran.status, text: `${ran.stdout ?? ''}${ran.stderr ?? ''}`, error: ran.error?.code ?? null }
  },
})

// ── files ──

const unitDir = (system) => join(system.home(), '.config', 'systemd', 'user')
const unitPath = (system, kind) => join(unitDir(system), `${UNIT}.${kind}`)
const readText = (path) => attempt(() => (lstatSync(path).isFile() ? readFileSync(path, 'utf8') : null))
const isOurs = (text) => typeof text === 'string' && text.split('\n')[0] === MARK

/** A folder of this user, not a link, mode 0700; made when missing. Throws otherwise. */
function ownFolder(path, uid) {
  let stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat === undefined) {
    mkdirSync(path, { mode: 0o700 })
    stat = lstatSync(path)
  }
  if (!stat.isDirectory() || stat.uid !== uid) throw new Error(`${path} is not a folder of this user`)
  if ((stat.mode & 0o077) !== 0) chmodSync(path, 0o700)
}

/** Writes a whole file: a draft beside it, then a rename, so a reader never sees half of it. */
function writeWhole(path, text, mode) {
  const draft = join(dirname(path), `.${randomUUID()}`)
  try {
    writeFileSync(draft, text, { flag: 'wx', mode })
    chmodSync(draft, mode)
    renameSync(draft, path)
  } finally {
    if (lstatSync(draft, { throwIfNoEntry: false })) unlinkSync(draft)
  }
}

/** The last MAX_READ bytes of a state file as text (the first, cut, line dropped), or '' when missing or refused. */
function tail(state, name) {
  const bytes = attempt(() => state.read(name))
  if (bytes === null) return ''
  if (bytes.length <= MAX_READ) return bytes.toString('utf8')
  const text = bytes.subarray(bytes.length - MAX_READ).toString('utf8')
  return text.slice(text.indexOf('\n') + 1)
}

/** The newest line per id of one repo's incidents, each with `repo`. */
function incidentsOf(state, repo) {
  const last = new Map()
  for (const line of tail(state, `incidents/${repo}.jsonl`).split('\n')) {
    const value = attempt(() => JSON.parse(line))
    if (typeof value?.id === 'string' && ID.test(value.id) && typeof value.state === 'string') last.set(value.id, { ...value, repo })
  }
  return [...last.values()]
}

/** The repos with an incidents file, sorted. */
function repos(state) {
  const names = attempt(() => readdirSync(join(state.path, 'incidents')), [])
  return names.filter((name) => name.endsWith('.jsonl') && FILE_ID.test(name)).map((name) => name.slice(0, -6)).sort()
}

const allIncidents = (state) => repos(state).flatMap((repo) => incidentsOf(state, repo))
const lineOf = ({ repo, ...fields }) => fields

// ── the unit texts ──

/** A text in double quotes as systemd reads it in a unit (C escapes, `%` a specifier; `$` a variable in ExecStart). */
export function quoted(text, exec = false) {
  const escaped = text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')
  return `"${exec ? escaped.replace(/\$/g, '$$$$') : escaped}"`
}

/** The text quoted() made, back. */
function unquoted(text, exec = false) {
  const inner = /^"(.*)"$/.exec(text)?.[1]
  if (inner === undefined) return null
  const plain = inner.replace(/%%/g, '%').replace(/\\(.)/g, '$1')
  return exec ? plain.replace(/\$\$/g, '$') : plain
}

function serviceText({ nodeDir, copy, state }) {
  return [
    MARK,
    '[Unit]',
    'Description=saen watchman: one pass over this machine (process kit)',
    '',
    '[Service]',
    'Type=oneshot',
    'KillMode=process',
    `Environment=${quoted(`PATH=${nodeDir}:/usr/local/bin:/usr/bin:/bin`)}`,
    ...(state.overridden ? [`Environment=${quoted(`SAEN_STATE_DIR=${state.path}`)}`] : []),
    `WorkingDirectory=${copy.replace(/%/g, '%%')}`, // systemd takes this path unquoted: only `%` is special here
    `ExecStart=/usr/bin/env node ${quoted(join(copy, 'watchman.mjs'), true)} pass --installed`,
    '',
  ].join('\n')
}

function timerText(everyMin) {
  return [MARK, '[Unit]', 'Description=saen watchman: a pass every few minutes (process kit)', '', '[Timer]', 'OnBootSec=2min', 'OnActiveSec=2min',
    `OnUnitActiveSec=${everyMin}min`, `Unit=${UNIT}.service`, '', '[Install]', 'WantedBy=timers.target', ''].join('\n')
}

/** What the kit's units say: { kitVersion, nodeDir, everyMin }, each null when it cannot be read. */
function unitFacts(service, timer) {
  const path = unquoted(/^Environment=("PATH=.*")$/m.exec(service ?? '')?.[1] ?? '')
  const exec = unquoted(/^ExecStart=\/usr\/bin\/env node (".*") pass(?: --installed)?$/m.exec(service ?? '')?.[1] ?? '', true)
  const kitVersion = exec === null ? null : (/\/watchman\/([^/]+)\/watchman\.mjs$/.exec(exec)?.[1] ?? null)
  const every = /^OnUnitActiveSec=(\d+)min$/m.exec(timer ?? '')?.[1]
  return { kitVersion, nodeDir: path === null ? null : path.slice(5).split(':')[0], everyMin: every ? Number(every) : null }
}

// ── the system's answers ──

/** true, false, or null when loginctl does not say. */
function lingerOf(system) {
  const ran = attempt(() => system.run('loginctl', ['show-user', system.user(), '--property=Linger']))
  const value = /^Linger=(yes|no)$/m.exec(ran?.code === 0 ? ran.text : '')?.[1]
  return value === undefined ? null : value === 'yes'
}

function systemctl(args, system) {
  const ran = attempt(() => system.run('systemctl', ['--user', ...args]), { code: null, text: '' })
  if (ran.code === 0) return true
  const why = safeText(String(ran.text ?? '').trim().split('\n')[0] || ran.error || `exit ${ran.code}`).slice(0, SHOWN_MAX)
  system.err(`${NAME}: systemctl --user ${args.join(' ')} failed: ${why}`)
  return false
}

const hasSystemd = (system) => attempt(() => system.run('systemctl', ['--user', 'show-environment']).code === 0, false)

/** The kit version in .saen/process-kit.lock.json beside this file, or null. */
function kitVersionOf(system) {
  const lock = attempt(() => JSON.parse(system.headFile(system.here(), 'process-kit.lock.json').toString('utf8')))
  return typeof lock?.kitVersion === 'string' && VERSION.test(lock.kitVersion) ? lock.kitVersion : null
}

/** The platform refusal (R29) as an exit code, or null on Linux and macOS (kit 1.9.6: the LaunchAgent). */
function platformRefusal(system) {
  if (system.platform === 'linux' || system.platform === 'darwin') return null
  system.err(`${NAME}: the timer runs on Linux and macOS only, not on ${safeText(String(system.platform))}`)
  return 3
}

// ── install, uninstall ──

/** See the top of this file. */
export function install(settings, system = SYSTEM) {
  const refused = platformRefusal(system)
  if (refused !== null) return refused
  const { enabled, everyMin = 5 } = settings?.watchman ?? {}
  if (enabled !== true) return system.err(`${NAME}: watchman.enabled is off in this repo; nothing installed`), 1
  if (!Number.isInteger(everyMin) || everyMin < 1 || everyMin > MAX_EVERY) {
    return system.err(`${NAME}: watchman.everyMin must be a whole number from 1 to ${MAX_EVERY}; nothing installed`), 3
  }
  const kitVersion = kitVersionOf(system)
  if (kitVersion === null) return system.err(`${NAME}: .saen/process-kit.lock.json names no kit version; nothing installed`), 3
  const state = openState(system)
  const nodeDir = dirname(system.execPath())
  for (const path of [nodeDir, state.path, system.home()]) {
    if (!SAFE_PATH.test(path)) return system.err(`${NAME}: ${safeText(path)} holds a control character; nothing installed`), 1
  }
  const mac = system.platform === 'darwin'
  if (!mac && !hasSystemd(system)) return system.err(NO_SYSTEMD), 1
  const [service, timer] = mac ? [null, null] : [readText(unitPath(system, 'service')), readText(unitPath(system, 'timer'))]
  for (const [kind, text] of [['service', service], ['timer', timer]]) {
    if (text !== null && !isOurs(text)) {
      return system.err(`${NAME}: ~/.config/systemd/user/${UNIT}.${kind} was not written by the kit; nothing installed`), 1
    }
  }
  const sources = new Map()
  for (const file of COPIES) {
    const bytes = attempt(() => system.headFile(system.here(), file))
    if (!Buffer.isBuffer(bytes)) return system.err(`${NAME}: .saen/${file} is missing at HEAD; nothing installed`), 1
    sources.set(file, bytes)
  }
  const copy = join(state.path, NAME, kitVersion)
  const [resolved, repo] = [Buffer.from(`${JSON.stringify(settings)}\n`), attempt(() => system.top())]
  const recorded = () => writeWhole(join(state.path, NAME, INSTALLED), installedText(kitVersion, system.now()), 0o600) // 1.9.5: watchman-version.mjs
  const copied = () => {
    for (const folder of [state.path, join(state.path, NAME), copy]) ownFolder(folder, state.uid)
    for (const [file, bytes] of sources) writeWhole(join(copy, file), bytes, 0o600)
    writeWhole(join(copy, 'timer.json'), `${JSON.stringify({ kitVersion, everyMin, nodeDir, installedAt: new Date(system.now()).toISOString(), repo })}\n`, 0o600)
    writeWhole(join(copy, 'settings.json'), resolved, 0o600)
  }
  if (mac) return agentInstall({ everyMin, kitVersion, nodePath: system.execPath(), copy, state, write: writeWhole, copied, recorded, removeOld: () => removeCopies(state, system, kitVersion), installedPath: join(state.path, NAME, INSTALLED) }, system)
  const texts = { service: serviceText({ nodeDir, copy, state }), timer: timerText(everyMin) }
  const before = unitFacts(service, timer).kitVersion
  const same = attempt(() => JSON.parse(state.read(`${NAME}/${kitVersion}/timer.json`)).repo) === repo && service === texts.service && timer === texts.timer && attempt(() => state.read(`${NAME}/${kitVersion}/settings.json`))?.equals(resolved) && COPIES.every((file) => attempt(() => state.read(`${NAME}/${kitVersion}/${file}`))?.equals(sources.get(file)))
  const on = () => ['is-enabled', 'is-active'].every((verb) => attempt(() => system.run('systemctl', ['--user', verb, `${UNIT}.timer`]).code === 0, false))
  if (same && on()) return system.out(`${NAME}: the timer is installed already (kit ${kitVersion}, every ${everyMin} min); nothing to do`), recorded(), lingerSaid(system), 0
  if (same) return system.out(`${NAME}: the timer was installed but not on; enabled it again`), systemctl(['daemon-reload'], system) && systemctl(['enable', '--now', `${UNIT}.timer`], system) ? (recorded(), lingerSaid(system), 0) : 1
  copied()
  mkdirSync(unitDir(system), { recursive: true, mode: 0o700 })
  writeWhole(unitPath(system, 'service'), texts.service, 0o644)
  writeWhole(unitPath(system, 'timer'), texts.timer, 0o644)
  if (!systemctl(['daemon-reload'], system) || !systemctl(['enable', '--now', `${UNIT}.timer`], system)) return 1
  recorded()
  if (before !== null && before !== kitVersion) {
    removeCopies(state, system, kitVersion)
    system.out(`${NAME}: kit ${safeText(before)} -> ${kitVersion}; the timer runs the ${kitVersion} copy now`)
  }
  system.out(`${NAME}: installed: every ${everyMin} min, kit ${kitVersion} copy in ${safeText(copy)}`)
  return lingerSaid(system), 0
}

/** Prints the lingering line when lingering is off. */
function lingerSaid(system) {
  if (lingerOf(system) === false) system.out(lingerLine(safeText(system.user())))
}

/** Removes the copies folders (watchman/<version>/), all but `keep`. */
function removeCopies(state, system, keep = null) {
  const folder = join(state.path, NAME)
  for (const name of attempt(() => readdirSync(folder), [])) {
    const path = join(folder, name)
    if (name !== keep && VERSION.test(name) && attempt(() => lstatSync(path).isDirectory(), false)) rmSync(path, { recursive: true, force: true })
  }
}

/** See the top of this file. */
export function uninstall(system = SYSTEM) {
  const refused = platformRefusal(system)
  if (refused !== null) return refused
  if (system.platform === 'darwin') return agentUninstall({ removeCopies: () => removeCopies(openState(system), system), installedPath: join(openState(system).path, NAME, INSTALLED) }, system)
  const paths = [unitPath(system, 'service'), unitPath(system, 'timer')]
  const texts = paths.map(readText)
  if (texts.some((text) => text !== null && !isOurs(text))) {
    return system.err(`${NAME}: a ${UNIT} unit file was not written by the kit; nothing removed`), 1
  }
  const state = openState(system)
  const installed = texts.some((text) => text !== null)
  if (installed) systemctl(['disable', '--now', `${UNIT}.timer`], system)
  for (const [i, path] of paths.entries()) if (texts[i] !== null) unlinkSync(path)
  removeCopies(state, system)
  attempt(() => unlinkSync(join(state.path, NAME, INSTALLED)))
  if (installed &&!systemctl(['daemon-reload'], system)) return 1
  system.out(installed ? `${NAME}: uninstalled: the timer is stopped, its unit files and copies removed` : `${NAME}: nothing installed`)
  return 0
}

/** See the top of this file. */
export function installedSettings(system = SYSTEM) {
  const path = join(system.here(), 'settings.json')
  const stat = attempt(() => lstatSync(path))
  const own = stat?.isFile() && stat.uid === system.uid && (stat.mode & 0o777) === 0o600
  const settings = own ? attempt(() => JSON.parse(readFileSync(path, 'utf8'))) : null
  if (settings !== null && typeof settings === 'object' && !Array.isArray(settings)) return { ok: true, settings }
  return { ok: false, error: `${safeText(path)} is missing or not this user's own settings file (mode 0600); run node .saen/watchman.mjs install again` }
}

// ── what is installed ──

/** See the top of this file. */
export function timerState(system = SYSTEM) {
  const [service, timer] = [readText(unitPath(system, 'service')), readText(unitPath(system, 'timer'))]
  const unit = isOurs(service) && isOurs(timer)
  const linux = () => ({ installed: unit, on: unit && attempt(() => system.run('systemctl', ['--user', 'is-active', `${UNIT}.timer`]).text.trim() === 'active', false), ...(unit ? unitFacts(service, timer) : { kitVersion: null, nodeDir: null, everyMin: null }) })
  const { installed, on, ...facts } = system.platform === 'darwin' ? agentState(system) : linux() // 1.9.6: on is the agent loaded
  const state = attempt(() => openState(system))
  const last = state === null ? '' : attempt(() => state.read(`${NAME}/last-pass`)?.toString('utf8').trim(), '') ?? ''
  const lastRun = Number.isFinite(Date.parse(last)) ? new Date(Date.parse(last)).toISOString() : null
  return { installed, on, ...facts, linger: system.platform === 'linux' ? lingerOf(system) : null, lastRun }
}

const shown = (text) => safeText(String(text ?? '')).slice(0, SHOWN_MAX)
const word = (value, yes, no) => (value === true ? yes : value === false ? no : '?')

/** See the top of this file. */
export function status(system = SYSTEM) {
  if (system.platform === 'darwin') for (const line of agentLines(timerState(system), attempt(() => openState(system).path, ''), system.now())) system.out(line) // 1.9.6
  else if (system.platform !== 'linux') system.out(`${NAME}: the timer runs on Linux only`)
  else {
    const t = timerState(system)
    system.out(aliveLine(t, system.now())) // 1.9.8: the alive line first (watchman-alive.mjs)
    system.out(`${NAME}: timer ${t.on ? 'on' : 'off'}, every ${t.everyMin ?? '-'} min, kit ${t.kitVersion ? shown(t.kitVersion) : '-'} copy; ` +
      `last pass ${t.lastRun ?? 'never'}; lingering ${word(t.linger, 'on', 'off')}`)
    if (t.linger === false) system.out(lingerLine(safeText(system.user())))
  }
  const state = attempt(() => openState(system))
  const all = state === null ? [] : allIncidents(state)
  for (const repo of [...new Set(all.map((incident) => incident.repo))]) {
    const mine = all.filter((incident) => incident.repo === repo)
    const count = (fn) => mine.filter(fn).length
    const owner = count((i) => i.state === 'open' && i.level === 'owner')
    system.out(`${NAME}: ${repo}: ${count((i) => i.state === 'open')} open, ${count((i) => i.state === 'acked')} acked (${owner} for the owner)`)
  }
  for (const i of all.filter((incident) => incident.state === 'open' && incident.level === 'owner')) {
    system.out(`${NAME}: owner: ${i.repo}: ${i.id}: ${shown(i.subject)} — ${shown(i.action)}`)
  }
  return 0
}

// ── incidents: the owner, ack, the node check ──

/** See the top of this file. */
export function escalate(incidents, system = SYSTEM) {
  attempt(() => checkNode(system))
  const state = openState(system)
  const all = allIncidents(state)
  const owners = []
  for (const incident of Array.isArray(incidents) ? incidents : all) {
    const { repo, id, time, level, state: was } = incident ?? {}
    if (typeof repo !== 'string' || !FILE_ID.test(repo) || typeof id !== 'string' || !ID.test(id)) continue
    if (was !== 'open' || !LEVELS.includes(level)) continue // acked, done and the watchman's own fixes stay
    const openMin = Math.floor((system.now() - Date.parse(time)) / 60_000)
    if (afterReady(state, incident, openMin, system) || !(openMin >= OWNER_MIN)) continue // kit 1.9.4: a Ready epic's repo
    if (ownerItem(incident)) owners.push({ repo, id })
    else if (level === 'lead') leadDecision(state, incident, system) // kit 1.9.5: never the owner's on age
  }
  const save = (text) => (ownFolder(join(state.path, NAME), state.uid), writeWhole(join(state.path, NAME, 'notified.json'), text, 0o600))
  summarize({ state, owners, all, system, mode: notifyMode(system, installedSettings), save })
  return owners
}

/** See the top of this file. */
export function ack(id, system = SYSTEM) {
  if (typeof id !== 'string' || !ID.test(id)) {
    return system.err(`${NAME}: usage: node .saen/watchman.mjs ack <id>  (an id of a-z, 0-9 and -, at most 64)`), 2
  }
  const state = openState(system)
  const open = allIncidents(state).filter((incident) => incident.id === id && incident.state === 'open')
  if (open.length === 0) return system.err(`${NAME}: no open incident ${id}`), 1
  const ackedAt = new Date(system.now()).toISOString()
  for (const incident of open) appendLine(state, `incidents/${incident.repo}.jsonl`, { ...lineOf(incident), state: 'acked', ackedAt })
  system.out(`${NAME}: ${id} acknowledged`)
  return 0
}

/** See the top of this file. */
export function checkNode(system = SYSTEM) {
  const mac = system.platform === 'darwin' ? agentNode(system) : undefined // 1.9.6: the plist's node (M3), null: none
  const service = mac === undefined ? readText(unitPath(system, 'service')) : null
  if (mac === null || (mac === undefined && !isOurs(service))) return null
  const { nodeDir } = mac ?? unitFacts(service, null)
  const ok = nodeDir !== null && attempt(() => (accessSync(join(nodeDir, 'node'), constants.X_OK), true), false)
  const repo = attempt(() => system.repo())
  if (typeof repo !== 'string' || !FILE_ID.test(repo)) return ok ? 'ok' : 'missing'
  const state = openState(system)
  const open = incidentsOf(state, repo).find((incident) => incident.rule === NODE_RULE && incident.state === 'open')
  const name = `incidents/${repo}.jsonl`
  if (ok && open) appendLine(state, name, { ...lineOf(open), state: 'done' })
  if (!ok && !open) {
    const now = system.now()
    appendLine(state, name, {
      id: `${NODE_RULE}-${now.toString(36)}`,
      time: new Date(now).toISOString(),
      level: 'owner',
      rule: NODE_RULE,
      subject: `the timer's node is gone from ${String(nodeDir ?? '?')}`,
      action: 'run node .saen/watchman.mjs install again with the node you use now',
      state: 'open',
    })
  }
  return ok ? 'ok' : 'missing'
}
