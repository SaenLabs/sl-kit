#!/usr/bin/env node
// approvals-git.mjs: how the approvals gate reads the words after `git` (kit 1.8.1). Used by approvals-guard.mjs.
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo. Node built-ins only; importing
// this file runs nothing. Every function here reads words only: no git, no file.
//
// A word is { value, literal } (literal: no variable, glob, brace or command output in it). classify(args, fromXargs)
// says what a git command is for the gate:
//   null                 not a gate point, moves no branch, stages nothing;
//   { unreadable }       a word the gate needs cannot be known (R8: refused while the gate is on);
//   { dirs, create }     makes branches or a worktree: { names, paths };
//   { dirs, branch }     makes commits on the current branch: { verb, all, include, amend, unknown, pathspecs };
//   { dirs, stage }      stages paths (R5): the paths as written, or null when they cannot be known;
//   { dirs, move }       moves HEAD (H1): { names, head } (head: the branch before stays possible), or { unknown };
//   { dirs, defaultRef } moves what the gate reads its settings from (origin/HEAD, refs/remotes/origin/...: M5).
// create and move may come together (`git switch -c <name>`).

const GLOBAL_VALUE = new Set(['-c', '--config-env', '--namespace', '--super-prefix', '--attr-source', '--shallow-file', '--exec-path'])
const OTHER_REPO = /^--(git-dir|work-tree|namespace)(=|$)/
const STAGES = new Set(['add', 'stage', 'rm', 'mv', 'restore'])
const MAKES_COMMITS = new Set(['merge', 'cherry-pick', 'revert', 'am', 'rebase', 'pull'])
const STOPS = new Set(['--abort', '--quit'])
/** The verbs a word added by xargs could turn into a gate point (M4). */
const GATE_VERBS = new Set(['worktree', 'branch', 'switch', 'checkout', 'commit', ...MAKES_COMMITS, ...STAGES, 'reset', 'stash', 'apply',
  'update-index', 'read-tree', 'remote', 'symbolic-ref', 'update-ref'])

// Long options, so a unique prefix is read as git reads it (M3: `--cr` is `--create`).
const BRANCH_LONG = ['--verbose', '--quiet', '--track', '--no-track', '--set-upstream-to', '--unset-upstream', '--color', '--no-color', '--remotes',
  '--contains', '--no-contains', '--abbrev', '--no-abbrev', '--all', '--delete', '--move', '--copy', '--list', '--show-current', '--create-reflog',
  '--edit-description', '--force', '--merged', '--no-merged', '--column', '--no-column', '--sort', '--points-at', '--ignore-case', '--omit-empty',
  '--format', '--recurse-submodules']
/** Only what makes `git branch` list or do something other than create (M3). */
const NOT_CREATE = new Set(['--list', '--contains', '--no-contains', '--merged', '--no-merged', '--points-at', '--show-current', '--delete',
  '--edit-description', '--set-upstream-to', '--unset-upstream'])
const SWITCH_LONG = ['--create', '--force-create', '--guess', '--no-guess', '--discard-changes', '--force', '--merge', '--conflict', '--detach',
  '--track', '--no-track', '--orphan', '--ignore-other-worktrees', '--recurse-submodules', '--no-recurse-submodules', '--progress',
  '--no-progress', '--quiet']
const CHECKOUT_LONG = ['--quiet', '--progress', '--no-progress', '--force', '--ours', '--theirs', '--track', '--no-track', '--guess', '--no-guess',
  '--detach', '--orphan', '--ignore-skip-worktree-bits', '--merge', '--conflict', '--patch', '--ignore-other-worktrees', '--overwrite-ignore',
  '--no-overwrite-ignore', '--recurse-submodules', '--no-recurse-submodules', '--overlay', '--no-overlay', '--pathspec-from-file',
  '--pathspec-file-nul']
const WORKTREE_LONG = ['--force', '--detach', '--checkout', '--no-checkout', '--lock', '--reason', '--orphan', '--quiet', '--track', '--no-track',
  '--guess-remote', '--no-guess-remote', '--relative-paths', '--no-relative-paths']
const COMMIT_LONG = ['--all', '--interactive', '--patch', '--include', '--only', '--amend', '--message', '--file', '--author', '--date', '--template',
  '--reuse-message', '--reedit-message', '--fixup', '--squash', '--cleanup', '--trailer', '--pathspec-from-file', '--pathspec-file-nul',
  '--signoff', '--no-signoff', '--verbose', '--quiet', '--dry-run', '--short', '--branch', '--porcelain', '--long', '--null', '--edit', '--no-edit',
  '--allow-empty', '--allow-empty-message', '--no-verify', '--verify', '--reset-author', '--status', '--no-status', '--gpg-sign', '--no-gpg-sign',
  '--untracked-files', '--no-post-rewrite']
const COMMIT_VALUE = new Set(['--message', '--file', '--author', '--date', '--template', '--reuse-message', '--reedit-message', '--fixup', '--squash',
  '--cleanup', '--trailer'])
/** A word that carries its own value, glued: `-m<x>`, `-am<x>`, `--message=<x>` (H2: only such a word may hold a variable). */
const COMMIT_GLUED = /^(-[a-zA-Z]*[mFCct]|--(message|file|author|date|template|reuse-message|reedit-message|fixup|squash|cleanup|trailer)=)/

const valueOf = (args, j) => (args[j]?.literal ? args[j].value : null)

/** The long option a word names, as git reads it: its exact name, the one name it is a prefix of, or null. */
export function longName(word, names) {
  const v = word.split('=')[0]
  if (names.includes(v)) return v
  const fits = names.filter((n) => n.startsWith(v))
  return v.length > 3 && fits.length === 1 ? fits[0] : null
}

/** git's own options before the verb: { dirs (each -C), otherRepo, i (the verb's index) }, or { unreadable }. */
export function globals(args) {
  const dirs = []
  let otherRepo = false
  let i = 0
  for (; i < args.length; i++) {
    if (!args[i].literal) return { unreadable: true }
    const v = args[i].value
    if (!v.startsWith('-')) break
    if (v === '-C') {
      if (valueOf(args, i + 1) === null) return { unreadable: true }
      dirs.push(args[++i].value)
    } else if (OTHER_REPO.test(v)) {
      otherRepo = true
      if (!v.includes('=')) i++
    } else if (GLOBAL_VALUE.has(v)) i++
  }
  return { dirs, otherRepo, i }
}

/** What a git command is, for the gate (see the top of this file). fromXargs: xargs runs it and may add words. */
export function classify(args, fromXargs = false) {
  const before = globals(args)
  if (before.unreadable) return before
  const { dirs, otherRepo, i } = before
  if (i >= args.length) return fromXargs ? { unreadable: true } : null
  const verb = args[i].value
  if (fromXargs && GATE_VERBS.has(verb)) return { unreadable: true }
  const point = pointOf(verb, args.slice(i + 1))
  if (point === null) return null
  return otherRepo || point.unreadable ? { unreadable: true } : { dirs, ...point }
}

function pointOf(verb, rest) {
  if (verb === 'worktree') return rest[0]?.literal === false ? { unreadable: true } : rest[0]?.value === 'add' ? worktreeAdd(rest.slice(1)) : null
  if (verb === 'branch') return branchCreate(rest)
  if (verb === 'switch' || verb === 'checkout') {
    const create = switchCreate(rest, verb)
    if (create?.unreadable) return create
    const move = moveOf(verb, rest, create?.create)
    const stage = create || verb === 'switch' ? null : staging(verb, rest)
    return create || move || stage ? { ...create, ...stage, ...(move ? { move } : {}) } : null
  }
  if (verb === 'commit') return commitPaths(rest)
  if (STAGES.has(verb)) return staging(verb, rest)
  if (verb === 'reset' || verb === 'update-index' || verb === 'read-tree') return { stage: null }
  if (verb === 'stash') return rest[0]?.literal === false || /^(pop|apply)$/.test(rest[0]?.value) ? { stage: null } : null
  if (verb === 'apply') return rest.some((a) => !a.literal || /^--(cached|index)$/.test(a.value) || /^--3/.test(a.value) || /^-[^-]*3/.test(a.value)) ? { stage: null } : null
  if (MAKES_COMMITS.has(verb)) return rest.some((a) => a.literal && STOPS.has(a.value)) ? null : { branch: { verb } }
  return defaultRefMoved(verb, rest) ? { defaultRef: true } : null
}

/** M5: `git remote set-head`, and `symbolic-ref` or `update-ref` that writes under refs/remotes/ (or can't be read). */
function defaultRefMoved(verb, rest) {
  const positionals = rest.filter((a) => !a.literal || !a.value.startsWith('-'))
  if (verb === 'remote') return rest[0]?.literal === false || rest[0]?.value === 'set-head'
  const remote = (a) => !a.literal || a.value.startsWith('refs/remotes/')
  if (verb === 'symbolic-ref') return (positionals.length >= 2 || rest.some((a) => /^(-d|--delete)$/.test(a.value))) && positionals.some(remote)
  if (verb === 'update-ref') return rest.some((a) => a.literal && a.value === '--stdin') || positionals.some(remote)
  return false
}

/** A staging step (R5): { stage: [paths as written] }, { stage: null } (paths not known), or null (stages nothing). */
function staging(verb, args) {
  const before = []
  const specs = []
  let dashes = false
  let staged = verb !== 'restore'
  for (const a of args) {
    if (!a.literal) return { stage: null }
    const v = a.value
    if (dashes || !v.startsWith('-')) (dashes ? specs : before).push(v)
    else if (v === '--') dashes = true
    else if (/^--(all|update|interactive|patch|edit|pathspec-from-file|no-ignore-removal)(=|$)/.test(v) || /^-[^-]*[Auipe]/.test(v)) return { stage: null }
    else if (v === '--staged' || /^-[^-]*S/.test(v)) staged = true
  }
  if (!staged) return null
  if (verb !== 'checkout') specs.unshift(...before)
  else if (dashes ? before.length === 0 : before.length < 2) return null // from the index, or a branch switch
  else if (!dashes) specs.push(...before.slice(1))
  return specs.length === 0 ? { stage: null } : { stage: specs }
}

/** The new branch a short-flag group names (`-qb <name>`, `-qb<name>`: M3): { name, next } (next: the name is the next
 * word; name false when that word can't be known), or null when the group names none. */
function groupName(args, j, letters) {
  const v = args[j].value
  for (let k = 1; k < v.length; k++) if (letters.includes(v[k])) return k === v.length - 1 ? { name: valueOf(args, j + 1) ?? false, next: true } : { name: v.slice(k + 1), next: false }
  return null
}

function worktreeAdd(args) {
  const names = []
  const positionals = []
  let after = false
  for (let j = 0; j < args.length; j++) {
    if (!args[j].literal) return { unreadable: true }
    const v = args[j].value
    if (after || !v.startsWith('-')) positionals.push(v)
    else if (v === '--') after = true
    else if (v.startsWith('--')) {
      const full = longName(v, WORKTREE_LONG)
      if (full === '--orphan' || full === '--reason') {
        const value = v.includes('=') ? v.slice(v.indexOf('=') + 1) : valueOf(args, ++j)
        if (value === null) return { unreadable: true }
        if (full === '--orphan') names.push(value)
      }
    } else {
      const group = groupName(args, j, 'bB')
      if (group?.name === false) return { unreadable: true }
      if (group) names.push(group.name)
      if (group?.next) j++
    }
  }
  return { create: { names: [...names, ...positionals.slice(1, 2)], paths: positionals.slice(0, 1) } }
}

function branchCreate(args) {
  if (args.some((a) => !a.literal)) return { unreadable: true }
  const values = args.map((a) => a.value)
  const positionals = []
  let rename = false
  for (const v of values) {
    if (!v.startsWith('-')) positionals.push(v)
    else if (v.startsWith('--')) {
      const full = longName(v, BRANCH_LONG)
      if (NOT_CREATE.has(full)) return null
      if (full === '--move' || full === '--copy') rename = true
    } else if (/[lDdu]/.test(v.slice(1))) return null
    else if (/[mMcC]/.test(v.slice(1))) rename = true
  }
  const name = rename ? positionals.at(-1) : positionals[0]
  return name === undefined ? null : { create: { names: [name], paths: [] } }
}

/** `git switch -c|-C|--create|--force-create|--orphan <name>`, `git checkout -b|-B|--orphan <name>`, in any spelling. */
function switchCreate(args, verb) {
  const [longs, creates, letters] = verb === 'switch' ? [SWITCH_LONG, ['--create', '--force-create', '--orphan'], 'cC'] : [CHECKOUT_LONG, ['--orphan'], 'bB']
  for (let j = 0; j < args.length; j++) {
    const v = args[j].literal ? args[j].value : ''
    if (v === '--') break
    let name
    if (v.startsWith('--')) {
      if (creates.includes(longName(v, longs))) name = v.includes('=') ? v.slice(v.indexOf('=') + 1) : (valueOf(args, j + 1) ?? false)
    } else if (/^-[^-]/.test(v)) name = groupName(args, j, letters)?.name
    if (name === false) return { unreadable: true }
    if (name !== undefined) return { create: { names: [name], paths: [] } }
  }
  return null
}

/** Where a switch or checkout leaves HEAD (H1): { names, head }, { unknown: true }, or null (it does not move). */
function moveOf(verb, args, create) {
  if (create) return { names: create.names, head: false }
  const positionals = []
  const after = []
  let dashes = false
  let detach = false
  for (const a of args) {
    if (!a.literal) return { unknown: true }
    const v = a.value
    if (dashes) after.push(v)
    else if (v === '--') dashes = true
    else if (v === '-' || !v.startsWith('-')) positionals.push(v)
    else if (longName(v, verb === 'switch' ? SWITCH_LONG : CHECKOUT_LONG) === '--detach' || (verb === 'switch' && /^-[^-]*d/.test(v))) detach = true
  }
  if (positionals.some((p) => p === '-' || /@\{/.test(p))) return { unknown: true }
  if (detach) return { names: [], head: false }
  if (positionals.length === 0) return null
  if (verb === 'switch') return { names: [positionals[0]], head: false }
  if (dashes) return after.length === 0 && positionals.length === 1 ? { names: positionals, head: false } : null
  return positionals.length === 1 ? { names: positionals, head: true } : null // a branch, or a path: both are kept
}

/** `git commit`: { branch: { verb, all, include, amend, unknown, pathspecs } } (the paths it may commit). */
function commitPaths(args) {
  const c = { verb: 'commit', all: false, include: false, amend: false, unknown: false, pathspecs: [] }
  let after = false
  for (let j = 0; j < args.length; j++) {
    const a = args[j]
    const v = a.value
    if (!a.literal) {
      // H2: a word that can't be known is code, unless it is a value glued to its flag (a separate value is skipped below).
      const glued = !after && COMMIT_GLUED.exec(v)
      if (glued && /^-[^-]/.test(v)) shortFlags(c, glued[0])
      else if (!glued) c.unknown = true
      continue
    }
    if (after || !v.startsWith('-')) c.pathspecs.push(v)
    else if (v === '--') after = true
    else if (v.startsWith('--')) {
      const full = longName(v, COMMIT_LONG)
      if (full === '--pathspec-from-file') return { unreadable: true }
      if (full === '--all' || full === '--interactive' || full === '--patch') c.all = true
      else if (full === '--include') c.include = true
      else if (full === '--amend') c.amend = true
      else if (COMMIT_VALUE.has(full) && !v.includes('=')) j++
      else if (full === null && !v.includes('=')) c.unknown = true
    } else if (shortFlags(c, v)) j++
  }
  return { branch: c }
}

/** Reads a short-flag group into c; true when its last letter takes the next word as its value. */
function shortFlags(c, v) {
  for (let k = 1; k < v.length; k++) {
    const f = v[k]
    if (f === 'a' || f === 'p') c.all = true
    else if (f === 'i') c.include = true
    else if ('mFCct'.includes(f)) return k === v.length - 1
    else if (f === 'S' || f === 'u') return false
  }
  return false
}
