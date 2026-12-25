#!/usr/bin/env node
// hooks.mjs: which of the kit's hook entries the Claude settings lack, and, run by the owner, adds them (kit 1.8.4).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins,
// watchman-rules.mjs (HOOKS, the one list of wanted entries) and, for `add` only, run-ledger.mjs's state folder. It
// starts no process. Importing it runs nothing; a test imports main and SYSTEM and passes its own system.
//
//   node .saen/hooks.mjs check   one line a missing entry, exit 1; none missing: `hooks: all entries present`, exit 0
//   node .saen/hooks.mjs add     the owner, in a terminal: shows the change, asks for a typed `yes`, keeps a copy of
//                                each old file, then adds only what is missing
//
// THE REPO is the first folder, from the working folder up, that holds .saen/process.json. WHAT IS WANTED: the rows of
// HOOKS whose script `.saen/<script>` the kit lock (.saen/process-kit.lock.json) lists, so only the entries of the
// layers the repo takes, minus what it excludes. The ask guard's entry is wanted in every mode (R6). No row is wanted:
// nothing is read and nothing is missing.
//
// WHERE AN ENTRY COUNTS: the repo's .claude/settings.json (the work tree's, so an entry `add` wrote counts before it
// is committed), its .claude/settings.local.json, or the user's ~/.claude/settings.json (the home folder of the user
// record, never $HOME). A group of `hooks.<event>` counts for a row when one of its hooks is of type `command` and its
// command ends by running `node ... .saen/<script>`, with no shell comment in it (a name inside a comment or another
// key does not count); for a row with a matcher, the tools of the matcher that no such group takes (none, '' and '*'
// take every tool, else a pattern of the whole name) are missing, and `add` adds an entry for those tools beside the
// old one, which it never changes. A missing entry is added to the row's file: the repo's, or the user's for the
// agent lock.
//
// missingHooks(top, system): { missing: [{ event, matcher, script, file }] } (matcher null when the row has none;
// file `.claude/settings.json` or `~/.claude/settings.json`), or { why } when a file cannot be read: the lock missing
// or not JSON, a settings file over 1 MiB, not JSON, not an object, or whose `hooks` is not an object of arrays.
// check prints `hooks: <why>` then, exit 1.
//
// ADD refuses, exit 1 and nothing written: inside a Claude Code session (CLAUDECODE or CLAUDE_CODE_SESSION_ID set);
// stdin or stdout not a terminal; a file to write that is a link, sits in a folder that is a link, not a regular file,
// another user's, not JSON (the entries are printed to add by hand), not an object, or whose `hooks` has another shape;
// any answer but `yes`. One exception: when only the user's file is refused as a link or for its folder (a dotfiles
// setup), its entries are printed to add by hand, the repo's file is still written, and the exit is 1. Then,
// for each file in turn (the repo's first): the file read again must equal what was shown, else it is refused as
// changed; the old file is copied to <state folder>/settings-copies/ (mode 0600; a file that did not exist has no
// copy, and the line says so; no copy, no write); the new text is written to a temporary file in the same folder with
// the old mode (0644 for a new repo file, 0600 for a new user file) and renamed over the old one. Every other key and
// entry is kept as it was. A crash between two files leaves the first complete; a second run adds the rest. A
// refusal at the second file names the first as written.
//
// THE LAUNCHER (kit 1.9.7, the P8 fix). The judge-file watch's entries and the ConfigChange entry run
// agent-lock-launch.mjs from <state dir>/guard/.saen/ (the state dir: SAEN_STATE_DIR when a full path, else
// <home>/.saen-kit), never from the repo. check counts it missing when that file is not there, and notes when it differs
// from the repo's .saen/agent-lock-launch.mjs; a watch entry of an older kit (OLD_WATCH: it runs the repo's
// agent-lock.mjs) counts as one to replace. add shows the copy with the entries, and after `yes` writes it first (its
// folders 0700, the file 0600, through a temporary file), then the settings, where it drops the old watch entries of
// those events. Running sessions keep the hooks they run (the ConfigChange entry blocks the reload): restart them.
//
// THE NOTICE (kit 1.9.8, story 119.18). HOOKS holds the user-level SessionStart row of session-notice-row.mjs (matcher
// `startup|resume`, the launcher with `notice 2>/dev/null || exit 0`), wanted wherever the lock lists the launcher:
// check names it while it is missing (`missing SessionStart, matcher startup|resume, .saen/agent-lock-launch.mjs, in
// ~/.claude/settings.json`) and add adds it, with the launcher copy. A session started where the kit is not loaded is
// told so in one line only on a machine where the owner has run add.
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { userInfo } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { entryOf, HOOK_FILES, HOOKS } from './watchman-rules.mjs'

const NAME = 'hooks'
const USAGE = 'usage: node .saen/hooks.mjs check | add'
const MAX_BYTES = 1024 * 1024
const LOCK = join('.saen', 'process-kit.lock.json')
const STATUS = 'statusline-context.mjs'
const LAUNCH = 'agent-lock-launch.mjs'
/** The judge-file watch's command before 1.9.7: it runs the repo's own agent-lock.mjs. add replaces it. */
export const OLD_WATCH = 'd="${CLAUDE_PROJECT_DIR:-$PWD}"; test -f "$d/.saen/agent-lock.mjs" || exit 0; test -f "$d/.saen/lock-sync.mjs" || exit 0; exec node "$d/.saen/agent-lock.mjs" watch'

/** Everything this script asks of the system. A test passes its own; nothing else can swap it. */
export const SYSTEM = Object.freeze({
  cwd: () => process.cwd(),
  env: (name) => process.env[name],
  home: () => userInfo().homedir, // from the user record: node does not read $HOME for it
  uid: process.getuid ? process.getuid() : -1,
  stateDir: () => process.env.SAEN_STATE_DIR,
  terminal: () => process.stdin.isTTY === true && process.stdout.isTTY === true,
  ask: (prompt) => new Promise((done) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    let answered = false // close fires at once inside rl.close(): the typed answer must be given first
    rl.question(prompt, (answer) => { answered = true; done(answer); rl.close() })
    rl.on('close', () => { if (!answered) done('') })
  }),
  out: (text) => process.stdout.write(text),
})

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }

/** The folder, from `start` up, that holds .saen/process.json; null when none does. */
export function findTop(start) {
  for (let dir = resolve(start); ; dir = dirname(dir)) {
    if (lstatSync(join(dir, '.saen', 'process.json'), { throwIfNoEntry: false })) return dir
    if (dirname(dir) === dir) return null
  }
}

/** A file's state: { path, exists, bytes, link, stat, value } or { path, why }. Follows a link only when `follow`. */
function readSettings(path, follow) {
  const link = attempt(() => lstatSync(path, { throwIfNoEntry: false }))
  if (link === undefined) return { path, exists: false, bytes: null, link: null, stat: null, value: {} }
  const stat = link !== null && follow && link.isSymbolicLink() ? attempt(() => statSync(path)) : link
  if (stat === null) return { path, why: `${path} cannot be read` }
  if (!stat.isFile()) return { path, why: `${path} is not a regular file` }
  if (stat.size > MAX_BYTES) return { path, why: `${path} is over 1 MiB` }
  const bytes = attempt(() => readFileSync(path))
  if (bytes === null) return { path, why: `${path} cannot be read` }
  const NOT_JSON = Symbol('not JSON')
  const value = attempt(() => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), NOT_JSON)
  if (value === NOT_JSON) return { path, why: `${path} is not plain JSON`, notJson: true }
  if (!isObject(value)) return { path, why: `${path} is not a JSON object` }
  const { hooks } = value
  if (hooks !== undefined && (!isObject(hooks) || !Object.values(hooks).every(Array.isArray))) {
    return { path, why: `${path}: its hooks is not an object of lists` }
  }
  return { path, exists: true, bytes, link, stat, value }
}

/** Whether a matcher takes the tool: none, '' and '*' take every tool, else a pattern of the whole name. */
const takes = (matcher, tool) => matcher === undefined || matcher === '' || matcher === '*' ||
  (typeof matcher === 'string' && matcher.length <= 1000 &&
    attempt(() => new RegExp(`^(?:${matcher})$`).test(tool), false))

/** True when a hook runs the script: type `command`, no shell comment, and the command ends with `node ... .saen/<script>`, then ` <args>` for a row that has args. */
const runsScript = (one, script, args = '') => isObject(one) && one.type === 'command' && typeof one.command === 'string' &&
  !/(^|\s)#/.test(one.command) &&
  new RegExp(`\\bnode\\s+(?:"[^"]*|'[^']*|\\S*)\\.saen/${script.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']?${args === '' ? '' : `\\s+${args.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`}$`).test(one.command.trim())

/** The rows the lock asks for, or { why }. */
function wantedRows(top) {
  const lock = readSettings(join(top, LOCK), false)
  if (lock.exists === false) return { why: `${LOCK} is missing: run the sync first` }
  if (lock.why !== undefined) return { why: `${LOCK} cannot be read` }
  const files = lock.value.files
  if (!isObject(files)) return { why: `${LOCK} has no files list` }
  return { rows: HOOKS.filter((row) => Object.hasOwn(files, `.saen/${row.script}`)), status: Object.hasOwn(files, `.saen/${STATUS}`) }
}

/** The status line of the three files: `ok` (it runs statusline-context.mjs), `other` (the owner's own, left alone) or `none`. */
function statusOf(files) {
  const lines = Object.values(files).map((one) => one.value?.statusLine).filter((one) => one !== undefined)
  if (lines.some((one) => isObject(one) && typeof one.command === 'string' && one.command.includes(STATUS))) return 'ok'
  return lines.length > 0 ? 'other' : 'none'
}
const statusEntry = () => ({ type: 'command', command: entryOf({ script: STATUS }).hooks[0].command })

/** THE LAUNCHER of the wanted rows: { path, state: ok | missing | differs | unreadable, bytes } or null (no row of it). */
function launcherOf(top, rows, system) {
  if (!rows.some((row) => row.script === LAUNCH)) return null
  const given = system.stateDir()
  const state = typeof given === 'string' && isAbsolute(given) ? resolve(given) : join(system.home(), '.saen-kit')
  const path = join(state, 'guard', '.saen', LAUNCH)
  const regular = (file) => attempt(() => (lstatSync(file).isFile() ? readFileSync(file) : null))
  const bytes = regular(join(top, '.saen', LAUNCH))
  const there = regular(path)
  const now = bytes === null ? 'unreadable' : there === null ? 'missing' : Buffer.compare(there, bytes) === 0 ? 'ok' : 'differs'
  return { path, state: now, bytes }
}
const isOld = (group) => isObject(group) && Array.isArray(group.hooks) && group.hooks.length > 0 && group.hooks.every((one) => isObject(one) && one.command === OLD_WATCH)

/** The three settings files, and what of the rows they lack. */
function survey(top, system) {
  const wanted = wantedRows(top)
  if (wanted.why !== undefined) return { why: wanted.why }
  if (wanted.rows.length === 0 && !wanted.status) return { missing: [], files: {} }
  const files = {
    repo: readSettings(join(top, '.claude', 'settings.json'), true),
    local: readSettings(join(top, '.claude', 'settings.local.json'), true),
    user: readSettings(join(system.home(), '.claude', 'settings.json'), true),
  }
  const bad = Object.values(files).find((one) => one.why !== undefined)
  if (bad !== undefined) return { why: bad.why, files }
  const missing = []
  for (const row of wanted.rows) {
    const runs = Object.values(files).flatMap((one) => one.value.hooks?.[row.event] ?? [])
      .filter((group) => isObject(group) && Array.isArray(group.hooks) && group.hooks.some((one) => runsScript(one, row.script, row.args)))
    const tools = row.matcher === undefined ? [] : row.matcher.split('|')
    const unseen = tools.filter((tool) => !runs.some((group) => takes(group.matcher, tool)))
    if (runs.length === 0 || unseen.length > 0) {
      const matcher = runs.length === 0 ? row.matcher ?? null : unseen.join('|')
      missing.push({ event: row.event, matcher, script: row.script, file: HOOK_FILES[row.file], row, none: runs.length === 0 })
    } else if (row.script === LAUNCH && (files.user.value.hooks?.[row.event] ?? []).some(isOld)) {
      missing.push({ event: row.event, matcher: row.matcher ?? null, script: row.script, file: HOOK_FILES[row.file], row, none: false, replaceOnly: true })
    }
  }
  // the watchman's drift check passes a system of its own, with no stateDir: it asks for the entries only
  return { missing, files, status: wanted.status ? statusOf(files) : 'ok', launcher: attempt(() => launcherOf(top, wanted.rows, system)) }
}

/** What of the kit's hook entries the settings lack. See the top of this file. */
export function missingHooks(top, system = SYSTEM) {
  const got = survey(top, system)
  if (got.why !== undefined) return { why: got.why }
  return { missing: got.missing.map(({ event, matcher, script, file }) => ({ event, matcher, script, file })) }
}

/** missingHooks, each entry also with `none`: no entry of the script was found at all (the watchman names that by its event). */
export function missingHooksDetail(top, system = SYSTEM) {
  const got = survey(top, system)
  if (got.why !== undefined) return { why: got.why }
  return { missing: got.missing.map(({ event, matcher, script, file, none }) => ({ event, matcher, script, file, none })) }
}

const line = (one) => (one.replaceOnly
  ? `${NAME}: replace the old watch entry of ${one.event} in ${one.file}: it runs the repo's own .saen/agent-lock.mjs`
  : `${NAME}: missing ${one.event}, matcher ${one.matcher ?? '(none)'}, .saen/${one.script}, in ${one.file}`)
const launcherLine = (one) => (one.state === 'missing' ? `${NAME}: missing the watch's launcher ${one.path} (a copy of .saen/${LAUNCH}, outside the repo)`
  : one.state === 'unreadable' ? `${NAME}: .saen/${LAUNCH} cannot be read: the watch's launcher cannot be added` : `${NAME}: the watch's launcher ${one.path} differs from this repo's .saen/${LAUNCH}`)
const entryFor = (one) => entryOf({ ...one.row, ...(one.matcher === null ? {} : { matcher: one.matcher }) })

/** The status line's part of a check: how many are missing (0 or 1) and the line to print for the owner's own status line. */
function statusNote(top, system) {
  const got = survey(top, system)
  if (got.why !== undefined || got.status === undefined || got.status === 'ok') return { missing: 0, text: '' }
  if (got.status === 'none') return { missing: 1, text: '' }
  return { missing: 0, text: `${NAME}: your own status line is kept; to feed the context reminder, pipe it through: node .saen/${STATUS} --quiet\n` }
}

function check(top, system) {
  const got = survey(top, system)
  if (got.why !== undefined) return (system.out(`${NAME}: ${got.why}\n`), 1)
  const status = statusNote(top, system)
  const launcher = got.launcher && got.launcher.state !== 'ok' ? got.launcher : null
  const off = launcher !== null && launcher.state !== 'differs' ? 1 : 0
  if (launcher?.state === 'differs') system.out(`${launcherLine(launcher)}; node .saen/hooks.mjs add copies it\n`)
  if (got.missing.length === 0 && status.missing === 0 && off === 0) return (system.out(`${NAME}: all entries present\n${status.text}`), 0)
  if (status.missing > 0) system.out(`${NAME}: missing statusLine, .saen/${STATUS}, in ${HOOK_FILES.repo}\n`)
  system.out(status.text)
  for (const one of got.missing) system.out(`${line(one)}\n`)
  if (off) system.out(`${launcherLine(launcher)}\n`)
  system.out(`${NAME}: ${got.missing.length + status.missing + off} missing; the owner adds them: node .saen/hooks.mjs add, in a terminal\n`)
  return 1
}

/** A file of a survey with `adds` put in, or a refusal. */
function plan(file, adds, system, withStatus = false) {
  if (file.why !== undefined) return { why: file.why, notJson: file.notJson }
  const folder = attempt(() => lstatSync(dirname(file.path)), null)
  if (folder !== null && !folder.isDirectory()) return { why: `${dirname(file.path)} is a link or not a folder`, linked: true }
  if (file.exists && file.link.isSymbolicLink()) return { why: `${file.path} is a link`, linked: true }
  if (file.exists && !file.stat.isFile()) return { why: `${file.path} is not a regular file` }
  if (file.exists && file.stat.uid !== system.uid) return { why: `${file.path} belongs to another user` }
  const next = structuredClone(file.value)
  next.hooks = isObject(next.hooks) ? next.hooks : {}
  for (const one of adds) if (one.row.script === LAUNCH) next.hooks[one.event] = (next.hooks[one.event] ?? []).filter((group) => !isOld(group))
  for (const one of adds) if (!one.replaceOnly) next.hooks[one.event] = [...(next.hooks[one.event] ?? []), entryFor(one)]
  if (withStatus && next.statusLine === undefined) next.statusLine = statusEntry()
  return { next, text: `${JSON.stringify(next, null, 2)}\n` }
}

/** Writes one file: the change check, the copy, the temporary file and the rename. An error text, or null. */
async function writeOne(key, file, text, system) {
  const now = readSettings(file.path, false)
  const same = file.exists ? now.exists === true && Buffer.compare(now.bytes, file.bytes) === 0 : now.exists === false
  if (!same) return `${file.path} changed after it was shown`
  if (file.exists) {
    const stamp = new Date().toISOString().replace(/[-:.]/g, '')
    const name = `settings-copies/${stamp}-${key}-${randomUUID().slice(0, 8)}.json`
    let copy = null
    try {
      const { openState, saveOnce } = await import('./run-ledger.mjs')
      const state = openState(system)
      if (saveOnce(state, name, file.bytes)) copy = join(state.path, name)
    } catch (error) {
      const said = String(error?.message ?? error)
      const loose = / has a looser mode than 700$/.exec(said) // 1.9.9 (A-M5): name the remedy
      const quoted = loose ? `'${said.slice(0, loose.index).replaceAll("'", "'\\''")}'` : ''
      return `the copy of ${file.path} could not be made (${loose ? `${said}: chmod 700 ${quoted}` : said})`
    }
    if (copy === null) return `the copy of ${file.path} could not be made`
    system.out(`${NAME}: copy of ${file.path}: ${copy}\n`)
  } else {
    system.out(`${NAME}: ${file.path} did not exist; no copy\n`)
  }
  const mode = file.exists ? file.link.mode & 0o7777 : key === 'user' ? 0o600 : 0o644
  const temp = join(dirname(file.path), `.${randomUUID()}.tmp`)
  try {
    mkdirSync(dirname(file.path), { recursive: true, mode: key === 'user' ? 0o700 : 0o755 })
    writeFileSync(temp, text, { flag: 'wx', mode })
    chmodSync(temp, mode)
    renameSync(temp, file.path)
  } catch (error) {
    attempt(() => unlinkSync(temp))
    return `${file.path} could not be written (${error?.message ?? error})`
  }
  system.out(`${NAME}: wrote ${file.path}\n`)
  return null
}

/** Writes the launcher (THE LAUNCHER): an error text, or null. */
function writeLauncher({ path, bytes }, system) {
  const temp = join(dirname(path), `.${randomUUID()}.tmp`)
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const folder = lstatSync(dirname(path))
    if (!folder.isDirectory() || folder.uid !== system.uid) return `${dirname(path)} is not a folder of this user`
    writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 })
    chmodSync(temp, 0o600)
    renameSync(temp, path)
    return null
  } catch (error) {
    attempt(() => unlinkSync(temp))
    return `${path} could not be written (${error?.message ?? error})`
  }
}

async function add(top, system) {
  const refuse = (why, tail = 'nothing written') => (system.out(`${NAME}: refused: ${why}; ${tail}\n`), 1)
  if (system.env('CLAUDECODE') !== undefined || system.env('CLAUDE_CODE_SESSION_ID') !== undefined) {
    return refuse('add is for the owner in a terminal, not a Claude Code session')
  }
  if (!system.terminal()) return refuse('add needs a terminal to ask the owner')
  const got = survey(top, system)
  if (got.why !== undefined && got.files === undefined) return refuse(got.why)
  const keys = ['repo', 'user']
  const plans = []
  let userRefused = null // FR-L3: the user's file is a link (dotfiles): print its entries, still write the repo's
  for (const key of keys) {
    const adds = (got.missing ?? wantedRows(top).rows.map((row) => ({ ...row, matcher: row.matcher ?? null, row })))
      .filter((one) => one.row.file === key)
    const file = got.files[key]
    const withStatus = key === 'repo' && got.status === 'none'
    if ((adds.length === 0 && !withStatus) || (got.why !== undefined && file.why === undefined)) continue
    const made = plan(file, adds, system, withStatus)
    if (made.why !== undefined) {
      if (made.notJson || made.linked) {
        system.out(`${NAME}: add these entries to ${file.path} by hand, under "hooks":\n`)
        for (const one of adds) system.out(`  ${one.event}: ${JSON.stringify(entryFor(one))}\n`)
      }
      if (key === 'user' && made.linked) {
        userRefused = made.why
        continue
      }
      return refuse(made.why)
    }
    plans.push({ key, file, adds, text: made.text })
  }
  if (got.why !== undefined) return refuse(got.why)
  const userLine = () => refuse(`${userRefused}; its entries are printed above to add by hand`, 'not written')
  const launcher = got.launcher && ['missing', 'differs'].includes(got.launcher.state) ? got.launcher : null
  if (got.launcher?.state === 'unreadable') return refuse(`.saen/${LAUNCH} cannot be read`)
  if (plans.length === 0 && launcher === null) return userRefused === null ? (system.out(`${NAME}: all entries present; nothing to add\n`), 0) : userLine()
  if (launcher !== null) system.out(`${NAME}: write the watch's launcher ${launcher.path}: a copy of .saen/${LAUNCH} (sha256 ${createHash('sha256').update(launcher.bytes).digest('hex')})\n`)
  for (const { file, adds } of plans) {
    system.out(`${NAME}: ${file.path}${file.exists ? '' : ' (a new file)'}: add under "hooks"\n`)
    for (const one of adds) system.out(one.replaceOnly ? `  ${one.event}: drop the old watch entry (it runs the repo's own .saen/agent-lock.mjs)\n` : `  ${one.event}: ${JSON.stringify(entryFor(one))}\n`)
    if (file.path === got.files.repo.path && got.status === 'none') system.out(`  statusLine: ${JSON.stringify(statusEntry())}\n`)
  }
  if (got.status === 'other') system.out(`${NAME}: your own status line is kept; to feed the context reminder, pipe it through: node .saen/${STATUS} --quiet\n`)
  const answer = String(await system.ask(`${NAME}: type yes to write these changes: `) ?? '').trim()
  if (answer !== 'yes') return refuse('the answer was not yes')
  const written = []
  if (launcher !== null) {
    const why = writeLauncher(launcher, system)
    if (why !== null) return refuse(why)
    written.push(launcher.path)
    system.out(`${NAME}: wrote ${launcher.path}\n`)
  }
  for (const { key, file, text } of plans) {
    const why = await writeOne(key, file, text, system)
    if (why !== null) return refuse(why, written.length === 0 ? 'nothing written' : `only ${written.join(', ')} written`)
    written.push(file.path)
  }
  if (userRefused !== null) return userLine()
  return check(top, system)
}

/** The command line. Exit 0 ok, 1 missing or refused, 2 usage. */
export async function main(args, system = SYSTEM) {
  const [command, ...rest] = args
  if (!['check', 'add'].includes(command) || rest.length > 0) return (system.out(`${USAGE}\n`), 2)
  const top = attempt(() => findTop(system.cwd()))
  if (top === null) return (system.out(`${NAME}: no .saen/process.json in this folder or any folder above it\n`), 1)
  return command === 'check' ? check(top, system) : add(top, system)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2))
}
