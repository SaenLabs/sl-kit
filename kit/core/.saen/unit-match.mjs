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
// WIDER LISTS (1.9.4, story 115.2): for a batch line (batch-records.mjs), which holds only the sha256 of the text it
// ran, chain-links.mjs lineWhy finds that text in the line's commit's settings and asks widerWhy. That text counts
// for the default refs' text when it equals it in every word but the default's one stack list (as STACK LISTS finds
// it with the pool), and that word, with the same `<name>=` before it, lists every stack of the default's list and
// adds only names of the stack-name shape that the commit's own broker.stacks.names holds, each once. A list that
// drops a stack, any other change, and an empty pool (only the exact text counts) do not; the reason names the change.
//
// Exports: poolStacks(top, run), stackVariants(text, pool), unitArgvs(text, pool), widerWhy(base, text, pool, names).
import { createHash } from 'node:crypto'
import { readCommitSettings } from './opt-in.mjs'

const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const SHELLS = ['bash', '/bin/bash', 'sh', '/bin/sh']
const MAX_LISTED = 12
const LIST_WORD = /^((?:--?)?[A-Za-z_][A-Za-z0-9_-]*=)?([^\s,=]+(?:,[^\s,=]+)*)$/
const STACK = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/ // a broker.stacks.names name, as opt-in.mjs reads it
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

/** The one word of `text` that lists pool stacks: { at, prefix, names }; null when it has none, two, or one of more than
 * 12 names (STACK LISTS). */
function listOf(text, pool) {
  const lists = text.split(' ').flatMap((word, at) => {
    const [, prefix = '', list] = LIST_WORD.exec(word) ?? []
    const names = list?.split(',') ?? []
    return names.length > 0 && names.every((name) => pool.includes(name)) && new Set(names).size === names.length
      ? [{ at, prefix, names }] : []
  })
  return lists.length !== 1 || lists[0].names.length > MAX_LISTED ? null : lists[0]
}

/** The other texts of `text` with its one stack list replaced (STACK LISTS); [] when only the exact text counts. */
export function stackVariants(text, pool) {
  const words = text.split(' ')
  const list = listOf(text, pool)
  if (list === null) return []
  const { at, prefix, names } = list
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

/** Why the unit text `text`, committed beside the stack names `names` (its commit's broker.stacks.names), does not
 * count for the default refs' text `base` (WIDER LISTS); null when it counts. `pool`: poolStacks. */
export function widerWhy(base, text, pool, names) {
  if (text === base) return null
  const list = pool.length === 0 ? null : listOf(base, pool)
  if (list === null) return 'the default branch names no list of pool stacks in it, so only its exact command counts'
  const [was, now] = [base.split(' '), text.split(' ')]
  const other = now.findIndex((word, at) => at !== list.at && word !== was[at])
  if (now.length !== was.length || other >= 0) {
    return `it differs beyond the stack list (word ${now.length !== was.length ? 'count' : other + 1})`
  }
  const [, prefix = '', given] = LIST_WORD.exec(now[list.at]) ?? []
  if (given === undefined || prefix !== list.prefix) {
    return `its stack list word is ${JSON.stringify(now[list.at])}, not ${list.prefix}<stacks>`
  }
  const listed = given.split(',')
  const dropped = list.names.filter((name) => !listed.includes(name))
  const bad = listed.filter((name) => !list.names.includes(name) && !(STACK.test(name) && names.includes(name)))
  if (dropped.length > 0) return `its stack list drops ${dropped.join(',')}`
  if (new Set(listed).size !== listed.length) return 'its stack list names a stack twice'
  if (bad.length > 0) return `its stack list adds ${bad.map((name) => JSON.stringify(name)).join(',')}, not a stack ` +
    'name in broker.stacks.names on its commit'
  return null
}
