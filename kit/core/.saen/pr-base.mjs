#!/usr/bin/env node
// pr-base.mjs: the commit a PR's changes are counted from. A stacked PR (its base is another epic's integration
// branch) is counted from that branch; every other PR from the default branch.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's scripts beside it. It starts only git, from a list of arguments and never
// through a shell; it asks no server. Importing it runs nothing; it has no command line.
//
// THE RULE. The base a PR is asked for (`--base <branch>`) is not trusted. It counts only when all of this holds:
//   - it is a plain branch name: letters, digits and . _ / -, at most 200 characters, no `..`, no leading dash. Git
//     gets no other text, and gets it only as part of a full ref name;
//   - it fits the default branch's `integrationBranch` (`feature/epic-{NN}-{slug}` when not set) for an epic number
//     that is not this epic's own;
//   - the ref refs/remotes/origin/<branch> itself exists and is no symbolic ref. A tag or a local branch is never
//     looked at, whatever its name is;
//   - its commit is the head or an ancestor of the head.
// Any other base: the merge base of the head and the default ref (origin/HEAD's target, origin/main, origin/master,
// main, master: the first that exists). A branch deleted on origin counts until this repo has fetched with --prune.
//
// Exports:
//   SYSTEM                            check-records.mjs's; only `git(top, args)` -> { status, stdout } is used
//   prBase({ top, head, asked, epic }, system)
//                                     { commit, how, why }. head: a commit; asked: the base asked for, or undefined;
//                                     epic: this epic's folder name. commit: where the PR's changes start (an ancestor
//                                     of the head), or null when the head has no merge base with a default ref.
//                                     how: 'given' (the asked base counts) or 'default'. why: null, or one line on why
//                                     the asked base was not taken; the caller prints it first. It never throws.
//   prHead(words), prBaseName(words) for the command guard, through check-gate.mjs: THE WORDS OF gh, below
//   commitOf(git, name)               the full id of the commit git finds for `name`, or null
//   defaultCommit(git)                the default ref's commit, or null. git: (...args) -> { status, stdout }
//
// THE WORDS OF gh. prHead(words): the head of `gh pr create|new <words>` as gh reads it (review A H2): the last --head
// or -H (`--head=<b>`, `-H<b>`, `-H=<b>`, in a group of gh's switches `-dH <b>`), a value flag's value skipped;
// undefined when none, null when it cannot be read (a head, or a word where a flag may be, that is not literal).
//
// prBaseName(words): the same for the last --base or -B.
import { SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { isCommitName } from './opt-in.mjs'
import { safeText } from './run-ledger.mjs'

const BRANCH_NAME = /^(?!.*\.\.)(?!-)[A-Za-z0-9._/-]{1,200}$/
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const ORIGIN = 'refs/remotes/origin/'
const DEFAULT_REFS = [`${ORIGIN}main`, `${ORIGIN}master`, 'refs/heads/main', 'refs/heads/master']
const SETTINGS = '.saen/process.json'
const INTEGRATION = 'feature/epic-{NN}-{slug}'

/** check-records.mjs's system. Tests pass their own. */
export const SYSTEM = Object.freeze({ ...RECORDS_SYSTEM })

export function commitOf(git, name) {
  const r = git('rev-parse', '--verify', '-q', `${name}^{commit}`)
  const id = String(r.stdout).trim()
  return r.status === 0 && COMMIT.test(id) ? id : null
}

/** The ref of exactly this full name: { id, symbolic }, or null. rev-parse would also take a tag named like it. */
function exactRef(git, ref) {
  const r = git('for-each-ref', '--format=%(refname) %(objecttype) %(objectname) %(symref)', ref)
  const rows = r.status === 0 ? String(r.stdout).split('\n').map((row) => row.split(' ')) : []
  const row = rows.find(([name, type, id]) => name === ref && type === 'commit' && COMMIT.test(id))
  return row === undefined ? null : { id: row[2], symbolic: row[3] !== '' }
}

/** The default ref: { ref, id }, or null. */
function defaultRef(git) {
  const head = git('symbolic-ref', '-q', `${ORIGIN}HEAD`)
  const target = head.status === 0 ? String(head.stdout).trim() : ''
  for (const ref of [...(/^refs\/remotes\/origin\/\S+$/.test(target) ? [target] : []), ...DEFAULT_REFS]) {
    const found = exactRef(git, ref)
    if (found !== null) return { ref, id: found.id }
  }
  return null
}
export const defaultCommit = (git) => defaultRef(git)?.id ?? null

/** The integrationBranch of a commit's settings; throws when they cannot be read or name no epic. */
function templateOf(git, commit) {
  const listed = git('ls-tree', '--name-only', commit, '--', SETTINGS)
  if (listed.status !== 0) throw new Error("the default branch's settings cannot be read")
  if (String(listed.stdout).trim() === '') return INTEGRATION
  const shown = git('cat-file', 'blob', `${commit}:${SETTINGS}`)
  let set
  try {
    if (shown.status !== 0) throw new Error()
    set = JSON.parse(shown.stdout)?.integrationBranch ?? INTEGRATION
  } catch {
    throw new Error("the default branch's settings cannot be read")
  }
  if (typeof set !== 'string' || !set.includes('{NN}')) {
    throw new Error("the default branch's integrationBranch holds no {NN}")
  }
  return set
}

/** True when `branch` fits the template for the epic number `number` (a pattern). */
function fits(template, branch, number) {
  const escaped = template.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const body = escaped.replace('\\{NN\\}', `0*${number}`).replace('\\{slug\\}', '[^/]+')
  return new RegExp(`^${body}$`).test(branch)
}

/** The asked base's commit; throws why it does not count. */
function givenBase(git, { head, asked, epic, main }) {
  if (typeof asked !== 'string' || !BRANCH_NAME.test(asked)) throw new Error('it is not a plain branch name')
  const own = /^(\d{1,4})-/.exec(String(epic))?.[1]
  if (own === undefined) throw new Error("this epic's folder name has no number")
  if (main === null) throw new Error('there is no default branch to read integrationBranch from')
  const template = templateOf(git, main.id)
  if (!fits(template, asked, '\\d{1,4}')) throw new Error("it is not another epic's integration branch")
  if (fits(template, asked, Number(own))) throw new Error("it is this epic's own integration branch")
  const found = exactRef(git, `${ORIGIN}${asked}`)
  if (found === null) throw new Error(`origin/${asked} is not in this repo: fetch it`)
  if (found.symbolic) throw new Error(`origin/${asked} is a symbolic ref`)
  if (git('merge-base', '--is-ancestor', found.id, head).status !== 0) {
    throw new Error(`origin/${asked} is not an ancestor of the head: merge it in first`)
  }
  return found.id
}

/** Where the PR's changes start. See the top of this file. */
export function prBase({ top, head, asked, epic }, system = SYSTEM) {
  const git = (...args) => {
    try {
      const { status, stdout } = system.git(top, args)
      return { status, stdout: String(stdout) }
    } catch {
      return { status: null, stdout: '' }
    }
  }
  const at = isCommitName(head) ? commitOf(git, head) : null
  const main = defaultRef(git)
  const mainName = main?.ref.replace(/^refs\/(?:remotes\/origin|heads)\//, '')
  let why = null
  if (asked !== undefined && asked !== null && asked !== mainName) { // the default branch by its name: nothing to say
    try {
      if (at === null) throw new Error('git cannot read the head')
      return { commit: givenBase(git, { head: at, asked, epic, main }), how: 'given', why: null }
    } catch (error) {
      const shown = safeText(String(asked)).slice(0, 200)
      why = `the base ${shown} is not taken, the default branch is: ${safeText(error.message)}`
    }
  }
  const merged = at === null || main === null ? null : git('merge-base', at, main.id)
  const id = merged?.stdout.trim() ?? ''
  return { commit: merged?.status === 0 && COMMIT.test(id) ? id : null, how: 'default', why }
}

// ── the PR's head (the command guard) ────────────────────────────────────────
const VALUE_FLAG = /^(?:-[dfwe]*[aBbFHlmprRtT]|--(?:assignee|base|body|body-file|head|label|milestone|project|recover|reviewer|repo|template|title))$/
/** The head of `gh pr create <words>`, words [{ value, literal }]: a text, undefined, or null (see the top). */
export const prHead = (words) => lastFlag(words, 'head', 'H')
/** Its base, read in the same way. */
export const prBaseName = (words) => lastFlag(words, 'base', 'B')
function lastFlag(words, name, letter) {
  const [long, some] = [new RegExp(`^--${name}(?:=(.*))?$`, 's'), new RegExp(`^-[dfwe]*${letter}(?:=?(.+))?$`, 's')]
  let found
  for (let i = 0; i < words.length; i++) {
    const { value, literal } = words[i]
    if (!literal) {
      if (/^--[a-z][a-z-]*=/.test(value) && !value.startsWith(`--${name}=`)) continue // a literal flag name with a value that is not
      return null
    }
    if (value === '--') break
    const m = long.exec(value) ?? some.exec(value)
    if (m === null) {
      if (VALUE_FLAG.test(value)) i++
      continue
    }
    const next = m[1] === undefined && !value.endsWith('=') ? words[++i] : { value: m[1] ?? '', literal: true }
    if (next === undefined || !next.literal || next.value === '') return null
    found = next.value
  }
  return found
}
