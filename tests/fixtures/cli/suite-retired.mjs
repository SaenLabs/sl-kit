import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ALL,
  CASE_SENSITIVE_DISK,
  KIT_A,
  KIT_B,
  LEGACY,
  LOCK,
  LOWER,
  UPPER,
  check,
  copyKit,
  exact,
  makeRepo,
  noteLines,
  opLines,
  put,
  read,
  refusalLines,
  rewriteConfig,
  snapshot,
  sync,
} from './helpers.mjs'

// Story 97.3, final-review round (H1, L1 and the owner's sweep): when `sync` may
// rename or remove a retired path, and when it must leave a file alone. Registered
// from tests/cli/process-command.test.mjs. The rule is in src/process/retire.mjs.

const OWN = "# this repo's own final check\n"
// This repo's own kit (kit/). The kit 1.4.0 tests below read it, and are skipped,
// visibly, in a checkout that does not have it yet.
const KIT_NOW = fileURLToPath(new URL('../../../kit/', import.meta.url))
const HAS_KIT_NOW = existsSync(join(KIT_NOW, 'kit.json'))
const KIT_A_LOWER = readFileSync(join(KIT_A, 'skills', LOWER), 'utf8')
const KIT_B_UPPER = readFileSync(join(KIT_B, 'skills', UPPER), 'utf8')
const DEFAULT_EXCLUDE = [{ path: 'docs/not-in-the-kit.md', reason: 'this repo keeps its own' }]
const excluding = (...paths) => (c) => {
  c.exclude = [...DEFAULT_EXCLUDE, ...paths.map((path) => ({ path, reason: 'keeps its own' }))]
}
const layers = (...ls) => (c) => {
  c.layers = ls
}
const lockFiles = (repo) => Object.keys(JSON.parse(read(repo, LOCK)).files)

/** Runs the dry run, then the real run, and checks the dry run wrote nothing and said what the real run then did. */
function dryThenReal(repo, kit, extra = []) {
  const before = snapshot(repo)
  const dry = sync(repo, ['--dry-run', ...extra], kit)
  expect(snapshot(repo), 'the dry run wrote nothing').toEqual(before)
  const real = sync(repo, extra, kit)
  expect(real.code, 'the dry run exits as the real run does').toBe(dry.code)
  expect(noteLines(real.lines)).toEqual(noteLines(dry.lines))
  expect(refusalLines(real.lines)).toEqual(refusalLines(dry.lines))
  if (real.code === 0) expect(opLines(real.lines)).toEqual(opLines(dry.lines))
  else expect(snapshot(repo), 'a refused run wrote nothing').toEqual(before)
  return real
}

const KEPT_EXCLUDED = `note: ${LOWER} is retired but left as it is: it differs only by letter case from ${UPPER}, excluded in .saen/process.json`
const KEPT_LAYER = `note: ${LOWER} is retired but left as it is: it differs only by letter case from ${UPPER}, a kit path of layer "skills", which this repo does not take`
const KEPT_UNOWNED = (p) => `note: ${p} is retired but left as it is: the lock does not list it, so the kit did not put it there`
const RENAME = `rename ${LOWER} -> ${UPPER}`

// {first adoption, upgrade, same version} x {in the lock, not} x {excluded, layer not taken, layer taken}
// for the retired path that differs from a kit path only by letter case (LOWER -> UPPER, layer skills),
// for a retired path with no kit spelling (LEGACY), and for plain kit paths.
const cases = [
  // ---- LOWER, first adoption (no lock): the repo's own copy ----
  {
    name: 'first adoption, kit spelling excluded: the own file stays',
    setup: () => withOwn(makeRepo(['core', 'skills'], excluding(UPPER))),
    code: 0, keep: { [LOWER]: OWN }, gone: [UPPER], notes: [KEPT_EXCLUDED], noOps: /^(rename|remove) /, lockLacks: [LOWER, UPPER],
  },
  {
    name: 'first adoption, layer not taken: the own file stays',
    setup: () => withOwn(makeRepo(['core'])),
    code: 0, keep: { [LOWER]: OWN }, gone: [UPPER], notes: [KEPT_LAYER], noOps: /^(rename|remove) /, lockLacks: [LOWER, UPPER],
  },
  {
    name: 'first adoption, layer taken: renamed and replaced',
    setup: () => withOwn(makeRepo(['core', 'skills'])),
    code: 0, keep: { [UPPER]: KIT_B_UPPER }, gone: [LOWER], ops: [RENAME, `replace ${UPPER}`],
  },
  {
    name: 'first adoption, the retired path itself excluded: it stays and its kit spelling is refused',
    setup: () => withOwn(makeRepo(['core', 'skills'], excluding(LOWER))),
    code: 1, keep: { [LOWER]: OWN }, notes: [`note: ${LOWER} is retired but left as it is: it is excluded in .saen/process.json`],
    refusal: /^refused: \.claude\/skills\/old-final-PR-check\/SKILL\.md differs from the excluded path \.claude\/skills\/old-final-pr-check\/SKILL\.md only by letter case/,
  },
  // ---- LOWER, upgrade from kit A: in the lock ----
  {
    name: 'upgrade, locked, kit spelling now excluded: the file stays and leaves the lock',
    setup: () => then(synced(ALL), excluding(UPPER)),
    code: 0, keep: { [LOWER]: KIT_A_LOWER }, gone: [UPPER], ops: [`unlock ${LOWER}`], notes: [KEPT_EXCLUDED], lockLacks: [LOWER, UPPER],
  },
  {
    name: 'upgrade, locked, layer now dropped: the file stays and leaves the lock',
    setup: () => then(synced(ALL), layers('core', 'checkpoint', 'extra')),
    code: 0, keep: { [LOWER]: KIT_A_LOWER }, ops: [`unlock ${LOWER}`, 'unlock .claude/skills/old-next/SKILL.md'], notes: [KEPT_LAYER],
  },
  {
    name: 'upgrade, locked, layer taken: renamed',
    setup: () => synced(ALL),
    code: 0, keep: { [UPPER]: KIT_B_UPPER }, gone: [LOWER], ops: [RENAME, `update ${UPPER}`], lockLacks: [LOWER],
  },
  // ---- LOWER, upgrade from kit A: not in the lock (the repo's own copy) ----
  {
    name: 'upgrade, not locked, kit spelling excluded: the own file stays',
    setup: () => then(withOwn(synced(['core'])), layers('core', 'skills'), excluding(UPPER)),
    code: 0, keep: { [LOWER]: OWN }, gone: [UPPER], notes: [KEPT_EXCLUDED], noOps: /^(rename|remove) \.claude/,
  },
  {
    name: 'upgrade, not locked, layer not taken: the own file stays',
    setup: () => withOwn(synced(['core'])),
    code: 0, keep: { [LOWER]: OWN }, notes: [KEPT_LAYER], noOps: /^(rename|remove) \.claude/,
  },
  {
    name: 'upgrade, not locked, layer newly taken: renamed and replaced (the first adoption of the layer)',
    setup: () => then(withOwn(synced(['core'])), layers('core', 'skills')),
    code: 0, keep: { [UPPER]: KIT_B_UPPER }, gone: [LOWER], ops: [RENAME, `replace ${UPPER}`],
  },
  {
    name: 'upgrade, not locked, layer already taken: the own file stays and its kit spelling is refused',
    setup: () => then(withOwn(synced(['core', 'skills'], excluding(LOWER))), excluding()),
    code: 1, keep: { [LOWER]: OWN }, notes: [KEPT_UNOWNED(LOWER)],
    refusal: /^refused: \.claude\/skills\/old-final-pr-check differs from \.claude\/skills\/old-final-PR-check only by letter case \(kit path \.claude\/skills\/old-final-PR-check\/SKILL\.md\)/,
  },
  // ---- LOWER, same version (lock from kit B) ----
  {
    name: 'same version, not locked, layer newly taken: renamed and replaced',
    setup: () => then(withOwn(synced(['core'], undefined, KIT_B)), layers('core', 'skills')),
    code: 0, keep: { [UPPER]: KIT_B_UPPER }, gone: [LOWER], ops: [RENAME, `replace ${UPPER}`],
  },
  {
    name: 'same version, not locked, layer not taken: the own file stays',
    setup: () => withOwn(synced(['core'], undefined, KIT_B)),
    code: 0, keep: { [LOWER]: OWN }, notes: [KEPT_LAYER], noOps: /./,
  },
  // ---- LEGACY: a retired path with no kit spelling ----
  {
    name: 'first adoption, an own copy of a retired path: removed with its empty folders',
    setup: () => then(makeRepo(['core']), (c) => c, LEGACY),
    code: 0, gone: [LEGACY, 'docs/old'], ops: [`remove ${LEGACY}`],
  },
  {
    name: 'first adoption, retired path excluded: it stays',
    setup: () => then(makeRepo(['core'], excluding(LEGACY)), (c) => c, LEGACY),
    code: 0, keep: { [LEGACY]: OWN }, notes: [`note: ${LEGACY} is retired but left as it is: it is excluded in .saen/process.json`], noOps: /^remove /,
  },
  {
    name: 'first adoption, retired path excluded in another letter case: it stays',
    setup: () => then(makeRepo(['core'], excluding('docs/old/deep/legacy.md')), (c) => c, LEGACY),
    code: 0, keep: { [LEGACY]: OWN }, noOps: /^remove /,
    notes: [`note: ${LEGACY} is retired but left as it is: it differs only by letter case from docs/old/deep/legacy.md, excluded in .saen/process.json`],
  },
  {
    name: 'upgrade, locked: removed; a folder holding another file of the repo stays',
    setup: () => then(synced(['core']), (c) => c, 'docs/old/keep.md'),
    code: 0, keep: { 'docs/old/keep.md': OWN }, gone: [LEGACY, 'docs/old/deep'], ops: [`remove ${LEGACY}`],
  },
  {
    name: 'upgrade, locked, now excluded: it stays and leaves the lock',
    setup: () => then(synced(['core']), excluding(LEGACY)),
    code: 0, keep: { [LEGACY]: readFileSync(join(KIT_A, 'core', LEGACY), 'utf8') }, ops: [`unlock ${LEGACY}`], lockLacks: [LEGACY],
    notes: [`note: ${LEGACY} is retired but left as it is: it is excluded in .saen/process.json`],
  },
  {
    name: 'upgrade, not locked: the own file stays',
    setup: () => then(synced(['core'], excluding(LEGACY)), excluding(), LEGACY),
    code: 0, keep: { [LEGACY]: OWN }, notes: [KEPT_UNOWNED(LEGACY)], noOps: /^remove /,
  },
  {
    name: 'same version, not locked: the own file stays',
    setup: () => then(synced(['core'], undefined, KIT_B), (c) => c, LEGACY),
    code: 0, keep: { [LEGACY]: OWN }, notes: [KEPT_UNOWNED(LEGACY)], noOps: /./,
  },
  // ---- kit paths ----
  {
    name: 'first adoption, kit path excluded: the own file stays and is not locked',
    setup: () => then(makeRepo(['core'], excluding('docs/WORKFLOW.md')), (c) => c, 'docs/WORKFLOW.md'),
    kit: KIT_A, code: 0, keep: { 'docs/WORKFLOW.md': OWN }, lockLacks: ['docs/WORKFLOW.md'], noOps: /WORKFLOW/,
  },
  {
    name: 'first adoption, kit path of a layer not taken: the own file stays',
    setup: () => then(makeRepo(['core']), (c) => c, '.claude/skills/old-next/SKILL.md'),
    kit: KIT_A, code: 0, keep: { '.claude/skills/old-next/SKILL.md': OWN }, noOps: /old-next/,
  },
  {
    name: 'upgrade, locked kit path now excluded and edited: it stays and leaves the lock',
    setup: () => then(synced(['core']), excluding('docs/WORKFLOW.md'), 'docs/WORKFLOW.md'),
    code: 0, keep: { 'docs/WORKFLOW.md': OWN }, ops: ['unlock docs/WORKFLOW.md'], lockLacks: ['docs/WORKFLOW.md'],
  },
  {
    name: 'a kit path excluded in another letter case is refused',
    setup: () => then(makeRepo(['core'], excluding('docs/workflow.md')), (c) => c, 'docs/WORKFLOW.md'),
    kit: KIT_A, code: 1, keep: { 'docs/WORKFLOW.md': OWN },
    refusal: /^refused: docs\/WORKFLOW\.md differs from the excluded path docs\/workflow\.md only by letter case/,
  },
]

function withOwn(repo) {
  put(repo, LOWER, OWN)
  return repo
}
function synced(ls, patch, kit = KIT_A) {
  const repo = makeRepo(ls, patch)
  expect(sync(repo, [], kit).code).toBe(0)
  return repo
}
/** Applies settings changes, then writes the repo's own bytes at each path given. */
function then(repo, ...steps) {
  for (const s of steps) {
    if (typeof s === 'string') put(repo, s, OWN)
    else rewriteConfig(repo, s)
  }
  return repo
}

export function registerRetiredSuite() {
  describe('which retired paths sync renames or removes (owner rule, README C6)', () => {
    it('H1: sync never removes the repo\'s own file when the kit spelling is excluded', () => {
      // the final review's reproduction (a): layers core + skills, the kit spelling excluded
      const repo = withOwn(makeRepo(['core', 'skills'], excluding(UPPER)))
      const r = dryThenReal(repo, KIT_B)
      expect(r.code).toBe(0)
      expect(r.lines).not.toContain(`remove ${LOWER}`)
      expect(readdirSync(join(repo, '.claude/skills')).sort()).toEqual(['old-final-pr-check', 'old-next'])
      expect(read(repo, LOWER)).toBe(OWN)
      expect(noteLines(r.lines)).toEqual([KEPT_EXCLUDED])
      expect(check(repo, KIT_B).code).toBe(0)
    })

    it('H1: sync never removes the repo\'s own file when the kit spelling\'s layer is not taken', () => {
      // reproduction (b): layers ["core"] only; .claude/skills used to vanish entirely
      const repo = withOwn(makeRepo(['core']))
      const r = dryThenReal(repo, KIT_B)
      expect(r.code).toBe(0)
      expect(readdirSync(join(repo, '.claude/skills'))).toEqual(['old-final-pr-check'])
      expect(read(repo, LOWER)).toBe(OWN)
      expect(noteLines(r.lines)).toEqual([KEPT_LAYER])
    })

    it('--force does not override the floor or ownership', () => {
      for (const make of [
        () => withOwn(makeRepo(['core', 'skills'], excluding(UPPER))),
        () => withOwn(makeRepo(['core'])),
        () => then(synced(['core'], excluding(LEGACY)), excluding(), LEGACY),
      ]) {
        const repo = make()
        const r = dryThenReal(repo, KIT_B, ['--force'])
        expect(r.code).toBe(0)
        expect(opLines(r.lines).filter((l) => /^(rename|remove) /.test(l))).toEqual([])
        expect(noteLines(r.lines)).toHaveLength(1)
      }
    })

    it.each(cases.map((c) => [c.name, c]))('retired-path matrix: %s', (_name, c) => {
      const repo = c.setup()
      const r = dryThenReal(repo, c.kit ?? KIT_B)
      expect(r.code, r.text).toBe(c.code)
      for (const [p, bytes] of Object.entries(c.keep ?? {})) {
        expect(exact(repo, p), p).toBe(true)
        expect(read(repo, p), p).toBe(bytes)
      }
      for (const p of c.gone ?? []) expect(exact(repo, p), p).toBe(false)
      for (const op of c.ops ?? []) expect(opLines(r.lines), op).toContain(op)
      if (c.noOps) expect(opLines(r.lines).filter((l) => c.noOps.test(l))).toEqual([])
      if (c.notes) expect(noteLines(r.lines)).toEqual(c.notes)
      if (c.refusal) expect(refusalLines(r.lines).some((l) => c.refusal.test(l)), r.text).toBe(true)
      if (c.code === 0) {
        for (const p of c.lockLacks ?? []) expect(lockFiles(repo), p).not.toContain(p)
        expect(check(repo, c.kit ?? KIT_B).code, 'check is green after the sync').toBe(0)
      }
    })

    it('same version, an own file at the retired spelling beside the synced kit spelling: depends on the disk', () => {
      const repo = synced(['core', 'skills'], undefined, KIT_B)
      put(repo, LOWER, OWN) // a case-ignoring disk writes this into the kit's own old-final-PR-check folder
      const r = dryThenReal(repo, KIT_B)
      if (CASE_SENSITIVE_DISK) {
        // two files: the repo's own one is not the kit's, so it stays, and the kit's is untouched
        expect(r.code).toBe(0)
        expect(noteLines(r.lines)).toEqual([KEPT_UNOWNED(LOWER)])
        expect(read(repo, LOWER)).toBe(OWN)
        expect(read(repo, UPPER)).toBe(KIT_B_UPPER)
      } else {
        // one file: the kit's file was edited, so sync refuses and names it
        expect(r.code).toBe(1)
        expect(refusalLines(r.lines)).toEqual([`refused: ${UPPER} was edited locally; --force overwrites it`])
        expect(readdirSync(join(repo, '.claude/skills/old-final-PR-check'))).toEqual(['SKILL.md'])
      }
    })
  })

  describe('letter case and folders on the way to a kit path (L1)', () => {
    it('sync refuses a kit path whose folder exists in another letter case', () => {
      const repo = makeRepo(['core'])
      put(repo, 'Docs/own.md', OWN)
      const r = dryThenReal(repo, KIT_A)
      expect(r.code).toBe(1)
      expect(refusalLines(r.lines)).toContain(
        'refused: Docs differs from docs only by letter case (kit path docs/WORKFLOW.md); rename or remove it first',
      )
      expect(readdirSync(repo).sort()).toEqual(['.saen', 'Docs'])
      expect(exact(repo, LOCK)).toBe(false)
    })

    it('sync refuses a kit path whose folder is a file', () => {
      const repo = makeRepo(['core'])
      put(repo, 'docs', OWN)
      const r = dryThenReal(repo, KIT_A)
      expect(r.code).toBe(1)
      expect(refusalLines(r.lines)).toContain('refused: docs is a file, so docs/WORKFLOW.md cannot be written under it; rename or remove it first')
      expect(read(repo, 'docs')).toBe(OWN)
    })
  })

  describe('a case-only rename moves a whole folder', () => {
    it('the rename carries the repo\'s other files in the folder along and says so', () => {
      const repo = synced(ALL)
      put(repo, '.claude/skills/old-final-pr-check/notes.md', OWN)
      const r = dryThenReal(repo, KIT_B)
      expect(r.code).toBe(0)
      expect(r.lines).toContain(RENAME)
      expect(noteLines(r.lines)).toEqual([
        'note: .claude/skills/old-final-pr-check/notes.md moves to .claude/skills/old-final-PR-check/notes.md with its folder',
      ])
      expect(readdirSync(join(repo, '.claude/skills/old-final-PR-check')).sort()).toEqual(['SKILL.md', 'notes.md'])
      expect(read(repo, '.claude/skills/old-final-PR-check/notes.md')).toBe(OWN)
    })

    it('the rename does not run when it would move a file the repo excludes', () => {
      const notes = '.claude/skills/old-final-pr-check/notes.md'
      const repo = then(synced(ALL), excluding(notes), notes)
      const r = dryThenReal(repo, KIT_B)
      expect(r.code).toBe(1) // the kit spelling would be written into the old folder: refused
      expect(noteLines(r.lines)).toEqual([
        `note: ${LOWER} is retired but left as it is: renaming its folder would also move ${notes}, and that file is excluded in .saen/process.json`,
      ])
      expect(read(repo, notes)).toBe(OWN)
      expect(read(repo, LOWER)).toBe(KIT_A_LOWER)
    })

    it('kit paths inside a renamed folder are written after the rename, under the kit spelling', () => {
      const extraOld = '.claude/skills/old-final-pr-check/extra.md'
      const extraNew = '.claude/skills/old-final-PR-check/extra.md'
      const kitA2 = copyKit(KIT_A, (k) => k.layers.skills.files.push(extraOld))
      put(join(kitA2, 'skills'), extraOld, 'extra, kit A\n')
      const kitC = copyKit(KIT_B, (k) => {
        k.layers.skills.files.push(extraNew)
        k.retired.push(extraOld)
      })
      put(join(kitC, 'skills'), extraNew, 'extra, kit C\n')
      const repo = synced(ALL, undefined, kitA2)
      const r = dryThenReal(repo, kitC)
      expect(r.code, r.text).toBe(0)
      expect(readdirSync(join(repo, '.claude/skills')).sort()).toEqual(['old-final-PR-check', 'old-next', 'old-sync-it'])
      expect(read(repo, extraNew)).toBe('extra, kit C\n')
      expect(read(repo, UPPER)).toBe(KIT_B_UPPER)
      expect(lockFiles(repo)).toEqual(expect.arrayContaining([UPPER, extraNew]))
      expect(check(repo, kitC).code).toBe(0)
    })
  })

  describe('the lock is written last', () => {
    it('an interrupted sync keeps the old lock, and the next sync finishes without taking the kit\'s file for the repo\'s own', () => {
      const repo = synced(ALL)
      const lockBefore = read(repo, LOCK)
      // the folder rename runs, then the write into the renamed file fails
      chmodSync(join(repo, LOWER), 0o444)
      let failed = false
      try {
        failed = sync(repo, [], KIT_B).code !== 0
      } finally {
        for (const p of [UPPER, LOWER]) if (exact(repo, p)) chmodSync(join(repo, p), 0o644)
      }
      expect(failed).toBe(true)
      expect(read(repo, LOCK)).toBe(lockBefore)
      expect(exact(repo, UPPER)).toBe(true) // the rename had run
      expect(read(repo, UPPER)).toBe(KIT_A_LOWER) // and the write had not
      const again = sync(repo, [], KIT_B)
      expect(again.code, again.text).toBe(0)
      expect(again.lines).toContain(`update ${UPPER}`) // the lock's entry for the old spelling still counts
      expect(check(repo, KIT_B).code).toBe(0)
    })

    it('an edit made to the renamed file before the finishing sync is refused, not replaced', () => {
      const repo = synced(ALL)
      // the file a case-ignoring disk (or a hand rename) now spells the kit's way, edited
      const lower = join(repo, '.claude/skills/old-final-pr-check')
      const tmp = join(repo, '.claude/skills/tmp-rename')
      mkdirSync(tmp)
      writeFileSync(join(tmp, 'SKILL.md'), `${KIT_A_LOWER}my own line\n`)
      rmSync(lower, { recursive: true })
      renameSync(tmp, join(repo, '.claude/skills/old-final-PR-check'))
      const r = dryThenReal(repo, KIT_B)
      expect(r.code).toBe(1)
      expect(refusalLines(r.lines)).toEqual([`refused: ${UPPER} was edited locally; --force overwrites it`])
    })
  })

  // Story 100.2, DW-2: kit 1.4.0 renames the seven skills under the old prefix to sl-* and retires the old paths. The
  // repo on 1.3.0 is synced from a copy of this checkout's kit with the skills put back at their old paths, as 1.3.0
  // had them. kit/kit.json keeps those paths in `retired` for a repo still on 1.3.0 or older (story 103.6, DW-3).
  const OLD_PREFIX = 'rav-'
  describe.skipIf(!HAS_KIT_NOW)('kit 1.4.0: the old-prefix skills are retired and the sl- skills added (story 100.2, DW-2)', () => {
    const RENAMED = [
      ['checkpoint', 'sync-it'],
      ['skills', 'epic-new'],
      ['skills', 'epic-review'],
      ['skills', 'final-PR-check'],
      ['skills', 'next'],
      ['skills', 'pr-review'],
      ['skills', 'verify-story'],
    ]
    // Skills that are new in 1.4.0 and have no predecessor under the old prefix: the 1.3.0 kit did not have them, so the upgrade adds them.
    const NEW_IN_140 = [['skills', 'fast-checks']]
    // The same for the skill added in 1.5.0 (story 101.11). The 1.3.0 layout leaves out both lists' skills.
    const NEW_IN_150 = [['skills', 'quality']]
    // The same for the skill added in 1.9.2 (story 113.9).
    const NEW_IN_192 = [['skills', 'drive']]
    const NEW_SINCE_130 = [...NEW_IN_140, ...NEW_IN_150, ...NEW_IN_192]
    const oldPath = (name) => `.claude/skills/${OLD_PREFIX}${name}/SKILL.md`
    const newPath = (name) => `.claude/skills/sl-${name}/SKILL.md`
    const toOld = (p) => p.replace(/^\.claude\/skills\/sl-/, `.claude/skills/${OLD_PREFIX}`)

    /** This checkout's kit as 1.3.0 laid it out: the skills at their old paths, none of them retired. */
    function kitOn130() {
      const fresh = new Set(NEW_SINCE_130.map(([, name]) => newPath(name)))
      const kit = copyKit(KIT_NOW, (k) => {
        k.kitVersion = '1.3.0'
        for (const layer of Object.keys(k.layers)) {
          k.layers[layer].files = k.layers[layer].files.filter((p) => !fresh.has(p)).map(toOld)
        }
        k.retired = k.retired.filter((p) => !p.startsWith(`.claude/skills/${OLD_PREFIX}`) || p === oldPath('final-pr-check'))
      })
      for (const [layer, name] of NEW_SINCE_130) {
        rmSync(join(kit, layer, '.claude/skills', `sl-${name}`), { recursive: true })
      }
      for (const [layer, name] of RENAMED) {
        renameSync(join(kit, layer, '.claude/skills', `sl-${name}`), join(kit, layer, '.claude/skills', `${OLD_PREFIX}${name}`))
      }
      return kit
    }
    /**
     * Kit 1.5.0 lists `.saen/quality-floor.mjs`, and `check` runs it (story 101.7): the floor reads the repo's settings
     * from a git work tree, and wants each of lint, typecheck, secrets and deps set (here, as real-looking commands).
     * The 1.3.0 repo has neither, so a repo that has synced 1.5.0 is made to meet the floor before it is checked.
     */
    function withQualityFloor(repo) {
      execFileSync('git', ['init', '-q'], { cwd: repo })
      rewriteConfig(repo, (c) => {
        Object.assign(c.commands, {
          lint: 'run-lint',
          typecheck: 'run-typecheck',
          secrets: 'run-secrets',
          deps: 'run-deps',
        })
      })
    }
    function repoOn130(layers) {
      const repo = makeRepo(layers)
      const r = sync(repo, [], kitOn130())
      expect(r.code, r.text).toBe(0)
      return repo
    }

    it('kit.json lists the sl- paths and retires the seven old-prefix paths', () => {
      const kit = JSON.parse(readFileSync(join(KIT_NOW, 'kit.json'), 'utf8'))
      expect(kit.kitVersion).toBe('1.9.8')
      for (const [layer, name] of RENAMED) {
        expect(kit.layers[layer].files, layer).toContain(newPath(name))
        expect(kit.retired).toContain(oldPath(name))
      }
      for (const [layer, name] of NEW_SINCE_130) {
        expect(kit.layers[layer].files, layer).toContain(newPath(name))
        expect(kit.retired).not.toContain(oldPath(name))
      }
      expect(kit.retired[0]).toBe(oldPath('final-pr-check'))
      expect(JSON.stringify(kit.layers)).not.toContain(OLD_PREFIX)
    })

    it('a repo on 1.3.0 taking checkpoint and skills: each old skill file is removed, each new one added', () => {
      const repo = repoOn130(['core', 'checkpoint', 'skills'])
      for (const [, name] of RENAMED) expect(exact(repo, oldPath(name)), name).toBe(true)
      for (const [, name] of NEW_SINCE_130) expect(exact(repo, newPath(name)), `${name} not on 1.3.0`).toBe(false)
      const r = dryThenReal(repo, KIT_NOW)
      expect(r.code, r.text).toBe(0)
      for (const [layer, name] of RENAMED) {
        expect(exact(repo, oldPath(name)), `${name} removed`).toBe(false)
        expect(read(repo, newPath(name))).toBe(readFileSync(join(KIT_NOW, layer, newPath(name)), 'utf8'))
        expect(r.lines).toContain(`remove ${oldPath(name)}`)
        expect(r.lines).toContain(`add ${newPath(name)}`)
      }
      for (const [layer, name] of NEW_SINCE_130) {
        expect(read(repo, newPath(name))).toBe(readFileSync(join(KIT_NOW, layer, newPath(name)), 'utf8'))
        expect(r.lines).toContain(`add ${newPath(name)}`)
      }
      expect(refusalLines(r.lines)).toEqual([])
      const locked = lockFiles(repo)
      expect(locked.filter((p) => p.includes(OLD_PREFIX))).toEqual([])
      for (const [, name] of RENAMED) expect(locked).toContain(newPath(name))
      withQualityFloor(repo)
      expect(check(repo, KIT_NOW).code).toBe(0)
    })

    it('a locally edited old-prefix next/SKILL.md: sync refuses and names it, and nothing is deleted', () => {
      const repo = repoOn130(['core', 'checkpoint', 'skills'])
      put(repo, oldPath('next'), `${read(repo, oldPath('next'))}my own line\n`)
      const r = dryThenReal(repo, KIT_NOW)
      expect(r.code).toBe(1)
      expect(refusalLines(r.lines)).toEqual([`refused: ${oldPath('next')} is retired and was edited locally; --force removes it`])
      for (const [, name] of RENAMED) expect(exact(repo, oldPath(name)), name).toBe(true)
      for (const [, name] of RENAMED) expect(exact(repo, newPath(name)), name).toBe(false)
    })

    it('a repo that does not take the skills layers: no skill file is added or removed', () => {
      const repo = repoOn130(['core'])
      const r = dryThenReal(repo, KIT_NOW)
      expect(r.code, r.text).toBe(0)
      expect(opLines(r.lines).filter((l) => l.includes('.claude/skills'))).toEqual([])
      expect(existsSync(join(repo, '.claude'))).toBe(false)
    })
  })
}
