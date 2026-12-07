import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
} from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'

// Case-sensitive directory-entry helpers. macOS disks
// ignore letter case, so `existsSync('a/B')` answers true when only `a/b`
// exists. Everything that must tell the two spellings apart goes through the
// directory listing, which returns the spelling that is really stored.

export function absPath(root, rel) {
  return join(root, ...rel.split('/'))
}

/** True when `rel` exists under `root` with exactly this spelling (each part compared case-sensitively). */
export function entryExact(root, rel) {
  let dir = root
  for (const part of rel.split('/')) {
    let names
    try {
      names = readdirSync(dir)
    } catch {
      return false
    }
    if (!names.includes(part)) return false
    dir = join(dir, part)
  }
  return true
}

/**
 * The entry of `dir` that the disk opens for `name`, when the listing has no
 * entry spelled `name` but the disk still resolves it. A
 * Mac disk folds more than JavaScript's `toLowerCase` does: `ſ` opens `s`, `ß`
 * and `ẞ` open `ss`, `ﬁ` opens `fi`. The listing entry with the same inode is
 * the stored spelling; `name` itself when none matches. Null when `name` does
 * not resolve at all.
 */
export function resolvedSpelling(dir, name, names) {
  let st
  try {
    st = lstatSync(join(dir, name))
  } catch {
    return null
  }
  const same = names.find((n) => {
    try {
      const o = lstatSync(join(dir, n))
      return o.ino === st.ino && o.dev === st.dev
    } catch {
      return false
    }
  })
  return same ?? name
}

/**
 * Walks `rel` from the repo root, one part at a time, comparing each part with
 * the folder listing. Returns the first part that exists only in another letter
 * case, or that the disk resolves to another stored spelling (both spellings, as
 * paths from the root), or the first folder of `rel` that is a file; null when
 * every existing part is spelled exactly as in `rel` and is a folder where one is
 * needed. A write to `rel` is safe only then: on a disk that folds letter case or
 * Unicode it would otherwise land in the other spelling.
 */
export function pathClash(root, rel) {
  const parts = rel.split('/')
  let dir = root
  for (let i = 0; i < parts.length; i++) {
    let names
    try {
      names = readdirSync(dir)
    } catch {
      return null // nothing deeper exists
    }
    const done = parts.slice(0, i)
    if (!names.includes(parts[i])) {
      const other = names.find((n) => n.toLowerCase() === parts[i].toLowerCase())
      if (other !== undefined) {
        return { kind: 'case', disk: [...done, other].join('/'), wanted: [...done, parts[i]].join('/') }
      }
      // not in the listing, yet the disk may still open it under another spelling
      const folded = resolvedSpelling(dir, parts[i], names)
      if (folded === null) return null
      return { kind: 'spelling', disk: [...done, folded].join('/'), wanted: [...done, parts[i]].join('/') }
    }
    dir = join(dir, parts[i])
    if (i < parts.length - 1) {
      let isDir = false
      try {
        isDir = statSync(dir).isDirectory()
      } catch {
        isDir = false
      }
      if (!isDir) return { kind: 'file', at: [...done, parts[i]].join('/') }
    }
  }
  return null
}

/** Every entry under the folder `rel` that is not a folder (files and links), as paths from the root; links are not followed. */
export function filesUnder(root, rel) {
  const out = []
  const walk = (r) => {
    let names
    try {
      names = readdirSync(absPath(root, r))
    } catch {
      return
    }
    for (const n of names.sort()) {
      const child = `${r}/${n}`
      let isDir = false
      try {
        isDir = lstatSync(absPath(root, child)).isDirectory()
      } catch {
        isDir = false
      }
      if (isDir) walk(child)
      else out.push(child)
    }
  }
  walk(rel)
  return out
}

/**
 * The folder renames a case-only rename of `from` to `to` makes, outermost first,
 * as pairs of paths from the root: each part that differs, with the parts above
 * it already in `to`'s spelling (the order `renameCaseOnly` works in).
 */
export function caseRenameSteps(from, to) {
  const f = from.split('/')
  const t = to.split('/')
  const steps = []
  for (let i = 0; i < t.length; i++) {
    if (f[i] !== t[i]) steps.push({ from: [...t.slice(0, i), f[i]].join('/'), to: t.slice(0, i + 1).join('/') })
  }
  return steps
}

/**
 * The first part of `rel` (as a path from the repo root, `rel` itself when the
 * last part is the link) that is a symbolic link, or null when none is. Every
 * existing part is checked with lstat from the repo root down, so a link above
 * the file counts the same as a link at the file. The repo root's own ancestors
 * are not looked at. A part that does not exist ends the walk: nothing deeper
 * can be a link.
 */
export function symlinkOnPath(root, rel) {
  let cur = root
  const seen = []
  for (const part of rel.split('/')) {
    cur = join(cur, part)
    seen.push(part)
    let isLink
    try {
      isLink = lstatSync(cur).isSymbolicLink()
    } catch {
      return null
    }
    if (isLink) return seen.join('/')
  }
  return null
}

export function isRegularFile(root, rel) {
  try {
    return statSync(absPath(root, rel)).isFile()
  } catch {
    return false
  }
}

/** Removes the folders above `rel` that are now empty, never `root` itself and never anything above it. */
export function pruneEmptyParents(root, rel) {
  const stop = resolve(root)
  let dir = dirname(absPath(root, rel))
  while (dir !== stop && dir.startsWith(stop + sep)) {
    let entries
    try {
      if (lstatSync(dir).isSymbolicLink()) return // never follow a link out of the repo
      entries = readdirSync(dir)
    } catch {
      return
    }
    if (entries.length > 0) return
    rmdirSync(dir)
    dir = dirname(dir)
  }
}

function firstDifferingPart(from, to) {
  return from.findIndex((part, i) => part !== to[i])
}

/**
 * A case-only retired path can be renamed into its kit spelling only when the
 * first part that differs has no entry of the kit's spelling next to it. On a
 * case-ignoring disk the listing shows just the old spelling, so the rename is
 * possible there; on a case-sensitive disk where both spellings already exist
 * it is not, and the caller removes the old one instead.
 */
export function canRenameToKitSpelling(root, from, to) {
  const f = from.split('/')
  const t = to.split('/')
  const i = firstDifferingPart(f, t)
  if (i < 0) return false
  let names
  try {
    names = readdirSync(join(root, ...t.slice(0, i)))
  } catch {
    return false
  }
  return !names.includes(t[i])
}

/**
 * Renames `from` to `to` (same letters, different case) in two steps through a
 * temporary name, one differing path part at a time. A single `renameSync` on a
 * case-ignoring disk can be a no-op or delete the new file; two steps always
 * land on the kit's spelling. Safe to repeat: a part already in the kit's
 * spelling is left alone.
 */
export function renameCaseOnly(root, from, to) {
  const f = from.split('/')
  const t = to.split('/')
  let dir = root
  for (let i = 0; i < t.length; i++) {
    if (f[i] !== t[i]) {
      const names = readdirSync(dir)
      if (names.includes(f[i])) {
        let tmp = `${f[i]}.saen-rename-${process.pid}`
        while (names.includes(tmp)) tmp += '-x'
        renameSync(join(dir, f[i]), join(dir, tmp))
        renameSync(join(dir, tmp), join(dir, t[i]))
      }
    }
    dir = join(dir, t[i])
  }
}

/** Something is at `abs`, a symbolic link that leads nowhere included (`existsSync` follows links). */
export function anythingAt(abs) {
  try {
    lstatSync(abs)
    return true
  } catch {
    return false
  }
}

export const LINK_REASON = 'a symbolic link; it must be a regular file'
export const BEHIND_LINK_REASON = 'behind a symbolic link; .saen must be a folder in the repo'
export const NOT_FILE_REASON = 'not a regular file'

/**
 * Reads `.saen/<name>` (the settings or the lock) only when it is a regular file in a `.saen` folder that is not a
 * symbolic link. Returns `{ state: 'absent' }`, `{ state: 'refused', reason }`, `{ state: 'unreadable' }` or
 * `{ state: 'ok', text }`. A link could lead out of the repo or to a device that never ends (`/dev/zero`), and a
 * pipe could wait forever, so each is checked with lstat first and refused; the file is then opened without
 * following a link and without waiting, and checked again on the open file, so nothing that takes its place in
 * between is read.
 */
export function readSaenFile(root, name) {
  const dir = join(root, '.saen')
  const file = join(dir, name)
  let st
  try {
    if (lstatSync(dir).isSymbolicLink()) return { state: 'refused', reason: BEHIND_LINK_REASON }
    st = lstatSync(file)
  } catch (e) {
    return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? { state: 'absent' } : { state: 'unreadable' }
  }
  if (st.isSymbolicLink()) return { state: 'refused', reason: LINK_REASON }
  if (!st.isFile()) return { state: 'refused', reason: NOT_FILE_REASON }
  let fd
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    if (!fstatSync(fd).isFile()) return { state: 'refused', reason: NOT_FILE_REASON }
    return { state: 'ok', text: readFileSync(fd, 'utf8') }
  } catch (e) {
    return e.code === 'ELOOP' ? { state: 'refused', reason: LINK_REASON } : { state: 'unreadable' }
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
