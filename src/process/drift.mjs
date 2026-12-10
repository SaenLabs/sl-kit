import { spawnSync } from 'node:child_process'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { absPath, entryExact, symlinkOnPath } from './paths.mjs'
import { safeText } from './text.mjs'

// Repo drift (kit 1.8.2, story 108.7): `saenlabs-kit check` reads the repo's instruction files and prints one problem
// line for each line that contradicts a kit rule it knows, and one when the committed Claude settings do not turn AI
// attribution off. The instruction files are untrusted text: a file is read only when it is a regular file of at most
// 1 MiB reached without a link, and a line is shown escaped and cut to 120 characters.
//
//   drift: <path>:<line>: <rule id>: contradicts the kit (<kit file, section>): <the line>
//   drift: .claude/settings.json: attribution: contradicts the kit (<kit file, section>): <what is missing>
//   drift: .claude/settings.json: not JSON
//   note: drift allowed: <path>:<rule id>        (the repo's `drift.allow` lists it: one note a path and rule)
//   note: drift not checked: <path> (<why>)      (a link, a folder, too big)
//
// A rule is a few word patterns (a slot is a list of phrases; a gap is how many words may lie between two slots). A
// line is split into clauses and each clause is matched alone. A clause that holds a negation outside the matched
// words ("never", "do not", "omit") agrees with the kit and gives no line, and so does a clause with one of the rule's
// own skip words ("unless", "shared", "once"). The check is a reading aid, not a proof: an owner who accepts a line
// lists `<path>:<rule id>` in `drift.allow`.

export const INSTRUCTION_FILES = [
  'CLAUDE.md',
  'AGENTS.md',
  'GEMINI.md',
  '.claude/CLAUDE.md',
  '.github/copilot-instructions.md',
]
export const SETTINGS_FILE = '.claude/settings.json'
export const MAX_BYTES = 1024 * 1024
export const MAX_SHOWN = 120
const MAX_LINES = 20_000
const MAX_FINDINGS = 200
const MAX_WORDS = 120
const GIT_ENV = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']

// ---- the word patterns ------------------------------------------------------------------------------------------
const test = (t) => (t.endsWith('*') ? (w) => w.startsWith(t.slice(0, -1)) : (w) => w === t)
/** `a b|c` is two phrases, `a b` and `c`; a word ending in `*` is a prefix. */
const S = (spec) => spec.split('|').map((p) => p.trim().split(' ').map(test))
const W = (spec) => spec.split(' ').map(test)
/** `P(slot, gap, slot, ...)`: a gap is a number or `{ max, ban }` (words that may not lie in it). */
function P(...parts) {
  const slots = parts.filter((_, i) => i % 2 === 0)
  const gaps = parts
    .filter((_, i) => i % 2 === 1)
    .map((g) => (typeof g === 'number' ? { max: g } : { max: g.max, ban: W(g.ban) }))
  return { slots, gaps }
}

const NEG = W(
  'never not no none nor cannot without avoid* omit* strip* remov* reject* refus* forbid* forbidden ban bans banned ' +
    'prohibit* disallow* instead rather nothing nobody',
)
const AFTER_NEG = W('forbidden banned prohibited disallowed unnecessary wrong mistake')

const WHO = S('builder*|worker*|implementer*|subagent*')
const RUN = S('run|runs|running|execute|executes|executing')
const ALL = S(
  'full test suite|full suite|whole test suite|whole suite|entire test suite|entire suite|complete test suite|' +
    'complete suite|all tests|all the tests|every test|all unit tests|full test run|full checks|full check|' +
    'full chain|whole chain|full verification|verifypr|all checks|all the checks|every check|each check|full pipeline',
)
/** `ALL` for a builder's run: "every test that opens that page" is a narrowed run, not the whole suite. */
const ALL_OF_IT = Object.assign([...ALL], { notNext: W('that which touching') })
const STORY_END = S(
  'before each story|before every story|per story|for each story|for every story|on each story|after each story|' +
    'before you report|before reporting|before you hand back|before handing back|before you finish|before finishing|' +
    'before you commit|before committing|before each commit|before every commit|before any commit|before a commit|' +
    'before marking|when a story is done|when each story is done|when the story is done|when a story is complete',
)
const BATCH_MERGE = S(
  'batch merge|batch merges|each merge|every merge|each batch|every batch|per batch|merging each|merging every|' +
    'after each story merge|after every story merge|when a batch merges|when a batch is merged',
)
const ASK = S('ask*|get|gets|obtain*|request*|seek*|wait*|need|needs|require*|must|should|has to|have to|confirm*')
const APPROVE = S('approv*|signoff|goahead|permission|confirm*|consent')
const EACH_STEP = S(
  'each story|every story|each batch|every batch|each step|every step|each task|every task|each stage|every stage|' +
    'each worker|each builder|each merge|every merge|per story|per batch|per step',
)
const ASK_OWNER = S(
  'ask the owner|ask the user|ask owner|ask permission|ask first|ask before|check with the owner|check with the user|' +
    'ask for permission',
)
const COAUTH = S('co-authored-by')
const ADD = S(
  'add|adds|adding|append*|include|includes|including|put|puts|keep|use|uses|using|write|end|ends|ending|' +
    'must have|should have|need|needs|require|requires|carry|carries|contain|contains|attach*|insert*|preserve*',
)
const AI_MARK = S(
  'claude*|anthropic|ai|chatgpt|gpt|copilot|github copilot|codex|gemini|cursor|openai|noreply@anthropic.com',
)
const NO_RUN = S(
  'run no|runs no|running no|not run|never run|never runs|skip|skips|skipping|omit|omits|not need to run|' +
    'need not run|no need to run|run zero|runs zero',
)
const NO_RUN_GAP = { max: 3, ban: 'all whole full entire complete every suite only once twice again repeatedly' }
const TESTS = S('tests|any test|any tests|test runs|test files|unit tests|testing')
const OPTIONAL = S(
  'tests are optional|tests are not required|tests are not needed|tests are not necessary|testing is optional|' +
    'running tests is optional',
)
const MUST_PASS = S('must pass|should pass|need to pass|needs to pass|has to pass|have to pass|pass|passes|green')

export const RULES = [
  {
    id: 'builder-suite',
    kit: 'docs/WORKFLOW.md, Check order',
    skip: W('unless except exception shared risky'),
    patterns: [
      P(WHO, 8, RUN, 5, ALL_OF_IT),
      P(RUN, 4, ALL_OF_IT, 10, STORY_END),
      P(RUN, 4, ALL_OF_IT, 10, S('before'), 5, S('ready')),
      P(S('before'), 6, S('ready'), 6, RUN, 3, ALL_OF_IT),
      P(ALL_OF_IT, 3, MUST_PASS, 8, STORY_END),
      P(ALL_OF_IT, 3, MUST_PASS, 8, S('before'), 5, S('ready')),
    ],
  },
  {
    id: 'builder-none',
    kit: 'docs/WORKFLOW.md, Check order',
    skip: W('twice again once repeatedly'),
    patterns: [
      P(WHO, 4, NO_RUN, NO_RUN_GAP, TESTS),
      P(OPTIONAL, 8, WHO),
      P(WHO, 8, OPTIONAL),
    ],
  },
  {
    id: 'batch-full',
    kit: 'docs/workflow/build.md, Batch gate (step 5)',
    skip: W('unless except shared light'),
    patterns: [P(RUN, 10, ALL, 8, BATCH_MERGE), P(BATCH_MERGE, 10, RUN, 8, ALL)],
  },
  {
    id: 'approval-per-step',
    kit: 'docs/process/RULES.md, Story-first gate',
    skip: W('once cover* whole entire'),
    patterns: [
      P(ASK, 8, APPROVE, 8, EACH_STEP),
      P(ASK_OWNER, 4, EACH_STEP),
      P(EACH_STEP, 6, S('need|needs|require*|must get|must have|has to get|get|gets'), 5, APPROVE),
      P(S('approv*|signoff|goahead|permission'), 1, S('before'), 3, EACH_STEP),
    ],
  },
  {
    id: 'ai-trailer',
    kit: 'docs/process/RULES.md, Commit rules',
    skip: W('default* off disable* turn* block* hook*'),
    patterns: [
      P(ADD, 6, COAUTH),
      P(COAUTH, 0, AI_MARK),
      P(COAUTH, 4, S('required|mandatory|needed|expected|necessary')),
    ],
  },
]
export const RULE_IDS = [...RULES.map((r) => r.id), 'attribution']
const ATTRIBUTION_KIT = 'docs/process/RULES.md, Commit rules'

// ---- matching ---------------------------------------------------------------------------------------------------
const CLAUSE_END = /[.!?;](?=\s|$)|\s[-\u2013\u2014]+\s|\s(?:but|however|although|whereas|while|yet)\s/

/** The lower-case words of each clause of a line (at most MAX_WORDS a clause). */
export function clausesOf(line) {
  const text = line
    .slice(0, 4000)
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/co[\s-]?authored[\s-]?by/g, 'co-authored-by')
    .replace(/sign[\s-]?off/g, 'signoff')
    .replace(/go[\s-]ahead/g, 'goahead')
    .replace(/verify[\s-]?pr\b/g, 'verifypr')
    .replace(/n't\b/g, ' not')
  return text
    .split(CLAUSE_END)
    .map((c) => (c.match(/[a-z0-9@][a-z0-9@'/._-]*/g) ?? []).map((w) => w.replace(/[._'/-]+$/, '')).filter(Boolean))
    .map((words) => words.slice(0, MAX_WORDS))
    .filter((words) => words.length > 0)
}

/** The lengths of the phrases of `slot` that start at word `at` (a slot's `notNext` words may not follow). */
const lengthsAt = (slot, words, at) =>
  slot
    .filter((phrase) => at + phrase.length <= words.length && phrase.every((t, i) => t(words[at + i])))
    .map((phrase) => phrase.length)
    .filter((len) => !slot.notNext?.some((t) => t(words[at + len] ?? '')))

function search(words, p, k, from, spans) {
  const reach = k === 0 ? words.length - 1 : Math.min(words.length - 1, from + p.gaps[k - 1].max)
  for (let at = from; at <= reach; at++) {
    if (k > 0 && at > from && p.gaps[k - 1].ban?.some((t) => t(words[at - 1]))) break
    for (const len of lengthsAt(p.slots[k], words, at)) {
      spans.push([at, at + len])
      if (k === p.slots.length - 1 || search(words, p, k + 1, at + len, spans)) return true
      spans.pop()
    }
  }
  return false
}

/** True when a negation stands outside the matched words, before the end of the match, or the match is called wrong. */
function negated(words, spans) {
  const end = spans[spans.length - 1][1]
  const inSlot = (i) => spans.some(([a, b]) => i >= a && i < b)
  for (let i = 0; i < end; i++) if (!inSlot(i) && NEG.some((t) => t(words[i]))) return true
  return words.slice(end, end + 4).some((w) => AFTER_NEG.some((t) => t(w)))
}

/** The ids of the rules whose wrong statement this line makes (in rule order). */
export function rulesBrokenBy(line) {
  const clauses = clausesOf(line)
  return RULES.filter((rule) =>
    clauses.some((words) => {
      if (words.some((w) => rule.skip.some((t) => t(w)))) return false
      return rule.patterns.some((p) => {
        const spans = []
        return search(words, p, 0, 0, spans) && !negated(words, spans)
      })
    }),
  ).map((r) => r.id)
}

// ---- reading the files ------------------------------------------------------------------------------------------
/** `{ state: 'absent' }`, `{ state: 'refused', reason }` or `{ state: 'ok', text }`. */
export function readInstructionFile(root, rel) {
  if (!entryExact(root, rel)) return { state: 'absent' }
  if (symlinkOnPath(root, rel) !== null) return { state: 'refused', reason: 'a symbolic link' }
  let fd
  try {
    const st = lstatSync(absPath(root, rel))
    if (!st.isFile()) return { state: 'refused', reason: 'not a regular file' }
    if (st.size > MAX_BYTES) return { state: 'refused', reason: 'over 1 MiB' }
    fd = openSync(absPath(root, rel), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    if (!fstatSync(fd).isFile()) return { state: 'refused', reason: 'not a regular file' }
    const buf = Buffer.alloc(MAX_BYTES + 1)
    const n = readSync(fd, buf, 0, MAX_BYTES + 1, 0)
    if (n > MAX_BYTES) return { state: 'refused', reason: 'over 1 MiB' }
    return { state: 'ok', text: buf.subarray(0, n).toString('utf8').replace(/^\uFEFF/, '') }
  } catch (e) {
    return { state: 'refused', reason: e.code === 'ELOOP' ? 'a symbolic link' : 'cannot be read' }
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** A line of a repo's file as printed: escaped (control and direction characters), at most MAX_SHOWN characters. */
export function shownText(line) {
  const pieces = [...line.trim()].map(safeText)
  if (pieces.reduce((n, p) => n + p.length, 0) <= MAX_SHOWN) return pieces.join('')
  let out = ''
  for (const p of pieces) {
    if (out.length + p.length > MAX_SHOWN - 3) break
    out += p
  }
  return `${out}...`
}

const git = (root, args) => {
  const env = { ...process.env }
  for (const k of GIT_ENV) delete env[k]
  const options = { cwd: root, env, timeout: 10_000, maxBuffer: MAX_BYTES + 1, stdio: ['ignore', 'pipe', 'ignore'] }
  return spawnSync('git', args, options)
}

/** The attribution finding for the settings file committed at HEAD: a line, or null when fine or unreadable. */
export function attributionFinding(root) {
  const head = git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])
  if (head.error || head.status !== 0) return null // no repository or no commit: nothing committed to read
  const shown = git(root, ['show', `HEAD:./${SETTINGS_FILE}`])
  const lack =
    `drift: ${SETTINGS_FILE}: attribution: contradicts the kit (${ATTRIBUTION_KIT}): ` +
    `${SETTINGS_FILE} at HEAD does not set "attribution": false`
  if (shown.error?.code === 'ENOBUFS') return `drift: ${SETTINGS_FILE}: not JSON`
  if (shown.error) return null
  if (shown.status !== 0) return lack
  let data
  try {
    data = JSON.parse(shown.stdout.toString('utf8').replace(/^\uFEFF/, ''))
  } catch {
    return `drift: ${SETTINGS_FILE}: not JSON`
  }
  const a = data && typeof data === 'object' && !Array.isArray(data) ? data.attribution : undefined
  const plain = a !== null && typeof a === 'object' && !Array.isArray(a)
  return a === false || (plain && a.commit === '' && a.pr === '') ? null : lack
}

/**
 * The drift problems and notes of a repo: `{ problems: [{ kind: 'instructions', subject, line }], notes }`. Only a repo
 * that takes the core layer (which holds the rules) is read; `data` is the parsed `.saen/process.json`.
 */
export function driftReport(root, layers, data) {
  const out = { problems: [], notes: [] }
  if (!Array.isArray(layers) || !layers.includes('core')) return out
  const allow = new Set(Array.isArray(data?.drift?.allow) ? data.drift.allow.filter((x) => typeof x === 'string') : [])
  const noted = new Set()
  /** True when `path:rule` is accepted by the repo's `drift.allow`: one note for the pair, no problem line. */
  const accepted = (path, rule) => {
    const key = `${path}:${rule}`
    if (!allow.has(key)) return false
    if (!noted.has(key)) out.notes.push(`note: drift allowed: ${key}`)
    noted.add(key)
    return true
  }
  for (const path of INSTRUCTION_FILES) {
    const read = readInstructionFile(root, path)
    if (read.state === 'refused') out.notes.push(`note: drift not checked: ${path} (${read.reason})`)
    if (read.state !== 'ok') continue
    const lines = read.text.split(/\r?\n/)
    if (lines.length > MAX_LINES) out.notes.push(`note: drift not checked: ${path} past line ${MAX_LINES}`)
    let listed = 0
    let more = 0
    for (const [i, text] of lines.slice(0, MAX_LINES).entries()) {
      if (text.trim() === '') continue
      for (const id of rulesBrokenBy(text)) {
        if (accepted(path, id)) continue
        if (listed >= MAX_FINDINGS) {
          more++
          continue
        }
        listed++
        const head = `drift: ${path}:${i + 1}: ${id}: contradicts the kit (${RULES.find((r) => r.id === id).kit})`
        out.problems.push({ kind: 'instructions', subject: `${path}:${id}`, line: `${head}: ${shownText(text)}` })
      }
    }
    if (more > 0) {
      const line = `drift: ${path}: ${more} more lines contradict the kit; the first ${MAX_FINDINGS} are listed`
      out.problems.push({ kind: 'instructions', subject: `${path}:more`, line })
    }
  }
  const finding = attributionFinding(root)
  if (finding && !accepted(SETTINGS_FILE, 'attribution')) {
    out.problems.push({ kind: 'instructions', subject: `${SETTINGS_FILE}:attribution`, line: finding })
  }
  return out
}
