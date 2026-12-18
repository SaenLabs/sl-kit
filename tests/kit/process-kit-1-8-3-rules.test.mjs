/**
 * process-kit-1-8-3-rules.test.mjs — story 109.7: the texts of kit 1.8.3 (the lead and the worker).
 *
 * The key lines of each new text are pinned once, in their file and section (joined: line breaks and `> ` marks become
 * single spaces): the page `docs/workflow/sessions.md` (DW-1), the pointers in WORKFLOW and the plan, build, finish and
 * settings pages (DW-2), `/sl-sync-it` (DW-3), `/sl-epic-new` (DW-4), the handoff template, the reference and the
 * changelog draft (DW-5). What a text says about a script is checked against the script (usage lines, the setting's
 * values, the hook entry, the fixed refusal lines where a script exports them), so a text cannot drift from the code.
 * DW-6: no changed kit text line is over 120 characters (a table row and fenced code are exempt, and so is each line that
 * was already over at the batch 1 base 5988e78, named by the first 12 hex digits of its SHA-1). DW-7: the sizes of the
 * changed pages. Each check is a function of the texts it reads, so it also runs on a broken in-memory copy.
 */
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readWorkTreeSettings } from '../../kit/core/.saen/opt-in.mjs'
import { hookEntries } from '../../kit/core/.saen/watchman-rules.mjs'

const REPO = join(__dirname, '..', '..')
const KIT = join(REPO, 'kit')
const DOCS = join(KIT, 'core', 'docs')
const SAEN = join(KIT, 'core', '.saen')
const GUARD = join(KIT, 'guard', '.saen')
const BASE = '5988e78'
const F = {
  SESSIONS: join(DOCS, 'workflow', 'sessions.md'),
  WORKFLOW: join(DOCS, 'WORKFLOW.md'),
  PLAN: join(DOCS, 'workflow', 'plan.md'),
  BUILD: join(DOCS, 'workflow', 'build.md'),
  FINISH: join(DOCS, 'workflow', 'finish-and-release.md'),
  SETTINGS: join(DOCS, 'workflow', 'settings.md'),
  BUG: join(DOCS, 'workflow', 'bug-path.md'),
  HANDOFF: join(DOCS, 'epics', '_handoff-template.md'),
  SYNC: join(KIT, 'checkpoint', '.claude', 'skills', 'sl-sync-it', 'SKILL.md'),
  EPICNEW: join(KIT, 'skills', '.claude', 'skills', 'sl-epic-new', 'SKILL.md'),
  CONTRACT: join(REPO, 'tests', 'fixtures', 'kit', 'opt-in', 'settings-contract.md'),
  REFERENCE: join(REPO, 'docs', 'reference.md'),
  CHANGELOG: join(REPO, 'CHANGELOG.md'),
}
const TEXT_FILES = [F.SESSIONS, F.WORKFLOW, F.PLAN, F.BUILD, F.FINISH, F.SETTINGS, F.BUG, F.HANDOFF, F.SYNC, F.EPICNEW, F.REFERENCE, F.CHANGELOG]
const name = (p) => relative(REPO, p)
const read = (path) => readFileSync(path, 'utf8')
/** Lines trimmed, a leading blockquote `>` dropped, joined with single spaces, runs of spaces made one. */
const joined = (text) => text.split('\n').map((l) => l.trim().replace(/^>\s?/, '')).join(' ').replace(/ {2,}/g, ' ')
/** The lines after the first line matching `start`, up to the next line matching `end`; '' when no line matches. */
function section(text, start, end) {
  const all = text.split('\n')
  const from = all.findIndex((l) => start.test(l))
  if (from === -1) return ''
  const rest = all.slice(from + 1)
  const to = rest.findIndex((l) => end.test(l))
  return (to === -1 ? rest : rest.slice(0, to)).join('\n')
}
const count = (hay, needle) => hay.split(needle).length - 1
const lineCount = (text) => text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
const H2 = /^## /
const H3 = /^#{1,3} /
const NEVER = /^\0never$/
const S = {
  whole: [/^/, NEVER],
  pair: [/^## What a pair is$/, H2],
  on: [/^## Turn it on \(once per repo\)$/, H2],
  open: [/^## Open the pair$/, H2],
  files: [/^## Files are the contract$/, H2],
  escalations: [/^## Escalations$/, H2],
  stages: [/^## Stage lines and the handoff$/, H2],
  fix: [/^## A fix outside the epic$/, H2],
  clear: [/^## The lead compacts or clears$/, H2],
  approvals: [/^## Approvals in pair mode$/, H2],
  close: [/^## Close the worker$/, H2],
  refuse: [/^## What the guards refuse$/, H2],
  limits: [/^## What the guards do not stop$/, H2],
  roles: [/^## Roles$/, H2],
  sessions: [/^## Sessions$/, H2],
  where: [/^## Where we are$/, H2],
  phase0: [/^## Phase 0: /, /^## Phase 1: /],
  phase5: [/^## Phase 5: Write the checkpoint$/, /^## Phase 5B: /],
  phase3: [/^## Phase 3: The owner's asks/, /^## Phase 4: /],
  guardRef: [/^### Lead and worker sessions \(kit 1\.8\.3\)$/, H3],
  log: [/^## 1\.8\.3$/, H2],
}

/** The fixed lines of the pair guards (BATCHES, "The pair lines"). */
const LINES = {
  agent: 'agent-start-guard: in pair mode build, merge, review and fix agents start in the worker session; <who>. Hand the work to the worker (docs/workflow/sessions.md).',
  worktree: 'command-guard: in pair mode story branches and worktrees are made in the worker session; <who>.',
  heavy: 'command-guard: in pair mode heavy runs go in the worker session; <who>.',
  session: 'command-guard: in pair mode sessions are opened by the owner.',
  file: 'command-guard: in pair mode docs/epics/SESSION-ACTIVE.md is written by node .saen/sessions.mjs only',
  ask: 'ask-guard: in pair mode the worker does not ask the owner. Write the question with node .saen/escalate.mjs add --epic <folder> ... and send the lead the line it prints.',
  askNoRole: 'ask-guard: in pair mode only the lead asks the owner; this session has no role. If this is the lead after a clear, claim the lead first (docs/workflow/sessions.md).',
}
const PAIR_PREFIXES = ['agent-start-guard: in pair mode', 'command-guard: in pair mode', 'ask-guard: in pair mode']
const THREAT = "The pair rules are a mistake guard, as approvals are; branch protection and the owner's merge stay the boundary."

// ── the pinned key lines: [id, file, section, text] (joined) ─────────────────────────────────────────────────────────────

const PINS = [
  // DW-1: sessions.md
  ['P1', F.SESSIONS, 'pair', 'Files are the contract between the sessions; a message between them says where to look and carries no decision.'],
  ['P2', F.SESSIONS, 'pair', '| | Owner | Lead | Worker |'],
  ['P3', F.SESSIONS, 'pair', 'opens both sessions; answers the asks; says "merge"; runs logins'],
  ['P4', F.SESSIONS, 'pair', 'asks the owner; writes the approval records; rules; answers escalations; tells the owner'],
  ['P5', F.SESSIONS, 'pair', 'starts the builders, mergers, reviewers and fixers; makes the story branches and worktrees; commits code;'],
  ['P6', F.SESSIONS, 'pair', '| Never | | starts a build, merge, review or fix agent; makes a story branch or worktree; commits code; starts a heavy run | asks the owner; writes an approval record; answers an escalation |'],
  ['O1', F.SESSIONS, 'on', '3. Commit `"sessions": { "mode": "pair" }` to `.saen/process.json` on the default branch.'],
  ['O2', F.SESSIONS, 'on', 'a branch, or a work tree, cannot turn the split off.'],
  ['O3', F.SESSIONS, 'on', '`node .saen/opt-in.mjs show` prints `sessions.mode: pair (not enforced: no guard layer)`.'],
  ['O4', F.SESSIONS, 'on', '2. Add every hook entry the pair needs to the committed `.claude/settings.json`; `node .saen/watchman.mjs hooks --print` prints them all:'],
  ['O5', F.SESSIONS, 'on', '4. Where the watchman timer is installed, run `node .saen/watchman.mjs install` again after the sync: the timer runs its own copies, and they must include the session-role and stage files.'],
  ['O6', F.SESSIONS, 'on', '1. First, before `pair` is on: `docs/epics/SESSION-ACTIVE.md` is never committed.'],
  ['O7', F.SESSIONS, 'on', '5. The owner types each approval in the lead session, at its terminal. Remote Control on the lead is for following along and discussing. Whether an approval sent through Remote Control counts is not verified yet (untested), so do not rely on one: if the gate refuses it, type it again at the lead\'s terminal.'],
  ['O8', F.SESSIONS, 'on', '6. An epic that changes two repos is out of scope: set `pair` in one of them only.'],
  ['O9', F.SESSIONS, 'on', '7. Switch a repo between epics, not in the middle of one: its earlier records name no session and are refused, so the owner approves again.'],
  ['L1', F.SESSIONS, 'open', 'session-guard: pair mode: this session\'s id is <id>; claim a role: node .saen/sessions.mjs claim lead|worker --session <id> [--epic <folder>] node .saen/sessions.mjs claim lead --session <id>'],
  ['L2', F.SESSIONS, 'open', 'A session claims for itself only: the guard passes `claim` only when `--session` is a literal word equal to the session\'s own id.'],
  ['L3', F.SESSIONS, 'open', 'node .saen/sessions.mjs claim worker --session <id> --epic <folder>'],
  ['L4', F.SESSIONS, 'open', 'The claim passes only from that worktree, only while no `Worker:` is named, and never for the lead or a former lead.'],
  ['L5', F.SESSIONS, 'open', 'A held worker is never replaced: the worker or the lead releases it first.'],
  ['L6', F.SESSIONS, 'files', 'The only message the worker sends is the one line `escalate.mjs add` prints.'],
  ['E1', F.SESSIONS, 'escalations', 'The worker never asks the owner: its question to the owner is refused.'],
  ['E2', F.SESSIONS, 'escalations', 'node .saen/escalate.mjs add --epic <folder> --session <id> --stage <stage> --question <text> --option <text> ... escalation E<n> in docs/epics/<folder>/ESCALATIONS.md'],
  ['E3', F.SESSIONS, 'escalations', 'The second line is what `add` prints, and the one line the worker sends the lead.'],
  ['E4', F.SESSIONS, 'escalations', 'writes the answer with `node .saen/escalate.mjs answer --epic <folder> --id E<n> --owner "<words>"` (the owner\'s own words) or `--lead "<text>"` (the lead\'s ruling);'],
  ['E5', F.SESSIONS, 'escalations', 'An answer that changes a Done When needs the plan approved again, as before.'],
  ['E6', F.SESSIONS, 'escalations', 'so the lead also sends it the line `answer` prints, `escalation E<n> answered in docs/epics/<folder>/ESCALATIONS.md`, which carries no decision.'],
  ['E7', F.SESSIONS, 'escalations', '`session-guard: answered: E1; read docs/epics/<folder>/ESCALATIONS.md`, once for each answer:'],
  ['O10', F.SESSIONS, 'on', 'git rm --cached docs/epics/SESSION-ACTIVE.md echo docs/epics/SESSION-ACTIVE.md >> .gitignore'],
  ['L7', F.SESSIONS, 'files', 'the guards read the lead\'s handoff there too, whatever checkout the lead is in.'],
  ['G8', F.SESSIONS, 'stages', 'The lead is not idle while the worker is active.'],
  ['T2', F.SESSIONS, 'limits', 'that the worker never answers its own escalation, or quotes the owner in one, is a rule of this page only'],
  ['K7', F.SYNC, 'phase5', 'In `pair` mode files 2 and 4 are the ones in the worktree on the epic\'s integration branch (`git worktree list`), else in the main checkout: never write a second copy.'],
  ['G9', F.CHANGELOG, 'log', '2. To use a pair, first stop tracking `docs/epics/SESSION-ACTIVE.md`, before `pair` is on:'],
  ['B1', F.BUG, 'whole', '**In `pair` mode** (`docs/workflow/sessions.md`) the worker makes the `fix/<slug>` branch, in a worktree of its own and never in its epic\'s, and runs the fix\'s checks and review; the lead does not.'],
  ['B2', F.BUG, 'whole', 'the lead tells the owner, and uses the logged `SAEN_GUARD_OVERRIDE` only when the owner says so in the lead.'],
  ['B3', F.SESSIONS, 'fix', 'The worker runs a fix-lane fix, in a worktree of its own; with no worker open the lead tells the owner (`docs/workflow/bug-path.md`, "In `pair` mode").'],
  ['C5', F.SESSIONS, 'clear', 'A replaced lead that is still open is told on each prompt:'],
  ['G1', F.SESSIONS, 'stages', 'node .saen/stage.mjs --epic <folder> --session <id> <stage> <started|done|blocked|failed> "<text>"'],
  ['G2', F.SESSIONS, 'stages', '`stage: refresh the handoff first: docs/epics/<folder>/HANDOFF.md is older than the last stage line`. So the order is handoff, then the next stage line.'],
  ['G3', F.SESSIONS, 'stages', 'is reported to the owner as `lead idle` or `worker idle`.'],
  ['C1', F.SESSIONS, 'clear', 'A clear starts a new id, which has no role, so the first prompt prints the id line again and the new lead claims the role, taking it from the old id:'],
  ['C2', F.SESSIONS, 'clear', 'node .saen/sessions.mjs claim lead --session <id> --replace'],
  ['C3', F.SESSIONS, 'clear', 'session-guard: this session is the lead (docs/workflow/sessions.md)'],
  ['C4', F.SESSIONS, 'clear', 'The old id stays as the top `Former lead:` (the last 20 are kept), so the records it wrote still name a lead;'],
  ['A1', F.SESSIONS, 'approvals', 'writes each record with `(session <the lead\'s id>)`.'],
  ['A2', F.SESSIONS, 'approvals', 'approvals: pair mode: the <record> record names no session; add (session <the lead\'s id>) approvals: pair mode: the worker\'s log never counts as the owner approvals: pair mode: session <id 8> is not a lead session'],
  ['X1', F.SESSIONS, 'close', 'node .saen/sessions.mjs release worker'],
  ['X2', F.SESSIONS, 'close', 'The lead\'s next prompt shows `session-guard: the worker is released`.'],
  ...Object.entries(LINES).map(([key, text]) => [`R-${key}`, F.SESSIONS, 'refuse', text]),
  ['R1', F.SESSIONS, 'refuse', '`SAEN_GUARD_OVERRIDE=<reason>` passes the agent, worktree, heavy-run and session refusals, and is logged as `pair <rule>`. The role-file and ask lines take no override.'],
  ['R2', F.SESSIONS, 'refuse', '`Stage:` line is `plan`, `research`, `stories` or `design-attack`, or its type is `Explore`, `Plan` or `claude-code-guide`.'],
  ['R3', F.SESSIONS, 'refuse', 'except a commit whose every path is under `docs/epics/`.'],
  ['T1', F.SESSIONS, 'limits', THREAT],
  // DW-2: the pointers and the pair paragraphs
  ['W1', F.WORKFLOW, 'roles', 'with `sessions.mode: pair` the lead, and the worker session does the building (`docs/workflow/sessions.md`)'],
  ['W2', F.WORKFLOW, 'sessions', 'In `pair` mode the owner opens both (`docs/workflow/sessions.md`).'],
  ['W3', F.WORKFLOW, 'sessions', 'Building always happens in the coordinator session (in `pair` mode, the worker).'],
  ['W4', F.PLAN, 'whole', 'In `pair` mode (`docs/workflow/sessions.md`) the lead asks each question and writes each record with `(session <the lead\'s id>)`; the worker never asks, and its log never counts as the owner\'s.'],
  ['W5', F.BUILD, 'whole', 'In `pair` mode (`docs/workflow/sessions.md`) the worker session runs every step of this file and starts its agents; the lead starts none and runs no heavy check.'],
  ['W7', F.FINISH, 'whole', 'In `pair` mode (`docs/workflow/sessions.md`) the worker runs these steps, from the final gate to the PR and the report, and the lead tells the owner.'],
  ['W8', F.FINISH, 'whole', 'The worker stays open until the release check has passed (§ 4), then releases its role (`node .saen/sessions.mjs release worker`) and is closed; the next epic gets a new worker session.'],
  // DW-3 and DW-4: the two skills
  ['K1', F.SYNC, 'whole', 'In `pair` mode (`docs/workflow/sessions.md`) the lead runs it at its clear points and the worker session at each stage.'],
  ['K2', F.SYNC, 'phase0', 'the file is the main worktree\'s, whichever worktree this is, and also holds the role lines (`Lead:`, `Former lead:`, `Worker:`): `node .saen/sessions.mjs show` prints them.'],
  ['K3', F.SYNC, 'phase5', 'In `pair` mode the guard refuses any other write of this file: run `node .saen/sessions.mjs pointer --epic <dir> --branch <branch> --handoff docs/epics/<dir>/HANDOFF.md`. It rewrites these three lines and keeps the role lines.'],
  ['K4', F.SYNC, 'phase5', 'Handoff: docs/epics/[dir]/HANDOFF.md'],
  ['K5', F.SYNC, 'phase5', '- **Stage line.** In `pair` mode the worker fills the template\'s "Stage line" from its last `node .saen/stage.mjs` line; otherwise write `none`.'],
  ['K6', F.SYNC, 'phase0', 'Read the epic\'s `HANDOFF.md` its `Handoff:` line names **first**, then the epic\'s `STATUS.md` and `BATCHES.md`'],
  ['N1', F.EPICNEW, 'phase3', 'In `pair` mode (`docs/workflow/sessions.md`) the lead asks the plan question and "Ready to implement?" (and the mockups question), and writes each record with its own session id. The worker never asks: it writes an escalation (`node .saen/escalate.mjs add`) and the lead decides.'],
  // DW-5: the template, the reference and the changelog draft
  ['H1', F.HANDOFF, 'where', '- Stage line (`pair` mode, the worker fills it at each stage; else none): [stage] [started / done / blocked / failed]'],
  ['D1', F.REFERENCE, 'guardRef', '`sessions.mode` in `.saen/process.json` is `single` (the default: nothing changes) or `pair`: a lead session and a worker session split an epic'],
  ['D2', F.REFERENCE, 'guardRef', 'Where the watchman timer is installed, run `node .saen/watchman.mjs install` again after adopting 1.8.3: the timer runs its own copies of the scripts, and they must include the session-role and stage files.'],
  ['D3', F.REFERENCE, 'guardRef', 'Only where `sessions.mode` is `pair` does the watchman\'s hook check ask for the agent-start and ask guards and for every tool of these matchers'],
  ['D4', F.REFERENCE, 'guardRef', 'session-guard: the worker has written nothing for <m> min (stage <stage>)'],
  ['G4', F.CHANGELOG, 'log', 'Released 2026-12-10. Tarball `saenlabs-kit-1.8.3.tgz`, sha256'],
  ['G5', F.CHANGELOG, 'log', '5. Where the watchman timer is installed, run `node .saen/watchman.mjs install` again, so its copies include the session-role and stage files.'],
  ['G6', F.CHANGELOG, 'log', 'The owner types each approval in the lead session, at its terminal. Remote Control on the lead is for following along; whether an approval sent through it counts is not verified yet.'],
  ['G7', F.CHANGELOG, 'log', 'Adopting:'],
]
const pin = (id) => PINS.find((p) => p[0] === id)

/** Problems of `pins` on `texts` (file to text): each text once in its file's section. */
function placedProblems(texts, pins = PINS) {
  const problems = []
  for (const [id, file, where, text] of pins) {
    const body = texts.get(file) ?? ''
    if (count(joined(section(body, ...S[where])), text) !== 1) problems.push(`${id}: not once in ${name(file)}, section ${where}`)
  }
  return problems
}
const texts = (overrides = {}) => new Map(TEXT_FILES.map((p) => [p, overrides[p] ?? read(p)]))
const rawPattern = (text) => new RegExp(text.split(' ').map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(?:\\s|\\n>)+'))
function rawOf(file, text) {
  const m = rawPattern(text).exec(read(file))
  if (!m) throw new Error(`${text.slice(0, 40)} not in ${name(file)}`)
  return m[0]
}

// ── what the texts say about the scripts ─────────────────────────────────────────────────────────────────────────────────

/** Every string a module exports (a string, one inside an exported array or plain object, or a fixed line a function
 * builds from at most one value, called with `<who>` as the doc writes it). */
function exportedStrings(mod) {
  const out = []
  const walk = (v, depth) => {
    if (typeof v === 'string') out.push(v)
    else if (typeof v === 'function' && depth > 0 && v.length <= 1) {
      const built = v('<who>')
      if (built instanceof Promise) built.catch(() => {}) // a loader (ask-guard's SYSTEM.roles), not a line: its file is in another layer here
      else walk(built, depth)
    }
    else if (depth < 3 && v !== null && typeof v === 'object') for (const x of Object.values(v)) walk(x, depth + 1)
  }
  for (const v of Object.values(mod)) walk(v, 0)
  return out
}
/** The pair lines the guard scripts export, where they are in the tree (109.3 and 109.4 export them as constants). */
async function exportedPairLines() {
  const found = []
  for (const file of ['pair-guard.mjs', 'ask-guard.mjs']) {
    const path = join(GUARD, file)
    if (!existsSync(path)) continue
    const mod = await import(pathToFileURL(path).href)
    found.push(...exportedStrings(mod).filter((s) => PAIR_PREFIXES.some((p) => s.startsWith(p))).map((s) => [file, s]))
  }
  return found
}
/** The sentences that tell the worker to ask the owner when it is urgent, critical or an emergency. */
function askLoopholeProblems(text) {
  return joined(text).split(/(?<=[.!?])\s+/).filter((s) => /\bworker\b/i.test(s) && /\bask(s|ing)?\b/i.test(s) && /\b(urgent|urgently|critical|emergency)\b/i.test(s))
}
/** The lines of the suggested opening texts that hold a key of an approval record (plan, mockup, screen, ui, ready to implement). */
const APPROVAL_KEYS = /plan|mockup|screen|\bui\b|ready to implement/i
function openingProblems(sessions) {
  const blocks = [...sessions.matchAll(/```\n(You are the worker[\s\S]*?|This is the lead after a clear[\s\S]*?)```/g)].map((m) => m[1])
  return blocks.length === 2 ? blocks.filter((b) => APPROVAL_KEYS.test(b)) : ['expected two suggested opening texts']
}
/** The `.saen/<name>.mjs` scripts the 1.8.3 texts name as new. */
const NEW_SCRIPTS = [['core', 'session-roles.mjs'], ['core', 'sessions.mjs'], ['core', 'escalate.mjs'], ['core', 'stage.mjs'], ['core', 'approvals-sessions.mjs'],
  ['guard', 'pair-guard.mjs'], ['guard', 'ask-guard.mjs'], ['guard', 'session-pair.mjs']]
/** The scripts written beside this story (batch 2), checked in the tree once they are there. */
const SIBLINGS = new Set(['approvals-sessions.mjs', 'pair-guard.mjs', 'ask-guard.mjs', 'session-pair.mjs'])

function usageOf(script) {
  const dir = mkdtempSync(join(tmpdir(), 'kit-1-8-3-usage-'))
  try {
    const ran = spawnSync('node', [join(SAEN, script)], { cwd: dir, encoding: 'utf8' })
    return joined(ran.stderr)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** A throwaway git repo; `fn(dir, settingsOf)` where settingsOf(value) is the kit reader's result for `.saen/process.json`. */
function withRepo(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'kit-1-8-3-'))
  try {
    expect(spawnSync('git', ['init', '-q'], { cwd: dir }).status).toBe(0)
    mkdirSync(join(dir, '.saen'))
    return fn(dir, (value) => (writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify(value)), readWorkTreeSettings(dir)))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
const baseText = (file) => {
  try {
    return execFileSync('git', ['-C', REPO, 'show', `${BASE}:${name(file)}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return null
  }
}

// ── DW-6: 120 columns ───────────────────────────────────────────────────────────────────────────────────────────────────

const sha = (line) => createHash('sha1').update(line).digest('hex').slice(0, 12)
/** Lines over 120 characters at the batch 1 base (5988e78), outside fenced code and tables, by file. */
const KNOWN_LONG = {
  'kit/checkpoint/.claude/skills/sl-sync-it/SKILL.md': ['16af9bd53af0', 'd1d7dbaccf31', 'd52162c030ec', 'dd3c0bfb6f30'],
  'kit/skills/.claude/skills/sl-epic-new/SKILL.md': ['b1bb066dc4ae', '700b9715f6af', '36a7253d330e', 'a4281f791a0f'],
  'docs/reference.md': ['7b3ff24d561d', '81e1d75aedac', '8f8c94a4d5d4', '56e72d16235f', 'e6b44cc8999d', 'f017cfd5ce0a', 'f2b95ae18f53', '5fc8d2b33b28', 'e854c1c70582', 'c248dc51a2f0', 'b1577927f884', '90f0d191ad8e', '7d35a0ca5259', '88124615e498', 'aa13f9f58abd'],
  'CHANGELOG.md': ['e4cbd73ceaf1', 'cc9e8f1f79f8', '3827a6f49cfe', 'bbbddb5622bd', '4b041b6b2fa7', '38c23aecd1fd', 'bf8f0fdbcdd7', 'c6279faaf1e4', 'd2344e594a51', 'd7c30f944fb3'],
}
/** The lines over 120 characters (counted as characters) outside fenced code and tables, unless known from the base. */
function longLines(files) {
  const long = []
  for (const [file, text] of files) {
    const known = new Set(KNOWN_LONG[name(file)] ?? [])
    let fence = false
    text.split('\n').forEach((line, i) => {
      if (/^\s*(```|~~~)/.test(line)) fence = !fence
      else if (!fence && !line.startsWith('|') && [...line].length > 120 && !known.has(sha(line))) long.push(`${name(file)}:${i + 1} has ${[...line].length}`)
    })
  }
  return long
}

// ── the tests ────────────────────────────────────────────────────────────────────────────────────────────────────────────

describe('each 1.8.3 key line is in its file and section, once (DW-1 to DW-5)', () => {
  const problems = placedProblems(texts())
  for (const [id, file, where] of PINS) {
    it(`${id} is in ${name(file)}, section ${where}, once`, () => {
      const mine = problems.filter((p) => p.startsWith(`${id}:`))
      expect(mine, mine.join('\n')).toEqual([])
    })
  }

  it('fails on a copy with a line removed, given twice, moved to another section, or one word off', () => {
    for (const id of ['P1', 'O5', 'C2', 'X1', 'W4', 'K3', 'N1', 'G5']) {
      const [, file, where, text] = pin(id)
      const [raw, body] = [rawOf(file, text), read(file)]
      const found = (copy) => placedProblems(texts({ [file]: copy })).some((p) => p.startsWith(`${id}:`))
      expect(found(body.replace(raw, '')), `${id} removed`).toBe(true)
      expect(found(body.replace(raw, (m) => `${m}\n\n${m}`)), `${id} twice`).toBe(true)
      if (where !== 'whole') expect(found(`${body.replace(raw, '')}\n## Somewhere else\n\n${raw}\n`), `${id} moved`).toBe(true)
    }
    for (const [id, from, to] of [['E1', 'never asks', 'may ask'], ['O7', 'is not verified yet', 'is verified'], ['T1', 'a mistake guard', 'a security boundary']]) {
      const [, file, , text] = pin(id)
      expect(placedProblems(texts({ [file]: read(file).replace(rawOf(file, text), (m) => m.replace(from, to)) })).some((p) => p.startsWith(`${id}:`)), id).toBe(true)
    }
  })
})

describe('sessions.md says what the code does (DW-1)', () => {
  it('is at most 350 lines and 30,720 bytes, and starts with its title', () => {
    const text = read(F.SESSIONS)
    expect([lineCount(text) <= 350, Buffer.byteLength(text) <= 30720, text.startsWith('# Workflow: sessions (the lead and the worker)\n')]).toEqual([true, true, true])
  })

  it('holds each fixed refusal line word for word, and each pair line a guard script exports, once the script is in the tree', async () => {
    const doc = joined(read(F.SESSIONS))
    for (const [key, line] of Object.entries(LINES)) expect(count(doc, line), key).toBe(1)
    const exported = await exportedPairLines()
    for (const [file, line] of exported) expect(count(doc, line), `${file}: ${line.slice(0, 60)}`).toBe(1)
    for (const file of ['pair-guard.mjs', 'ask-guard.mjs']) if (existsSync(join(GUARD, file))) expect(exported.some(([f]) => f === file), `${file} exports no pair line`).toBe(true)
  })

  it('names no instruction that lets the worker ask the owner when it is urgent; the check fails on one', () => {
    const pairTexts = ['W1', 'W2', 'W3', 'W4', 'W5', 'W7', 'W8', 'K1', 'K2', 'K3', 'K5', 'N1', 'O7'].map((id) => pin(id)[3])
    expect(askLoopholeProblems([read(F.SESSIONS), ...pairTexts].join('\n'))).toEqual([])
    expect(askLoopholeProblems('The worker may ask the owner only when it is urgent.')).toHaveLength(1)
    expect(askLoopholeProblems('When a question is critical, the worker asks the owner.')).toHaveLength(1)
    expect(askLoopholeProblems(`${read(F.SESSIONS)}\nThe worker asks the owner at once when a choice is urgent.\n`)).toHaveLength(1)
  })

  it('the two suggested opening texts hold none of the words an approval record needs; the check fails on one that does', () => {
    const doc = read(F.SESSIONS)
    expect(openingProblems(doc)).toEqual([])
    expect(openingProblems(doc.replace('begin the first batch', 'approve the plan'))).toHaveLength(1)
    expect(openingProblems(doc.replace('then read HANDOFF.md', 'ready to implement, then read HANDOFF.md'))).toHaveLength(1)
  })

  it('the page and the kit texts it touches keep the ask tool\'s name to /sl-epic-new alone (the 1.8.1 rule)', () => {
    for (const file of [F.SESSIONS, F.WORKFLOW, F.PLAN, F.BUILD, F.FINISH, F.SETTINGS, F.HANDOFF, F.SYNC]) expect(read(file).includes('AskUserQuestion'), name(file)).toBe(false)
  })

  it('the stage and escalation lines it quotes are the scripts\' own', () => {
    const doc = joined(read(F.SESSIONS))
    expect(usageOf('stage.mjs')).toContain('node .saen/stage.mjs --epic <folder> --session <id> <stage> <started|done|blocked|failed> "<text>"')
    expect(usageOf('escalate.mjs')).toContain('node .saen/escalate.mjs answer --epic <folder> --id E<n> (--owner "<words>" | --lead "<text>" [--set k=v])')
    expect(read(join(SAEN, 'stage.mjs'))).toContain('stage: refresh the handoff first: ')
    expect(read(join(SAEN, 'escalate.mjs'))).toContain('escalation E${')
    expect(doc).toContain('`stage: refresh the handoff first: docs/epics/<folder>/HANDOFF.md is older than the last stage line`')
    const usage = usageOf('sessions.mjs')
    for (const form of ['claim lead --session <id> [--replace]', 'claim worker --session <id> --epic <folder>', 'release lead|worker', 'pointer --epic <dir> --branch <branch> --handoff <path>']) expect(usage, form).toContain(form)
  })
})

describe('the pointers and the settings row (DW-2)', () => {
  it('WORKFLOW.md gains at most 10 lines, stays at 250 lines and 20,480 bytes, and points to sessions.md in Roles and in Sessions', () => {
    const text = read(F.WORKFLOW)
    expect([lineCount(text) <= 250, Buffer.byteLength(text) <= 20480]).toEqual([true, true])
    const base = baseText(F.WORKFLOW)
    if (base !== null) expect(lineCount(text) - lineCount(base)).toBeLessThanOrEqual(10)
    for (const where of ['roles', 'sessions']) expect(count(section(text, ...S[where]), 'docs/workflow/sessions.md'), where).toBeGreaterThanOrEqual(1)
  })

  it('build.md grows by at most 6 lines and stays at 350 lines (the stage files\' cap in process-kit-workflow-split)', () => {
    const base = baseText(F.BUILD)
    if (base !== null) expect(lineCount(read(F.BUILD)) - lineCount(base)).toBeLessThanOrEqual(6)
    expect(lineCount(read(F.BUILD))).toBeLessThanOrEqual(350)
    expect(read(F.BUILD)).toContain('`docs/workflow/sessions.md`')
  })

  const row = () => read(F.SETTINGS).split('\n').filter((l) => l.startsWith('| `sessions.mode` |'))
  it('settings.md has one sessions.mode row, with its values, default and pointer, between drift.allow and tokenWeights', () => {
    expect(row()).toHaveLength(1)
    for (const need of ['`single` or `pair`', '`single` when missing', '`docs/workflow/sessions.md`', 'every default ref', 'a branch cannot turn it off', 'never `single`']) expect(row()[0], need).toContain(need)
    const keys = read(F.SETTINGS).split('\n').filter((l) => l.startsWith('| `')).map((l) => (/^\| `([^`]+)` \|/.exec(l) || [])[1])
    expect([keys.at(-1), keys.indexOf('sessions.mode') - keys.indexOf('drift.allow'), keys.length - 1 - keys.indexOf('sessions.mode')]).toEqual(['tokenWeights', 1, 1])
  })

  it('the row\'s values are the reader\'s: single and pair, single when missing, anything else an error; show prints the mode', () => {
    withRepo((dir, settingsOf) => {
      expect(settingsOf({}).settings.sessions).toEqual({ mode: 'single' })
      expect([settingsOf({ sessions: { mode: 'single' } }).ok, settingsOf({ sessions: { mode: 'pair' } }).ok]).toEqual([true, true])
      expect([settingsOf({ sessions: { mode: 'Pair' } }).ok, settingsOf({ sessions: { mode: 1 } }).ok, settingsOf({ sessions: { lead: 'x' } }).ok]).toEqual([false, false, false])
      settingsOf({ layers: ['core', 'guard'], sessions: { mode: 'pair' } })
      const shown = spawnSync('node', [join(SAEN, 'opt-in.mjs'), 'show'], { cwd: dir, encoding: 'utf8' })
      expect(shown.stdout.split('\n')).toContain('sessions.mode: pair')
    })
  })

  it('the settings contract fixture has the row once, with its default, and says 1.8.3 adds it', () => {
    const contract = read(F.CONTRACT)
    expect(contract.split('\n').filter((l) => l.startsWith('| `sessions.mode` |'))).toHaveLength(1)
    expect(joined(contract)).toContain('Kit 1.8.3 adds the row `sessions.mode`: a repo that does not set it reads exactly as on 1.8.2')
    const line = contract.split('\n').find((l) => l.startsWith('| `sessions.mode` |'))
    for (const need of ['`single` or `pair`', 'every default ref', '| `single`;']) expect(line, need).toContain(need)
  })
})

describe('the skills and the template (DW-3, DW-4, DW-5)', () => {
  it('/sl-sync-it\'s pointer command takes the flags sessions.mjs takes; the skill\'s single-mode block is unchanged', () => {
    const phase5 = joined(section(read(F.SYNC), ...S.phase5))
    expect(phase5).toContain('# Active Session — Auto-generated by /sl-sync-it Epic: [N] | Dir: docs/epics/[dir]/ | Branch: [branch] | Synced: [date time] Handoff: docs/epics/[dir]/HANDOFF.md ```')
    expect(usageOf('sessions.mjs')).toContain('pointer --epic <dir> --branch <branch> --handoff <path>')
    expect(phase5).toContain('`node .saen/sessions.mjs pointer --epic <dir> --branch <branch> --handoff docs/epics/<dir>/HANDOFF.md`')
  })

  it('the template keeps its sections, and its Stage line fits the 6-line section limit', () => {
    const where = section(read(F.HANDOFF), ...S.where).split('\n').filter((l) => l.trim() !== '')
    expect(where.length).toBeLessThanOrEqual(6)
    expect(where.filter((l) => l.startsWith('- Stage line'))).toHaveLength(1)
  })
})

describe('the reference and the changelog (DW-5)', () => {
  const ref = () => section(read(F.REFERENCE), ...S.guardRef)
  it('the reference lists the eight new scripts, each in the tree (the batch 2 ones once they are there), and the setting', () => {
    for (const [layer, file] of NEW_SCRIPTS) {
      expect(ref(), file).toContain(`\`.saen/${file}\``)
      if (!SIBLINGS.has(file) || existsSync(join(KIT, layer, '.saen', file))) expect(existsSync(join(KIT, layer, '.saen', file)), `${layer}/${file}`).toBe(true)
    }
    expect(ref()).toContain('`sessions.mode` in `.saen/process.json`')
  })

  it('its command lines are the scripts\' usage lines', () => {
    const block = /```\n(node \.saen\/sessions\.mjs show[\s\S]*?)```/.exec(ref())?.[1] ?? ''
    const lines = block.split('\n').filter(Boolean)
    expect(lines).toHaveLength(9)
    const [sessions, escalate, stage] = [usageOf('sessions.mjs'), usageOf('escalate.mjs'), usageOf('stage.mjs')]
    for (const line of lines.filter((l) => l.startsWith('node .saen/sessions.mjs'))) expect(sessions, line).toContain(line)
    expect(escalate).toContain(lines.find((l) => l.includes('escalate.mjs answer')))
    expect(escalate).toContain('node .saen/escalate.mjs add --epic <folder> --session <id> --stage <stage> --question <text> --option <text>')
    expect(stage).toContain(lines.find((l) => l.startsWith('node .saen/stage.mjs')))
  })

  it('the ask-guard entry is the one `hooks --print` prints, once the watchman rules hold it', () => {
    const entry = JSON.parse(/```json\n([\s\S]*?)```/.exec(ref())?.[1] ?? 'null')
    expect([entry.matcher, entry.hooks[0].timeout, entry.hooks[0].command.includes('.saen/ask-guard.mjs')]).toEqual(['AskUserQuestion', 10, true])
    const printed = hookEntries().PreToolUse.find((e) => e.matcher === 'AskUserQuestion')
    if (printed !== undefined) expect(entry).toEqual(printed)
  })

  it('the set-up steps of the page, the reference and the changelog name every guard script and matcher that `hooks --print` gives a pair', () => {
    const rows = Object.values(hookEntries()).flat().map((e) => [e.matcher, /\.saen\/([a-z-]+-guard)\.mjs/.exec(e.hooks[0].command)?.[1]]).filter(([, script]) => script)
    expect(rows).toHaveLength(6)
    const steps = { sessions: section(read(F.SESSIONS), ...S.on), reference: ref(), changelog: section(read(F.CHANGELOG), ...S.log) }
    for (const [where, text] of Object.entries(steps)) {
      for (const [matcher, script] of rows) {
        expect(joined(text), `${where}: ${script}`).toContain(`${script.replace(/-guard$/, '')} guard`)
        if (/\|[A-Z]/.test(matcher ?? '')) expect(joined(text), `${where}: ${matcher}`).toContain(`\`${matcher}\``)
      }
      for (const event of ['PreToolUse', 'UserPromptSubmit', 'Stop', 'SessionStart']) expect(text, `${where}: ${event}`).toContain(`\`${event}\``)
    }
  })

  it('the changelog has "## 1.8.3" once, directly above "## 1.8.2", with an Adopting list that names the setting and the hook entry', () => {
    const log = read(F.CHANGELOG)
    const heads = log.split('\n').filter((l) => /^## /.test(l))
    expect([heads.filter((h) => h === '## 1.8.3').length, heads.indexOf('## 1.8.3') === heads.indexOf('## 1.8.2') - 1]).toEqual([1, true])
    const notes = joined(section(log, ...S.log))
    for (const [, file] of NEW_SCRIPTS) expect(notes, file).toContain(`\`.saen/${file}\``)
    for (const need of ['`sessions.mode`', '`AskUserQuestion`', '`"sessions": { "mode": "pair" }`', 'Adopting:']) expect(notes, need).toContain(need)
    expect(joined(log.replace('## 1.8.3\n', '## 1.8.4\n'))).not.toContain('## 1.8.3')
  })
})

describe('the changed kit texts keep to 120 columns, and the pages to their sizes (DW-6, DW-7)', () => {
  it('no line of the changed texts is over 120 characters, outside a table and fenced code, except the lines over at the base', () => {
    const long = longLines(texts())
    expect(long, long.join('\n')).toEqual([])
  })

  it('fails on a copy with one long line in each text; passes a long table row, a long code line and 120 two-byte characters', () => {
    for (const file of TEXT_FILES) {
      const long = longLines(texts({ [file]: `${read(file)}\n${'x'.repeat(121)}\n` }))
      expect(long, name(file)).toHaveLength(1)
      expect(long[0]).toContain(name(file))
    }
    const text = read(F.PLAN)
    expect(longLines(texts({ [F.PLAN]: `${text}\n${'x'.repeat(120)}\n| ${'y'.repeat(300)} |\n\`\`\`\n${'z'.repeat(300)}\n\`\`\`\n${'é'.repeat(120)}\n` }))).toEqual([])
    expect(longLines(texts({ [F.PLAN]: `${text}\n${'é'.repeat(121)}\n` }))).toHaveLength(1)
  })

  it('each changed page stays inside its size record\'s margin; sl-sync-it\'s row grows at the merge (named in the story\'s report)', () => {
    const budget = JSON.parse(read(join(REPO, 'tests', 'fixtures', 'kit', 'size-budget.json')))
    const limit = (n, min) => n + Math.max(Math.floor((n * budget.margin.percent) / 100), min)
    const pages = [[F.WORKFLOW, 'core/docs/WORKFLOW.md'], [F.PLAN, 'core/docs/workflow/plan.md'], [F.BUILD, 'core/docs/workflow/build.md'],
      [F.FINISH, 'core/docs/workflow/finish-and-release.md'], [F.SETTINGS, 'core/docs/workflow/settings.md'], [F.HANDOFF, 'core/docs/epics/_handoff-template.md'],
      [F.EPICNEW, 'skills/.claude/skills/sl-epic-new/SKILL.md']]
    const over = []
    for (const [file, key] of pages) {
      const record = budget.files[key].at(-1)
      const [lines, bytes] = [lineCount(read(file)), Buffer.byteLength(read(file))]
      if (lines > limit(record.lines, budget.margin.minLines) || bytes > limit(record.bytes, budget.margin.minBytes)) over.push(`${key}: ${lines} lines, ${bytes} bytes`)
    }
    expect(over, over.join('\n')).toEqual([])
    const sync = read(F.SYNC)
    expect([lineCount(sync) <= 400, Buffer.byteLength(sync) <= 20480]).toEqual([true, true])
  })
})
