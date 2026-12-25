// release-end-list.mjs: the release report's four sections of a run the owner was away from (kit 1.9.4, story 115.4):
// the owner's end list, the decisions taken in the owner's absence, the judge files changed on the branch, and the
// guard overrides and refusals. After "Ready to implement" nothing is asked of the owner: the report brings it.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. release-report.mjs calls it.
// It uses Node built-ins, git from a list of arguments, broker-log.mjs (the repo id) and opt-in.mjs, and starts
// judge-check.mjs beside this file (`changed`). It reads only and writes nothing. Importing it runs nothing.
//
// THE WINDOW. From the oldest commit, at HEAD, that adds a file in any of the epic folders, to the report's run (no
// such commit: every line). Lines of the state folder (SAEN_STATE_DIR when a full path, else ~/.saen-kit) count
// when their `time` is inside it and they are this repo's: `repo` is the repo id (broker-log.mjs repoOf) or the top
// folder of one of its work trees (a removed one beside the others counts too). A `time` is ms as a number (what
// agent-lock-ready.mjs writes) or an ISO text; a number is printed as ISO.
//
// THE SECTIONS (endListParts gives their texts; withEndList puts each under its heading, HEADINGS):
//   Owner's end list           the steps only the owner takes (merge to the default branch, npm publish, money,
//                              secrets); each line of guard-end-list.jsonl ({ time, repo, branch, path, change }: a
//                              write the lock still refused after Ready, 115.1) as its time, path and branch and
//                              MEANT, never its change (it may hold a secret; it stays in the 0600 state file);
//                              and the watchman's open or acked
//                              incidents of this repo and of `machine` still typed `owner` (ids and rules only, R23).
//   Decisions taken in the     each epic's `_evidence/rulings.md` lines of the shape
//   owner's absence            `- <YYYY-MM-DD> <key> = <value>: <reason> (by the lead)` (others are counted, not
//                              printed), each ESCALATIONS.md entry answered by the lead (`- Answer: <date>, the lead:
//                              <text>`), and the open decisions the watchman recorded (watchman/decisions.jsonl,
//                              watchman-ready.mjs: a lead entry open 30 minutes in a repo with a Ready epic).
//   Judge files changed on     each line of check-records/judge-writes.jsonl (judge-writes.mjs; { time, repo, branch,
//                              path, via, epic }: a
//   this branch                settings write the lock allowed after Ready; an `epic` that is not one of the report's
//                              is left out), then what `judge-check.mjs changed --base <merge base of HEAD and the
//                              default ref>` prints (the default ref: origin/HEAD's target, else origin/main; none: not
//                              run, and said).
//   Guard overrides and        the counts in the window of guard-overrides.jsonl and guard-refusals.jsonl (each with
//   refusals                   its `.1`), and of their `ownerOnly: true` lines. Always printed, zeros too: the owner's
//                              audit of the agents. Then (1.9.8, 119.11) the count of the builder `--why` lines of the
//                              broker's leases/events.jsonl (and `.1`) of this repo in the window (type `why`, class
//                              builder, not a unit-suite line), how many name the owner and how many a committed ruling.
// A file that is missing is an empty record. One that is a link, not a regular file or over its size is named in
// `unread` (the report's "What could not be read"). Text from a file is printed with characters other than printable
// ASCII as `?`, and ` | \ [ ] < > as `?`, cut at 200 characters; at most MAX_LISTED lines a list, the rest counted.
import { spawnSync } from 'node:child_process'
import { closeSync, constants, existsSync, fstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { repoOf } from './broker-log.mjs'
import { gitEnv, SAFE_GIT } from './opt-in.mjs'

export const HEADINGS = Object.freeze({
  end: "## Owner's end list",
  decisions: "## Decisions taken in the owner's absence",
  judge: '## Judge files changed on this branch',
  guard: '## Guard overrides and refusals',
})
export const OWNER_STEPS = Object.freeze([
  'Merge the epic PR to the default branch of each repo.',
  'npm publish, when this release publishes a package (the two-factor code is the owner\'s).',
  'Any step that spends money.',
  'Any secret: making, changing or handing one over.',
])
const HERE = dirname(fileURLToPath(import.meta.url))
const [MAX_STATE, MAX_DOC, MAX_LISTED, MAX_TEXT] = [16 * 1024 * 1024, 1024 * 1024, 50, 200]
const RULING = /^- (\d{4}-\d{2}-\d{2}) (\S+) = (.+?): (.+) \(by the lead\)$/
const MEANT = 'the write meant is in the state file' // a refused change may hold a secret: the report never prints it
const WRITES = 'check-records/judge-writes.jsonl' // judge-writes.mjs THE RECORD
const [EVENTS, UNIT_SUITE] = ['leases/events.jsonl', /^commands\.unit(?:All|Shared)$/] // broker-log.mjs EVENTS; broker-builder.mjs's why lines
// broker-builder.mjs OWNER, the same (a test pins them equal): the owner as the one who spoke, not the word alone (F-L9)
export const OWNER = /\bowners?(?:'s|’s|s'|’)|\b(?:per|by|from)\s+(?:the\s+)?owners?\b|\bowners?\s+(?:said|says|asked|asks|approved|approves|agreed|agrees|wants|wanted|told|tells|ruled|rules|ruling|decided|decides|confirmed|confirms|requested|requests|chose|okayed|ok'd|accepted|allowed|gave|signed)\b/i
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
/** Text from a file, safe in a report line. See the top of this file. */
export const clean = (text, max = MAX_TEXT) => String(text ?? '').replace(/[^\x20-\x7e]/g, '?').replace(/[`|\\[\]<>]/g, '?').slice(0, max)
const listed = (lines, none) => (lines.length === 0 ? [none] : [...lines.slice(0, MAX_LISTED), ...(lines.length > MAX_LISTED ? [`- and ${lines.length - MAX_LISTED} more`] : [])])

function git(top, args) {
  const ran = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], { cwd: top, env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0' }),
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 })
  return ran.status === 0 && !ran.error ? ran.stdout : null
}

/** The bytes of a regular file as text: { text } (missing: { text: '' }) or { why }. Never through a link. */
function readText(path, max) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    return error.code === 'ENOENT' || error.code === 'ENOTDIR' ? { text: '' } : { why: error.code === 'ELOOP' ? 'is a symbolic link' : 'cannot be opened' }
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) return { why: 'is not a regular file' }
    if (stat.size > max) return { why: `is larger than ${max} bytes` }
    const bytes = Buffer.alloc(stat.size)
    let at = 0
    for (let n; at < bytes.length && (n = readSync(fd, bytes, at, bytes.length - at, at)) > 0;) at += n
    return { text: bytes.subarray(0, at).toString('utf8') }
  } finally {
    closeSync(fd)
  }
}

function stateFolder(system) {
  const given = system.stateDir?.()
  return typeof given === 'string' && isAbsolute(given) ? resolve(given) : join(system.home?.() ?? homedir(), '.saen-kit')
}

/** The JSON object lines of the state folder's files `names` (in order); a problem is pushed to unread. */
function stateLines(state, names, unread) {
  const out = []
  for (const name of names) {
    const read = readText(join(state, name), MAX_STATE)
    if (read.why) unread.push(`the state folder's ${name} ${read.why}`)
    for (const line of (read.text ?? '').split('\n')) {
      const value = line.trim() === '' ? null : attempt(() => JSON.parse(line))
      if (isObject(value)) out.push(value)
    }
  }
  return out
}

/** Whether a line's `repo` is this repo's (THE WINDOW above). */
function repoTest(top) {
  const id = attempt(() => repoOf(top).repo, null)
  const trees = (git(top, ['worktree', 'list', '--porcelain']) ?? '').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => attempt(() => realpathSync(l.slice(9)), l.slice(9)))
  const holders = new Set(trees.slice(1).map((tree) => dirname(tree)))
  const mine = new Set([...trees, attempt(() => realpathSync(top), top)])
  return (repo) => typeof repo === 'string' && ((id !== null && repo === id) || mine.has(repo) || (isAbsolute(repo) && holders.has(dirname(repo)) && !existsSync(repo)))
}

/** { since, until } in ms. See THE WINDOW. */
export function windowOf(top, epics, now) {
  const times = epics.flatMap((epic) => (git(top, ['log', '--diff-filter=A', '--format=%ct', 'HEAD', '--', `docs/epics/${epic}/`]) ?? '').split('\n'))
    .filter((t) => /^\d+$/.test(t)).map((t) => Number(t) * 1000)
  return { since: times.length === 0 ? -Infinity : Math.min(...times), until: now }
}

/** A line's `time` in ms: a number (agent-lock-ready.mjs writes Date.now()) or an ISO text; NaN for anything else. */
const msOf = (time) => (typeof time === 'number' ? time : typeof time === 'string' ? Date.parse(time) : NaN)
/** A line's `time` as printed: ISO for a number, the text as it is otherwise. */
const shownTime = (time) => clean(typeof time === 'number' && Number.isFinite(time) ? new Date(time).toISOString() : time, 40)
const inside = (window, time) => {
  const at = msOf(time)
  return Number.isFinite(at) && at >= window.since && at <= window.until
}

/** The newest line of each incident id in incidents/<file>.jsonl, open or acked and typed owner. */
function ownerIncidents(state, file, unread) {
  const last = new Map()
  for (const one of stateLines(state, [`incidents/${file}.jsonl`], unread)) if (typeof one.id === 'string') last.set(one.id, one)
  return [...last.values()].filter((one) => one.level === 'owner' && (one.state === 'open' || one.state === 'acked'))
}

function endText(ctx) {
  const { state, mine, window, unread, id } = ctx
  const writes = stateLines(state, ['guard-end-list.jsonl.1', 'guard-end-list.jsonl'], unread).filter((one) => mine(one.repo) && inside(window, one.time))
    .map((one) => `- ${shownTime(one.time)} \`${clean(one.path)}\` on \`${clean(one.branch, 100)}\`: ${MEANT}`) // never the change (security M3)
  const incidents = [...(id ? [[id, '']] : []), ['machine', ' (machine)']].flatMap(([file, label]) =>
    ownerIncidents(state, file, unread).map((one) => `- incident \`${clean(one.id, 80)}\`, rule \`${clean(one.rule, 40)}\`, ${clean(one.state, 10)}${label}`))
  return [
    'The steps only the owner takes. The run does not wait for any of them.', '',
    ...OWNER_STEPS.map((step) => `- ${step}`), '',
    'Writes the lock still refused after Ready (`guard-end-list.jsonl`; the change meant stays in that state file):', '',
    ...listed(writes, '- None.'), '',
    "The watchman's incidents still typed `owner` (open or acknowledged):", '',
    ...listed(incidents, '- None.'),
  ].join('\n')
}

/** The lead's answers of an ESCALATIONS.md: [{ id, date, answer, question }]. */
export function leadAnswers(text) {
  return String(text).split(/^(?=## E\d+: )/m).flatMap((block) => {
    const head = /^## (E\d+): answered[ \t]*$/m.exec(block)
    const answer = /^- Answer: (\d{4}-\d{2}-\d{2}), the lead: (.*)$/m.exec(block)
    return head && answer ? [{ id: head[1], date: answer[1], answer: answer[2], question: /^- Question: (.*)$/m.exec(block)?.[1] ?? '' }] : []
  })
}

function decisionsText(ctx, epics) {
  const { top, state, unread, window, id, mine } = ctx
  const out = []
  for (const epic of epics) {
    const own = []
    const rulings = readText(join(top, 'docs', 'epics', epic, '_evidence', 'rulings.md'), MAX_DOC)
    if (rulings.why) unread.push(`docs/epics/${clean(epic)}/_evidence/rulings.md ${rulings.why}`)
    const lines = (rulings.text ?? '').split('\n').filter((line) => line.startsWith('- '))
    const good = lines.filter((line) => RULING.test(line))
    own.push(...listed(good.map((line) => clean(line)), '- No ruling in `_evidence/rulings.md`.'))
    if (good.length < lines.length) own.push(`- ${lines.length - good.length} list lines of rulings.md are not of the ruling shape and are left out.`)
    const escalations = readText(join(top, 'docs', 'epics', epic, 'ESCALATIONS.md'), MAX_DOC)
    if (escalations.why) unread.push(`docs/epics/${clean(epic)}/ESCALATIONS.md ${escalations.why}`)
    own.push(...leadAnswers(escalations.text ?? '').slice(0, MAX_LISTED).map((one) => `- ${one.id} ${one.date}, the lead answered: ${clean(one.answer)} (question: ${clean(one.question, 100)})`))
    out.push(...(epics.length > 1 ? [`**${clean(epic, 80)}**`, ''] : []), ...own, '')
  }
  const open = stateLines(state, ['watchman/decisions.jsonl'], unread).filter((one) => (one.repo === id || mine(one.repo)) && inside(window, one.time))
    .map((one) => `- ${clean(one.time, 40)} incident \`${clean(one.id, 80)}\`, rule \`${clean(one.rule, 40)}\``)
  return [
    "From each epic's `_evidence/rulings.md` (the lead's rulings) and the lead's answers in its `ESCALATIONS.md`.", '',
    ...out,
    'Open decisions the watchman recorded (a lead entry open 30 minutes or more; no owner notice was sent):', '',
    ...listed(open, '- None.'),
  ].join('\n')
}

/** What `judge-check.mjs changed` says about HEAD against the default ref: lines for the section. */
function judgeChanged(top, system) {
  const script = join(system.here?.() ?? HERE, 'judge-check.mjs')
  if (!existsSync(script)) return ['- `judge-check changed` not run: judge-check.mjs is not beside release-end-list.mjs.']
  const target = git(top, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'])?.trim()
  const ref = [target, 'refs/remotes/origin/main'].find((one) => one && git(top, ['rev-parse', '--verify', '-q', `${one}^{commit}`]) !== null)
  if (!ref) return ['- `judge-check changed` not run: no default ref (refs/remotes/origin/HEAD or origin/main); fetch it first.']
  const base = git(top, ['merge-base', 'HEAD', ref])?.trim()
  if (!base || !/^[0-9a-f]{40,64}$/.test(base)) return ['- `judge-check changed` not run: HEAD and the default ref have no merge base.']
  const run = system.runNode ?? ((args, cwd) => {
    const ran = spawnSync(process.execPath, args, { cwd, env: gitEnv({}), stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000, maxBuffer: 8 * 1024 * 1024 })
    return { code: ran.error ? null : ran.status, stdout: ran.stdout ?? '', stderr: ran.stderr ?? '' }
  })
  const ran = attempt(() => run([script, 'changed', '--base', base], top), { code: null, stdout: '', stderr: '' })
  const said = `\`judge-check changed --base ${base.slice(0, 12)}\``
  const paths = String(ran.stdout ?? '').split('\n').filter((line) => /^[ADMT] /.test(line))
  if (ran.code === 0) return [`- ${said}: no judge file changed.`]
  if (ran.code === 1 && paths.length > 0) return [`- ${said} lists:`, ...listed(paths.map((line) => `  - ${clean(line)}`), '')]
  const why = String(ran.stderr ?? '').split('\n').find((line) => line.trim() !== '') ?? `exit ${ran.code ?? 'none'}`
  return [`- ${said} gave no list: ${clean(why)}`]
}

function judgeText(ctx, epics) {
  const { state, unread, window, mine } = ctx
  const writes = stateLines(state, [`${WRITES}.1`, WRITES], unread)
    .filter((one) => mine(one.repo) && inside(window, one.time) && (one.epic === undefined || one.epic === null || epics.includes(one.epic)))
    .map((one) => `- ${shownTime(one.time)} \`${clean(one.path)}\` on \`${clean(one.branch, 100)}\` (via ${clean(one.via, 10)}${one.epic ? `, epic ${clean(one.epic, 80)}` : ''})`)
  return [
    `The settings writes the lock allowed after Ready (\`${WRITES}\`), and the judge files this branch changes. The`,
    "default branch still judges by its own copy; each change here counts once the owner merges.", '',
    ...listed(writes, '- No allowed judge-file write was logged.'), '',
    ...judgeChanged(ctx.top, ctx.system),
  ].join('\n')
}

function guardText(ctx) {
  const { state, unread, window, mine } = ctx
  const count = (name) => {
    const lines = stateLines(state, [`${name}.1`, name], unread).filter((one) => mine(one.repo) && inside(window, one.time))
    return [lines.length, lines.filter((one) => one.ownerOnly === true).length]
  }
  const [overrides, refusals] = [count('guard-overrides.jsonl'), count('guard-refusals.jsonl')]
  const whys = stateLines(state, [`${EVENTS}.1`, EVENTS], unread).filter((one) => one.type === 'why' && one.class === 'builder' && one.suite === undefined &&
    typeof one.why === 'string' && !UNIT_SUITE.test(one.why) && mine(one.repo) && inside(window, one.time)) // 119.11 (L3): each builder --why, a speed bump
  const iso = (at) => (Number.isFinite(at) ? new Date(at).toISOString() : 'the first line')
  return [
    `This repo's guard records in the state folder, from ${iso(window.since)} to ${iso(window.until)}: the owner's audit of the agents.`, '',
    '| Record | Count | Owner-only |', '|---|---|---|',
    `| Guard overrides (\`guard-overrides.jsonl\`) | ${overrides[0]} | ${overrides[1]} |`,
    `| Guard refusals (\`guard-refusals.jsonl\`) | ${refusals[0]} | ${refusals[1]} |`, '',
    `Builder \`--why\` lines (\`${EVENTS}\`, type \`why\`): ${whys.length}; naming the owner: ${whys.filter((one) => OWNER.test(one.why)).length}; ` +
    `naming a committed ruling: ${whys.filter((one) => Array.isArray(one.ruling) && one.ruling.length > 0).length}. Each is a logged speed bump, not a proof.`,
  ].join('\n')
}

/** The four sections' texts, { end, decisions, judge, guard }, for the epic folders of the repo at `top`. system:
 * { now(), stateDir(), home(), runNode(args, cwd)?, here()? }; a problem reading a file is pushed to `unread`. */
export function endListParts(top, epics, system, unread = []) {
  const ctx = { top, system, unread, state: stateFolder(system), window: windowOf(top, epics, system.now()), mine: repoTest(top), id: attempt(() => repoOf(top).repo, null) }
  return { end: endText(ctx), decisions: decisionsText(ctx, epics), judge: judgeText(ctx, epics), guard: guardText(ctx) }
}

/** `report` with each section under its heading; a heading the report lacks goes before `## Speed`, else at the end. */
export function withEndList(report, parts) {
  const speed = /^## Speed[ \t]*$/m
  return Object.entries(HEADINGS).filter(([key]) => typeof parts?.[key] === 'string').reduce((text, [key, heading]) => {
    const line = new RegExp(`^${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[ \\t]*$`, 'm')
    if (line.test(text)) return text.replace(line, () => `${heading}\n\n${parts[key]}`)
    if (speed.test(text)) return text.replace(speed, () => `${heading}\n\n${parts[key]}\n\n## Speed`)
    return `${text.replace(/\n*$/, '')}\n\n${heading}\n\n${parts[key]}\n`
  }, report)
}
