/**
 * real-home-watch.mjs: a vitest globalSetup (vitest.config.mjs) that, on CI only, lists the owner's real
 * `~/.saen-kit`, `~/.claude` and `~/.config/saen-kit` (names, sizes, mtimes; at most 10,000 entries) before and after
 * the run, and fails the run naming any change (story 119.10, DW-4).
 *
 * Only on CI (design attack H12): on a working machine live sessions, the watchman and the broker write these folders
 * all the time, so a listing would fail every run. There the protection is tests/setup/no-real-home.mjs by
 * construction (HOME redirected, writes refused, children loaded with it), and this prints
 * `real home: not watched (not CI)`. The real home is the user record's (`userInfo().homedir`), never $HOME.
 */
import { lstatSync, readdirSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'

export const LIMIT = 10_000
export const FOLDERS = ['.saen-kit', '.claude', join('.config', 'saen-kit')]
export const realFolders = (home = userInfo().homedir) => FOLDERS.map((name) => join(home, name))

/** Map path -> "type size mtime" for every entry under the folders (links not followed), at most `limit` entries. */
export function listing(folders, limit = LIMIT) {
  const seen = new Map()
  let full = false
  const add = (path) => {
    if (seen.size >= limit) { full = true; return null }
    let st
    try { st = lstatSync(path) } catch { return null }
    const type = st.isSymbolicLink() ? 'link' : st.isDirectory() ? 'dir' : 'file'
    seen.set(path, `${type} ${st.size} ${st.mtimeMs}`)
    return type
  }
  const walk = (path) => {
    if (add(path) !== 'dir') return
    let names
    try { names = readdirSync(path).sort() } catch { return }
    for (const name of names) walk(join(path, name))
  }
  for (const folder of folders) walk(folder)
  return { entries: seen, full }
}

/** The changes between two listings, one line each: added, removed or changed, with the path. */
export function changes(before, after) {
  const lines = []
  for (const [path, value] of after.entries) {
    if (!before.entries.has(path)) lines.push(`added ${path}`)
    else if (before.entries.get(path) !== value) lines.push(`changed ${path}`)
  }
  for (const path of before.entries.keys()) if (!after.entries.has(path)) lines.push(`removed ${path}`)
  return lines
}

/** Starts the watch; returns the teardown, which throws naming every change. Off CI it prints a line and watches nothing. */
export function watch({ env = process.env, folders = realFolders(), out = (text) => process.stdout.write(text), limit = LIMIT } = {}) {
  if (!env.CI) {
    out('real home: not watched (not CI)\n')
    return () => {}
  }
  const before = listing(folders, limit)
  return () => {
    const after = listing(folders, limit)
    const found = changes(before, after)
    const capped = before.full || after.full ? ` (listing capped at ${limit} entries)` : ''
    if (found.length > 0) throw new Error(`real home: the test run changed the real home${capped}:\n${found.slice(0, 50).join('\n')}`)
    out(`real home: unchanged${capped}\n`)
  }
}

export default function setup() {
  return watch()
}
