import {
  copyFileSync,
  mkdirSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import {
  KIT_A,
  LOCK,
  PROCESS_JSON,
  copyKit,
  deleteKey,
  makeRepo,
  read,
  rewriteConfig,
  scratch,
} from './helpers.mjs'

// Story 97.3 — the data tables of tests/cli/process-command.test.mjs, kept here so
// the test file stays short.

/** DW-10: kits and repos that sync must refuse with exit 2 (a broken kit), naming the reason. */
export const brokenKitCases = [
  {
    name: 'a path with ..',
    setup: () => ({ repo: makeRepo(['core']), kit: copyKit(KIT_A, (k) => k.layers.core.files.push('../escape.md')) }),
    reason: /\.\.\/escape\.md/,
  },
  {
    name: 'an absolute path',
    setup: () => ({ repo: makeRepo(['core']), kit: copyKit(KIT_A, (k) => k.layers.core.files.push('/etc/passwd')) }),
    reason: /\/etc\/passwd/,
  },
  {
    name: 'an unsafe retired path',
    setup: () => ({ repo: makeRepo(['core']), kit: copyKit(KIT_A, (k) => k.retired.push('docs/../../outside.md')) }),
    reason: /outside\.md/,
  },
  {
    name: 'schemaVersion 2',
    setup: () => ({ repo: makeRepo(['core']), kit: copyKit(KIT_A, (k) => (k.schemaVersion = 2)) }),
    reason: /schemaVersion/,
  },
  {
    name: 'a --kit folder without kit.json',
    setup: () => ({ repo: makeRepo(['core']), kit: scratch('saenlabs-kit-empty-kit-') }),
    reason: /kit\.json/,
  },
  {
    name: 'a layer that kit.json does not have',
    setup: () => ({ repo: makeRepo(['core', 'nonexistent']), kit: KIT_A }),
    reason: /nonexistent/,
  },
  {
    name: 'a layer named like a property every object has',
    setup: () => ({ repo: makeRepo(['core', 'constructor']), kit: KIT_A }),
    reason: /constructor/,
  },
  {
    name: 'a listed file that is missing from the kit folder',
    setup: () => {
      const kit = copyKit(KIT_A, () => {})
      unlinkSync(join(kit, 'core/docs/WORKFLOW.md'))
      return { repo: makeRepo(['core']), kit }
    },
    reason: /core\/docs\/WORKFLOW\.md/,
  },
]

/** DW-13: each mutation is applied to a repo synced from kit A (layers core + checkpoint). */
export const agreementScenarios = [
  { name: 'green', mutate: () => {} },
  {
    name: 'a one-byte edit',
    mutate: (repo) => writeFileSync(join(repo, 'docs/WORKFLOW.md'), `${read(repo, 'docs/WORKFLOW.md')}x`),
  },
  { name: 'a deleted file', mutate: (repo) => unlinkSync(join(repo, '.claude/skills/old-sync-it/SKILL.md')) },
  {
    name: 'a case mismatch',
    mutate: (repo) => renameSync(join(repo, 'docs/WORKFLOW.md'), join(repo, 'docs/workflow.md')),
  },
  {
    name: 'a case mismatch in a folder name',
    mutate: (repo) => renameSync(join(repo, '.claude/skills/old-sync-it'), join(repo, '.claude/skills/Old-Sync-It')),
  },
  ...[
    'schemaVersion',
    'layers',
    'integrationBranch',
    'worktreeRoot',
    'commands.verifyCommit',
    'commands.verifyPr',
    'productRules',
  ].map((key) => ({ name: `a missing key ${key}`, mutate: (repo) => rewriteConfig(repo, (c) => deleteKey(c, key)) })),
  { name: 'a schemaVersion of 2', mutate: (repo) => rewriteConfig(repo, (c) => (c.schemaVersion = 2)) },
  { name: 'a schemaVersion of "1"', mutate: (repo) => rewriteConfig(repo, (c) => (c.schemaVersion = '1')) },
  {
    name: 'a layers mismatch',
    mutate: (repo) => rewriteConfig(repo, (c) => (c.layers = ['core', 'checkpoint', 'extra'])),
  },
  { name: 'a missing .saen/process.json', mutate: (repo) => unlinkSync(join(repo, PROCESS_JSON)) },
  { name: 'a missing lock', mutate: (repo) => unlinkSync(join(repo, LOCK)) },
  { name: 'an unreadable lock', mutate: (repo) => writeFileSync(join(repo, LOCK), '{ not json') },
  {
    name: "a folder at the lock's path",
    mutate: (repo) => {
      unlinkSync(join(repo, LOCK))
      mkdirSync(join(repo, LOCK))
    },
  },
  ...[PROCESS_JSON, LOCK].flatMap((rel) => [
    {
      // the bytes are the repo's own; the link is what is refused
      name: `${rel} as a symbolic link to a copy of itself outside the repo`,
      mutate: (repo) => {
        const outside = scratch('saenlabs-kit-outside-')
        copyFileSync(join(repo, rel), join(outside, 'copy.json'))
        unlinkSync(join(repo, rel))
        symlinkSync(join(outside, 'copy.json'), join(repo, rel))
      },
    },
    {
      name: `${rel} as a symbolic link to a file that does not exist`,
      mutate: (repo) => {
        unlinkSync(join(repo, rel))
        symlinkSync(join(scratch('saenlabs-kit-outside-'), 'gone.json'), join(repo, rel))
      },
    },
  ]),
  {
    name: 'the .saen folder as a symbolic link to a copy of it outside the repo',
    mutate: (repo) => {
      const outside = join(scratch('saenlabs-kit-outside-'), 'saen')
      renameSync(join(repo, '.saen'), outside)
      symlinkSync(outside, join(repo, '.saen'))
    },
  },
  { name: 'an unreadable .saen/process.json', mutate: (repo) => writeFileSync(join(repo, PROCESS_JSON), '{ not json') },
  { name: '.saen/process.json holding null', mutate: (repo) => writeFileSync(join(repo, PROCESS_JSON), 'null\n') },
  { name: '.saen/process.json holding []', mutate: (repo) => writeFileSync(join(repo, PROCESS_JSON), '[]\n') },
  { name: '.saen/process.json holding "x"', mutate: (repo) => writeFileSync(join(repo, PROCESS_JSON), '"x"\n') },
  {
    // final-gate run 4: the script holds no kit, yet a locked path the repo now excludes fails it too
    name: 'an exclude entry added for a locked path, with no sync since',
    mutate: (repo) =>
      rewriteConfig(repo, (c) => c.exclude.push({ path: 'docs/WORKFLOW.md', reason: 'this repo keeps its own' })),
  },
  {
    name: 'an exclude entry with no reason',
    mutate: (repo) => rewriteConfig(repo, (c) => (c.exclude = [{ path: 'docs/WORKFLOW.md' }])),
  },
  {
    name: 'a locked file replaced by a symbolic link to identical bytes',
    mutate: (repo) => {
      const outside = scratch('saenlabs-kit-outside-')
      copyFileSync(join(repo, 'docs/WORKFLOW.md'), join(outside, 'WORKFLOW.md'))
      unlinkSync(join(repo, 'docs/WORKFLOW.md'))
      symlinkSync(join(outside, 'WORKFLOW.md'), join(repo, 'docs/WORKFLOW.md'))
    },
  },
  {
    name: 'a locked file under a folder that is a symbolic link',
    mutate: (repo) => {
      const outside = scratch('saenlabs-kit-outside-')
      renameSync(join(repo, 'docs/epics'), join(outside, 'epics'))
      symlinkSync(join(outside, 'epics'), join(repo, 'docs/epics'))
    },
  },
]
