/**
 * row25-home.mjs — the fixture home of proof row 25 (P9, story 118.12), loaded by every node program of that scene
 * through NODE_OPTIONS (`--import=<this file>`), and by nothing else: it acts only when SAEN_ROW25_HOME names a folder
 * under the temporary folder.
 *
 * Why: prod-guard.mjs reads the machine file from `/etc/saen-kit/machine.json` first, else from
 * `<home>/.config/saen-kit/machine.json`, and remembers it in `<home>/.saen-kit/check-records/prod-machine.json`, with
 * <home> the user record's (os.userInfo().homedir, never $HOME), and no option, variable or setting moves it. The scene
 * must never read or write the owner's real files there (nor ~/.claude), so in the scene's programs:
 *   - os.userInfo() answers the fixture home (SAEN_ROW25_HOME) as its homedir; os.homedir() reads $HOME, which the
 *     scene sets to the same folder. Every kit file that takes its home from the user record so reads the fixture's.
 *   - `/etc/saen-kit` and every path under it are not there (ENOENT; existsSync false): never stat'ed, opened or read.
 *   - any sync fs call on a path under the REAL home's `.config/saen-kit`, `.saen-kit` or `.claude` is refused (ENOENT,
 *     or EACCES for a write) and logged; the scene reports the count, which must be 0.
 * Each hidden or refused call is one line in `<fixture home>/row25-guard.log` (pid, call, path).
 * It changes no kit file and nothing outside the scene's own programs.
 */
import fs from 'node:fs'
import os from 'node:os'
import { syncBuiltinESMExports } from 'node:module'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const MARK = Symbol.for('saen-kit.tests.row25-home')
const home = process.env.SAEN_ROW25_HOME
const tmp = (() => { try { return fs.realpathSync(os.tmpdir()) } catch { return null } })()

function install() {
  const realInfo = os.userInfo
  const realHome = realInfo().homedir
  os.userInfo = function userInfo(...args) { return { ...realInfo.apply(os, args), homedir: home } }
  const original = Object.fromEntries(['appendFileSync', 'lstatSync', 'statSync', 'openSync', 'readFileSync', 'existsSync', 'accessSync', 'readdirSync', 'readlinkSync',
    'writeFileSync', 'renameSync', 'mkdirSync', 'rmSync', 'unlinkSync', 'copyFileSync', 'chmodSync'].map((name) => [name, fs[name]]))
  const under = (path, folder) => path === folder || path.startsWith(`${folder}${sep}`)
  const etc = (path) => under(path, '/etc/saen-kit')
  const real = (path) => ['.config/saen-kit', '.saen-kit', '.claude'].some((rel) => under(path, join(realHome, rel)))
  const log = (call, path, word) => { try { original.appendFileSync(join(home, 'row25-guard.log'), `${process.pid} ${word} ${call} ${path}\n`) } catch { /* best effort */ } }
  const pathOf = (given) => (typeof given === 'string' ? resolve(given) : given instanceof URL && given.protocol === 'file:' ? fileURLToPath(given) : null)
  const error = (code, call, path) => Object.assign(new Error(`${code}: row 25's fixture home, ${call} '${path}'`), { code, errno: code === 'ENOENT' ? -2 : -13, syscall: call, path })
  const WRITES = new Set(['appendFileSync', 'writeFileSync', 'renameSync', 'mkdirSync', 'rmSync', 'unlinkSync', 'copyFileSync', 'chmodSync'])
  for (const [name, fn] of Object.entries(original)) {
    fs[name] = function wrapped(...args) {
      const paths = (name === 'renameSync' || name === 'copyFileSync' ? args.slice(0, 2) : args.slice(0, 1)).map(pathOf)
      const hit = paths.find((path) => path !== null && (etc(path) || real(path)))
      if (hit === undefined) return fn.apply(this, args)
      log(name, hit, etc(hit) ? 'hid' : 'REFUSED-REAL-HOME')
      if (name === 'existsSync') return false
      if ((name === 'lstatSync' || name === 'statSync') && args[1]?.throwIfNoEntry === false) return undefined
      throw error(WRITES.has(name) && !etc(hit) ? 'EACCES' : 'ENOENT', name.replace(/Sync$/, ''), hit)
    }
  }
  syncBuiltinESMExports()
  return true
}
if (typeof home === 'string' && isAbsolute(home) && tmp !== null && home.startsWith(`${tmp}${sep}`) && !globalThis[MARK]) globalThis[MARK] = install()
