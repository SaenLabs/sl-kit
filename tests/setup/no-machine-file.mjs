/**
 * no-machine-file.mjs: every test process sees "no machine file" (prod-guard.mjs, story 118.12) unless a test injects
 * one through its system (machinePaths, statMachine, readMachine).
 *
 * prod-guard.mjs reads `/etc/saen-kit/machine.json`, then `~/.config/saen-kit/machine.json` of this user, and the path
 * it remembered in `<state folder>/check-records/prod-machine.json`. A test whose system does not inject the machine
 * readers would read the owner's real file on a computer that hosts prod, and its leases would get the prod reserve,
 * or be refused while that file is bad or missing. This file, loaded by vitest.config.mjs's setupFiles in every test
 * process, wraps node:fs's sync readers so that these real paths are not there for the test process; any other path
 * is read as before. It changes nothing in the kit: no option, variable or setting of a normal run reaches it.
 *
 * Child processes that a test starts with its own environment are outside it; with process.env passed on, NODE_OPTIONS
 * loads this file in them too (`--import`).
 *
 * For the proof test only: standIn(map) makes a real path read the file `map[path]` in its place underneath the
 * hiding (as if the owner had made it), and hiding(false) lifts the hiding; both are put back by reset().
 */
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { userInfo } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const MARK = Symbol.for('saen-kit.tests.no-machine-file')
const home = userInfo().homedir
const state = process.env.SAEN_STATE_DIR
export const HIDDEN = Object.freeze([...new Set([
  '/etc/saen-kit/machine.json',
  join(home, '.config', 'saen-kit', 'machine.json'),
  join(home, '.saen-kit', 'check-records', 'prod-machine.json'),
  ...(typeof state === 'string' && isAbsolute(state) ? [join(resolve(state), 'check-records', 'prod-machine.json')] : []),
])])

const pathOf = (given) => {
  if (typeof given === 'string') return resolve(given)
  if (given instanceof URL && given.protocol === 'file:') return fileURLToPath(given)
  return null
}
const missing = (call, path) => Object.assign(new Error(`ENOENT: no such file or directory, ${call} '${path}'`), { code: 'ENOENT', errno: -2, syscall: call, path })

function install() {
  const own = { hide: true, stand: new Map() }
  const original = {}
  const NAMES = ['lstatSync', 'statSync', 'openSync', 'readFileSync', 'existsSync', 'accessSync']
  for (const name of NAMES) {
    original[name] = fs[name]
    fs[name] = function wrapped(target, ...rest) {
      const path = pathOf(target)
      if (path !== null && HIDDEN.includes(path)) {
        if (own.hide) {
          if (name === 'existsSync') return false
          if ((name === 'lstatSync' || name === 'statSync') && rest[0]?.throwIfNoEntry === false) return undefined
          throw missing(name.replace(/Sync$/, ''), path)
        }
        if (own.stand.has(path)) return original[name].call(this, own.stand.get(path), ...rest)
      }
      return original[name].call(this, target, ...rest)
    }
  }
  // The remembered file is always under the real ~/.saen-kit (final review #18): a test whose system gives no home of
  // its own never writes it, its draft beside it, or the two folders above it; the write fails, as an unwritable home.
  const folder = join(home, '.saen-kit', 'check-records')
  const real = (path) => path !== null && (path === join(home, '.saen-kit') || path === folder || (dirname(path) === folder && (basename(path) === 'prod-machine.json' || basename(path).startsWith('.'))))
  for (const name of ['writeFileSync', 'renameSync', 'mkdirSync']) {
    const before = fs[name]
    fs[name] = function guarded(...args) {
      const paths = (name === 'renameSync' ? args.slice(0, 2) : args.slice(0, 1)).map(pathOf)
      if (paths.some(real)) throw Object.assign(new Error(`EACCES: a test does not write the real ${folder}, ${name.replace(/Sync$/, '')}`), { code: 'EACCES' })
      return before.apply(this, args)
    }
  }
  syncBuiltinESMExports()
  return own
}
const own = globalThis[MARK] ?? (globalThis[MARK] = install())

/** The proof test's stand-ins: { realPath: file read in its place when the hiding is off }. */
export const standIn = (map) => { own.stand = new Map(Object.entries(map ?? {})) }
export const hiding = (on) => { own.hide = on !== false }
export const reset = () => { own.hide = true; own.stand = new Map() }
export const hidingNow = () => own.hide

const self = pathToFileURL(fileURLToPath(import.meta.url)).href
const options = process.env.NODE_OPTIONS ?? ''
if (!options.includes(self)) process.env.NODE_OPTIONS = `${options} --import=${self}`.trim()
