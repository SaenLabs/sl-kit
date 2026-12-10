/**
 * process-kit-core-generic.test.mjs — story 108.10, DW-9: the `core` layer assumes no outside stack and no product file.
 *
 * The `core` layer is the part of the kit every adopting repo takes, so no file under `kit/core/` may name an outside
 * service the kit does not need or a file of one product's own setup. The names are a fixed list in
 * `tests/fixtures/kit/core-generic.json`: outside stacks (`stacks`) and product files (`productFiles`). The one
 * exception is the two opt-in recipes of `recipeFiles`, which may name the one database vendor `recipeVendor` as the
 * worked example of a stack (every other name stays caught in them). A name is matched in any letter case, anywhere in a
 * line.
 *
 * The check is a function of the files it reads, so it runs on the kit and on a copy with a name planted in it. The
 * planted copies live in memory only; no kit file is changed.
 */
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'

const REPO = join(__dirname, '..', '..')
const CORE = join(REPO, 'kit', 'core')
const FIXTURE = JSON.parse(readFileSync(join(REPO, 'tests', 'fixtures', 'kit', 'core-generic.json'), 'utf8'))

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))
/** The files of `kit/core/`, path (relative to it) to text; `planted` replaces or adds a file's text. */
function coreFiles(planted = {}) {
  const map = new Map(walk(CORE).map((p) => [relative(CORE, p), readFileSync(p, 'utf8')]))
  for (const [path, text] of Object.entries(planted)) map.set(path, text)
  return map
}
const NAMES = [...FIXTURE.stacks, ...FIXTURE.productFiles]

/** `path:line: <name>` for each name in each line, except the recipe vendor in a recipe file. */
function genericProblems(files, fixture = FIXTURE) {
  const names = [...fixture.stacks, ...fixture.productFiles]
  const problems = []
  for (const [path, text] of files) {
    const recipe = fixture.recipeFiles.includes(path)
    text.split('\n').forEach((line, i) => {
      const lower = line.toLowerCase()
      for (const name of names) {
        if (recipe && name === fixture.recipeVendor) continue
        if (lower.includes(name.toLowerCase())) problems.push(`kit/core/${path}:${i + 1}: ${name}`)
      }
    })
  }
  return problems
}

describe('the core layer names no outside stack and no product file (DW-9)', () => {
  it('no file under kit/core/ holds a name of the fixture list, but the two recipes\' one vendor', () => {
    const files = coreFiles()
    expect(files.size).toBeGreaterThan(50)
    const problems = genericProblems(files)
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('the fixture is a short list of plain names, and its recipes and vendor exist', () => {
    for (const key of ['stacks', 'productFiles', 'recipeFiles']) {
      expect(Array.isArray(FIXTURE[key]), key).toBe(true)
      expect(FIXTURE[key].length, key).toBeGreaterThan(0)
      expect(FIXTURE[key].length, key).toBeLessThanOrEqual(64)
      for (const name of FIXTURE[key]) expect(typeof name === 'string' && name.trim() === name && name.length > 1, `${key}: ${name}`).toBe(true)
    }
    expect(FIXTURE.stacks).toContain(FIXTURE.recipeVendor)
    for (const recipe of FIXTURE.recipeFiles) expect(existsSync(join(CORE, recipe)), recipe).toBe(true)
    expect(new Set(NAMES.map((n) => n.toLowerCase())).size).toBe(NAMES.length)
  })

  it('fails on a copy with one name planted in a core doc, a script or a template, and names the file and the line', () => {
    const targets = ['docs/WORKFLOW.md', 'docs/workflow/build.md', 'docs/epics/_story-template.md', '.saen/broker.mjs']
    for (const path of targets) {
      for (const name of NAMES) {
        const text = coreFiles().get(path)
        const lines = text.split('\n').length
        const problems = genericProblems(coreFiles({ [path]: `${text}\nWe deploy it with ${name} here.\n` }))
        expect(problems, `${path} ${name}`).toEqual([`kit/core/${path}:${lines + 1}: ${name}`])
      }
    }
  })

  it('finds a name in any letter case, in the middle of a line and as a path part', () => {
    for (const planted of ['DOPPLER', 'Stripe keys', 'a(SupaBase)', 'via ./REQUIREPERMISSION.ts', 'in .SAEN/Product.json now']) {
      const problems = genericProblems(coreFiles({ 'docs/process/RULES.md': `${coreFiles().get('docs/process/RULES.md')}\n${planted}\n` }))
      expect(problems, planted).toHaveLength(1)
    }
  })

  it('lets the two recipes name the one database vendor, and no other name, and no other file the vendor', () => {
    const [first, second] = FIXTURE.recipeFiles
    const vendor = FIXTURE.recipeVendor
    for (const recipe of [first, second]) {
      const text = coreFiles().get(recipe)
      expect(genericProblems(coreFiles({ [recipe]: `${text}\n${vendor.toUpperCase()} is the example.\n` })), recipe).toEqual([])
      for (const other of NAMES.filter((n) => n !== vendor)) {
        expect(genericProblems(coreFiles({ [recipe]: `${text}\nAlso ${other}.\n` })), `${recipe} ${other}`).toHaveLength(1)
      }
    }
    const third = 'docs/workflow/recipes/stack-port-check.md'
    expect(FIXTURE.recipeFiles).not.toContain(third)
    expect(genericProblems(coreFiles({ [third]: `${coreFiles().get(third)}\nUses ${vendor}.\n` }))).toHaveLength(1)
  })

  it('a recipe file not named in the fixture gets no exception, also when the fixture lists a path that is not there', () => {
    const files = new Map([['docs/a.md', 'plain\nsupabase\n']])
    expect(genericProblems(files)).toEqual(['kit/core/docs/a.md:2: supabase'])
    expect(genericProblems(files, { ...FIXTURE, recipeFiles: ['docs/a.md'] })).toEqual([])
    expect(genericProblems(files, { ...FIXTURE, recipeFiles: ['docs/other.md'] })).toEqual(['kit/core/docs/a.md:2: supabase'])
  })
})
