/**
 * process-kit-check-guards.test.mjs — story 107.8: the four check guards (ruling R13), pinned by their key lines.
 *
 * DW-1 a timing failure is compared with the last release before it is called load; DW-3 a change to a shared risky
 * file runs its own tests once before it is merged, every other story its own new or changed test files once and the compile check; DW-4 one pack and one
 * vendor at the end; R20 a builder runs its own new or changed test files once (never the whole suite, never zero)
 * and records its build start and end times; DW-2's text (the final run's temp folder on the real disk). Each key line is checked in the
 * files that must carry it, with lines joined so a line break does not matter. The code of DW-2 is tested in
 * process-kit-full-check.test.mjs ("the temp folder on disk").
 *
 * Each check is a function of the texts it reads, so it also runs on a broken copy, kept in memory only.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const REPO = join(__dirname, '..', '..')
const KIT = join(REPO, 'kit')
const F = {
  WORKFLOW: join(KIT, 'core', 'docs', 'WORKFLOW.md'),
  FINISH: join(KIT, 'core', 'docs', 'workflow', 'finish-and-release.md'),
  BUILD: join(KIT, 'core', 'docs', 'workflow', 'build.md'),
  FAST: join(KIT, 'skills', '.claude', 'skills', 'sl-fast-checks', 'SKILL.md'),
  BUILDER: join(KIT, 'skills', '.claude', 'agents', 'sl-builder.md'),
  MERGER: join(KIT, 'skills', '.claude', 'agents', 'sl-merger.md'),
  CHANGELOG: join(REPO, 'CHANGELOG.md'),
  FULL_CHECK: join(KIT, 'core', '.saen', 'full-check.mjs'),
}
const name = (p) => relative(REPO, p)
const read = (p) => readFileSync(p, 'utf8')
const joined = (text) =>
  text
    .split('\n')
    .map((l) => l.trim().replace(/^>\s?/, '').replace(/^\/\/\s?/, ''))
    .join(' ')
    .replace(/ {2,}/g, ' ')

const RISKY_LIST =
  'the command guard, the approvals scripts, the broker, `full-check.mjs`, the lock and sync scripts, the'
/** Each guard: its key lines, and the files that must hold every one of them. */
const GUARDS = [
  {
    id: 'DW-1 timing',
    files: [F.FINISH, F.BUILD, F.FAST, F.MERGER],
    lines: [
      'compared with the last release before it is called load',
      'at the previous release tag',
      'median',
      '"Flaky" without that comparison is not accepted',
    ],
  },
  {
    id: 'DW-3 shared risky file',
    files: [F.FINISH, F.BUILD, F.FAST, F.BUILDER],
    lines: [
      RISKY_LIST,
      'runs its own tests once',
      'before it is merged',
      'Every other story runs its own new or changed test files once',
    ],
  },
  {
    id: 'DW-4 one pack',
    files: [F.FINISH, F.FAST],
    lines: ['One pack and one vendor, at the end', 'A later re-pack only after a fix to a packed file'],
  },
  {
    id: 'R20 builder runs its own tests',
    files: [F.WORKFLOW, F.FINISH, F.BUILD, F.FAST, F.BUILDER],
    lines: ['never the whole suite', 'never zero', 'build start and end times'],
  },
  {
    id: 'DW-2 temp folder text',
    files: [F.FINISH, F.FAST],
    lines: ["The final run's temp folder is on the real disk", '~/.cache/saen-kit/tmp/<run id>', 'never'],
  },
]

/** Problems: a key line missing from a file that must hold it. The match ignores the case of the first letter. */
function checkGuards(texts) {
  const problems = []
  for (const guard of GUARDS) {
    for (const file of guard.files) {
      const text = joined(texts.get(file)).toLowerCase()
      for (const line of guard.lines) {
        if (!text.includes(line.toLowerCase())) problems.push(`${guard.id}: ${name(file)} lacks "${line}"`)
      }
    }
  }
  return problems
}

/** Problems: the "What still guards quality" list of finish-and-release.md is not items 1 to 10 in order. */
function checkNumbering(finish) {
  const start = finish.indexOf('**What still guards quality**')
  const end = finish.indexOf('On a tier-A PR', start)
  const lines = finish.slice(start, end).split('\n')
  const numbers = lines.map((l) => /^(\d+)\. /.exec(l)?.[1]).filter(Boolean).map(Number)
  const want = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  return JSON.stringify(numbers) === JSON.stringify(want) ? [] : [`items are ${numbers.join(',')}`]
}

const texts = () => new Map(Object.values(F).map((p) => [p, read(p)]))

describe('the four check guards are in their files (DW-1 to DW-4)', () => {
  it('every key line is in every file that must hold it, and the quality list runs 1 to 10', () => {
    const all = texts()
    expect(checkGuards(all)).toEqual([])
    expect(checkNumbering(all.get(F.FINISH))).toEqual([])
  })

  it('fails on a copy with a key line removed or reworded, one file at a time', () => {
    const cases = [
      [F.MERGER, '"Flaky" without that comparison is not accepted', '"Flaky" is accepted', 'DW-1 timing'],
      [F.BUILD, 'at the previous release tag', 'at any tag', 'DW-1 timing'],
      [F.BUILDER, 'runs its own tests once', 'runs no tests', 'DW-3 shared risky file'],
      [F.FAST, 'the approvals scripts, the broker', 'the broker', 'DW-3 shared risky file'],
      [F.BUILDER, 'never the whole suite', 'sometimes the whole suite', 'R20 builder runs its own tests'],
      [F.BUILD, 'never zero runs', 'sometimes zero runs', 'R20 builder runs its own tests'],
      [F.FINISH, 'A later re-pack only after a fix to a packed file', 'Re-pack as often as needed', 'DW-4 one pack'],
    ]
    for (const [file, from, to, id] of cases) {
      const problem = `${id}: ${name(file)}`
      const all = texts()
      const text = all.get(file)
      const at = joined(text).indexOf(from)
      expect(at, `${name(file)} holds "${from}" on one line or across lines`).toBeGreaterThan(-1)
      // the line may be broken: rebuild the file as one joined line with the change
      all.set(file, joined(text).replace(from, to))
      expect(checkGuards(all).some((p) => p.startsWith(problem)), problem).toBe(true)
    }
  })

  it('fails on a copy whose quality list lost an item', () => {
    const finish = read(F.FINISH).replace(/^9\. \*\*The final run's temp folder[^]*?(?=^10\. )/m, '')
    expect(checkNumbering(finish)).toEqual(['items are 1,2,3,4,5,6,7,8,10'])
  })
})

describe('the code and the changelog say the same (DW-2, DW-5)', () => {
  it('full-check.mjs names the temp folder it gives the check, and the changelog names it under ## 1.8.1', () => {
    const code = joined(read(F.FULL_CHECK))
    expect(code).toContain("the check gets TMPDIR=saen-kit/tmp/<run id> in the user's cache folder")
    expect(code).toContain("join(cache, 'saen-kit', 'tmp')")
    const log = read(F.CHANGELOG)
    const release = log.slice(log.indexOf('## 1.8.1'), log.indexOf('## 1.8.0'))
    expect(joined(release)).toContain('`TMPDIR=$XDG_CACHE_HOME/saen-kit/tmp/<run id>` (else `~/.cache/saen-kit/tmp/<run id>`')
    expect(joined(release)).toContain('Four check guards')
  })

  it('R18: no guard text, the code or the changelog puts TMPDIR in the state folder (~/.saen-kit/tmp)', () => {
    for (const file of [F.FINISH, F.FAST, F.FULL_CHECK, F.CHANGELOG]) {
      expect(joined(read(file)), name(file)).not.toMatch(/\.saen-kit\/tmp|TMPDIR=tmp\/|join\(state\.path, 'tmp'\)/)
    }
  })

  it('no line of the guard texts is over 120 characters', () => {
    const words = /timing failure|re-pack|risky file|risky files|"flaky"|temp folder|median|compile check/i
    const long = [F.FINISH, F.BUILD, F.FAST, F.BUILDER, F.MERGER, F.CHANGELOG]
      .flatMap((p) => read(p).split('\n').map((l, i) => [p, i + 1, l]))
      .filter(([, , l]) => words.test(l) && !l.startsWith('|') && [...l].length > 120)
      .map(([p, n]) => `${name(p)}:${n}`)
    expect(long).toEqual([])
  })
})
