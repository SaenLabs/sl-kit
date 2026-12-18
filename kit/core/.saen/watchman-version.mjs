// watchman-version.mjs: which kit version the installed watcher runs, so that another copy of the kit runs no pass.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by watchman.mjs and
// watchman-install.mjs; it has no command line, and importing it runs nothing. It uses Node built-ins and the kit's
// run-ledger.mjs (the state folder and its reader). It never stops or signals a process.
//
// THE RECORD (kit 1.9.5): `<state folder>/watchman/installed.json`, `{ "version": "<kit version>", "at": "<ISO time>" }`,
// mode 0600, written by watchman-install.mjs install each time it ends with the timer on, removed by its uninstall.
// The state folder is one per user, and any repo's copy of the kit could run `node .saen/watchman.mjs pass` against
// it: a copy of another kit version judges by other rules and opens items the installed watcher would not. A copy older
// than 1.9.5 has no such check and cannot be stopped by this one; the installed pass judges every open item again at
// each pass and closes what its rules would not raise (watchman-rules.mjs update, attention.mjs), so such an item
// lives at most one pass interval. The broker's quick pass in a repo whose copy differs starts the installed copy's
// pass instead (broker-log.mjs kickWatchman), so that repo keeps it.
//
//   INSTALLED                    the record's file name under <state folder>/watchman/
//   installedText(version, ms)   the record's text
//   installedVersion(system)     the recorded version, or null (no record, or one that cannot be read)
//   copyVersion(dir)             the kit version of the copy in `dir`: kitVersion of process-kit.lock.json there (a
//                                repo's .saen), else of timer.json there (an installed copy), else null
//   installedCopy(version, system)  true when <state folder>/watchman/<version>/watchman.mjs is a regular file (no link)
//   otherCopy(args, system)      for `watchman.mjs pass <args>`: null when the pass runs (with --installed or --dry-run,
//                                with no record, with a record whose copy is not there (installedCopy), or from a copy of
//                                the recorded version); else prints the one line
//                                `watchman: the installed watcher (<v>) runs passes on this machine; this copy is <v2>`
//                                (<v2> `unknown` when the copy names no version) and returns 0, having read the record
//                                and the copy's version and written nothing
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openState } from './run-ledger.mjs'

export const INSTALLED = 'installed.json'
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.-]{1,32})?$/
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const versionOf = (value, key) => (typeof value?.[key] === 'string' && VERSION.test(value[key]) ? value[key] : null)

/** See the top of this file. */
export const installedText = (version, ms) => `${JSON.stringify({ version, at: new Date(ms).toISOString() })}\n`

/** See the top of this file. */
export function installedVersion(system) {
  return versionOf(attempt(() => JSON.parse(openState(system).read(`watchman/${INSTALLED}`).toString('utf8'))), 'version')
}

/** See the top of this file. */
export const installedCopy = (version, system) =>
  attempt(() => lstatSync(join(openState(system).path, 'watchman', version, 'watchman.mjs')).isFile(), false) === true

/** See the top of this file. */
export function copyVersion(dir) {
  const read = (name) => attempt(() => JSON.parse(readFileSync(join(dir, name), 'utf8')))
  return versionOf(read('process-kit.lock.json'), 'kitVersion') ?? versionOf(read('timer.json'), 'kitVersion')
}

/** See the top of this file. */
export function otherCopy(args, system) {
  if (args.includes('--installed') || args.includes('--dry-run')) return null
  const installed = installedVersion(system)
  if (installed === null || !installedCopy(installed, system)) return null // a record with no copy behind it silences nothing
  const mine = attempt(() => copyVersion(system.here()))
  if (mine === installed) return null
  system.out(`watchman: the installed watcher (${installed}) runs passes on this machine; this copy is ${mine ?? 'unknown'}\n`)
  return 0
}
