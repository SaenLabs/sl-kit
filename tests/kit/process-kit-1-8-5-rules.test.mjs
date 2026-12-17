/**
 * process-kit-1-8-5-rules.test.mjs — story 111.12: the docs of kit 1.8.5 say the new check rules once.
 *
 * Each Done When item DW-1 to DW-8 is pinned by texts that must (or must not) stand in the named files. A check is a
 * function of the texts it reads, so it also runs on a broken in-memory copy (a rule said twice, an old sentence back).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { readFileSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const DOCS = join(REPO, 'kit', 'core', 'docs')
const WF = join(DOCS, 'workflow')
const AGENTS = join(REPO, 'kit', 'skills', '.claude', 'agents')
const F = {
  WORKFLOW: join(DOCS, 'WORKFLOW.md'),
  PLAN: join(WF, 'plan.md'),
  BUILD: join(WF, 'build.md'),
  FINISH: join(WF, 'finish-and-release.md'),
  SETTINGS: join(WF, 'settings.md'),
  CONSTITUTION: join(DOCS, 'process', 'CONSTITUTION-CORE.md'),
  BATCHES: join(DOCS, 'epics', '_batches-template.md'),
  STORY: join(DOCS, 'epics', '_story-template.md'),
  MERGER: join(AGENTS, 'sl-merger.md'),
  BUILDER: join(AGENTS, 'sl-builder.md'),
  FAST: join(REPO, 'kit', 'skills', '.claude', 'skills', 'sl-fast-checks', 'SKILL.md'),
  README: join(REPO, 'README.md'),
  REFERENCE: join(REPO, 'docs', 'reference.md'),
  PAGE: join(REPO, 'docs', 'how-sl-kit-works.html'),
}
const read = (p) => readFileSync(p, 'utf8')
const joined = (text) => text.split('\n').map((l) => l.trim()).join(' ').replace(/ {2,}/g, ' ')
const texts = (over = {}) => new Map(Object.values(F).map((p) => [p, joined(over[p] ?? read(p))]))
const name = (p) => relative(REPO, p)

/** DW-1: the sentences that make each rule; each stands in one file, and the other files point there. */
const BATCH_RULE = [
  'The next batch merges only on green.', // kit 1.9.2 (story 113.1): builds overlap, merges wait
  'fix everything together, then run the same complete check again, never one part alone',
  'Never the full browser run at a batch, and none in the middle of an epic.',
]
const PR_RULE = [
  'The unit tests are green on that commit first',
  'ONE full browser run',
  'fix all the listed failures together and commit',
  'A new full run only when the fix touches something every screen uses',
  'it starts no chain and needs a whole new full run, which costs hours',
]
const BATCH_HOME = F.BUILD
const PR_HOME = F.FINISH

/** Files that must send the reader to a rule's home, with the words that do. */
const POINTERS = [
  [F.WORKFLOW, '`docs/workflow/build.md`, "Batch gate"'],
  [F.WORKFLOW, '`docs/workflow/finish-and-release.md`, "The PR\'s checks"'],
  [F.MERGER, '`docs/workflow/build.md`, "Batch gate"'],
  [F.FAST, '`docs/workflow/build.md`, "Batch gate"'],
  [F.FAST, '"The PR\'s checks"'],
  [F.BATCHES, '`docs/workflow/build.md`, "Batch gate"'],
  [F.BATCHES, '"The PR\'s checks"'],
  [F.REFERENCE, '`docs/workflow/build.md`, "Batch gate"'],
  [F.REFERENCE, '`docs/workflow/finish-and-release.md`, "The PR\'s checks"'],
  [F.FINISH, '`docs/reference.md`, "The batch check and the full run"'],
  [F.BUILD, '`docs/reference.md`, "The batch check and the full run"'],
]

function homeProblems(t) {
  const out = []
  for (const [sentences, home] of [[BATCH_RULE, BATCH_HOME], [PR_RULE, PR_HOME]]) {
    for (const s of sentences) {
      const where = [...t].filter(([, text]) => text.includes(s)).map(([p]) => p)
      if (where.length !== 1 || where[0] !== home) out.push(`${s.slice(0, 40)}: ${where.map(name).join(', ') || 'nowhere'}`)
    }
  }
  for (const [file, words] of POINTERS) if (!t.get(file).includes(words)) out.push(`${name(file)} does not point: ${words}`)
  return out
}

/** DW-2: the old sentences that ordered or allowed a full run at a batch merge. */
const OLD = [
  'unless the batch changed a shared file',
  '`commands.verifyPr` once at this merge',
  'then `commands.verifyPr` runs once at that merge',
  'the full suite only when a shared file changed',
  'Never the full chain, unless',
  'one light check per batch merge',
  'one light check, run once by the merger',
  'the full suite when a fix touches a shared file',
  'the full suite when it touches a shared file',
  'the batch gate runs `commands.verifyPr`',
]
function oldProblems(t) {
  return [...t].flatMap(([p, text]) => OLD.filter((s) => text.includes(s)).map((s) => `${name(p)}: ${s}`))
}

/** The sections new in 1.8.5, cut out of their files, for the line length. */
function sectionOf(text, from, to) {
  const a = text.indexOf(from)
  const b = text.indexOf(to, a + from.length)
  return a < 0 || b < 0 ? '' : text.slice(a, b)
}

const scratch = []
afterAll(() => scratch.forEach((d) => rmSync(d, { recursive: true, force: true })))

function defaultsOfOptIn() {
  const dir = mkdtempSync(join(tmpdir(), 'kit-rules-'))
  scratch.push(dir)
  mkdirSync(join(dir, '.saen'))
  writeFileSync(
    join(dir, '.saen', 'process.json'),
    JSON.stringify({ layers: ['core'], commands: { verifyCommit: 'x', verifyPr: 'y' }, productRules: 'RULES.md' }),
  )
  spawnSync('git', ['init', '-q'], { cwd: dir })
  const url = pathToFileURL(join(REPO, 'kit', 'core', '.saen', 'opt-in.mjs')).href
  const run = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `import('${url}').then((m) => console.log(JSON.stringify(m.readWorkTreeSettings(process.argv[1]))))`, dir],
    { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, SAEN_STATE_DIR: join(dir, 'state') } },
  )
  return JSON.parse(run.stdout).settings
}

describe('kit 1.8.5 docs', () => {
  const t = texts()

  it('DW-1: the batch rule and the PR rule each stand in one file; the others point there', () => {
    expect(homeProblems(t)).toEqual([])
  })

  it('DW-1: a rule said in a second file, or a missing pointer, is found', () => {
    const twice = texts({ [F.MERGER]: read(F.MERGER) + '\n' + BATCH_RULE[0] })
    expect(homeProblems(twice).join(' ')).toContain('The next batch merges only on green')
    const gone = texts({ [F.WORKFLOW]: read(F.WORKFLOW).replace('"Batch gate"', '"Gate"') })
    expect(homeProblems(gone).join(' ')).toContain('does not point')
  })

  it('DW-1: the batch rule names the batch check, the target, the exception and the 1.8.4 fallback', () => {
    const b = t.get(F.BUILD)
    for (const s of ['node .saen/batch-check.mjs --epic', 'about 10 minutes', '**Fixes batch check**', 'commands.keyChecks', 'the 1.8.4 light check'])
      expect(b, s).toContain(s)
  })

  it('DW-1: the PR rule has the shard minimum, the re-run, the full run list and the cost of a missing complete', () => {
    const f = t.get(F.FINISH)
    for (const s of ['room for 6 shards', 'rerun.mjs --run <dir> --since <full run commit>', '--parts units,units-shared', 'lists every failure', '`complete`'])
      expect(f, s).toContain(s)
  })

  it('DW-2: no kit text orders or allows verifyPr or the full suite at a batch merge', () => {
    const every = readdirSync(join(REPO, 'kit'), { recursive: true }).filter((p) => p.endsWith('.md')).map((p) => join(REPO, 'kit', p))
    expect(every.length).toBeGreaterThan(30)
    expect(oldProblems(new Map([...t, ...every.map((p) => [p, joined(read(p))])]))).toEqual([])
  })

  it('DW-2: an old sentence put back is found', () => {
    const back = texts({ [F.MERGER]: read(F.MERGER) + '\nNever the full suite at a batch merge, unless the batch changed a shared file.' })
    expect(oldProblems(back)).toHaveLength(1)
  })

  it('DW-3: settings.md has every new key, each with its default from opt-in.mjs', () => {
    const s = defaultsOfOptIn()
    const doc = t.get(F.SETTINGS)
    const want = [
      ['commands.unitAll', s.commands.unitAll, 'not set'],
      ['commands.unitShared', s.commands.unitShared, 'not set'],
      ['commands.keyChecks', s.commands.keyChecks, 'not set'],
      ['batchCheck.targetMinutes', s.batchCheck.targetMinutes, '10 when missing'],
      ['batchCheck.mapMaxCommits', s.batchCheck.mapMaxCommits, '60 when missing'],
      ['fullCheck.minShards', s.fullCheck.minShards, '6 and 2 when missing'],
      ['fullCheck.cpuPerShard', s.fullCheck.cpuPerShard, '6 and 2 when missing'],
      ['fullCheck.only', s.fullCheck.only, 'none when missing'],
      ['broker.stackHoldMinutes', s.broker.stackHoldMinutes, '30 when missing'],
      ['settingsSilenced', s.settingsSilenced, '`{}` when missing'],
    ]
    for (const [key, value, words] of want) {
      expect(doc, key).toContain('`' + key + '`')
      expect(doc, `${key} default`).toContain(words)
      expect(value === null || typeof value === 'number' || Array.isArray(value) || typeof value === 'object').toBe(true)
    }
    expect([s.batchCheck.targetMinutes, s.batchCheck.mapMaxCommits]).toEqual([10, 60])
    expect([s.fullCheck.minShards, s.fullCheck.cpuPerShard, s.fullCheck.only]).toEqual([6, 2, []])
    expect([s.broker.stackHoldMinutes, s.settingsSilenced, s.commands.unitAll]).toEqual([30, {}, null])
  })

  it('DW-3: R7 and R5 reach the docs: `$SAEN_CPUS` in the unit rows, `FULL` in `runChecks`', () => {
    const doc = t.get(F.SETTINGS)
    expect(doc).toContain('It reads `$SAEN_CPUS`')
    expect(doc).toContain('the one line `FULL` there means every browser check')
  })

  it('DW-4: the fast-checks skill shows checksForChange with its three answers, the saved map and going on after red', () => {
    const f = t.get(F.FAST)
    for (const s of ["console.log('SHARED')", "console.log('FULL')", 'SAEN_MAP_DIR', 'SAEN_KEEP_GOING', 'SAEN_COMPLETE_FILE', 'echo complete', 'SAEN_SHARDS', 'SAEN_RUN_DIR'])
      expect(f, s).toContain(s)
  })

  it('DW-4: the reference holds the variables once, with the commands each is for', () => {
    const r = t.get(F.REFERENCE)
    for (const v of ['SAEN_SHARDS', 'SAEN_KEEP_GOING', 'SAEN_MAP_DIR', 'SAEN_RUN_DIR', 'SAEN_COMPLETE_FILE', 'SAEN_CPUS', 'SAEN_FILES'])
      expect(r, v).toContain('`' + v + '`')
    expect(r).toContain('`commands.failureList` prints `name<TAB>text` lines')
    expect(r).toContain('supports `FULL` in `$SAEN_FILES`')
    expect(r).toContain('Nothing here applies until `commands.unitAll` is set')
  })

  it('DW-5: one line for a release with a migration', () => {
    expect(t.get(F.FINISH)).toContain('A release with a migration proves a fresh backup first.')
  })

  it('DW-6: the token, failure log and stricter-tests steps stand at READY, the batch merge and before the PR', () => {
    const b = t.get(F.BUILD)
    expect(b).toContain('At READY, also run `node .saen/token-collect.mjs --epic <epic folder>`')
    expect(b).toContain('The coordinator runs `node .saen/token-collect.mjs --epic <epic folder>`, explains each failure that `node .saen/failure-log.mjs list --epic <epic folder> --open` lists')
    const f = t.get(F.FINISH)
    for (const s of ['stricter-tests.json', 'node .saen/token-collect.mjs --epic <folder>', 'failure-log.mjs list --epic <folder> --open', 'add --epic <folder> --what "High: ..."'])
      expect(f, s).toContain(s)
  })

  it('DW-7: the flow page shows the new order, in light mode only', () => {
    const p = read(F.PAGE)
    expect(p).toContain('One batch check')
    expect(p).toContain('node .saen/batch-check.mjs --epic <folder>')
    expect(p).toContain('after the unit tests are green on that commit')
    expect(p).toContain('color-scheme:light')
    expect(p).not.toMatch(/prefers-color-scheme:\s*dark|data-theme=.?dark|light-dark\(/)
    expect(p).not.toContain('record light-check')
  })

  it('DW-8: public text lines of the new sections are at most 120 characters', () => {
    const parts = [
      sectionOf(read(F.BUILD), '### Batch gate (step 5)', '`/sl-epic-review`'),
      sectionOf(read(F.FINISH), "**The PR's checks**", 'These lines print before'),
      sectionOf(read(F.REFERENCE), '### The batch check and the full run (kit 1.8.5)', '### Usage and the token hook'),
      read(F.WORKFLOW).split('\n').filter((l) => l.includes('Check order')).join('\n'),
    ]
    expect(parts.every((x) => x.length > 0)).toBe(true)
    const long = parts.flatMap((x) => x.split('\n')).filter((l) => l.length > 120 && !l.startsWith('|'))
    expect(long).toEqual([])
  })

  it('DW-8: the new-file limits for scripts are still 500 lines and 40,960 bytes', () => {
    const budget = JSON.parse(read(join(REPO, 'tests', 'fixtures', 'kit', 'size-budget.json')))
    expect(budget.newFile['.mjs']).toMatchObject({ lines: 500, bytes: 40960 })
  })
})
