// unit-match.mjs: the one matcher of the unit suite's commands (commands.unitAll and unitShared) against a check
// record's command, for builder-return.mjs unitsCheck (and every script that calls it: story-ready, merge-story,
// check-gate, batch-report) and for check-records.mjs, which refuses to record the unit suite below the top folder.
// Its own file so check-records.mjs can import it without an import cycle (builder-return.mjs imports check-records.mjs).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins and
// opt-in.mjs; it starts git only through the `run` function its caller passes. Importing it runs nothing.
//
// THE FORMS. A record stores the sha256 of its command's words joined by NUL, never the words. A unit command `text`
// is run as its words (split on spaces), or as `bash -c`, `/bin/bash -c`, `sh -c` or `/bin/sh -c` it: five forms.
// STACK LISTS (1.9.2, story 113.1 DW-4b). A record also counts when its command equals the setting in every word but
// one: the setting's one word that lists pool stacks (`t1,t2,t3`, or `<name>=t1,t2,t3`), each a name of
// broker.stacks.names in the settings of every default ref (poolStacks: the pool; a stack it does not name, an
// owner's own, never counts). The record's word, with the same `<name>=` before it, names the stacks the run used:
// one or more pool stacks, each once, either a part of the setting's list in its order, or any pool stacks in the
// pool's order. Nothing else may differ. Setting broker.stacks.names makes such a word of the unit commands count
// with any pool stacks in it, so that word must only choose stacks, never tests (a list of projects or shards with
// the pool's names would let a run of fewer tests count). Only the exact command counts when the setting has no such
// word, two of them, or one of more than 12 names, or when no default ref names a pool. A pool of more than 12 names
// gives only parts of the setting's own list (in its order or the pool's). With the broker's own pool (story 113.7)
// the command carries no stack list, so it is matched exactly.
//
// Exports: poolStacks(top, run), stackVariants(text, pool), unitArgvs(text, pool).
import { createHash } from 'node:crypto'
import { readCommitSettings } from './opt-in.mjs'

const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const SHELLS = ['bash', '/bin/bash', 'sh', '/bin/sh']
const MAX_LISTED = 12
const LIST_WORD = /^((?:--?)?[A-Za-z_][A-Za-z0-9_-]*=)?([^\s,=]+(?:,[^\s,=]+)*)$/
const cache = new Map()
const argvOf = (words) => createHash('sha256').update(words.join('\0')).digest('hex')

/** The pool: the names in broker.stacks.names of every default ref (as opt-in.mjs readDefaultChecks finds them:
 * origin's HEAD, main and master, else the local main and master), [] when one has none or cannot be read.
 * `run(...args)`: git in the top folder `top`, { status, stdout }. */
export function poolStacks(top, run) {
  const head = run('symbolic-ref', '-q', 'refs/remotes/origin/HEAD')
  const named = head.status === 0 && /^refs\/remotes\/origin\/\S+$/.test(head.stdout.trim()) ? [head.stdout.trim()] : []
  const at = (refs) => [...new Set(refs)].map((ref) => run('rev-parse', '--verify', '-q', `${ref}^{commit}`))
    .filter((r) => r.status === 0 && COMMIT.test(r.stdout.trim())).map((r) => r.stdout.trim())
  const remote = at([...named, 'refs/remotes/origin/main', 'refs/remotes/origin/master'])
  let pool = null
  for (const commit of new Set(remote.length > 0 ? remote : at(['refs/heads/main', 'refs/heads/master']))) {
    const read = readCommitSettings(commit, top)
    const names = read.ok && Array.isArray(read.settings.broker?.stacks?.names) ? read.settings.broker.stacks.names : []
    pool = (pool ?? names).filter((name) => names.includes(name))
  }
  return pool ?? []
}

/** Every non-empty part of `order`, in its order. */
const partsOf = (order) => Array.from({ length: 2 ** order.length - 1 }, (_, n) => order.filter((_, i) => ((n + 1) >> i) & 1))

/** The other texts of `text` with its one stack list replaced (STACK LISTS); [] when only the exact text counts. */
export function stackVariants(text, pool) {
  const words = text.split(' ')
  const lists = words.flatMap((word, at) => {
    const [, prefix = '', list] = LIST_WORD.exec(word) ?? []
    const names = list?.split(',') ?? []
    return names.length > 0 && names.every((name) => pool.includes(name)) && new Set(names).size === names.length
      ? [{ at, prefix, names }] : []
  })
  if (lists.length !== 1 || lists[0].names.length > MAX_LISTED) return []
  const { at, prefix, names } = lists[0]
  const inPool = pool.length <= MAX_LISTED ? pool : pool.filter((name) => names.includes(name))
  const out = new Set()
  for (const used of [...partsOf(names), ...partsOf(inPool)]) {
    out.add([...words.slice(0, at), `${prefix}${used.join(',')}`, ...words.slice(at + 1)].join(' '))
  }
  out.delete(text)
  return [...out]
}

/** The set of record argv values (sha256 of the words joined by NUL) that run the command `text` (THE FORMS), each
 * also with its stack list replaced (STACK LISTS). `pool`: the pool stack names (poolStacks). */
export function unitArgvs(text, pool = []) {
  const key = JSON.stringify([text, pool])
  if (!cache.has(key)) {
    const forms = (one) => [one.split(' '), ...SHELLS.map((shell) => [shell, '-c', one])]
    cache.set(key, new Set([text, ...stackVariants(text, pool)].flatMap(forms).map(argvOf)))
  }
  return cache.get(key)
}
