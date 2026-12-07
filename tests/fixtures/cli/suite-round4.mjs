import { describe, it, expect } from 'vitest'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { UsageError } from '../../../src/lib/errors.mjs'
import { lockEntry, lockFiles, readLock, serializeLock } from '../../../src/process/lock.mjs'
import { formatOp } from '../../../src/process/sync.mjs'
import { errorText } from '../../../src/process/text.mjs'
import {
  BIN,
  KIT_A,
  KIT_B,
  LOCK,
  UNICODE_FOLDING_DISK,
  check,
  copyKit,
  installMjs,
  makeRepo,
  noteLines,
  opLines,
  put,
  read,
  refusalLines,
  rewriteConfig,
  run,
  runMjs,
  scratch,
  snapshot,
  sync,
  syncedRepo,
} from './helpers.mjs'

// Story 97.3, final-gate fix round 4: names a Mac disk folds that `toLowerCase`
// does not (W1), the settings problems that stop sync (W2), a broken bundled kit is
// exit 2 (W3), lock paths named like `Object.prototype` properties (X2), control
// characters in the script's output and in the CLI's error printing (X5), and a
// refused sync that does not say it would write the lock. The `.mjs` parity for
// a locked path the repo now excludes (R4) is an agreement scenario in
// scenarios.mjs. Registered from tests/cli/process-command.test.mjs.

const MODES = [[], ['--dry-run'], ['--force']]

/** A copy of kit A whose core layer also ships `path`. */
function kitAdding(path) {
  const kit = copyKit(KIT_A, (k) => k.layers.core.files.push(path))
  put(join(kit, 'core'), path, 'kit text\n')
  return kit
}

const withLock = (repo, patch) => {
  const lock = JSON.parse(read(repo, LOCK))
  patch(lock)
  writeFileSync(join(repo, LOCK), `${JSON.stringify(lock, null, 2)}\n`)
}

export function registerRound4Suite() {
  describe('a kit path the disk opens under another spelling (W1)', () => {
    // Only a disk that folds these names can show the bug: elsewhere the two
    // spellings are two files, and the case after these covers that disk.
    it.skipIf(!UNICODE_FOLDING_DISK)("a folder spelled with ſ: the repo's own file is refused, not overwritten, even with --force", () => {
      const repo = syncedRepo(['core'])
      put(repo, 'docs/proceſs/NEW.md', "the repo's own notes\n")
      const kit = kitAdding('docs/process/NEW.md')
      const before = snapshot(repo)
      for (const mode of MODES) {
        const r = sync(repo, mode, kit)
        expect(r.code, mode.join(' ')).toBe(1)
        expect(refusalLines(r.lines), mode.join(' ')).toEqual([
          'refused: docs/process exists on disk under another spelling: docs/proceſs (kit path docs/process/NEW.md); rename or remove it first',
        ])
        expect(snapshot(repo), mode.join(' ')).toEqual(before)
      }
      expect(read(repo, 'docs/proceſs/NEW.md')).toBe("the repo's own notes\n")
    })

    it.skipIf(!UNICODE_FOLDING_DISK)("a file spelled with ß: the repo's own file is refused, not overwritten, even with --force", () => {
      const repo = syncedRepo(['core'])
      put(repo, 'docs/maß.md', "the repo's own notes\n")
      const kit = kitAdding('docs/mass.md')
      const before = snapshot(repo)
      for (const mode of MODES) {
        const r = sync(repo, mode, kit)
        expect(r.code, mode.join(' ')).toBe(1)
        expect(refusalLines(r.lines), mode.join(' ')).toEqual([
          'refused: docs/mass.md exists on disk under another spelling: docs/maß.md; rename or remove it first',
        ])
        expect(snapshot(repo), mode.join(' ')).toEqual(before)
      }
      expect(read(repo, 'docs/maß.md')).toBe("the repo's own notes\n")
    })

    it.skipIf(UNICODE_FOLDING_DISK)('on a disk that keeps ſ and ß apart, the kit path is a new file beside the repo\'s', () => {
      const repo = syncedRepo(['core'])
      put(repo, 'docs/proceſs/NEW.md', "the repo's own notes\n")
      put(repo, 'docs/maß.md', "the repo's own notes\n")
      const kit = copyKit(KIT_A, (k) => k.layers.core.files.push('docs/process/NEW.md', 'docs/mass.md'))
      put(join(kit, 'core'), 'docs/process/NEW.md', 'kit text\n')
      put(join(kit, 'core'), 'docs/mass.md', 'kit text\n')
      const r = sync(repo, [], kit)
      expect(r.code).toBe(0)
      expect(opLines(r.lines)).toEqual(['add docs/mass.md', 'add docs/process/NEW.md', `lock ${LOCK} (kit 1.0.0)`])
      expect(read(repo, 'docs/proceſs/NEW.md')).toBe("the repo's own notes\n")
      expect(read(repo, 'docs/maß.md')).toBe("the repo's own notes\n")
    })
  })

  describe('a bundled kit that cannot be loaded is exit 2 (W3)', () => {
    const broken = () => {
      const missingFile = copyKit(KIT_A, () => {})
      unlinkSync(join(missingFile, 'core', 'docs/WORKFLOW.md'))
      return [
        ['no kit.json', scratch('saenlabs-kit-empty-kit-')],
        ['a listed file missing', missingFile],
        ['kit.json not JSON', (() => {
          const d = copyKit(KIT_A, () => {})
          writeFileSync(join(d, 'kit.json'), '{ not json')
          return d
        })()],
      ]
    }

    it('check and status exit 2 and say the kit cannot be used, where check printed a note and passed', () => {
      const repo = syncedRepo(['core'])
      expect(check(repo).code).toBe(0)
      for (const [name, kit] of broken()) {
        for (const sub of ['check', 'status']) {
          const r = run(repo, [sub], kit)
          expect(r.code, `${sub}: ${name}`).toBe(2)
          expect(r.error, `${sub}: ${name}`).toBeInstanceOf(UsageError)
          expect(r.text, `${sub}: ${name}`).toContain('error: the process kit this saenlabs-kit carries cannot be used (')
          expect(r.lines, `${sub}: ${name}`).toEqual([])
        }
      }
    })
  })

  describe('lock paths named like properties every object has (X2)', () => {
    it('readLock and the lock writer keep constructor and __proto__ as plain entries', () => {
      const files = lockFiles()
      expect(Object.getPrototypeOf(files)).toBeNull()
      files['__proto__'] = `sha256-${'a'.repeat(64)}`
      files['constructor'] = `sha256-${'b'.repeat(64)}`
      const raw = serializeLock({ schemaVersion: 1, kitVersion: '1.0.0', layers: ['core'], files })
      expect(Object.keys(JSON.parse(raw).files).sort()).toEqual(['__proto__', 'constructor'])
      const lock = { schemaVersion: 1, kitVersion: '1.0.0', layers: ['core'], files: lockFiles() }
      for (const name of ['constructor', 'valueOf', 'toString', 'hasOwnProperty', '__proto__']) {
        expect(lockEntry(lock, name), name).toBeUndefined()
      }
      const repo = scratch()
      put(repo, LOCK, raw)
      const read2 = readLock(repo)
      expect(read2.state).toBe('ok')
      if (read2.state === 'ok') {
        expect(lockEntry(read2.lock, '__proto__')).toBe(`sha256-${'a'.repeat(64)}`)
        expect(lockEntry(read2.lock, 'valueOf')).toBeUndefined()
        expect(serializeLock(read2.lock)).toBe(raw)
      }
    })

    it("a kit retiring constructor and valueOf leaves the repo's own files, with or without --force", () => {
      const repo = syncedRepo(['core'])
      put(repo, 'constructor', "the repo's own constructor\n")
      put(repo, 'valueOf', "the repo's own valueOf\n")
      const kit = copyKit(KIT_A, (k) => {
        k.kitVersion = '1.1.0'
        k.retired.push('constructor', 'valueOf')
      })
      for (const mode of MODES) {
        const r = sync(repo, mode, kit)
        expect(r.code, `${mode.join(' ')}\n${r.text}`).toBe(0)
        expect(refusalLines(r.lines), mode.join(' ')).toEqual([])
        expect(noteLines(r.lines), mode.join(' ')).toEqual([
          'note: constructor is retired but left as it is: the lock does not list it, so the kit did not put it there',
          'note: valueOf is retired but left as it is: the lock does not list it, so the kit did not put it there',
        ])
        expect(opLines(r.lines).filter((l) => !l.startsWith('lock ')), mode.join(' ')).toEqual([])
        expect(read(repo, 'constructor')).toBe("the repo's own constructor\n")
        expect(read(repo, 'valueOf')).toBe("the repo's own valueOf\n")
      }
    })

    it('kit files named constructor and __proto__ are locked, checked, and missing when their entries go', () => {
      const kit = copyKit(KIT_A, (k) => k.layers.core.files.push('constructor', '__proto__'))
      put(join(kit, 'core'), 'constructor', 'kit constructor\n')
      put(join(kit, 'core'), '__proto__', 'kit proto\n')
      const repo = makeRepo(['core'])
      const s = sync(repo, [], kit)
      expect(s.code, s.text).toBe(0)
      expect(opLines(s.lines)).toContain('add __proto__')
      expect(opLines(s.lines)).toContain('add constructor')
      const files = JSON.parse(read(repo, LOCK)).files
      expect(Object.hasOwn(files, '__proto__')).toBe(true) // written, not dropped
      expect(Object.hasOwn(files, 'constructor')).toBe(true)
      expect(check(repo, kit).code).toBe(0)
      expect(sync(repo, [], kit).lines).toContain('0 changed')
      installMjs(repo)
      expect(runMjs(repo).code).toBe(0)

      withLock(repo, (lock) => {
        delete lock.files.constructor
        delete lock.files.__proto__
      })
      const c = check(repo, kit)
      expect(c.code).toBe(1)
      expect(c.lines).toEqual(['missing: __proto__', 'missing: constructor'])
    })
  })

  describe('control characters are escaped wherever text from a repo is printed (X5)', () => {
    const FAKE = 'docs/x\u001b[2K\rok: 99 files match the lock (kit 1.0.0, layers core)'
    const SHOWN = 'docs/x\\x1b[2K\\x0dok: 99 files match the lock (kit 1.0.0, layers core)'

    it('process-kit-check.mjs prints a lock path with \\x1b[2K\\r as visible escapes, the same line as the CLI', () => {
      const repo = syncedRepo(['core'])
      withLock(repo, (lock) => (lock.files[FAKE] = lock.files['docs/WORKFLOW.md']))
      const mjs = runMjs(repo)
      expect(mjs.code).toBe(1)
      expect(mjs.lines).toContain(`missing: ${SHOWN}`)
      expect(mjs.lines.join('\n')).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/)
      const cli = check(repo)
      expect(cli.lines).toContain(`missing: ${SHOWN}`)
      expect(mjs.lines).toEqual(cli.lines.filter((l) => l.startsWith('missing: '))) // the CLI also names it extra in lock
    })

    it("process-kit-check.mjs escapes the lock's kitVersion and layers in its ok line", () => {
      const repo = syncedRepo(['core'])
      rewriteConfig(repo, (c) => (c.layers = ['core\u001b[31m']))
      withLock(repo, (lock) => {
        lock.kitVersion = '1.0.0\r'
        lock.layers = ['core\u001b[31m']
      })
      const mjs = runMjs(repo)
      expect(mjs.code).toBe(0)
      expect(mjs.lines).toEqual([expect.stringMatching(/^ok: \d+ files match the lock \(kit 1\.0\.0\\x0d, layers core\\x1b\[31m\)$/)])
    })

    it("the CLI's error printing and the sync lines graduate and create-product print escape control characters", () => {
      const e = new Error(`error: the process kit check failed in /r (saenlabs-kit check):\n  extra in lock: ${FAKE}`)
      expect(errorText(e)).toBe(`error: the process kit check failed in /r (saenlabs-kit check):\n  extra in lock: ${SHOWN}`)
      expect(errorText('plain\u0007')).toBe('plain\\x07')
      expect(errorText(errorText(e))).toBe(errorText(e)) // escaping twice changes nothing
      const src = readFileSync(BIN, 'utf8')
      expect(src.match(/console\.error\(errorText\(e\)\)/g)).toHaveLength(1)
      expect(src).not.toMatch(/console\.error\(e instanceof Error/)
      expect(formatOp({ op: 'unlock', path: FAKE })).toBe(`unlock ${SHOWN}`)
      expect(formatOp({ op: 'rename', from: 'a\u001bb', path: 'c\rd' })).toBe('rename a\\x1bb -> c\\x0dd')
    })
  })

  describe('a refused sync does not say it would write the lock', () => {
    it('the dry run and the real run of a refused upgrade print no lock line', () => {
      const repo = syncedRepo(['core'])
      writeFileSync(join(repo, 'docs/WORKFLOW.md'), 'edited\n')
      const before = snapshot(repo)
      for (const mode of [['--dry-run'], []]) {
        const r = sync(repo, mode, KIT_B)
        expect(r.code, mode.join(' ')).toBe(1)
        expect(r.lines.some((l) => l.startsWith('refused: docs/WORKFLOW.md')), mode.join(' ')).toBe(true)
        expect(r.lines.filter((l) => l.startsWith('lock ')), mode.join(' ')).toEqual([])
        expect(r.lines.at(-1)).toBe(mode.length ? 'dry run: nothing written' : 'nothing written')
        expect(snapshot(repo)).toEqual(before)
      }
      // unrefused, the same upgrade lists the lock in both runs
      writeFileSync(join(repo, 'docs/WORKFLOW.md'), readFileSync(join(KIT_A, 'core/docs/WORKFLOW.md')))
      const dry = sync(repo, ['--dry-run'], KIT_B)
      const real = sync(repo, [], KIT_B)
      expect(opLines(dry.lines)).toContain(`lock ${LOCK} (kit 1.0.0 -> 1.1.0)`)
      expect(opLines(real.lines)).toEqual(opLines(dry.lines))
    })
  })
}
