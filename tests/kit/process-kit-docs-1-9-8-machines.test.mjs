/**
 * process-kit-docs-1-9-8-machines.test.mjs — the second-machine page, the one re-review and `'{file}'` (story 119.21).
 *
 * Each page holds the new sentences and no longer holds the old ones. Spaces are collapsed, so a re-wrap is no change.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const KIT = fileURLToPath(new URL('../../kit/', import.meta.url))
const raw = (path) => readFileSync(join(KIT, path), 'utf8')
const flat = (text) => text.split(/\s+/).join(' ')
const text = (path) => flat(raw(path))

const PAGE = 'core/docs/workflow/two-machines.md'
const SETTINGS = 'core/docs/workflow/settings.md'
const SESSIONS = 'core/docs/workflow/sessions.md'
const FINISH = 'core/docs/workflow/finish-and-release.md'
const BUILD = 'core/docs/workflow/build.md'
const WORKFLOW = 'core/docs/WORKFLOW.md'
const BATCHES = 'core/docs/epics/_batches-template.md'
const FINAL_CHECK = 'skills/.claude/skills/sl-final-PR-check/SKILL.md'
const FAST = 'skills/.claude/skills/sl-fast-checks/SKILL.md'
const PR_REVIEW = 'skills/.claude/skills/sl-pr-review/SKILL.md'

/** DW-1: what the page says, each a sentence or a command. */
const SAYS = [
  'A new worktree runs `node .saen/worktree-setup.mjs run` first',
  '`tools: node <version> (<path>), python <version> (<path>)`',
  '`checks.worktreeReady: true` refuses a check in a worktree not set up',
  'Set it only after every linked worktree has run the setup once',
  '`tools.python`',
  '`.saen/skips-by-platform.json`',
  '`known` failures',
  '`no map on this machine`',
  'On an epic built on a Mac, a Linux-only test runs nowhere before the release run; the release run on Linux is its first run.',
  '`commands.stackFresh`',
  'not started again for 30 minutes',
  "`node .saen/broker.mjs run --needs stack --what 'hand test <name>' -- <command>`",
  'Keep a label free of parentheses', // F-L1: a 1.9.7 broker on the same machine does not count a lease whose label has one
  'its stack is reset when the lease ends',
  '`node .saen/hooks.mjs add` on that machine',
  '`watchman: alive: ...`',
  "The watchman's repos list and its `last-pass` file can be written by any process of the user, so the notice and the alive line are information, not proof.",
  '`node .saen/approvals-carry.mjs write --epic <folder>`',
  "On the machine that holds the owner's session log",
  '`node .saen/approvals-carry.mjs accept --epic <folder>`',
  'the owner types in a terminal outside Claude',
  "In zsh, quote `{file}` as `'{file}'` and quote a glob given as an argument, as `'--include=*.json'`.",
]

/** DW-3: [page, old phrase (gone), new phrase (there)]. */
const PHRASES = [
  [WORKFLOW, '; no re-review)', 're-reviewed only per finish-and-release.md)'],
  [FINISH, 'Nothing is re-reviewed or re-walked.', 'Nothing is re-walked, and nothing is re-reviewed except as "The one re-review" says.'],
  [BUILD, 'only, before READY; Sonnet fixes each finding once; nothing is re-reviewed.', 'only, before READY; Sonnet fixes each finding once; nothing is re-reviewed (the one exception: finish-and-release.md, "The one re-review").'],
  [BUILD, 'with no re-review (§ 3), and', 'with no re-review (§ 3; the one exception: finish-and-release.md, "The one re-review"), and'],
  [BATCHES, 'with no re-review, and the unit tests', 'with no re-review (except "The one re-review" of finish-and-release.md), and the unit tests'],
  [FINAL_CHECK, '`review-record.mjs fixed`, with no re-review, and', '`review-record.mjs fixed`, with no re-review (except "The one re-review" of finish-and-release.md), and'],
  [FINAL_CHECK, 'the fixes are not re-reviewed;', 'the fixes are not re-reviewed, except "The one re-review" (finish-and-release.md);'],
  [FINAL_CHECK, 'After a fix: no re-review;', 'After a fix: no re-review, except "The one re-review" (finish-and-release.md);'],
  [FAST, 'fix touches); no re-review.', 'fix touches); no re-review, except "The one re-review" (finish-and-release.md).'],
  [PR_REVIEW, 'built once, with no re-review (', 'built once, with no re-review except "The one re-review" of finish-and-release.md ('],
]

const markdown = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? markdown(join(dir, e.name)) : e.name.endsWith('.md') ? [join(dir, e.name)] : []))

describe('the second-machine page', () => {
  it('DW-1: two-machines.md says each thing, in at most 350 lines', () => {
    const page = text(PAGE)
    expect(SAYS.filter((s) => !page.includes(s))).toEqual([])
    expect(raw(PAGE).split('\n').length - 1).toBeLessThanOrEqual(350)
  })

  it('DW-2: settings.md has a one-line row for each key, pointing at the page; sessions.md names the notice', () => {
    const rows = raw(SETTINGS).split('\n')
    for (const key of ['commands.stackFresh', '.saen/skips-by-platform.json', 'checks.worktreeReady', 'tools.python']) {
      const found = rows.filter((l) => l.startsWith(`| \`${key}\` |`))
      expect(found, key).toHaveLength(1)
      expect(found[0], key).toContain('`docs/workflow/two-machines.md`')
    }
    expect(text(SESSIONS)).toContain('a `SessionStart` notice (matcher `startup|resume`) that says when a session is opened where the kit is not loaded')
  })
})

describe('the one re-review', () => {
  it('DW-3: finish-and-release.md has the section, with the rule', () => {
    const page = raw(FINISH)
    const at = page.indexOf('\n### The one re-review\n')
    expect(at).toBeGreaterThan(-1)
    const section = flat(page.slice(at, page.indexOf('\n### ', at + 1)))
    for (const say of [
      'Under the 1.9.8 rules', 'final or security review', 'untrusted-input paths', '`riskyPaths["untrusted input"]`',
      'Risk line names untrusted input', 'one `fix-review` of only those lines', '`sl-reviewer` on Fable', '`Stage: fix-review`',
      'fixed once and not reviewed again', 'The PR and each push of the integration branch are refused until then', '`re-review: off`',
    ]) expect(section, say).toContain(say)
  })

  it.each(PHRASES)('DW-3: %s no longer says %j', (page, gone, there) => {
    expect(text(page)).not.toContain(gone)
    expect(text(page)).toContain(there)
  })
})

describe("the '{file}' examples", () => {
  it('DW-5: no fail-before command in the kit docs and skills holds an unquoted {file}', () => {
    const unquoted = markdown(KIT).flatMap((path) => {
      const found = flat(readFileSync(path, 'utf8')).match(/fail-before\.mjs run[^`]*/g) ?? []
      return found.filter((command) => /(?<!')\{file\}(?!')/.test(command)).map((command) => `${relative(KIT, path)}: ${command}`)
    })
    expect(unquoted).toEqual([])
  })
})
