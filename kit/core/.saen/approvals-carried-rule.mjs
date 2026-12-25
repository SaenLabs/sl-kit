// approvals-carried-rule.mjs: THE RULE for a carried owner approval, carriedFits (kit 1.9.8, story 119.19; design
// attack A2-H1; lead ruling R31). approvals.mjs passes it to approvals-transcript.mjs as tsys.carriedFits, which makes
// the one call. The rule itself is described in approvals-carry.mjs (THE RULE).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins and the
// kit's approvals-transcript.mjs, approvals-carried-file.mjs, plan-gate.mjs, plan-spec.mjs, rules-198.mjs and
// session-roles.mjs. Importing it runs nothing.
//
// It is its own file so that approvals.mjs never imports approvals-carry.mjs: `node .saen/approvals-carry.mjs write`
// loads approvals.mjs while it is itself the entry program still in its top-level await, and an import back from
// approvals.mjs would wait for that await, which waits for approvals.mjs (Node exits 13, "unsettled top-level await";
// live proof row 40). Neither this file nor any file it imports imports approvals-carry.mjs or approvals.mjs.
//
// Exports: carriedFits.

import process from 'node:process'
import { dateFits, show, TITLE } from './approvals-transcript.mjs'
import { planHash, readyAt } from './plan-gate.mjs'
import { commitOf } from './plan-spec.mjs'
import { rules198 } from './rules-198.mjs'
import { acceptStore, carriedPath, chainOf, committed, sameAccept } from './approvals-carried-file.mjs'

/** session-roles.mjs, or null when it cannot be loaded: then no carried line is read (approvals-transcript.mjs refuses). */
const ROLES = await import('./session-roles.mjs').catch(() => null)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const short = (hex) => String(hex).slice(0, 12)
const why = (error) => show(String(error?.message ?? error)).slice(0, 200)

/**
 * approvals-transcript.mjs readWords' call for a record whose log could not be read: true when the carried line counts
 * (it is then in `chosen` and in `read.messages`), a refusal text when carried lines of the record do not count, null
 * when the rule does not apply (THE RULE in approvals-carry.mjs). Never throws.
 */
export function carriedFits({ key, record, session, read, tsys, scope, chosen, before }) {
  try {
    const found = tsys?.found
    const top = tsys?.top
    if (!found || typeof top !== 'string' || typeof session !== 'string' || !UUID.test(session) || !record?.words) return null
    const tip = found.copy.commit ?? commitOf(found.copy.root ?? top, 'HEAD')
    if (!rules198(top, found.folder, tip)) return null
    if (ROLES === null) return null
    const roles = { uid: tsys.uid ?? ROLES.SYSTEM.uid, home: tsys.home ?? ROLES.SYSTEM.home }
    if (ROLES.findSessionLog(session, top, roles).why !== 'not found') return null
    const text = committed(top, tip, found.folder)
    if (text === null) return `the carried approvals file cannot be read from git at ${short(tip)}`
    if (text === '') return null
    const chain = chainOf(text)
    if (chain.broken) return `the carried approvals file (${carriedPath(show(found.folder))} at ${short(tip)}) has a broken chain at line ${chain.broken}; nothing in it counts`
    const mine = chain.lines.map((one, i) => [one, chain.hashes[i]])
      .filter(([one]) => one.epic === found.folder && one.record === TITLE[key] && one.session === session && one.quote === record.words)
    if (mine.length === 0) return null
    const judged = readyAt(top, found.folder, tip, found.readme) ?? tip // F-H3: the plan at the Ready record's first commit
    const plan = planHash(top, found.folder, judged)
    const accepted = acceptStore(top, tsys).read()
    let refusal = null
    for (const [one, hash] of [...mine].reverse()) {
      const at = Date.parse(one.at)
      const yes = accepted.filter((a) => sameAccept(one, a, hash)).at(-1)
      if (one.plan !== plan) refusal ??= `carried from another machine for another plan (plan ${short(one.plan)} there, ${short(plan)} at ${short(judged)}); ask the owner again`
      else if (scope.start === null || at < scope.start) refusal ??= "the carried owner message is older than the epic folder's first commit"
      else if (!dateFits(record.date, at)) refusal ??= `the carried owner message (${one.at}) is not within a day of the record's date ${record.date}`
      else if (!yes) refusal ??= `carried from another machine and not accepted here: the owner runs node .saen/approvals-carry.mjs accept --epic ${show(found.folder)} in a terminal outside Claude`
      else {
        const entry = { key, session, message: { n: one.offset, time: at, text: one.quote, kind: 'carried' }, carried: true }
        entry.options = [entry]
        read.messages = [...(read.messages ?? []), entry.message].sort((a, b) => a.n - b.n)
        const prior = chosen.at(-1)
        if (prior && !before(prior, entry)) {
          read.messages = read.messages.filter((m) => m !== entry.message)
          return `carried from another machine, and not after the ${TITLE[prior.key]} message`
        }
        chosen.push(entry)
        const say = tsys.note ?? ((line) => process.stderr.write(`${line}\n`))
        say(`approvals: ${TITLE[key]}: carried from another machine (written ${one.time}, accepted ${yes.time})`)
        return true
      }
    }
    return refusal
  } catch (error) {
    return `the carried approvals cannot be judged (${why(error)})`
  }
}
