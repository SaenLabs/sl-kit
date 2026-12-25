/**
 * no-real-home.mjs: a test run cannot change the owner's real `~/.saen-kit`, `~/.claude` or `~/.config/saen-kit`, in
 * its own process or in a node child it starts (story 119.10).
 *
 * Loaded by vitest.config.mjs's setupFiles in every test process, and through NODE_OPTIONS (`--import`) in every node
 * child that gets the environment passed on, it does three things:
 *
 * 1. The redirect (DW-1). HOME and XDG_CONFIG_HOME point to a fresh 0700 folder under the OS temp folder, and
 *    GIT_CONFIG_GLOBAL to a git config file there that holds a test user name and email, so git commits still work.
 *    A value a test (or the process that started this one) has already pointed somewhere other than the real home is
 *    kept: only an unset value, or one inside the real home, is redirected. SAEN_STATE_DIR is left unset (lead ruling
 *    2): the state folder follows HOME; a SAEN_STATE_DIR inside the real home is removed.
 * 2. The fs wrapper (DW-2). node:fs and node:fs/promises write calls (sync, callback and promise forms) throw, call
 *    back or reject with EACCES, naming the path, when the path is under one of the three real folders. The real home
 *    is the user record's (`userInfo().homedir`), never $HOME; links are resolved, so a link elsewhere that points
 *    into a real folder is refused too. A call that removes or renames a directory entry (unlink, rm, rmdir, rename,
 *    symlink, link) is judged by the entry itself (its folder resolved, its own name not followed).
 * 3. Children (DW-3). NODE_OPTIONS gets `--import=<this file's URL>`, and childEnv(extra) gives a child's env:
 *    process.env with the redirect and that option, plus `extra`.
 * 4. The end of each test file (dropHome, through vitest's afterAll in a vitest worker): the temp home is removed.
 *
 * It changes nothing in the kit: no option, variable or setting of a normal run reaches it.
 */
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir, userInfo } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const MARK = Symbol.for('saen-kit.tests.no-real-home')
const original = { realpathSync: fs.realpathSync, lstatSync: fs.lstatSync, readlinkSync: fs.readlinkSync }

export const REAL_HOME = userInfo().homedir
const FOLDERS = ['.saen-kit', '.claude', join('.config', 'saen-kit')]

/** The path with every link resolved; a part that does not exist yet is kept as written after its resolved folder. */
export function resolved(given, depth = 0) {
  const tail = []
  let cur = resolve(given)
  for (;;) {
    try {
      return join(original.realpathSync(cur), ...[...tail].reverse())
    } catch { /* not there, or a link to nowhere */ }
    try {
      if (depth < 40 && original.lstatSync(cur).isSymbolicLink()) {
        return resolved(join(resolve(dirname(cur), original.readlinkSync(cur)), ...[...tail].reverse()), depth + 1)
      }
    } catch { /* not there */ }
    const up = dirname(cur)
    if (up === cur) return resolve(given)
    tail.push(basename(cur))
    cur = up
  }
}
/** The entry itself: its folder resolved, its own name not followed. */
const entry = (path) => join(resolved(dirname(resolve(path))), basename(resolve(path)))

/** The three real folders, as written and with links resolved. */
export const PROTECTED = Object.freeze([...new Set(FOLDERS.flatMap((name) => [join(REAL_HOME, name), resolved(join(REAL_HOME, name))]))])
const inside = (path, root) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)
export const isProtected = (path) => PROTECTED.some((root) => inside(path, root))
const underRealHome = (value) => typeof value === 'string' && value !== '' && (inside(resolve(value), REAL_HOME) || inside(resolved(value), resolved(REAL_HOME)))

// The write calls: name -> which arguments are paths ('content' resolves links fully, 'entry' judges the entry).
const CALLS = {
  writeFile: ['content'], appendFile: ['content'], open: ['content'], mkdir: ['content'], mkdtemp: ['content'],
  truncate: ['content'], chmod: ['content'], lchmod: ['entry'], chown: ['content'], lchown: ['entry'],
  utimes: ['content'], lutimes: ['entry'], copyFile: [null, 'content'], cp: [null, 'content'],
  rename: ['entry', 'entry'], rm: ['entry'], rmdir: ['entry'], unlink: ['entry'], symlink: [null, 'entry'],
  link: ['content', 'entry'],
}
const READ_FLAGS = new Set(['r', 'rs', 'sr'])
const writes = (flags) => {
  if (flags === undefined || flags === null || typeof flags === 'function') return false
  if (typeof flags === 'number') return (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND)) !== 0
  return !READ_FLAGS.has(String(flags))
}
const pathOf = (given) => {
  if (typeof given === 'string') return given
  if (given instanceof URL && given.protocol === 'file:') return fileURLToPath(given)
  if (Buffer.isBuffer(given)) return given.toString()
  return null
}
const refusal = (call, path) => Object.assign(new Error(`EACCES: a test does not write the real home: ${call} '${path}'`), { code: 'EACCES', errno: -13, syscall: call, path })

/** The refused path of one call, or null when the call may go on. */
function refused(name, args) {
  if (name === 'open' && !writes(args[1])) return null
  const kinds = CALLS[name]
  for (let i = 0; i < kinds.length; i++) {
    const path = kinds[i] && pathOf(args[i])
    if (!path) continue
    const seen = kinds[i] === 'entry' ? entry(path) : resolved(path)
    if (isProtected(seen) || isProtected(resolve(path))) return path
  }
  return null
}

function install() {
  const promises = fs.promises
  for (const name of Object.keys(CALLS)) {
    const sync = `${name}Sync`
    if (typeof fs[sync] === 'function') {
      const before = fs[sync]
      fs[sync] = function guardedSync(...args) {
        const path = refused(name, args)
        if (path !== null) throw refusal(name, path)
        return before.apply(this, args)
      }
    }
    if (typeof fs[name] === 'function') {
      const before = fs[name]
      fs[name] = function guardedCallback(...args) {
        const path = refused(name, args)
        if (path === null) return before.apply(this, args)
        const done = args.at(-1)
        if (typeof done !== 'function') throw refusal(name, path)
        process.nextTick(done, refusal(name, path))
      }
    }
    if (typeof promises[name] === 'function') {
      const before = promises[name]
      promises[name] = function guardedPromise(...args) {
        const path = refused(name, args)
        return path === null ? before.apply(this, args) : Promise.reject(refusal(name, path))
      }
    }
  }
  const stream = fs.createWriteStream
  fs.createWriteStream = function guardedStream(path, options) {
    const flags = typeof options === 'object' && options !== null ? options.flags ?? 'w' : 'w'
    const given = pathOf(path)
    if (given && writes(flags) && (isProtected(resolved(given)) || isProtected(resolve(given)))) throw refusal('createWriteStream', given)
    return stream.apply(this, [path, options])
  }
  syncBuiltinESMExports()
  return { home: null }
}
const own = fs[MARK] ?? (fs[MARK] = install())

/** The temp home of this process (made the first time one is needed), its git config file written. */
function home() {
  if (own.home) return own.home
  const dir = original.realpathSync(fs.mkdtempSync(join(tmpdir(), 'kit-test-home-')))
  fs.chmodSync(dir, 0o700)
  fs.mkdirSync(join(dir, '.config'), { mode: 0o700 })
  fs.writeFileSync(join(dir, '.gitconfig'), '[user]\n\tname = Kit Test\n\temail = kit-test@example.invalid\n', { mode: 0o600 })
  own.home = dir
  process.once('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* left for the OS */ } })
  return dir
}

const self = pathToFileURL(fileURLToPath(import.meta.url)).href
const withImport = (options) => (String(options ?? '').includes(self) ? String(options) : `${options ?? ''} --import=${self}`.trim())

const unsetOrReal = (value) => value === undefined || value === '' || underRealHome(value)

/**
 * env with the redirect, changed in place: HOME and XDG_CONFIG_HOME, each when unset or in the real home;
 * GIT_CONFIG_GLOBAL when it is in the real home, or unset while HOME is this process's temp home (a HOME a test chose
 * keeps its own ~/.gitconfig). SAEN_STATE_DIR is not set (lead ruling 2, 119.10): the kit's state folder follows the
 * redirected HOME, as it does for a test that gives its own HOME; one inside the real home is removed so that it does.
 */
export function redirect(env) {
  if (unsetOrReal(env.HOME)) env.HOME = home()
  if (unsetOrReal(env.XDG_CONFIG_HOME)) env.XDG_CONFIG_HOME = join(env.HOME, '.config')
  if (env.SAEN_STATE_DIR !== undefined && underRealHome(env.SAEN_STATE_DIR)) delete env.SAEN_STATE_DIR
  const ours = own.home !== null && env.HOME === own.home
  if ((ours && (env.GIT_CONFIG_GLOBAL === undefined || env.GIT_CONFIG_GLOBAL === '')) || underRealHome(env.GIT_CONFIG_GLOBAL)) env.GIT_CONFIG_GLOBAL = join(home(), '.gitconfig')
  return env
}

/** A child's env: process.env with the redirect and the --import of this file, plus `extra`. */
export function childEnv(extra = {}) {
  const env = redirect({ ...process.env })
  env.NODE_OPTIONS = withImport(env.NODE_OPTIONS)
  return { ...env, ...extra }
}

const NAMES = ['HOME', 'XDG_CONFIG_HOME', 'GIT_CONFIG_GLOBAL']
/**
 * The end of a test file: the temp home is removed and each of NAMES that points into it is set back to its value
 * before the redirect (`before`), so the next file in the same worker makes a home of its own. A vitest worker is ended
 * with a signal, so the `exit` handler of home() does not run there and left a folder for each file (macOS, 119 PR).
 */
export function dropHome(env = process.env, before = own.before ?? {}) {
  const dir = own.home
  if (!dir) return
  own.home = null
  for (const name of NAMES) {
    if (typeof env[name] !== 'string' || !inside(resolve(env[name]), dir)) continue
    if (before[name] === undefined) delete env[name]
    else env[name] = before[name]
  }
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* left for the OS */ }
}

own.before = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]))
redirect(process.env)
process.env.NODE_OPTIONS = withImport(process.env.NODE_OPTIONS)
// in a vitest worker (setupFiles run once for each test file there), never in a node child: drop the home after the file
if (globalThis.__vitest_worker__ !== undefined) {
  try { (await import('vitest')).afterAll(() => dropHome()) } catch { /* the exit handler stays */ }
}

/** The temp home this process made, or null when its HOME was already elsewhere. */
export const testHome = () => own.home
