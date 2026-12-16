/**
 * process-kit-1-9-0-rules.test.mjs — story 112.14: the docs of kit 1.9.0 say the new rules once.
 *
 * Each Done When item DW-1 to DW-10 is pinned by texts that must (or must not) stand in the named files. The texts are
 * read with line breaks joined to spaces.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { HARD } from '../../kit/guard/.saen/override-first.mjs'
import { SET_KEYS } from '../../src/commands/process.mjs'

const REPO = join(__dirname, '..', '..')
const DOCS = join(REPO, 'kit', 'core', 'docs')
const SKILLS = join(REPO, 'kit', 'skills', '.claude')
const F = {
  WORKFLOW: join(DOCS, 'WORKFLOW.md'),
  PLAN: join(DOCS, 'workflow', 'plan.md'),
  BUILD: join(DOCS, 'workflow', 'build.md'),
  FINISH: join(DOCS, 'workflow', 'finish-and-release.md'),
  SETTINGS: join(DOCS, 'workflow', 'settings.md'),
  SESSIONS: join(DOCS, 'workflow', 'sessions.md'),
  CONSTITUTION: join(DOCS, 'process', 'CONSTITUTION-CORE.md'),
  STORY: join(DOCS, 'epics', '_story-template.md'),
  MERGER: join(SKILLS, 'agents', 'sl-merger.md'),
  FAST: join(SKILLS, 'skills', 'sl-fast-checks', 'SKILL.md'),
  EPICNEW: join(SKILLS, 'skills', 'sl-epic-new', 'SKILL.md'),
  REFERENCE: join(REPO, 'docs', 'reference.md'),
  CHANGELOG: join(REPO, 'CHANGELOG.md'),
}
const raw = (file) => readFileSync(file, 'utf8')
const text = (file) => raw(file).split('\n').map((l) => l.trim()).join(' ').replace(/ {2,}/g, ' ')
const has = (file, words) => {
  for (const w of words) expect(text(file), w).toContain(w)
}
const lines = (file) => raw(file).split('\n').length - 1
/** The files that hold `words`. */
const where = (words) => Object.entries(F).filter(([k, f]) => k !== 'CHANGELOG' && text(f).includes(words)).map(([k]) => k)

describe('112.14: the kit 1.9.0 rules', () => {
  it('DW-1: the batch rule stands in build.md and the others point there', () => {
    has(F.BUILD, ['Never the full browser run at a batch', '`batchWorkers` shards (a top-level key; 6 when not set)',
      'a `planned time` line prints first', '`commands.keyChecks`; the rest is written as OWED',
      "the PR's one full run must cover it"])
    expect(where('`batchWorkers` shards')).toEqual(['BUILD'])
    for (const file of [F.WORKFLOW, F.CONSTITUTION, F.MERGER, F.FAST]) has(file, ['"Batch gate"'])
  })

  it('DW-2: three approvals in plan.md, and no new yes for a changed mockup', () => {
    has(F.PLAN, ['**Three approvals, no more.**', 'needs no new yes', '"Mockups changed after approval"',
      "a line of the brief's `In scope` or `Out of scope`"])
    for (const file of [F.PLAN, F.REFERENCE]) {
      expect(text(file)).not.toContain('a brief changed since refuses until the plan is approved again.')
      expect(text(file)).not.toContain('refuses the build until the owner approves the plan again and the line is written anew')
      expect(text(file)).not.toContain('or the plan approval is void')
    }
  })

  it('DW-3: reference.md lists every refusal no override passes, and the interpreter catch', () => {
    for (const one of HARD) has(F.REFERENCE, [`- ${one.rule}`])
    has(F.REFERENCE, ['3 to 1000 characters', '**Interpreter text** (kit 1.9.0).', 'It does not catch a script file',
      "quotes the owner's own words", 'stop-server.mjs', '<repo id>.v19.jsonl', 'not tied to an epic',
      'sync the lock in the integration worktree'])
  })

  it('DW-4: sessions.md has the owner-away rule, the slow check, the reminder and attention', () => {
    has(F.SESSIONS, ['tell the owner in your next message', 'never set `SAEN_GUARD_OVERRIDE` for the owner',
      'The phone push comes in 1.9.1', 'used the approved verdict of', 'statusline-context.mjs --quiet',
      'node .saen/hooks.mjs add', 'Only the watchman closes one', '-status.md', '`agent-idle`', '`lease-overtime`',
      '`queue-idle`', '`stray-server`', '`builder-heavy`'])
  })

  it('DW-5: settings.md has the new keys, the set keys and the test database contract', () => {
    for (const key of SET_KEYS) has(F.SETTINGS, [`\`${key}\``])
    has(F.SETTINGS, ['`commands.ruleUnits`', '`riskyPaths`', 'only the lead reads it', '1.8.x ignores',
      '`batchWorkers` | optional: 1 to 64', '`alerts.ownerPush`', 'read from 1.9.1', '`settingsSilenced["broker.commands"]`',
      'Turn `watchman.enabled` on', '`commands.storyDbUp`', '`commands.storyDbDown`', '`SAEN_TEST_DB`', 'test-db.mjs run',
      'drops the shared database', '`$SAEN_FILES`'])
  })

  it('DW-6: finish-and-release.md has the full-run plan and the speed table', () => {
    has(F.FINISH, ['gate-list.mjs', 'full-check.mjs plan', 'preflight', 'runs first, as the smoke part',
      'at least `fullCheck.minShards`', '`--again "<reason>"`', 'full-run starts per green',
      'minutes queued with 8+ CPUs idle', 'building stopped by a guard', 'token-collect.mjs',
      'broker event log', 'batch-check records', '`--split <story list>`'])
  })

  it('DW-7: build.md has the return block, the run bounds, the merger scripts, the review and Changed test', () => {
    has(F.BUILD, ['return block', 'nobody reads a log', '`--why "<text>"`', '`--for <minutes>`',
      'the lead runs none by hand', 'sonnet + opus review', 'item with no quoted lines is a listed path'])
    for (const script of ['builder-return.mjs check', 'screen-collision.mjs none', 'rule-units.mjs units',
      'rule-units.mjs no-save', 'merge-check.mjs readers', '`clear`']) has(F.BUILD, [script])
  })

  it('DW-8: plan.md and the story template have the Screens line and the tasks', () => {
    has(F.PLAN, ['**Screens**:', 'screen-collision.mjs screens', '--screens', 'One builder works a story'])
    has(F.STORY, ['**Screens**: none | /route', '## Tasks', '- **T1** <title> (~<m> min). Files:', 'Meets: DW-1',
      'sonnet | opus | sonnet + opus review (<reason>)', 'One builder works the tasks in order'])
  })

  it('DW-9: the merger holds the six scripts and the run-ledger finish in one block', () => {
    const block = /```\n([\s\S]*?)```/.exec(raw(F.MERGER).replace(/^ {2}/gm, ''))[1]
    const order = ['builder-return.mjs check', 'screen-collision.mjs none', 'rule-units.mjs units',
      'rule-units.mjs no-save', 'git merge --no-ff', 'merge-check.mjs readers', 'merge-check.mjs clear',
      'run-ledger.mjs finish']
    expect(order.map((one) => block.indexOf(one))).toEqual(order.map((one) => block.indexOf(one)).sort((a, b) => a - b))
    expect(order.filter((one) => !block.includes(one))).toEqual([])
    has(F.FAST, ['**Gate lanes (a repo change, not the kit\'s).**', 'one check per shard'])
    has(F.EPICNEW, ['**Screens**:', '- Screens:'])
  })

  it('DW-10: the CHANGELOG entry for 1.9.0', () => {
    const entry = raw(F.CHANGELOG).split('## 1.9.0\n')[1].split('## 1.8.7')[0]
    for (const words of ['Check records', 'Watchman', 'Full run', 'Merge readers', 'Test database', 'Kit lock',
      'speed table', '### Moved to later versions', 'roadmap']) expect(entry).toContain(words)
    expect(entry.split('\n').filter((l) => l.length > 120)).toEqual([])
  })

  it('DW-11: fitting build.md in its cap drops no rule: the batch order, and step 6 starting with its condition', () => {
    has(F.BUILD, ['Batches run one after another: the next batch starts from the merged result of the one before.',
      'Two groups of stories that could run at the same time are one batch, not two parallel batches.'])
    expect(raw(F.BUILD).split('\n').filter((l) => l.startsWith('Where `optIn.runLedger` is on: The batch notes'))).toHaveLength(1)
  })

  it('DW-11: the stage files stay within their caps', () => {
    // The size records the merger adds: build.md, finish-and-release.md, plan.md, settings.md and the skills.
    for (const file of [F.BUILD, F.FINISH, F.PLAN, F.SETTINGS, F.SESSIONS]) {
      expect(lines(file), file).toBeLessThanOrEqual(350)
      expect(Buffer.byteLength(raw(file)), file).toBeLessThanOrEqual(30720)
    }
    expect(lines(F.EPICNEW)).toBeLessThanOrEqual(508)
  })
})
