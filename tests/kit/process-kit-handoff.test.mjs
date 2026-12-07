/**
 * process-kit-handoff.test.mjs — the handoff template and /sl-sync-it's handoff and clear-point steps (story 101.17).
 *
 * It pins the template's sections, the skill's steps and the two lines the owner approved, word for word.
 */
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const KIT = fileURLToPath(new URL('../../kit/', import.meta.url))
const TEMPLATE = join(KIT, 'core', 'docs', 'epics', '_handoff-template.md')
const SKILL = join(KIT, 'checkpoint', '.claude', 'skills', 'sl-sync-it', 'SKILL.md')
const WORKFLOW = join(KIT, 'core', 'docs', 'WORKFLOW.md')

const SAFE =
  'Safe to clear: the handoff is in docs/epics/<epic>/HANDOFF.md. Run /clear, then start the new session with: read HANDOFF.md, STATUS.md and BATCHES.md before anything else.'
const NOT_SAFE = 'Not safe to clear: <what is running>. Compact instead.'
const SECTIONS = [
  'Where we are',
  'Running now',
  'Done and verified',
  'In progress',
  'Next steps',
  'Open decisions',
  'Settled facts',
  'Untested',
  'Resume commands',
]

const text = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : '')
/** The text of one `## ` section, up to the next heading that starts with `stop`. */
function section(all, heading, stop = '\n## ') {
  const start = all.indexOf(`\n## ${heading}\n`)
  if (start < 0) return ''
  const next = all.indexOf(stop, start + 1)
  return all.slice(start, next < 0 ? undefined : next)
}
/** Lines joined, without quote marks, so a sentence wrapped over lines still matches. */
const flat = (s) => s.replace(/\n> ?/g, '\n').replace(/\s*\n\s*/g, ' ')
/** A phase of the skill: its sections hold `## ` lines inside code blocks, so a phase ends at the next phase. */
const phase = (heading) => section(text(SKILL), heading, '\n## Phase')

describe('the handoff template (DW-1)', () => {
  it('exists in the core layer', () => {
    expect(existsSync(TEMPLATE)).toBe(true)
  })

  it('has exactly these sections, in this order, and none for opinions or a narrative', () => {
    const headings = [...text(TEMPLATE).matchAll(/^## (.+)$/gm)].map((m) => m[1])
    expect(headings).toEqual(SECTIONS)
    for (const h of headings) expect(h).not.toMatch(/opinion|narrative|story so far|thoughts|notes/i)
  })

  it('keeps each section to a few lines', () => {
    const all = text(TEMPLATE)
    for (const heading of SECTIONS) {
      const body = section(all, heading).split('\n').slice(2).filter((l) => l.trim() !== '')
      expect(body.length, heading).toBeGreaterThan(0)
      expect(body.length, heading).toBeLessThanOrEqual(6)
    }
  })

  it('asks for the ids and evidence the next session needs', () => {
    const all = text(TEMPLATE)
    const where = section(all, 'Where we are')
    for (const word of ['Epic', 'Batch', 'Stage', 'Branch', 'Commit']) expect(where).toContain(word)
    expect(section(all, 'Done and verified')).toMatch(/commit id\].*`\[command\]` → \[its result, quoted\]/)
    expect(section(all, 'Running now')).toContain('- none')
    expect(section(all, 'Resume commands')).toContain('```bash')
  })

  it('says facts only, "untested" for the rest, and that a repo without the checkpoint layer fills it by hand (R12)', () => {
    const intro = flat(text(TEMPLATE).split('\n## ')[0])
    expect(intro).toContain('Facts only, each checked in this run')
    expect(intro).toContain('is written as "untested"')
    expect(intro).toContain('No opinions, no narrative')
    expect(intro).toContain('without that layer the coordinator fills it by hand, from this template, at each clear point')
  })

  it('is the file WORKFLOW.md names for the hand-written handoff', () => {
    expect(text(WORKFLOW)).toContain('by\n  hand from `docs/epics/_handoff-template.md`')
  })
})

describe('/sl-sync-it writes the handoff (DW-2, DW-4)', () => {
  const skill = () => text(SKILL)

  it('runs Phase 5B between 5 and 6', () => {
    expect(skill()).toContain('**Every run MUST execute Phases 0 → 1 → 2 → 2B → 3 → 4 → 5 → 5B → 6, in order. Never stop early.**')
    const order = ['## Phase 5: Write the checkpoint', '## Phase 5B: Clear point', '## Phase 6: Report'].map((h) => skill().indexOf(h))
    expect(order.every((i) => i >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })

  it('reads HANDOFF.md first on resume (Phase 0)', () => {
    const phase0 = flat(phase('Phase 0: Resume check (preamble only; does NOT replace Phases 1-6)'))
    expect(phase0).toContain("Read the epic's `HANDOFF.md` its `Handoff:` line names **first**, then the epic's `STATUS.md` and `BATCHES.md`")
  })

  it('points SESSION-ACTIVE.md at the handoff and writes HANDOFF.md from the template, last', () => {
    const phase5 = flat(phase('Phase 5: Write the checkpoint'))
    expect(phase5).toContain('Write or update FOUR files, in this order: the handoff is written last')
    expect(phase5).toContain('Handoff: docs/epics/[dir]/HANDOFF.md')
    expect(phase5).toContain("**File 4: `docs/epics/<epic-dir>/HANDOFF.md`**, the handoff (always overwrite, whole).")
    expect(phase5).toContain('Write it from `docs/epics/_handoff-template.md`')
  })

  it('never writes an unchecked fact, marks the rest "untested", and keeps "Running now" current', () => {
    const phase5 = flat(phase('Phase 5: Write the checkpoint'))
    expect(phase5).toContain('Never write a fact into `HANDOFF.md` that you have not checked in this run')
    expect(phase5).toContain('read each commit id with git')
    expect(phase5).toContain('quote each test or check result from its output in this run')
    expect(phase5).toContain('Mark anything else "untested"')
    expect(phase5).toContain('Keep the template\'s "Running now" list current: one line for each background agent, background shell, check run and local stack still running, with its id and what it is for.')
  })
})

describe('/sl-sync-it at a clear point (DW-3)', () => {
  const phase5b = () => flat(phase('Phase 5B: Clear point'))

  it('names the four clear points of WORKFLOW.md', () => {
    const points = 'after the owner approves the plan, after each batch merge, after the release run\'s fixes are checked, and after a release report'
    expect(flat(text(WORKFLOW))).toContain(`The coordinator has four: ${points}.`)
    expect(phase5b()).toContain(`The coordinator has four clear points (\`docs/WORKFLOW.md\`, "Sessions"): ${points}.`)
  })

  it('prints the approved lines word for word', () => {
    expect(phase5b()).toContain(`Nothing is running: \`${SAFE}\``)
    expect(phase5b()).toContain(`Anything is running, or you cannot tell: \`${NOT_SAFE}\``)
  })

  it('checks the Running now list and the run records, with session-guard.mjs status where it is present', () => {
    expect(phase5b()).toContain('`node .saen/session-guard.mjs status`')
    expect(phase5b()).toContain('`node .saen/run-ledger.mjs report`')
    expect(phase5b()).toContain('`node .saen/full-check.mjs status` (exit 4 is running)')
    expect(phase5b()).toContain('Never suggest `/clear` in the middle of a batch')
  })

  it('ends the report with the clear-point line', () => {
    expect(flat(text(SKILL))).toContain('End with the Phase 5B line when this run is at a clear point; otherwise end with: **"Checkpoint saved. Handoff written."**')
    expect(text(SKILL)).not.toContain('Safe to end session')
  })
})
