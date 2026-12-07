import { describe, it, expect } from 'vitest'
import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PreconditionError, UsageError } from '../../../src/lib/errors.mjs'
import { isPortableRelPath, kitFilePath, readKitFile } from '../../../src/process/kit.mjs'
import { joinInside, kitFileProblem, kitSourcePath } from '../../../src/process/kit-rules.mjs'
import {
  KIT_A,
  LOCK,
  check,
  copyKit,
  makeRepo,
  opLines,
  put,
  read,
  rewriteConfig,
  run,
  runMjs,
  scratch,
  snapshot,
  sync,
  syncedRepo,
} from './helpers.mjs'

// Story 97.3, final-gate fix round 3: kit layer names and paths that stay inside
// their folders (S7), kit and exclude paths limited to printable ASCII so two
// Unicode spellings of one file cannot slip past the checks (S8), a change to the
// lock alone is reported and counted (R2), and a locked path the repo has since
// excluded is named as such (R4). Registered from tests/cli/process-command.test.mjs.

// One file name in its two Unicode spellings: composed (NFC, U+00E9) and
// decomposed (NFD, "e" + U+0301). A Mac disk treats them as one file.
const NFC = 'docs/café.md'
const NFD = 'docs/café.md'
const ASCII_RULE = 'a path part may hold only the ASCII characters A-Z a-z 0-9 . _ @ + -'

/** A copy of kit A with one more layer, whose files are put in the folder the layer name points at. */
function kitWithLayer(name, files) {
  const base = scratch('saenlabs-kit-hostile-')
  const kit = join(base, 'kit')
  cpSync(KIT_A, kit, { recursive: true })
  const json = JSON.parse(readFileSync(join(kit, 'kit.json'), 'utf8'))
  json.layers[name] = { files }
  writeFileSync(join(kit, 'kit.json'), JSON.stringify(json, null, 2))
  for (const f of files) put(join(kit, name), f, 'bytes from outside the kit\n')
  return { kit, base }
}

export function registerRound3Suite() {
  describe('kit layer names, and paths that stay inside their folders (S7)', () => {
    const badNames = ['../outside', '..', '.', 'Core', 'has space', 'core/inner', '-lead', '']
    // (the build step of the command this came from refused these too; this package ships kit/ as it is.)
    it.each(badNames)('loadKit refuses the layer name %j', (name) => {
      const kit = copyKit(KIT_A, (k) => (k.layers[name] = { files: ['docs/x.md'] }))
      const repo = makeRepo(['core'])
      const before = snapshot(repo)
      const r = run(repo, ['sync', '--kit', kit], KIT_A)
      expect(r.code).toBe(2)
      expect(r.error).toBeInstanceOf(UsageError)
      expect(r.text).toContain(`has the layer name ${JSON.stringify(name)}; refused: a layer name must be lower-case ASCII`)
      expect(snapshot(repo)).toEqual(before)
    })

    it('a layer named ../outside, which the settings also list, copies nothing from outside the kit', () => {
      const { kit, base } = kitWithLayer('../outside', ['secret.txt'])
      expect(existsSync(join(base, 'outside', 'secret.txt'))).toBe(true) // the bytes the layer would reach
      const repo = makeRepo(['core', '../outside'])
      const before = snapshot(repo)
      for (const mode of [[], ['--dry-run'], ['--force']]) {
        const r = run(repo, ['sync', '--kit', kit, ...mode], KIT_A)
        expect(r.code, mode.join(' ')).toBe(2)
        expect(r.text, mode.join(' ')).toContain('has the layer name "../outside"; refused:')
        expect(snapshot(repo), mode.join(' ')).toEqual(before)
      }
      expect(existsSync(join(repo, 'secret.txt'))).toBe(false)
    })

    it('every kit file is read from inside the kit folder and its layer folder, whatever reaches the reader', () => {
      const { kit, base } = kitWithLayer('../outside', ['secret.txt'])
      // kitFileProblem (loadKit and the build) refuses it even though the file exists
      expect(kitFileProblem(kit, '../outside', 'secret.txt')).toMatch(/^is listed in kit\.json but \.\.\/outside\/secret\.txt is not inside the kit folder /)
      expect(kitFileProblem(kit, 'core', '../../outside/secret.txt')).toMatch(/is not inside the kit folder/)
      expect(kitFileProblem(kit, 'core', '../checkpoint/.claude/skills/old-sync-it/SKILL.md')).toMatch(/is not inside the kit folder/)
      // the reader sync uses, given a Kit that never went through kit.json's rules
      const hostile = { dir: kit, kitVersion: '1.0.0', layers: { '../outside': ['secret.txt'] }, retired: [] }
      expect(() => readKitFile(hostile, '../outside', 'secret.txt')).toThrow(UsageError)
      expect(() => kitFilePath(hostile, '../outside', 'secret.txt')).toThrow(/is not inside the kit folder/)
      expect(kitFilePath(hostile, 'core', 'docs/WORKFLOW.md')).toBe(join(kit, 'core', 'docs', 'WORKFLOW.md'))
      // the helper the build uses for its output paths too
      expect(joinInside(base, 'kit', 'core')).toBe(join(base, 'kit', 'core'))
      for (const parts of [['..'], ['.'], ['a', '..'], ['..', 'x'], ['a', '..', '..', 'x'], ['/etc']]) {
        expect(joinInside(join(base, 'kit'), ...parts), parts.join('/')).toBeNull()
      }
      expect(kitSourcePath(kit, 'core', 'docs/WORKFLOW.md')).toBe(join(kit, 'core', 'docs', 'WORKFLOW.md'))
      expect(kitSourcePath(kit, '..', 'x.md')).toBeNull()
    })

    it('a layer name in .saen/process.json is only ever looked up in the kit, never joined into a path', () => {
      const repo = makeRepo(['core', '../outside'])
      const r = sync(repo)
      expect(r.code).toBe(2)
      expect(r.text).toContain('layer "../outside" in .saen/process.json is not in kit.json')
      expect(existsSync(join(repo, 'docs'))).toBe(false)
    })
  })

  describe('kit and exclude paths are printable ASCII (S8)', () => {
    it('isPortableRelPath takes ASCII letters, digits and . _ @ + - and nothing else', () => {
      for (const p of ['docs/WORKFLOW.md', '.claude/skills/old-final-PR-check/SKILL.md', 'a/b_c@d+e-f.g', '.saen/x.mjs']) {
        expect(isPortableRelPath(p), p).toBe(true)
      }
      for (const p of [NFC, NFD, 'docs/WORKFLOW.md', 'docs/a b.md', 'docs/a~b.md', 'docs/[x].md', 'docs/x\u001b.md', '../x', 'a//b', '']) {
        expect(isPortableRelPath(p), JSON.stringify(p)).toBe(false)
      }
    })

    it('the kit path of a repo file stored in the other Unicode spelling is refused before anything is written', () => {
      // the repo already lists the layer, so before S8 this was N1's case: the repo's own
      // file at a new kit path; N1's byte compare missed the other spelling and the file was
      // overwritten with exit 0
      const repo = syncedRepo(['core'])
      put(repo, NFD, "the repo's own notes\n")
      expect(readdirSync(join(repo, 'docs'))).toContain('café.md') // stored decomposed
      const kit = copyKit(KIT_A, (k) => k.layers.core.files.push(NFC))
      put(join(kit, 'core'), NFC, 'kit text\n')
      const before = snapshot(repo)
      for (const mode of [[], ['--dry-run'], ['--force']]) {
        const r = run(repo, ['sync', '--kit', kit, ...mode], KIT_A)
        expect(r.code, mode.join(' ')).toBe(2)
        expect(r.error).toBeInstanceOf(UsageError)
        expect(r.text).toContain(`lists the path "docs/caf\\u00e9.md" in layer "core"; refused: ${ASCII_RULE}`)
        expect(snapshot(repo), mode.join(' ')).toEqual(before)
      }
      expect(read(repo, NFD)).toBe("the repo's own notes\n")
    })

    it('sync refuses a kit path or a retired path outside printable ASCII', () => {
      const shipped = copyKit(KIT_A, (k) => k.layers.core.files.push(NFD))
      put(join(shipped, 'core'), NFD, 'x\n')
      const retired = copyKit(KIT_A, (k) => k.retired.push(NFC))
      for (const [kit, why] of [
        [shipped, `lists the path "docs/cafe\\u0301.md" in layer "core"; refused: ${ASCII_RULE}`],
        [retired, `lists the retired path "docs/caf\\u00e9.md"; refused: ${ASCII_RULE}`],
      ]) {
        const r = run(makeRepo(['core']), ['sync', '--kit', kit], KIT_A)
        expect(r.code).toBe(2)
        expect(r.text).toContain(why)
      }
    })

    it.each([
      ['decomposed', NFD, 'docs/cafe\\u0301.md'],
      ['composed', NFC, 'docs/caf\\u00e9.md'],
      ['Kelvin sign', 'docs/WORKFLOW.md', 'docs/WOR\\u212aFLOW.md'], // one file with docs/WORKFLOW.md on a Mac disk
    ])('an exclude entry outside printable ASCII (%s) stops check and sync, as other bad exclude entries do', (_n, path, shown) => {
      const repo = syncedRepo(['core'])
      rewriteConfig(repo, (c) => c.exclude.push({ path, reason: 'this repo keeps its own' }))
      const line = `invalid exclude entry: "${shown}" (${ASCII_RULE})`
      const c = check(repo)
      expect(c.code).toBe(1)
      expect(c.lines).toContain(line)
      const before = snapshot(repo)
      for (const mode of [[], ['--dry-run'], ['--force']]) {
        const r = sync(repo, mode)
        expect(r.code, mode.join(' ')).toBe(1)
        expect(r.error, mode.join(' ')).toBeInstanceOf(PreconditionError)
        expect(r.error?.message).toContain(line)
        expect(snapshot(repo)).toEqual(before)
      }
    })
  })

  describe('a change to the lock alone is reported and counted (R2)', () => {
    const v110 = () => copyKit(KIT_A, (k) => (k.kitVersion = '1.1.0'))
    const LINE = `lock ${LOCK} (kit 1.0.0 -> 1.1.0)`

    it('a kit that differs only in kitVersion: the dry run and the real run print the lock line and count it', () => {
      const repo = syncedRepo(['core', 'checkpoint'])
      const kit = v110()
      const before = snapshot(repo)
      const dry = sync(repo, ['--dry-run'], kit)
      expect(dry.code).toBe(0)
      expect(opLines(dry.lines)).toEqual([LINE])
      expect(dry.lines).toContain('1 would change (dry run, nothing written)')
      expect(snapshot(repo)).toEqual(before)
      const real = sync(repo, [], kit)
      expect(real.code).toBe(0)
      expect(opLines(real.lines)).toEqual(opLines(dry.lines))
      expect(real.lines).toContain('1 changed')
      expect(JSON.parse(read(repo, LOCK)).kitVersion).toBe('1.1.0')
      expect(check(repo, kit).code).toBe(0)
      const again = sync(repo, [], kit)
      expect(opLines(again.lines)).toEqual([])
      expect(again.lines).toContain('0 changed')
    })

    it('a lock whose bytes differ from what sync writes is rewritten, said and counted', () => {
      const repo = syncedRepo(['core'])
      writeFileSync(join(repo, LOCK), JSON.stringify(JSON.parse(read(repo, LOCK)))) // one line, no newline
      const dry = sync(repo, ['--dry-run'])
      expect(opLines(dry.lines)).toEqual([`lock ${LOCK} (kit 1.0.0)`])
      expect(dry.lines).toContain('1 would change (dry run, nothing written)')
      const real = sync(repo)
      expect(opLines(real.lines)).toEqual(opLines(dry.lines))
      expect(real.lines).toContain('1 changed')
      expect(read(repo, LOCK).endsWith('}\n')).toBe(true)
    })

    it('a file change and the lock: both listed, both counted, the lock line after the files', () => {
      const repo = syncedRepo(['core'])
      rewriteConfig(repo, (c) => (c.layers = ['core', 'checkpoint']))
      const dry = sync(repo, ['--dry-run'])
      expect(opLines(dry.lines)).toEqual(['add .claude/skills/old-sync-it/SKILL.md', `lock ${LOCK} (kit 1.0.0)`])
      expect(dry.lines).toContain('2 would change (dry run, nothing written)')
      const real = sync(repo)
      expect(opLines(real.lines)).toEqual(opLines(dry.lines))
      expect(real.lines).toContain('2 changed')
    })
  })

  describe('a locked path the repo has since excluded (R4)', () => {
    it('check names it as excluded but still locked, and the next sync unlocks it', () => {
      const repo = syncedRepo(['core'])
      rewriteConfig(repo, (c) => c.exclude.push({ path: 'docs/WORKFLOW.md', reason: 'this repo keeps its own' }))
      const r = check(repo)
      expect(r.code).toBe(1)
      expect(r.lines).toEqual(['excluded but still locked: docs/WORKFLOW.md; run saenlabs-kit sync'])
      expect(r.text).not.toContain('extra in lock')
      // the script needs no kit for this: it fails with the same line (final-gate run 4)
      const mjs = runMjs(repo)
      expect(mjs.code).toBe(1)
      expect(mjs.lines).toEqual(r.lines)
      const s = sync(repo)
      expect(s.code).toBe(0)
      expect(opLines(s.lines)).toEqual(['unlock docs/WORKFLOW.md', `lock ${LOCK} (kit 1.0.0)`])
      expect(check(repo).code).toBe(0)
      expect(existsSync(join(repo, 'docs/WORKFLOW.md'))).toBe(true) // the file stays: it is the repo's now
    })

    it('a lock entry that is neither a kit path nor excluded is still "extra in lock"', () => {
      const repo = syncedRepo(['core'])
      const lock = JSON.parse(read(repo, LOCK))
      lock.files['docs/extra.md'] = lock.files['docs/WORKFLOW.md']
      writeFileSync(join(repo, LOCK), `${JSON.stringify(lock, null, 2)}\n`)
      put(repo, 'docs/extra.md', read(repo, 'docs/WORKFLOW.md'))
      expect(check(repo).lines).toEqual(['extra in lock: docs/extra.md'])
    })
  })
}
