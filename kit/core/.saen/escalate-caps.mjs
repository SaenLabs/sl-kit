// escalate-caps.mjs: after an epic's Ready record the lead answers a run limit (kit 1.9.4, story 115.3), for
// escalate.mjs. The contract: docs/workflow/drive.md, "Limits after Ready".
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Node built-ins, git,
// opt-in.mjs, drive-steps.mjs, and session-roles.mjs and sessions.mjs when they load. approvals.mjs runs as its own
// process (`check <folder>`, in this process's environment, as by hand). escalate.mjs loads this file when it is
// beside it; without it a driver cap takes only the owner's answer, as in 1.9.3. Importing it runs nothing.
//
// A LIMIT ENTRY is a driver cap (stage `drive`, its question `The driver ended: stopped: the budget of $<n> ...` or
// `... the limit of <n> h ...`), or an entry answered with `--set`. For a limit entry:
//   - READY is `node .saen/approvals.mjs check <folder>` exiting 0 with its last line `approvals: approved` (the owner's
//     words found in the session log; the Ready record is one of the records it needs). Off, exempt, the bug lane, a
//     missing approvals.mjs and every failure are not Ready. Before Ready a cap takes only the owner's answer (as in
//     1.9.3, R28) and --set is refused.
//   - After Ready the LEAD answers it: `answer --lead "<reason>" --set <key>=<value>` or `withdraw --lead "<reason>"`,
//     only from the session that holds the lead role in SESSION-ACTIVE.md (CLAUDE_CODE_SESSION_ID, session-roles.mjs
//     roleOf), never from a process with a SAEN_DRIVE_ variable set or a session drive/sessions.jsonl lists (sessions.mjs
//     driverOf; a list that cannot be read counts as listed). A driver therefore never answers its own cap.
//   - A CAP's answer sets its own key (maxUsd for the budget, maxHours for the hours): a new TOTAL, above the stop's
//     value and at most the owner's ceiling (drive.maxUsd, drive.maxHours of the default refs, drive-steps.mjs
//     ceilingsOf; settings in error: refused). The driver keeps its clock and its cost (drive-steps.mjs resumeOf). A cap
//     whose value is the ceiling already is answered by nobody, the lead nor a withdraw: it stays on the owner's end list.
//   - Each lead ruling is one line appended to docs/epics/<folder>/_evidence/rulings.md (made when missing; never
//     through a link): `- <YYYY-MM-DD> <key> = <value>: <reason> (by the lead)`, a withdraw `E<n> = withdrawn`.
// Keys (drive-steps.mjs LIMITS): maxUsd and maxHours (above 0, at most 6 digits and 2 decimals), workers (1 to 8: the
// driver's sessions at once), cpu (1 to 4096 CPUs) and memory (<n>M or <n>G); the driver applies maxUsd, maxHours and
// workers at its next start. The answer line is `the lead: set <key>=<value>: <reason>` (drive-steps.mjs ruledBy reads
// it); a --lead text that starts `set ` without --set is refused, so prose cannot look like a ruling.
// Exports: SYSTEM, NONE, parseSet(text), leadOf(top, env), ruleOf(facts, system), appendRuling(dir, line).
import { spawnSync } from 'node:child_process'
import { closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { capOf, ceilingsOf, LIMITS } from './drive-steps.mjs'
import { gitEnv, readCommitSettings, SAFE_GIT } from './opt-in.mjs'

const load = async (name) => (existsSync(fileURLToPath(new URL(name, import.meta.url))) ? import(name).catch(() => null) : null)
const [ROLES, SESSIONS] = [await load('./session-roles.mjs'), await load('./sessions.mjs')]
const VALUE = { maxUsd: /^\d{1,6}(\.\d{1,2})?$/, maxHours: /^\d{1,6}(\.\d{1,2})?$/, workers: /^[1-8]$/, cpu: /^[1-9]\d{0,3}$/,
  memory: /^[1-9]\d{0,5}[MG]$/ }
const PREFIX = 'The driver ended: '

/** `<key>=<value>` -> { key, value } or { why }. */
export function parseSet(text) {
  const [, key, value] = /^([A-Za-z]+)=(\S+)$/.exec(String(text ?? '')) ?? []
  if (!LIMITS.includes(key)) return { why: `--set is <key>=<value>, the key one of ${LIMITS.join(', ')}` }
  if (!VALUE[key].test(value) || !(Number.parseFloat(value) > 0) || (key === 'cpu' && Number(value) > 4096)) {
    return { why: `--set ${key} has a bad value: ${key === 'memory' ? '<n>M or <n>G' : key === 'workers' ? '1 to 8' : 'a number above 0'}` }
  }
  return { key, value }
}

/** null when the process runs in the session that holds the lead role, else why not. `env`: its environment. */
export function leadOf(top, env = process.env) {
  if (Object.entries(env).some(([name, value]) => name.startsWith('SAEN_DRIVE_') && value)) return 'a session the driver started never answers a limit'
  if (!ROLES || !SESSIONS) return 'session-roles.mjs or sessions.mjs cannot be loaded'
  const id = env.CLAUDE_CODE_SESSION_ID
  const driven = SESSIONS.driverOf(id, { ...ROLES.SYSTEM, env: () => env })
  if (driven !== null) return driven.why ?? `session ${id} is one the driver started`
  const { active, why } = ROLES.activeRoles(top)
  if (why) return why
  return ROLES.roleOf(active, id) === 'lead' ? null : `this session (${id ? id.slice(0, 8) : 'none'}) does not hold the lead role`
}

function git(top, args) {
  const r = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], { cwd: top, env: gitEnv({ LC_ALL: 'C' }), encoding: 'utf8', timeout: 5000 })
  return { code: r.error ? null : r.status, text: r.stdout ?? '' }
}

/** What ruleOf asks of the system. A test passes its own. */
export const SYSTEM = Object.freeze({
  ready: (top, folder) => {
    const script = fileURLToPath(new URL('./approvals.mjs', import.meta.url))
    if (!existsSync(script)) return false
    const r = spawnSync(process.execPath, [script, 'check', folder], { cwd: top, encoding: 'utf8', timeout: 120_000, maxBuffer: 4 * 1024 * 1024 })
    return r.status === 0 && String(r.stdout).trim().split('\n').at(-1) === 'approvals: approved'
  },
  lead: (top) => leadOf(top),
  ceilings: (top) => ceilingsOf((...args) => git(top, args), (commit) => readCommitSettings(commit, top)),
})
/** No Ready: what escalate.mjs uses when its caller gives no system for this file. */
export const NONE = Object.freeze({ ready: () => false, lead: () => 'no lead', ceilings: () => ({ error: 'none' }) })

/**
 * The rule of closing an entry. facts: { entry: { n, stage, question }, status: answered|withdrawn, said: the Answer
 * text escalate.mjs built (null for a withdraw), lead: the --lead text or undefined, set: the --set text or
 * undefined, cap: escalate.mjs's own driver-cap test, ownerOnly: its refusal line, top, folder, day }.
 * -> { said, ruling } (ruling: the rulings.md line, or null) or { refused }.
 */
export function ruleOf(f, system = SYSTEM) {
  const owner = typeof f.said === 'string' && f.said.startsWith('the owner: ')
  if (f.lead !== undefined && /^set\s/i.test(f.lead.trim()) && f.set === undefined) return { refused: 'a --lead text that starts "set " is a ruling: give it as --set <key>=<value>' }
  if (!f.cap && f.set === undefined) return { said: f.said, ruling: null }
  if (owner && f.set !== undefined) return { refused: '--set goes with --lead "<reason>", never with --owner' }
  if (owner) return { said: f.said, ruling: null }
  if (!system.ready(f.top, f.folder)) return { refused: f.cap ? f.ownerOnly : `--set needs the epic's Ready record (node .saen/approvals.mjs check ${f.folder})` }
  const notLead = system.lead(f.top)
  if (notLead) return { refused: `E${f.entry.n}: --lead on a limit is taken only from the session that holds the lead role: ${notLead}` }
  if (f.lead === undefined) return { refused: `E${f.entry.n} is a limit: withdraw it with --lead "<reason>"` }
  const reason = f.lead.trim()
  const cap = f.cap ? capOf(f.entry.question.slice(PREFIX.length)) : null
  const ceiling = cap || f.set !== undefined ? system.ceilings(f.top) : null
  if (ceiling?.error) return { refused: `the owner's ceilings cannot be read: ${ceiling.error}` }
  if (cap && cap.was >= ceiling.drive[cap.key]) {
    return { refused: `E${f.entry.n} stopped at the owner's ceiling drive.${cap.key} ${ceiling.drive[cap.key]}: nobody answers it; it is on the owner's end list` }
  }
  if (f.status === 'withdrawn') return { said: null, ruling: `- ${f.day} E${f.entry.n} = withdrawn: ${reason} (by the lead)` }
  if (f.set === undefined) return { refused: `E${f.entry.n} is a driver cap: give the new limit as --set ${cap.key}=<value>` }
  const set = parseSet(f.set)
  if (set.why) return { refused: set.why }
  if (cap && set.key !== cap.key) return { refused: `E${f.entry.n} is the ${cap.key} cap: --set ${cap.key}=<value>` }
  const most = ceiling.drive[set.key]
  if (most !== undefined && Number(set.value) > most) return { refused: `--set ${set.key}=${set.value} is over the owner's ceiling drive.${set.key} ${most}` }
  if (cap && Number(set.value) <= cap.was) return { refused: `--set ${set.key}=${set.value} is not above the stop's ${cap.was}: the value is the new total` }
  return { said: `the lead: set ${set.key}=${set.value}: ${reason}`, ruling: `- ${f.day} ${set.key} = ${set.value}: ${reason} (by the lead)` }
}

/** Appends `line` to `<dir>/_evidence/rulings.md`: null when done, else why not. Never through a link. */
export function appendRuling(dir, line) {
  const folder = join(dir, '_evidence')
  let fd
  try {
    mkdirSync(folder, { recursive: true })
    if (!lstatSync(folder).isDirectory()) return '_evidence is not a folder'
    fd = openSync(join(folder, 'rulings.md'), constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o644)
    writeSync(fd, `${line}\n`)
    return null
  } catch (error) {
    return `_evidence/rulings.md cannot be written: ${error.code ?? error.message}`
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
