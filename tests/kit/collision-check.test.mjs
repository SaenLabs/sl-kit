/**
 * collision-check.test.mjs — story 97.15, DW-17: the kit's collision check,
 * `kit/core/.saen/collision-check.mjs`, run on fixture epics in temporary folders.
 *
 * Each case writes an epic folder (stories and, where the case needs one, `BATCHES.md`) and runs the
 * script with node, as a repo runs it: `node .saen/collision-check.mjs <epic-folder> [--id <regex>]
 * [--worktree <dir>]`. Exit 0 clean, 1 a clash or a dependency that does not point backwards or a
 * Modify path missing, 2 a usage error.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const REPO = join(__dirname, '..', '..')
const SCRIPT = join(REPO, 'kit', 'core', '.saen', 'collision-check.mjs')
const EPIC_07 = join(__dirname, '..', 'fixtures', 'kit', 'collision', 'docs', 'epics', '07-sample-epic')

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix))
  scratch.push(d)
  return d
}


/** A story file with the template's header lines and the given `## Files` body. */
function storyText(s) {
  return [
    `# Story ${s.id}: fixture`,
    '',
    '**Status**: Pending',
    ...(s.batch === undefined ? [] : [`**Batch**: ${s.batch}`]),
    `**Depends on**: ${s.depends ?? 'none'}`,
    ...(s.repo === undefined ? [] : [`**Repo**: ${s.repo}`]),
    '**Model**: sonnet',
    '',
    '## Goal',
    '',
    'A fixture.',
    '',
    '## Files',
    '',
    s.files,
    '',
    '## Test Evidence',
    '',
    'N/A',
    '',
  ].join('\n')
}

/** An epic folder in a temporary folder, with its stories and an optional BATCHES.md. */
function epic(stories, batches) {
  const dir = join(temp('kit-collide-'), 'docs', 'epics', '42-fixture')
  mkdirSync(join(dir, 'stories'), { recursive: true })
  for (const s of stories) writeFileSync(join(dir, 'stories', `STORY-${s.id}-fixture-${s.id.replace('.', '-')}.md`), storyText(s))
  if (batches !== undefined) writeFileSync(join(dir, 'BATCHES.md'), batches)
  return dir
}

function check(...args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' })
  return { status: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout }
}

describe('collision-check.mjs (97.15 DW-17)', () => {
  it('a path in two stories of one batch: exit 1, naming the path and both ids', () => {
    const dir = epic([
      { id: '42.1', batch: '1', files: '- Create: `src/a.ts`\n- Modify: `src/shared.ts`' },
      { id: '42.2', batch: '1', files: '- Modify: `src/shared.ts` (the second owner)' },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(1)
    expect(r.stdout).toContain('batch 1: CLASH src/shared.ts (42.1, 42.2)')
  })

  it('the same path in two batches: exit 0, and each batch line says no path twice', () => {
    const dir = epic([
      { id: '42.1', batch: '1', files: '- Modify: `src/shared.ts`' },
      { id: '42.2', batch: '2', depends: 'STORY-42.1', files: '- Modify: `src/shared.ts`' },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(0)
    expect(r.stdout.split('\n')).toEqual(
      expect.arrayContaining(['batch 1: 1 stories, 1 paths, no path twice', 'batch 2: 1 stories, 1 paths, no path twice']),
    )
  })

  it('{a,b} is expanded: a/{x,y}.ts clashes with a/y.ts', () => {
    const dir = epic([
      { id: '42.1', batch: '1', files: '- Create: `a/{x,y}.ts`' },
      { id: '42.2', batch: '1', files: '- Modify: `a/y.ts`' },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(1)
    expect(r.stdout).toContain('batch 1: CLASH a/y.ts (42.1, 42.2)')
    expect(r.stdout).not.toContain('CLASH a/x.ts')
  })

  it('a Read only item, a Not touched item, a paragraph under the list and a path in parentheses are not counted', () => {
    const dir = epic([
      { id: '42.1', batch: '1', files: '- Modify: `src/one.ts`' },
      {
        id: '42.2',
        batch: '1',
        files: [
          '- Modify: `src/two.ts` (it calls `src/one.ts`)',
          '- Read only: `src/one.ts`',
          '- Not touched: `src/one.ts`',
          '',
          'Not touched, in a paragraph: `src/one.ts`, and the generated `src/one.ts` copies.',
        ].join('\n'),
      },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(0)
    expect(r.stdout).toContain('batch 1: 2 stories, 2 paths, no path twice')
  })

  it('a span with no / and no . is not a path; a trailing :N or :N-M is dropped', () => {
    const dir = epic([
      { id: '42.1', batch: '1', files: '- Modify: `src/a.ts:12` and `COMMAND_KEYS`' },
      { id: '42.2', batch: '1', files: '- Modify: `src/a.ts:30-41`' },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(1)
    expect(r.stdout).toContain('batch 1: CLASH src/a.ts (42.1, 42.2)')
    expect(r.stdout).not.toContain('COMMAND_KEYS')
  })

  it('**Repo**: keys the paths: the same path in two repos does not clash; in one repo it does', () => {
    const apart = epic([
      { id: '42.1', batch: '3', repo: 'shop', files: '- Modify: `CLAUDE.md`' },
      { id: '42.2', batch: '3', repo: 'blog', files: '- Modify: `CLAUDE.md`' },
    ])
    expect(check(apart).status).toBe(0)
    const together = epic([
      { id: '42.1', batch: '3', repo: 'shop', files: '- Modify: `CLAUDE.md`' },
      { id: '42.2', batch: '3', repo: 'shop', files: '- Modify: `CLAUDE.md`' },
    ])
    const r = check(together)
    expect(r.status, r.out).toBe(1)
    expect(r.stdout).toContain('batch 3: CLASH shop :: CLAUDE.md (42.1, 42.2)')
  })

  it('a dependency on a story of the same or a later batch: exit 1', () => {
    for (const [depBatch, label] of [['1', 'the same'], ['2', 'a later']]) {
      const dir = epic([
        { id: '42.1', batch: '1', depends: 'STORY-42.2', files: '- Create: `src/a.ts`' },
        { id: '42.2', batch: depBatch, files: '- Create: `src/b.ts`' },
      ])
      const r = check(dir)
      expect(r.status, `${label} batch: ${r.out}`).toBe(1)
      expect(r.stdout).toContain(`DEPENDENCY 42.1 (batch 1) depends on 42.2 (batch ${depBatch}), which is not an earlier batch`)
    }
  })

  it('batch 4 runs before batch 3 when BATCHES.md orders its headings so', () => {
    const stories = [
      { id: '42.1', batch: '4', files: '- Create: `src/a.ts`' },
      { id: '42.2', batch: '3', depends: 'STORY-42.1', files: '- Create: `src/b.ts`' },
    ]
    const ordered = epic(stories, '# Epic 42: batches\n\n## Batch 4: first\n\n## Batch 3: then\n')
    const r = check(ordered)
    expect(r.status, r.out).toBe(0)
    expect(r.stdout.indexOf('batch 4:')).toBeLessThan(r.stdout.indexOf('batch 3:'))
    // without BATCHES.md the labels sort by number, and the same dependency points forwards
    const numeric = epic(stories)
    expect(check(numeric).status).toBe(1)
  })

  it('a version on the Depends on line is no story id, and is ignored', () => {
    const dir = epic(
      [
        { id: '1.1', batch: '1', depends: '97.14 merged and released (`@x/cli` 1.15.0, PR #52)', files: '- Create: `src/a.ts`' },
        { id: '1.15', batch: '2', files: '- Create: `src/b.ts`' },
      ],
      '## Batch 1\n\n## Batch 2\n',
    )
    const r = check(dir)
    expect(r.status, r.out).toBe(0)
    expect(r.stdout).toContain('dependencies: every one points to an earlier batch')
  })

  it('--worktree: a missing Modify path exits 1; ../x and ../../etc/passwd are reported and never resolved', () => {
    const root = temp('kit-collide-wt-')
    const wt = join(root, 'wt')
    mkdirSync(join(wt, 'src'), { recursive: true })
    writeFileSync(join(wt, 'src', 'here.ts'), 'x\n')
    writeFileSync(join(root, 'x'), 'outside the worktree\n') // ../x exists, so resolving it would pass
    const ok = epic([{ id: '42.1', batch: '1', files: '- Modify: `src/here.ts`\n- Create: `src/new.ts`' }])
    expect(check(ok, '--worktree', wt).status).toBe(0)
    const dir = epic([
      { id: '42.1', batch: '1', files: '- Modify: `src/gone.ts`\n- Modify: `../x`' },
      { id: '42.2', batch: '2', files: '- Modify: `../../etc/passwd`' },
    ])
    const r = check(dir, '--worktree', wt)
    expect(r.status, r.out).toBe(1)
    expect(r.stdout).toContain('MISSING src/gone.ts (42.1)')
    expect(r.stdout).toContain('NOT RESOLVED ../x (42.1): an absolute path or a .. part is never resolved')
    expect(r.stdout).toContain('NOT RESOLVED ../../etc/passwd (42.2)')
    expect(r.out).not.toContain('root:') // /etc/passwd was not read
  })

  it('a control character in a printed value is escaped', () => {
    const dir = epic([
      { id: '42.1', batch: '1', files: '- Modify: `src/a\u001b[2Kb.ts`' },
      { id: '42.2', batch: '1', files: '- Modify: `src/a\u001b[2Kb.ts`' },
    ])
    const r = check(dir)
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('CLASH src/a\\u001b[2Kb.ts (42.1, 42.2)')
    expect(r.stdout).not.toContain('\u001b')
  })

  it('a usage error exits 2: no argument, no stories/ folder, an invalid --id', () => {
    expect(check().status).toBe(2)
    const empty = temp('kit-collide-empty-')
    const r = check(empty)
    expect(r.status).toBe(2)
    expect(r.out).toContain('has no stories/ folder')
    const dir = epic([{ id: '42.1', batch: '1', files: '- Create: `src/a.ts`' }])
    expect(check(dir, '--id', '(').status).toBe(2)
    expect(check(dir, '--id').status).toBe(2)
    // --id picks the stories: an id pattern that matches none reads none
    expect(check(dir, '--id', '9\\.\\d+').stdout).toContain('result: clean (0 stories)')
  })

  // 119.16 DW-6: git runs only through merge-no-map.mjs builtIds, and only once a batch has a clash
  it('it imports node built-ins, screen-collision.mjs and merge-no-map.mjs only, and starts no process itself', () => {
    const source = readFileSync(SCRIPT, 'utf8')
    const imports = [...source.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1])
    expect(imports.length).toBeGreaterThan(0)
    for (const i of imports) expect(i, i).toMatch(/^(node:|\.\/screen-collision\.mjs$|\.\/merge-no-map\.mjs$)/)
    expect(source).not.toMatch(/child_process|\bimport\(|require\(/)
    expect(source.match(/builtIds\(/g)).toHaveLength(1)
  })

  it("on the sample epic's folder, batch 4 holds no path twice", () => {
    const r = check(EPIC_07)
    expect(r.stdout.split('\n').filter((l) => /^batch 4: /.test(l))).toEqual([expect.stringMatching(/^batch 4: 2 stories, \d+ paths, no path twice$/)])
    expect(dirname(EPIC_07)).toMatch(/docs[\\/]epics$/)
  })
})

// Batch 4 fix, F-M1 — the collision check never reports a batch clean when it could
// not read a story's paths.
describe('collision-check.mjs never reports a batch clean it could not read (batch 4 fix, F-M1)', () => {
  it('(a) every backticked path outside parentheses is read: `lib/x.ts` (note), `app/robots.ts` (note)', () => {
    const dir = epic([
      { id: '42.1', batch: '1', files: '- Modify: `lib/x.ts` (the note), `app/robots.ts` (another note, naming `lib/y.ts`)' },
      { id: '42.2', batch: '1', files: '- Modify: `app/robots.ts`\n- Create: `lib/y.ts`' },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(1)
    expect(r.stdout).toContain('batch 1: CLASH app/robots.ts (42.1, 42.2)')
    expect(r.stdout).not.toContain('CLASH lib/y.ts') // inside the parentheses: a note, not a path
  })

  it('(a) `- Modify (DW-1): ...` is read, and is a Modify item for --worktree', () => {
    const dir = epic([
      { id: '42.1', batch: '1', files: '- Modify (DW-1): `src/a.ts`' },
      { id: '42.2', batch: '1', files: '- Modify (DW-3, the second owner): `src/a.ts`' },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(1)
    expect(r.stdout).toContain('batch 1: CLASH src/a.ts (42.1, 42.2)')
    const wt = temp('kit-collide-wt-')
    const w = check(dir, '--worktree', wt)
    expect(w.stdout).toContain('MISSING src/a.ts (42.1)')
  })

  it('(a) a paragraph-style ## Files (no list) is read', () => {
    const dir = epic([
      { id: '42.1', batch: '1', files: 'This story changes `src/a.ts` and adds `src/b.ts` (with `src/c.ts` only read).' },
      { id: '42.2', batch: '1', files: '- Create: `src/b.ts`\n- Modify: `src/c.ts`' },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(1)
    expect(r.stdout).toContain('batch 1: CLASH src/b.ts (42.1, 42.2)')
    expect(r.stdout).not.toContain('CLASH src/c.ts')
  })

  it('(b) a story whose ## Files yields no path, in a batch with another story: named, exit 1', () => {
    const dir = epic([
      { id: '42.1', batch: '1', files: '- Modify: `src/a.ts`' },
      { id: '42.2', batch: '1', files: 'The files are listed in the epic README.' },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(1)
    expect(r.stdout).toContain('batch 1: NO PATHS 42.2: its ## Files yields no path, so the batch cannot be checked')
    expect(r.stdout).not.toMatch(/^batch 1: .*no path twice/m)
  })

  it('(b) a story with no path alone in its batch: named, exit 0', () => {
    const dir = epic([
      { id: '42.1', batch: '1', files: '- Modify: `src/a.ts`' },
      { id: '42.2', batch: '2', files: 'None.' },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(0)
    expect(r.stdout).toContain('batch 2: 42.2 lists no path in ## Files (alone in its batch, so in no clash)')
  })

  it('(c) a folder entry is compared by prefix: `src/lib/` clashes with `src/lib/x.ts`', () => {
    const dir = epic([
      { id: '42.1', batch: '1', files: '- Modify: `src/lib/` (every file)' },
      { id: '42.2', batch: '1', files: '- Modify: `src/lib/x.ts`' },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(1)
    expect(r.stdout).toContain('batch 1: CLASH src/lib/ covers src/lib/x.ts (42.1, 42.2)')
  })

  it('(c) a glob is compared by the folder before its first wildcard: `src/**/*.test.ts` clashes with `src/a/b.test.mjs`', () => {
    const dir = epic([
      { id: '42.1', batch: '1', files: '- Modify: `src/**/*.test.ts`' },
      { id: '42.2', batch: '1', files: '- Modify: `src/a/b.test.mjs`' },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(1)
    expect(r.stdout).toContain('batch 1: CLASH src/**/*.test.ts covers src/a/b.test.mjs (42.1, 42.2)')
  })

  it('(c) a glob with no folder before its wildcard is named "not compared": exit 1 with another story in the batch, 0 alone', () => {
    const shared = epic([
      { id: '42.1', batch: '1', files: '- Modify: `*.md`' },
      { id: '42.2', batch: '1', files: '- Modify: `src/a.ts`' },
    ])
    const r = check(shared)
    expect(r.status, r.out).toBe(1)
    expect(r.stdout).toContain('batch 1: NOT COMPARED *.md (42.1): a wildcard with no folder before it')
    const alone = epic([{ id: '42.1', batch: '1', files: '- Modify: `*.md`' }])
    const a = check(alone)
    expect(a.status, a.out).toBe(0)
    expect(a.stdout).toContain('batch 1: NOT COMPARED *.md (42.1): a wildcard with no folder before it (alone in its batch, so in no clash)')
  })

  it("the sample epic's folder still exits 0, and 7.4's paragraph-style Files is read (it gave 0 paths before)", () => {
    const r = check(EPIC_07)
    expect(r.status, r.out).toBe(0)
    expect(r.stdout).toMatch(/^batch 2b: 1 stories, [1-9]\d* paths, no path twice$/m)
  })

  it('a route folder in brackets is a path, not a glob: `app/[slug]/page.tsx` clashes only with itself', () => {
    const dir = epic([
      { id: '42.1', batch: '1', files: '- Modify: `app/[slug]/page.tsx`' },
      { id: '42.2', batch: '1', files: '- Modify: `app/[slug]/page.tsx`\n- Create: `app/other.tsx`' },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(1)
    expect(r.stdout).toContain('batch 1: CLASH app/[slug]/page.tsx (42.1, 42.2)')
    expect(r.stdout).not.toContain('covers')
  })
})

// Story 102.5 — adoption follows the tip: `STORY-XX.M (follows the tip)` on a story's `**Depends on**:` line is
// accepted for a story of an earlier batch, or of the same batch when the two share no path in the same repo;
// refused for a later batch, a shared path, or two stories that follow each other.
describe('collision-check.mjs: (follows the tip) (102.5)', () => {
  const TIP = '(follows the tip)'
  const ORDINARY = (a, ab, b, bb) => `DEPENDENCY ${a} (batch ${ab}) depends on ${b} (batch ${bb}), which is not an earlier batch`

  it('DW-1: a same-batch follows-the-tip dependency with no shared path: exit 0 and the follows line', () => {
    const dir = epic([
      { id: '42.1', batch: '2', files: '- Create: `src/a.ts`' },
      { id: '42.2', batch: '2', depends: `STORY-42.1 ${TIP}`, files: '- Create: `src/b.ts`' },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(0)
    expect(r.stdout.split('\n')).toContain('follows the tip: 42.2 follows 42.1 (batch 2)')
    expect(r.stdout).toContain('batch 2: 2 stories, 2 paths, no path twice')
    expect(r.stdout).toContain('result: clean (2 stories)')
    expect(r.stdout).not.toContain('DEPENDENCY')
    expect(r.stdout).not.toContain('FOLLOWS')
  })

  it('DW-2: on a story of an earlier batch it is an ordinary dependency: exit 0, no follows line', () => {
    const dir = epic([
      { id: '42.1', batch: '1', files: '- Create: `src/a.ts`' },
      { id: '42.2', batch: '2', depends: `STORY-42.1 ${TIP}`, files: '- Create: `src/b.ts`' },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(0)
    expect(r.stdout).not.toContain('follows the tip:')
    expect(r.stdout).toContain('dependencies: every one points to an earlier batch')
  })

  it('DW-2: on a story of a later batch: exit 1 and the FOLLOWS ... later batch line, no DEPENDENCY line', () => {
    const dir = epic([
      { id: '42.1', batch: '3', files: '- Create: `src/a.ts`' },
      { id: '42.2', batch: '2', depends: `STORY-42.1 ${TIP}`, files: '- Create: `src/b.ts`' },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(1)
    expect(r.stdout.split('\n')).toContain('FOLLOWS 42.2 (batch 2) follows 42.1 (batch 3), which is a later batch')
    expect(r.stdout).not.toContain('DEPENDENCY')
    expect(r.stdout).not.toContain('dependencies: every one points')
    expect(r.stdout).toContain('result: 1 problem(s) (2 stories)')
  })

  it("DW-2: an earlier batch is the one BATCHES.md's headings put first, not the lower number", () => {
    const stories = [
      { id: '42.1', batch: '4', files: '- Create: `src/a.ts`' },
      { id: '42.2', batch: '3', depends: `STORY-42.1 ${TIP}`, files: '- Create: `src/b.ts`' },
    ]
    const ordered = check(epic(stories, '## Batch 4: first\n\n## Batch 3: then\n'))
    expect(ordered.status, ordered.out).toBe(0)
    const numeric = check(epic(stories))
    expect(numeric.status, numeric.out).toBe(1)
    expect(numeric.stdout).toContain('FOLLOWS 42.2 (batch 3) follows 42.1 (batch 4), which is a later batch')
  })

  it('DW-3: the same batch and the same path: exit 1, the FOLLOWS line and the clash line', () => {
    const dir = epic([
      { id: '42.1', batch: '2', files: '- Create: `src/a.ts`\n- Modify: `src/x.ts`' },
      { id: '42.2', batch: '2', depends: `STORY-42.1 ${TIP}`, files: '- Modify: `src/a.ts`' },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(1)
    expect(r.stdout.split('\n')).toContain('FOLLOWS 42.2 follows 42.1 in batch 2, and both list src/a.ts')
    expect(r.stdout).toContain('batch 2: CLASH src/a.ts (42.1, 42.2)')
    expect(r.stdout).not.toContain('follows the tip:')
    expect(r.stdout).toContain('result: 2 problem(s) (2 stories)')
  })

  it('DW-3: a folder one story lists and a file below it the other lists count as shared', () => {
    const dir = epic([
      { id: '42.1', batch: '2', files: '- Modify: `src/lib/` (every file)' },
      { id: '42.2', batch: '2', depends: `STORY-42.1 ${TIP}`, files: '- Modify: `src/lib/x.ts`' },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(1)
    expect(r.stdout).toContain('FOLLOWS 42.2 follows 42.1 in batch 2, and both list src/lib/ (covers src/lib/x.ts)')
    expect(r.stdout).toContain('batch 2: CLASH src/lib/ covers src/lib/x.ts (42.1, 42.2)')
  })

  it('DW-3: the same path in two stories with different **Repo**: lines shares nothing: exit 0', () => {
    const dir = epic([
      { id: '42.1', batch: '3', repo: 'blog', files: '- Modify: `CLAUDE.md`' },
      { id: '42.2', batch: '3', repo: 'shop', depends: `STORY-42.1 ${TIP}`, files: '- Modify: `CLAUDE.md`' },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(0)
    expect(r.stdout.split('\n')).toContain('follows the tip: 42.2 follows 42.1 (batch 3)')
    expect(r.stdout).not.toContain('FOLLOWS')
    // the same two stories in one repo do share it
    const one = check(
      epic([
        { id: '42.1', batch: '3', repo: 'shop', files: '- Modify: `CLAUDE.md`' },
        { id: '42.2', batch: '3', repo: 'shop', depends: `STORY-42.1 ${TIP}`, files: '- Modify: `CLAUDE.md`' },
      ]),
    )
    expect(one.status, one.out).toBe(1)
    expect(one.stdout).toContain('FOLLOWS 42.2 follows 42.1 in batch 3, and both list CLAUDE.md')
  })

  it('DW-3: a story that lists no path, or a wildcard with no folder, still stops the batch (the follow is not accepted into a batch that was not read)', () => {
    const none = check(
      epic([
        { id: '42.1', batch: '2', files: '- Create: `src/a.ts`' },
        { id: '42.2', batch: '2', depends: `STORY-42.1 ${TIP}`, files: 'Listed in the README.' },
      ]),
    )
    expect(none.status, none.out).toBe(1)
    expect(none.stdout).toContain('batch 2: NO PATHS 42.2')
    const wild = check(
      epic([
        { id: '42.1', batch: '2', files: '- Modify: `*.md`' },
        { id: '42.2', batch: '2', depends: `STORY-42.1 ${TIP}`, files: '- Create: `src/b.ts`' },
      ]),
    )
    expect(wild.status, wild.out).toBe(1)
    expect(wild.stdout).toContain('batch 2: NOT COMPARED *.md (42.1)')
  })

  it('DW-4: two stories that follow each other: exit 1 and the follow each other line, no follows line', () => {
    const dir = epic([
      { id: '42.1', batch: '1', depends: `STORY-42.2 ${TIP}`, files: '- Create: `src/a.ts`' },
      { id: '42.2', batch: '1', depends: `STORY-42.1 ${TIP}`, files: '- Create: `src/b.ts`' },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(1)
    expect(r.stdout.split('\n')).toContain('FOLLOWS 42.1 and 42.2 follow each other')
    expect(r.stdout).not.toContain('follows the tip:')
    expect(r.stdout).toContain('result: 1 problem(s) (2 stories)')
  })

  it('DW-4: a chain 42.1 -> 42.2 -> 42.3 -> 42.1 in one batch: exit 1, every pair of the loop is named', () => {
    const dir = epic([
      { id: '42.1', batch: '1', depends: `STORY-42.2 ${TIP}`, files: '- Create: `src/a.ts`' },
      { id: '42.2', batch: '1', depends: `STORY-42.3 ${TIP}`, files: '- Create: `src/b.ts`' },
      { id: '42.3', batch: '1', depends: `STORY-42.1 ${TIP}`, files: '- Create: `src/c.ts`' },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(1)
    const out = r.stdout.split('\n')
    expect(out).toContain('FOLLOWS 42.1 and 42.2 follow each other')
    expect(out).toContain('FOLLOWS 42.1 and 42.3 follow each other')
    expect(out).toContain('FOLLOWS 42.2 and 42.3 follow each other')
    expect(r.stdout).not.toContain('follows the tip:')
  })

  it('DW-4: a loop leaves out the story that only follows into it; a chain with no loop and no shared path: exit 0', () => {
    const loop = check(
      epic([
        { id: '42.1', batch: '1', depends: `STORY-42.2 ${TIP}`, files: '- Create: `src/a.ts`' },
        { id: '42.2', batch: '1', depends: `STORY-42.1 ${TIP}`, files: '- Create: `src/b.ts`' },
        { id: '42.3', batch: '1', depends: `STORY-42.1 ${TIP}`, files: '- Create: `src/c.ts`' },
      ]),
    )
    expect(loop.status, loop.out).toBe(1)
    expect(loop.stdout).toContain('FOLLOWS 42.1 and 42.2 follow each other')
    expect(loop.stdout).not.toMatch(/FOLLOWS 42\.3 and|and 42\.3 follow/)
    expect(loop.stdout.split('\n')).toContain('follows the tip: 42.3 follows 42.1 (batch 1)')
    const chain = check(
      epic([
        { id: '42.1', batch: '1', files: '- Create: `src/a.ts`' },
        { id: '42.2', batch: '1', depends: `STORY-42.1 ${TIP}`, files: '- Create: `src/b.ts`' },
        { id: '42.3', batch: '1', depends: `STORY-42.2 ${TIP}`, files: '- Create: `src/c.ts`' },
      ]),
    )
    expect(chain.status, chain.out).toBe(0)
    expect(chain.stdout.split('\n')).toEqual(
      expect.arrayContaining(['follows the tip: 42.2 follows 42.1 (batch 1)', 'follows the tip: 42.3 follows 42.2 (batch 1)']),
    )
    expect(chain.stdout).toContain('result: clean (3 stories)')
  })

  it('DW-5: only the exact lower-case marker counts; every other spelling is an ordinary same-batch dependency', () => {
    const spellings = [
      'STORY-42.1 (Follows the tip)',
      'STORY-42.1 (follows tip)',
      'STORY-42.1 (follows the tip',
      'STORY-42.1 (follows the tip.)',
      'STORY-42.1 (follows the tip of 42.1)',
      'STORY-42.1  (follows the tip)',
      'STORY-42.1(follows the tip)',
      'STORY-42.1 [follows the tip]',
      'STORY-42.1 follows the tip',
    ]
    for (const depends of spellings) {
      const dir = epic([
        { id: '42.1', batch: '1', files: '- Create: `src/a.ts`' },
        { id: '42.2', batch: '1', depends, files: '- Create: `src/b.ts`' },
      ])
      const r = check(dir)
      expect(r.status, `${depends}: ${r.out}`).toBe(1)
      expect(r.stdout, depends).toContain(ORDINARY('42.2', '1', '42.1', '1'))
      expect(r.stdout, depends).not.toContain('follows the tip:')
      expect(r.stdout, depends).not.toContain('FOLLOWS')
    }
  })

  it('DW-5: a line that names 42.1 once with the marker and once without reads 42.1 as ordinary', () => {
    for (const depends of [`STORY-42.1 ${TIP}; STORY-42.1 (merged)`, `STORY-42.1; STORY-42.1 ${TIP}`]) {
      const dir = epic([
        { id: '42.1', batch: '1', files: '- Create: `src/a.ts`' },
        { id: '42.2', batch: '1', depends, files: '- Create: `src/b.ts`' },
      ])
      const r = check(dir)
      expect(r.status, `${depends}: ${r.out}`).toBe(1)
      expect(r.stdout, depends).toContain(ORDINARY('42.2', '1', '42.1', '1'))
      expect(r.stdout, depends).not.toContain('follows the tip:')
    }
  })

  it('DW-5: the marker binds to the id right before it, not to the others on the line', () => {
    const dir = epic([
      { id: '42.1', batch: '1', files: '- Create: `src/a.ts`' },
      { id: '42.2', batch: '1', files: '- Create: `src/b.ts`' },
      { id: '42.3', batch: '1', depends: `STORY-42.1, STORY-42.2 ${TIP}`, files: '- Create: `src/c.ts`' },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(1)
    expect(r.stdout).toContain(ORDINARY('42.3', '1', '42.1', '1'))
    expect(r.stdout).not.toContain(ORDINARY('42.3', '1', '42.2', '1'))
    expect(r.stdout.split('\n')).toContain('follows the tip: 42.3 follows 42.2 (batch 1)')
  })

  it('a marker on a story with no batch is ignored, as every dependency of such a story is', () => {
    const dir = epic([
      { id: '42.1', batch: '1', files: '- Create: `src/a.ts`' },
      { id: '42.2', depends: `STORY-42.1 ${TIP}`, files: '- Create: `src/b.ts`' },
    ])
    const r = check(dir)
    expect(r.status, r.out).toBe(0)
    expect(r.stdout).not.toContain('follows the tip:')
    expect(r.stdout).not.toContain('FOLLOWS')
  })

  it('DW-6: with no marker anywhere the sample epic prints exactly what it printed before (recorded)', () => {
    const r = check(EPIC_07)
    expect(r.status, r.out).toBe(0)
    expect(r.stdout).toBe(
      [
        'batch 1: 2 stories, 6 paths, no path twice',
        'batch 2: 1 stories, 3 paths, no path twice',
        'batch 2b: 1 stories, 8 paths, no path twice',
        'batch 4: 2 stories, 5 paths, no path twice',
        'no batch: 7.7 (in no clash check)',
        'dependencies: every one points to an earlier batch',
        'result: clean (7 stories)',
        '',
      ].join('\n'),
    )
  })

  it('DW-7: the batches template example (XX.4 depends on `XX.2; XX.3 (follows the tip)`) passes in a fixture epic built from it', () => {
    const template = [
      '# Epic XX: batches',
      '',
      '## Batch 1: [what this batch builds]',
      '',
      '| Story | Model | Owns (create unless marked) | Depends on |',
      '|---|---|---|---|',
      '| XX.1 [short title] | sonnet | `path/to/new.ts`, `path/to/new.test.ts`; modify `path/to/existing.ts` | none |',
      '| XX.2 [short title] | opus | `path/to/migration.sql`, `path/to/schema.test.ts` | none |',
      '',
      '## Batch 2: [what this batch builds]',
      '',
      '| Story | Model | Owns (create unless marked) | Depends on |',
      '|---|---|---|---|',
      '| XX.3 [short title] | sonnet | `path/to/page.tsx`, `path/to/page.test.ts` | XX.1 |',
      `| XX.4 [short title] | sonnet | \`path/to/other.ts\`, \`path/to/other.test.ts\` | XX.2; XX.3 ${TIP} |`,
      '',
    ].join('\n')
    const stories = [
      { id: 'XX.1', batch: '1', files: '- Create: `path/to/new.ts`, `path/to/new.test.ts`\n- Modify: `path/to/existing.ts`' },
      { id: 'XX.2', batch: '1', files: '- Create: `path/to/migration.sql`, `path/to/schema.test.ts`' },
      { id: 'XX.3', batch: '2', depends: 'STORY-XX.1', files: '- Create: `path/to/page.tsx`, `path/to/page.test.ts`' },
      { id: 'XX.4', batch: '2', depends: `STORY-XX.2; STORY-XX.3 ${TIP}`, files: '- Create: `path/to/other.ts`, `path/to/other.test.ts`' },
    ]
    const r = check(epic(stories, template), '--id', 'XX\\.\\d+')
    expect(r.status, r.out).toBe(0)
    expect(r.stdout.split('\n')).toContain('follows the tip: XX.4 follows XX.3 (batch 2)')
    expect(r.stdout).toContain('batch 2: 2 stories, 4 paths, no path twice')
    expect(r.stdout).toContain('result: clean (4 stories)')
    // XX.2 is an ordinary earlier-batch dependency: it prints no follows line of its own
    expect(r.stdout).not.toContain('follows XX.2')
  })

  it('DW-7: the same example with a file both XX.3 and XX.4 list fails, as the rule texts say', () => {
    const stories = [
      { id: 'XX.2', batch: '1', files: '- Create: `path/to/migration.sql`' },
      { id: 'XX.3', batch: '2', files: '- Create: `path/to/page.tsx`' },
      { id: 'XX.4', batch: '2', depends: `STORY-XX.2; STORY-XX.3 ${TIP}`, files: '- Create: `path/to/other.ts`\n- Modify: `path/to/page.tsx`' },
    ]
    const r = check(epic(stories, '## Batch 1\n\n## Batch 2\n'), '--id', 'XX\\.\\d+')
    expect(r.status, r.out).toBe(1)
    expect(r.stdout.split('\n')).toContain('FOLLOWS XX.4 follows XX.3 in batch 2, and both list path/to/page.tsx')
    expect(r.stdout).toContain('batch 2: CLASH path/to/page.tsx (XX.3, XX.4)')
  })

  it('a control character in a path of a FOLLOWS line is escaped', () => {
    const dir = epic([
      { id: '42.1', batch: '1', files: '- Modify: `src/a\u001b[2Kb.ts`' },
      { id: '42.2', batch: '1', depends: `STORY-42.1 ${TIP}`, files: '- Modify: `src/a\u001b[2Kb.ts`' },
    ])
    const r = check(dir)
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('FOLLOWS 42.2 follows 42.1 in batch 1, and both list src/a\\u001b[2Kb.ts')
    expect(r.stdout).not.toContain('\u001b')
  })

  it('DW-8: the script header names the marker, what it accepts and what it refuses', () => {
    const comment = readFileSync(SCRIPT, 'utf8').split('\n').filter((l) => l.startsWith('//'))
    const header = comment.map((l) => l.replace(/^\/\/ ?/, '').trim()).join(' ').replace(/\s+/g, ' ')
    expect(header).toContain('(follows the tip)')
    for (const phrase of ['an earlier batch', 'a later batch', 'share no path', 'follow each other', 'FOLLOWS', 'a story with no batch is ignored']) {
      expect(header, phrase).toContain(phrase)
    }
  })
})

// ── 119.16 DW-6: a built batch ───────────────────────────────────────────────

describe('119.16 DW-6: a batch whose every story is merged into the integration branch no longer fails the check', () => {
  const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
  /** A git repo holding epic 42 (batch 1: 42.1 and 42.2 both list src/shared.ts; batch 2: 42.3), on its integration branch. */
  function builtRepo() {
    const root = temp('kit-collide-git-')
    const git = (...args) => {
      const r = spawnSync('git', [...IDENTITY, ...args], { cwd: root, encoding: 'utf8' })
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
      return r.stdout.trim()
    }
    const dir = join(root, 'docs', 'epics', '42-fixture')
    mkdirSync(join(dir, 'stories'), { recursive: true })
    const stories = [
      { id: '42.1', batch: '1', files: '- Modify: `src/shared.ts`' },
      { id: '42.2', batch: '1', files: '- Modify: `src/shared.ts`\n- Create: `src/b.ts`' },
      { id: '42.3', batch: '2', depends: 'STORY-42.1, STORY-42.2', files: '- Modify: `src/c.ts`' },
    ]
    for (const s of stories) writeFileSync(join(dir, 'stories', `STORY-${s.id}-fixture.md`), storyText(s))
    writeFileSync(join(dir, 'BATCHES.md'), '# Batches\n\n## Batch 1\n\n## Batch 2\n')
    git('init', '-q', '-b', 'main')
    git('add', '-A')
    git('commit', '-q', '-m', 'the plan')
    git('checkout', '-q', '-b', 'feature/epic-42-fixture')
    /** A story branch with one commit, merged with --no-ff (or only made, with merge false). */
    const story = (id, { merge = true } = {}) => {
      git('checkout', '-q', '-b', `story/${id}-fixture`, 'feature/epic-42-fixture')
      mkdirSync(join(root, 'src'), { recursive: true })
      writeFileSync(join(root, 'src', `${id}.ts`), `export const id = '${id}'\n`)
      git('add', '-A')
      git('commit', '-q', '-m', `feat(${id}): built`)
      git('checkout', '-q', 'feature/epic-42-fixture')
      if (merge) git('merge', '-q', '--no-ff', '--no-edit', `story/${id}-fixture`)
    }
    return { root, dir, git, story }
  }

  it('every story of batch 1 merged: `BUILT 1: <path> (<ids>)`, and exit 0', () => {
    const lab = builtRepo()
    const before = check(lab.dir)
    expect(before.status, before.out).toBe(1) // nothing merged yet: the 1.9.7 rule
    expect(before.stdout).toContain('batch 1: CLASH src/shared.ts (42.1, 42.2)')
    lab.story('42.1')
    lab.story('42.2')
    const r = check(lab.dir)
    expect(r.status, r.out).toBe(0)
    expect(r.stdout).toContain('BUILT 1: src/shared.ts (42.1, 42.2)\n')
    expect(r.stdout).not.toContain('CLASH')
    expect(r.stdout).toContain('result: clean (3 stories)')
  })

  it('a fast-forward merge counts as merged', () => {
    const lab = builtRepo()
    lab.story('42.1')
    lab.git('checkout', '-q', '-b', 'story/42.2-fixture', 'feature/epic-42-fixture')
    writeFileSync(join(lab.root, 'src', 'b.ts'), 'export {}\n')
    lab.git('add', '-A')
    lab.git('commit', '-q', '-m', 'feat(42.2): built')
    lab.git('checkout', '-q', 'feature/epic-42-fixture')
    lab.git('merge', '-q', '--ff-only', 'story/42.2-fixture')
    const r = check(lab.dir)
    expect(r.status, r.out).toBe(0)
    expect(r.stdout).toContain('BUILT 1: src/shared.ts (42.1, 42.2)')
  })

  it('B-4: one story of the batch not merged: its clash still exits 1', () => {
    const lab = builtRepo()
    lab.story('42.1')
    lab.story('42.2', { merge: false })
    const r = check(lab.dir)
    expect(r.status, r.out).toBe(1)
    expect(r.stdout).toContain('batch 1: CLASH src/shared.ts (42.1, 42.2)')
    expect(r.stdout).not.toContain('BUILT')
  })

  it('B-5: `git commit --allow-empty -m "Merge STORY-42.2: x"` for a story never merged counts as not merged', () => {
    const lab = builtRepo()
    lab.story('42.1')
    lab.git('commit', '-q', '--allow-empty', '-m', 'Merge STORY-42.2: x')
    const forged = check(lab.dir)
    expect(forged.status, forged.out).toBe(1)
    expect(forged.stdout).toContain('batch 1: CLASH src/shared.ts (42.1, 42.2)')
    // a real merge commit whose subject names 42.2, of a branch that is no story/42.2 branch: a subject alone, too
    lab.git('checkout', '-q', '-b', 'other', 'main')
    lab.git('commit', '-q', '--allow-empty', '-m', 'other work')
    lab.git('checkout', '-q', 'feature/epic-42-fixture')
    lab.git('merge', '-q', '--no-ff', '-m', 'Merge STORY-42.2: x', 'other')
    expect(check(lab.dir).status).toBe(1)
  })

  it('no integration branch, or a folder outside git: the 1.9.7 rule', () => {
    const lab = builtRepo()
    lab.story('42.1')
    lab.story('42.2')
    lab.git('checkout', '-q', 'main')
    lab.git('branch', '-q', '-m', 'feature/epic-42-fixture', 'feature/epic-99-other')
    expect(check(lab.dir).status).toBe(1)
  })
})
