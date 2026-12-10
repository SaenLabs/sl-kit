// pair-files.mjs: which commands write, link or remove docs/epics/SESSION-ACTIVE.md, for pair-guard.mjs (kit 1.8.3).
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and approvals-git.mjs; the words of a text come from command-guard.mjs's reader (`P`). It
// starts no process and changes nothing. Importing it runs nothing.
// A MISTAKE GUARD: no reader can list every writer (tar, patch, git apply, a script). What the role file says counts
// only for a session opened in the right worktree (session-roles.mjs roleIn), so a write it misses gives no role.
//
// What it finds, in the main worktree of the session's repo and of the hook's folder:
//   rm, mv and the like of the file or a folder above it; a link to it (ln, cp -l, cp -s); a copy, move or rsync into a
//   folder above it whose source has its name, fits it as a glob, or is a folder whose contents land on it; find with
//   -delete or -exec rm from a folder above it, unless its -name or -path cannot fit; and the git commands that stash,
//   clean, add, remove or restore it, also with --git-dir, --work-tree or their variables. An add of files with no
//   --force goes to `added`: git leaves an ignored file alone, so that counts only where the file is not ignored.
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { classify, globals } from './approvals-git.mjs'

export const ACTIVE = 'docs/epics/SESSION-ACTIVE.md'
const REMOVES = new Set('rm rmdir unlink shred mv ln'.split(' '))
const TO_FOLDER = new Set('cp mv ln install rsync scp'.split(' '))
const NAMES_PATHS = new Set('add stage rm mv checkout restore'.split(' '))
const DEEP = /^-[a-zA-Z]*[rRa]|^--(recursive|archive)$/
const LINKS = /^-[a-zA-Z]*[ls]|^--(link|symbolic-link)$/

export const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
export const realOf = (path) => attempt(() => realpathSync(path))
const isFolder = (path) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true

// ── the role file's place ────────────────────────────────────────────────────

/** A path with its links followed as far as they exist. */
export function realUp(path) {
  for (let head = path, tail = ''; ; tail = join(basename(head), tail), head = dirname(head)) {
    const real = realOf(head)
    if (real !== null) return tail === '' ? real : join(real, tail)
    if (dirname(head) === head) return path
  }
}

/** The work tree a folder is in: { top, main } (main: the repo's main worktree, or null), or null. */
export function treeOf(dir) {
  for (let at = realUp(dir); ; at = dirname(at)) {
    const dot = join(at, '.git')
    if (attempt(() => isFolder(dot))) return { top: at, main: at }
    const named = /^gitdir: (.+)$/m.exec(attempt(() => readFileSync(dot, 'utf8'), ''))?.[1]
    if (named) {
      const own = resolve(at, named)
      const common = attempt(() => resolve(own, readFileSync(join(own, 'commondir'), 'utf8').trim()))
      return { top: at, main: common === null ? at : basename(common) === '.git' ? realOf(dirname(common)) : null }
    }
    if (dirname(at) === at) return null
  }
}

const lower = process.platform === 'darwin' || process.platform === 'win32'
const fold = (path) => (lower ? path.toLowerCase() : path)
/** True when one part of a glob fits a name; one of over 4 stars is taken to fit, so no pattern is slow. */
function globFits(part, name) {
  const stars = part.replace(/\*+/g, '*')
  if (stars.split('*').length > 5) return true
  const one = (c) => (c === '*' ? '.*' : c === '?' || c.length > 1 ? '.' : `\\${c}`)
  return new RegExp(`^${stars.replace(/\[[^\]]*\]|[.*+?^${}()|[\]\\]/g, one)}$`).test(name)
}

/** The main worktrees whose role file a text touches: `roots`, and `added` (see the top of this file), filled by the
 * functions here. `top`: the session's project root. */
export function fileRule(cwd, top) {
  const mains = [...new Set([treeOf(top)?.main, treeOf(cwd)?.main].filter(Boolean))]
  const [roots, added] = [new Set(), new Set()]
  return {
    roots,
    added,
    /** A target nobody can know, in a text that holds SESSION-ACTIVE. */
    unknown: () => mains.forEach((main) => roots.add(main)),
    /** A path that is written: the role file itself, by its name or through a link. */
    written: (path) => {
      for (const real of [realUp(path), join(realUp(dirname(path)), basename(path))]) {
        if (!fold(real).endsWith(fold(`/${ACTIVE}`))) continue
        const root = real.slice(0, -ACTIVE.length - 1)
        const tree = treeOf(root)
        if (tree !== null && tree.top === root && tree.main === root) roots.add(root)
      }
    },
    /** A path (a glob when `glob`) that is removed or named: the role file or, unless `exact`, a folder above it. */
    reached: (path, glob = false, { exact = false, into = roots } = {}) => {
      for (const main of mains) {
        const file = fold(join(main, ACTIVE))
        const [want, parts] = [file.split('/'), fold(path).split('/')]
        const fits = glob
          ? parts.length <= want.length && parts.every((part, n) => globFits(part, want[n]))
            && (!exact || parts.length === want.length)
          : [realUp(path), path].some((p) =>
            (exact ? fold(p) === file : `${file}/`.startsWith(fold(p === '/' ? p : `${p}/`))))
        if (fits) into.add(main)
      }
    },
    /** A source named `name` (a glob when `glob`) put into the folder `dest`; `deep`: with what is in it. */
    landed: (dest, name, glob, deep) => {
      for (const main of mains) {
        const [file, start] = [fold(join(main, ACTIVE)), fold(join(realUp(dest), '/'))]
        const next = file.startsWith(start) ? file.slice(start.length).split('/') : []
        const fits = next.length > 0 && (glob ? globFits(fold(name), next[0]) : fold(name) === next[0])
        if (fits && (deep || next.length === 1)) roots.add(main)
      }
    },
  }
}

// ── the words of a command ───────────────────────────────────────────────────

/** The path a word names from `cwd`: { path, glob }, or null when it cannot be known. */
export function pathOf(w, cwd, P) {
  if (w.brace || w.value.includes(P.VAR) || w.value.includes(P.OUT)) return null
  const value = w.value.replace(/^~(?=\/|$)/, process.env.HOME ?? '~')
  if (value === '' || (!value.startsWith('/') && cwd === null)) return null
  return { path: resolve(cwd ?? '/', value), glob: w.glob && /[*?[]/.test(w.raw) }
}

/** The words of a copy with the folder of -t or --target-directory last, as cp, mv, ln and install read it. */
function targetLast(args, name) {
  if (name === 'rsync' || name === 'scp') return args
  const at = args.findIndex((w) => /^(-t$|--target-directory(=|$))/.test(w.value))
  if (at < 0) return args
  const [w, next] = [args[at], args[at + 1]]
  const after = (text) => text.slice(text.indexOf('=') + 1)
  if (w.value.includes('=')) return [...args.toSpliced(at, 1), { ...w, value: after(w.value), raw: after(w.raw) }]
  return next ? [...args.toSpliced(at, 2), next] : args
}

/** rm, mv, find and links of the role file or a folder above it, and a copy that lands on it. */
export function removals(words, at, cwd, file, holds, P) {
  const name = P.programName(words[at])
  if (name === 'find') return finds(words.slice(at + 1), cwd, file, P)
  if (!REMOVES.has(name) && !TO_FOLDER.has(name)) return
  const args = targetLast(words.slice(at + 1), name)
  const has = (flag) => args.some((w) => flag.test(w.value))
  const paths = args.filter((w) => !w.value.startsWith('-'))
    .map((w) => ({ ...pathOf(w, cwd, P), word: w.value })) // path undefined: not known
  const sources = (TO_FOLDER.has(name) && paths.length > 1 ? paths.slice(0, -1) : paths).filter((one) => one.path)
  if (holds && paths.some((one) => !one.path)) file.unknown()
  const deep = name === 'mv' || has(DEEP)
  const link = name === 'ln' || (name === 'cp' && has(LINKS))
  if (REMOVES.has(name) || link) {
    for (const one of sources) file.reached(one.path, one.glob, { exact: link && !holds && !(name === 'cp' && deep) })
  }
  const dest = TO_FOLDER.has(name) && paths.length > 1 ? paths.at(-1) : null
  if (!dest?.path) return
  const over = has(/^-[a-zA-Z]*T|^--no-target-directory$/) && name !== 'rsync'
  for (const one of sources) {
    const contents = over || /(^|\/)\.$/.test(one.word) || (name === 'rsync' && one.word.endsWith('/'))
    if (contents && deep) file.reached(dest.path)
    else if (isFolder(dest.path)) {
      file.written(join(dest.path, basename(one.path)))
      file.landed(dest.path, basename(one.path), one.glob, deep)
    }
  }
}

/** find from a folder above the role file that deletes what it finds. */
function finds(args, cwd, file, P) {
  const acts = args.some((w, n) => w.value === '-delete' ||
    (/^-(exec|ok)(dir)?$/.test(w.value) && args[n + 1] && REMOVES.has(P.programName(args[n + 1]))))
  if (!acts) return
  const value = (n) => args[n]?.value ?? ''
  const tests = args.flatMap((w, n) => {
    const kind = /^-(i?)(name|path|wholename)$/.exec(w.value)
    if (kind === null || /^(!|-not)$/.test(value(n - 1))) return []
    const [whole, text] = [kind[2] !== 'name', kind[1] ? ACTIVE.toLowerCase() : ACTIVE]
    const pattern = kind[1] ? value(n + 1).toLowerCase() : value(n + 1)
    return [whole ? globFits(`*${pattern.replace(/^\./, '')}`, `/${text}`) : globFits(pattern, basename(text))]
  })
  if (tests.length > 0 && !tests.includes(true)) return
  if (args.some((w, n) => w.value === '-type' && value(n + 1) === 'd')) return // the file's folders are not empty
  const from = args.filter((w) => !/^-[HLPO]\d?$/.test(w.value))
  const end = from.findIndex((w) => /^[-(!]/.test(w.value))
  const starts = from.slice(0, end < 0 ? from.length : end).map((w) => pathOf(w, cwd, P))
  if (starts.length === 0 && cwd !== null) starts.push({ path: cwd, glob: false })
  for (const one of starts) if (one) file.reached(one.path, one.glob)
}

/** The folder a git command acts in, after each -C, or null when it cannot be known. */
export function dirOf({ args, cwd }) {
  const before = globals(args)
  return before.unreadable || cwd === null ? null : before.dirs.reduce((from, d) => resolve(from, d), cwd)
}

/** The git commands that take the role file away, bring an old one back or commit it, in the main worktree. */
export function gitOnFile({ args, words, cwd, gitEnv }, file, holds, P) {
  const dir = dirOf({ args, cwd })
  if (dir === null) return holds ? file.unknown() : undefined
  const [tree, before] = [treeOf(dir), globals(args)]
  const elsewhere = gitEnv || before.otherRepo // --git-dir, --work-tree or their variables: the repo is not known
  if (!elsewhere && (tree === null || tree.main !== tree.top)) return
  const [{ value: verb } = {}, ...rest] = args.slice(before.i)
  const adds = /^(add|stage)$/.test(verb) && !rest.some((a) => /^(-[a-zA-Z]*f[a-zA-Z]*|--fo.*)$/.test(a.value))
  const into = adds ? file.added : file.roots
  const whole = () => (elsewhere ? file.unknown() : into.add(tree.top))
  if (verb === 'clean') return whole()
  if (verb === 'stash' && /^(-.*|push|save)?$/s.test(rest[0]?.value ?? '')) {
    for (let n = 0; n < rest.length && rest[n].value !== '--'; n++) {
      const v = rest[n].value
      if (/^(-[^-]*m|--message)$/.test(v) && !/^-[^m]*[ua]/.test(v)) n++
      else if (/^-[^-m]*[ua]|^--(i|a)/.test(v)) return whole() // --include-untracked, --all and their short forms
    }
  }
  if (!NAMES_PATHS.has(verb) || classify(args)?.create) return
  const from = words.length - rest.length
  let named = 0
  let after = false
  rest.forEach((a, n) => {
    if (!after && a.value === '--') after = true
    else if (after || !a.value.startsWith('-')) {
      named++
      if (/^:(?![!^])/.test(a.value)) return whole() // :/ and :(top): from the top folder
      const one = pathOf(words[from + n], dir, P)
      if (one) file.reached(one.path, one.glob, { into })
      else if (holds) file.unknown()
    }
  })
  const every = () => rest.some((a) => /^(-[a-zA-Z]*A[a-zA-Z]*|--al?l?|--no-ignore-r.*)$/.test(a.value))
  if (/^(add|stage)$/.test(verb) && named === 0 && every()) whole()
}
