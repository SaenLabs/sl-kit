#!/usr/bin/env node
// change-map.mjs: keeps the map of which browser checks a change touches. A full run writes its map; the batch check
// and the re-run hand the newest fitting one to the repo's commands.checksForChange.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's check-records.mjs and run-ledger.mjs beside it. It starts only git, from a list
// of arguments and never through a shell. Importing it runs nothing; it has no command line. The kit never reads what
// is in a map: its files are the repo's own.
//
// THE STORE: `<state folder>/maps/<repo id>/<commit>/`, one folder per full run, at most 5 (KEEP), the newest by the
// time they were saved. Each folder of it must be this user's own, mode 0700 and no link, and a map holds only folders
// and regular files: anything else is refused, never followed.
// The map of a red full run is for its own chain of re-runs only: it is in `<repo id>/chains/<commit>/`, at most 5 too,
// which findMap reads only when it is asked for that commit's chain.
//
// Exports:
//   SYSTEM, KEEP
//   saveMap(source, commit, system, { chain })
//                                     copies the folder `source` in as the map of `commit` (a full id), in place of an
//                                     older one of it, then removes all but the newest 5. { dir } or { why }: an empty
//                                     folder, a link or a special file in it, more than 64 MiB or 10,000 entries.
//                                     chain true: kept for the chain of that full run only. Which run may keep its
//                                     map is the caller's rule (full-check.mjs)
//   findMap({ top, base, head, maxCommits, chain }, system)
//                                     the newest map whose commit is `base` or an ancestor of it, or has the same tree
//                                     as one of the newest 500 commits of base's first-parent history (a squash
//                                     merge), or differs from one of them, since the two parted, only in documents:
//                                     { dir, commit, age }. chain: the full id of a full run's commit, whose
//                                     own chain map then comes first.
//                                     { why }, one line, when there is none, when the one found is more than maxCommits
//                                     commits old, or when the store is refused; { why, none: true } only when the
//                                     store holds no map at all (1.9.8). age: the commits from the map's (or
//                                     from the one it stands for) to `head` that change anything but
//                                     documents (docs/, *.md), merges not counted
//   isDocument(path)                  true for a document: under docs/, or *.md
import { randomUUID } from 'node:crypto'
import { chmodSync, constants, copyFileSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync,
  utimesSync } from 'node:fs'
import { join } from 'node:path'
import { SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { openState, safeText } from './run-ledger.mjs'

export const KEEP = 5
const FOLDER = 'maps'
const CHAINS = 'chains'
const TREES = 500 // how far back a squash merge is looked for
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const MAX_BYTES = 64 * 1024 * 1024
const MAX_ENTRIES = 10_000
const NOT_DOCUMENTS = ['.', ':(exclude,top)docs', ':(exclude,top,glob)**/*.md']
const why = (error) => safeText(error instanceof Error ? error.message : String(error)).slice(0, 300)

/** check-records.mjs's system (git, state folder, uid, wall clock, repo id). Tests pass their own. */
export const SYSTEM = Object.freeze({ ...RECORDS_SYSTEM })

export const isDocument = (path) => path.startsWith('docs/') || path.endsWith('.md')

/** False when the folder is missing; throws unless it is this user's own folder, 0700 and no link. */
function ownFolder(path, system) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat === undefined) return false
  if (stat.isSymbolicLink()) throw new Error(`${path} is a symbolic link`)
  if (!stat.isDirectory()) throw new Error(`${path} is not a folder`)
  if (stat.uid !== system.uid) throw new Error(`${path} belongs to another user`)
  if ((stat.mode & 0o077) !== 0) throw new Error(`${path} has a looser mode than 700`)
  return true
}

/** The repo's map folder (chain: the one of the chain maps), checked from the state folder down; null when it is
 * missing and `make` is not set. */
function store(system, make, chain = false) {
  const id = system.repo(system.cwd()).repo
  if (typeof id !== 'string' || id === '') throw new Error('the working folder is not in a git repo')
  let path = openState(system).path
  for (const name of [null, FOLDER, id, ...(chain ? [CHAINS] : [])]) {
    if (name !== null) path = join(path, name)
    if (ownFolder(path, system)) continue
    if (!make) return null
    mkdirSync(path, { recursive: name === null, mode: 0o700 })
    ownFolder(path, system)
  }
  return path
}

/** Every entry below `folder` as { path, folder }, parents first; throws for a link, a special file or too much. */
function entriesOf(folder) {
  const [found, waiting] = [[], ['']]
  let bytes = 0
  while (waiting.length > 0) {
    const at = waiting.shift()
    for (const name of readdirSync(join(folder, at))) {
      const path = join(at, name)
      const stat = lstatSync(join(folder, path))
      if (!stat.isDirectory() && !stat.isFile()) throw new Error('the map holds a link or a special file')
      if (stat.isDirectory()) waiting.push(path)
      else bytes += stat.size
      found.push({ path, folder: stat.isDirectory() })
      if (found.length > MAX_ENTRIES || bytes > MAX_BYTES) throw new Error('the map is over 64 MiB or 10,000 entries')
    }
  }
  return found
}

/** The maps in the store, newest first: [{ commit, dir, saved }]; throws for a link or another user's folder. */
function mapsIn(path, system) {
  return readdirSync(path).filter((name) => COMMIT.test(name)).map((commit) => {
    const dir = join(path, commit)
    ownFolder(dir, system)
    return { commit, dir, saved: lstatSync(dir).mtimeMs }
  }).sort((a, b) => b.saved - a.saved || (a.commit < b.commit ? -1 : 1))
}

/** Keeps a full run's map. See the top of this file. */
export function saveMap(source, commit, system = SYSTEM, { chain = false } = {}) {
  let draft = null
  try {
    if (!COMMIT.test(commit)) throw new Error('the commit is not a full id')
    if (!lstatSync(source).isDirectory()) throw new Error('the map is not a folder')
    const entries = entriesOf(source)
    if (!entries.some((one) => !one.folder)) return { why: 'the run wrote no map' }
    const path = store(system, true, chain)
    mapsIn(path, system) // a store that is refused is left as it is
    draft = join(path, `.${randomUUID()}`)
    mkdirSync(draft, { mode: 0o700 })
    for (const one of entries) {
      const to = join(draft, one.path)
      if (one.folder) mkdirSync(to, { mode: 0o700 })
      else {
        copyFileSync(join(source, one.path), to, constants.COPYFILE_EXCL)
        chmodSync(to, 0o600)
      }
    }
    entriesOf(draft) // a file swapped for a link while it was copied
    const now = system.wall() / 1000
    utimesSync(draft, now, now)
    const dir = join(path, commit)
    rmSync(dir, { recursive: true, force: true })
    renameSync(draft, dir)
    for (const old of mapsIn(path, system).slice(KEEP)) rmSync(old.dir, { recursive: true, force: true })
    return { dir }
  } catch (error) {
    if (draft !== null) rmSync(draft, { recursive: true, force: true })
    return { why: `the map was not kept: ${why(error)}` }
  }
}

/** A function that gives the commit of base's history that a map's commit stands for: itself when it is an ancestor of
 * base, else the newest one with its tree, else the newest one that differs from it in documents only (a squash merge
 * after a commit of documents), else undefined. */
function standsFor(git, base) {
  let trees = null
  const read = () => {
    const ran = git('rev-list', '--first-parent', `--max-count=${TREES}`, '--format=%T %H', base, '--')
    const found = new Map()
    for (const line of ran.status === 0 ? ran.stdout.split('\n') : []) {
      const [tree, commit] = line.split(' ')
      if (COMMIT.test(tree) && !found.has(tree)) found.set(tree, commit)
    }
    return found
  }
  /** The newest of base's first-parent commits since it parted from `commit` with the same code. */
  const sameCode = (commit) => {
    const parted = git('merge-base', commit, base)
    if (parted.status !== 0) return undefined
    const listed = git('rev-list', '--first-parent', `--max-count=${TREES}`, base, `^${parted.stdout.trim()}`, '--')
    return (listed.status === 0 ? listed.stdout.split('\n').filter(Boolean) : []).find((one) =>
      git('diff', '--quiet', '--no-ext-diff', '--no-renames', commit, one, '--', ...NOT_DOCUMENTS).status === 0)
  }
  return (commit) => {
    if (git('merge-base', '--is-ancestor', commit, base).status === 0) return commit
    const tree = git('rev-parse', '--verify', '--quiet', `${commit}^{tree}`)
    if (tree.status !== 0) return undefined
    return (trees ??= read()).get(tree.stdout.trim()) ?? sameCode(commit)
  }
}

/** The map to choose checks with. See the top of this file. */
export function findMap({ top, base, head, maxCommits, chain }, system = SYSTEM) {
  try {
    const listed = (path) => (path === null ? [] : mapsIn(path, system))
    const own = chain === undefined ? [] : listed(store(system, false, true)).filter((one) => one.commit === chain)
    const maps = [...own, ...listed(store(system, false))]
    if (maps.length === 0) return { why: 'there is no map yet (a green full run saves one)', none: true } // 1.9.8
    const git = (...args) => system.git(top, args)
    const at = standsFor(git, base)
    let from
    const map = maps.find((one) => (from = at(one.commit)) !== undefined)
    if (map === undefined) return { why: "no map's commit is in the history of the base" }
    const range = `${from}..${head}`
    const counted = git('rev-list', '--count', '--no-merges', '--full-history', range, '--', ...NOT_DOCUMENTS)
    const age = Number(counted.stdout.trim())
    if (counted.status !== 0 || !/^\d+\n?$/.test(counted.stdout)) return { why: "the map's age cannot be read" }
    const old = `the map of ${map.commit.slice(0, 12)} is ${age} commits old (most: ${maxCommits})`
    if (age > maxCommits) return { why: old }
    entriesOf(map.dir)
    return { dir: map.dir, commit: map.commit, age }
  } catch (error) {
    return { why: `the maps cannot be read: ${why(error)}` }
  }
}
