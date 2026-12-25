/**
 * process-kit-docs-1-9-8.test.mjs — the docs and skills state the 1.9.8 rules (story 119.13).
 *
 * Each page holds the new sentences and no longer holds the old ones. Spaces are collapsed, so a re-wrap is no change.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const KIT = fileURLToPath(new URL('../../kit/', import.meta.url))
const text = (path) => readFileSync(join(KIT, path), 'utf8').split(/\s+/).join(' ')

const WORKFLOW = 'core/docs/WORKFLOW.md'
const PLAN = 'core/docs/workflow/plan.md'
const FINISH = 'core/docs/workflow/finish-and-release.md'
const BUILD = 'core/docs/workflow/build.md'
const DRIVE = 'core/docs/workflow/drive.md'
const TEMPLATE = 'core/docs/epics/_story-template.md'
const EPIC_NEW = 'skills/.claude/skills/sl-epic-new/SKILL.md'
const FINAL_CHECK = 'skills/.claude/skills/sl-final-PR-check/SKILL.md'
const SL_DRIVE = 'skills/.claude/skills/sl-drive/SKILL.md'
const CONSTITUTION = 'core/docs/process/CONSTITUTION-CORE.md'
const RULES = 'core/docs/process/RULES.md'
const BLUEPRINT = 'core/docs/epics/EPIC-BLUEPRINT.md'
const BATCHES = 'core/docs/epics/_batches-template.md'
const ORDER = 'core/docs/workflow/recipes/review-order.md'
const FAST = 'skills/.claude/skills/sl-fast-checks/SKILL.md'
const REVIEWER = 'skills/.claude/agents/sl-reviewer.md'
const PR_TEMPLATE = 'core/docs/epics/_pr-template.md'
const BUILDER = 'skills/.claude/agents/sl-builder.md'
const QUALITY = 'skills/.claude/skills/sl-quality/SKILL.md'
const SYNC = 'checkpoint/.claude/skills/sl-sync-it/SKILL.md'
const BUG = 'core/docs/workflow/bug-path.md'

/** [Done When id, page, sentences it holds, sentences it no longer holds] */
const PAGES = [
  [
    'DW-1', WORKFLOW,
    [
      "one fresh **Fable** agent attacks every epic's whole plan once",
      'it is the plan review',
      "a risky story's break-it list names their ids",
      "then the batch check on the final commit and the walk of the touched screens",
      'The full run, full browser walk, journeys and phone runs run once per release (§ 4).',
    ],
    ["(the design attack's list above)"],
  ],
  [
    'DW-2', PLAN,
    [
      '**The design attack is the plan review**',
      '**The tight-spec bar** (`plan-spec.mjs`',
      'a story added with a `**Fixes batch check**` line;',
      'design changes after a design attack;',
      'plan hash',
    ],
    ['No plan review is a step of § 1', 'a Done When clarified or made stricter'],
  ],
  [
    'DW-3', FINISH,
    [
      "the batch check and the release entries, on that exact commit, in place of the full run",
      'only the screens the epic touched',
      'docs/releases/checks/',
      'release-checks.mjs start --version <v>',
      'review-record.mjs start --kind release',
      'writes the release-run record',
      '`close --version <v>`',
      'mainRun',
    ],
    ['- the full run, once, on that exact commit', 'One full run per epic'],
  ],
  [
    'DW-4', BUILD,
    ['No Bash text writes `.saen/**` (`guard.editToolOnly`) in a story worktree', 'naming the owner takes a quote, used once'],
    ['one full run, walk', 'the fail-before run and the full run come once, at the end'],
  ],
  [
    'DW-4', DRIVE,
    ['the phase `touched` (`touched:1`)', 'the phase `register` (`drive-register.mjs register`'],
    ['Then the one full run (`full-check.mjs start`, then `wait`), started only when'],
  ],
  [
    'DW-5', TEMPLATE,
    [
      'Required. One builder works the tasks in order',
      '`(test: <path>)`, `(screenshot: <path>)`, `(log line: <text>)`',
      'the full run passes at release',
      'a `## Files` path matches `riskyPaths`',
      '- [ ] **B-1**',
      'starts `Merger:`',
      '**Final gate:**',
    ],
    ['and the full run passes on the final commit'],
  ],
  [
    'DW-6', EPIC_NEW,
    [
      '**Design attack**, one per epic: it is the plan review.',
      'tight-spec bar',
      'release-checks.mjs add',
      'every agent brief also carries one `Stage: <stage>` line',
    ],
    ['No plan review is a step of it', 'other risky stories get none'],
  ],
  [
    'DW-6', FINAL_CHECK,
    ['before the batch check', "the full run is the release's", 'a missing final check is expected here'],
    ['before the one full check,', 'a missing full run is expected here'],
  ],
  [
    'DW-6', SL_DRIVE,
    ['the batch check (the driver\'s `touched` phase; no full run on an epic)', '(`register`)'],
    ['the units; one full check; the walk'],
  ],
  [
    'R28', CONSTITUTION,
    ['the batch check on the final commit and the release entries', 'an epic under the 1.9.7 rules runs one full run'],
    ['the fail-before run and one full run on the final commit'],
  ],
  [
    'R28', RULES,
    ['then the batch check and release entries come once, before the PR', "(1.9.7: the PR's)"],
    ['then one full run on the final commit come once'],
  ],
  [
    'R28', BLUEPRINT,
    [
      "the batch check on the final commit and the release entries; the full run is the release's (1.9.7: the PR's)",
      '(1.9.7: the PR waits for one full run on the final commit)',
    ],
    ['the fail-before run and one full run on the final commit', 'the fail-before run and the one full run'],
  ],
  [
    'R28', BATCHES,
    [
      "the release entries; the full run is the release's (an epic under the 1.9.7 rules",
      'The full run, full browser walk, journeys and phone runs run once per release',
    ],
    ['one full run on the final commit, and a fix pass', 're-run; then the one full run', 'A later release re-runs'],
  ],
  [
    'R28', ORDER,
    ['the batch check on the final commit and the release entries; the walk', 'an epic under the 1.9.7 rules'],
    ['one full check; the walk'],
  ],
  [
    'R28', FAST,
    [
      'then the batch check on the final commit and the release entries, not a full run',
      '**Release:** the full run, full browser walk, journeys and phone runs run once per release',
      'The full chain still runs once per release (1.9.7: once per epic)',
    ],
    ['then one full run on the final commit', 'Later re-vendor or release', 'still runs once per epic:'],
  ],
  [
    'R28', REVIEWER,
    ['You run before the batch check (under the 1.9.7 rules: the one full check)'],
    ['You run before the one full check'],
  ],
  [
    'R28', PR_TEMPLATE,
    ['The batch check is green on the final commit and the release entries cover the change'],
    ['- [ ] `commands.verifyPr` passed on the final commit'],
  ],
  ['R28', BUILD, ['(fail-before: epic end; full run: release, 1.9.7: epic end)'], ['full runs come at the end']],
  [
    'R28', BUILDER,
    ['the full run once per release (under the 1.9.7 rules, at the end of the epic)'],
    ['the fail-before run and the full run happen once'],
  ],
  [
    'R28', QUALITY,
    ['| **Release run** | long, once per release | The full run (`commands.verifyPr`), once per release'],
    ['| **Release run** | long, once per epic |'],
  ],
  [
    'R28', SYNC,
    ['the batch check (`node .saen/batch-check.mjs`) and the release entries before a PR'],
    ['- `commands.verifyPr` from `.saen/process.json` before a push or a PR'],
  ],
  [
    'R28', BLUEPRINT,
    ['it names `commands.verifyCommit` rather than any fixed command'],
    ['`commands.verifyCommit` and `commands.verifyPr` rather than'],
  ],
  [
    'R28', FAST,
    [
      'the unit tests again, then the batch check on the final commit',
      'after the release run and its fixes (under the 1.9.7 rules: after the final full run and the fix pass)',
    ],
    ['at the end:** after the full run and the fix pass', 'the unit tests again, then `node .saen/rerun.mjs'],
  ],
  ['R28', BUG, ['(the lane goes to `main` and is released on its own)'], []],
]

describe('the docs state the 1.9.8 rules', () => {
  it.each(PAGES)('%s: %s holds the new sentences and none of the old', (_id, path, holds, gone) => {
    const page = text(path)
    expect(holds.filter((sentence) => !page.includes(sentence))).toEqual([])
    expect(gone.filter((sentence) => page.includes(sentence))).toEqual([])
  })
})
