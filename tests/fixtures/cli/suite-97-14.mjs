import { describe, it, expect } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PreconditionError } from '../../../src/lib/errors.mjs'
import { checkRepo } from '../../../src/process/check.mjs'
import { loadKit } from '../../../src/process/kit.mjs'
import { safeText } from '../../../src/process/text.mjs'
import {
  KIT_A,
  KIT_B,
  LOCK,
  check,
  makeRepo,
  put,
  read,
  run,
  runMjs,
  scratch,
  sha,
  snapshot,
  sync,
  syncedRepo,
} from './helpers.mjs'

// Story 97.14 — the Low findings of Epic 97's final gate, run 5, in the CLI:
// a lock newer than the CLI's kit (DW-12), the Unicode direction marks in every
// output (DW-6, Y4). (The suite this came from also tests the settings write of two
// commands this package does not have, DW-5, V4, Y3.) Registered from
// tests/cli/process-command.test.mjs.

const withLock = (repo, patch) => {
  const lock = JSON.parse(read(repo, LOCK))
  patch(lock)
  writeFileSync(join(repo, LOCK), `${JSON.stringify(lock, null, 2)}\n`)
}

const status = (repo, kitDir = KIT_A) => run(repo, ['status'], kitDir)

export function register9714Suite() {
  describe('a lock newer than the kit this saenlabs-kit carries (DW-12)', () => {
    const NEWER =
      'kitVersion differs: lock 1.1.0 is newer than the kit this saenlabs-kit carries (1.0.0); upgrade saenlabs-kit, or pass --allow-version-mismatch to check without the kit'
    const OLDER =
      'kitVersion differs: lock 1.0.0, this saenlabs-kit carries 1.1.0; run saenlabs-kit sync, or pass --allow-version-mismatch to check without the kit'

    it('check: a newer lock says to upgrade the CLI, an older one to sync; neither passes without the flag', () => {
      // a 1.1.0 lock (synced from kit B) checked by a saenlabs-kit carrying kit A (1.0.0)
      const newer = makeRepo(['core'])
      expect(sync(newer, [], KIT_B).code).toBe(0)
      const n = check(newer, KIT_A)
      expect(n.code).toBe(1)
      expect(n.lines).toEqual([NEWER])
      expect(n.text).not.toContain('run saenlabs-kit sync')
      // a 1.0.0 lock checked by a saenlabs-kit carrying kit B (1.1.0)
      const older = makeRepo(['core'])
      expect(sync(older).code).toBe(0)
      const o = check(older, KIT_B)
      expect(o.code).toBe(1)
      expect(o.lines).toEqual([OLDER])
      // the flag turns either into a note, as before
      for (const [repo, kit] of [
        [newer, KIT_A],
        [older, KIT_B],
      ]) {
        const allowed = run(repo, ['check', '--allow-version-mismatch'], kit)
        expect(allowed.code).toBe(0)
        expect(allowed.lines.at(-1)).toMatch(/^note: kitVersion differs: lock /)
      }
    })

    it('status: a newer lock says to upgrade the CLI; an older one keeps its line', () => {
      const newer = makeRepo(['core'])
      expect(sync(newer, [], KIT_B).code).toBe(0)
      const n = status(newer, KIT_A)
      expect(n.code).toBe(1)
      expect(n.lines).toHaveLength(1)
      expect(n.lines[0]).toMatch(/  drift: kitVersion \(newer than saenlabs-kit's 1\.0\.0: upgrade saenlabs-kit\)$/)
      expect(n.lines[0]).not.toContain('sync')
      const older = makeRepo(['core'])
      expect(sync(older).code).toBe(0)
      expect(status(older, KIT_B).lines[0]).toMatch(/  drift: kitVersion \(saenlabs-kit carries 1\.1\.0\)$/)
    })

    it('sync: a newer lock is a refused downgrade that names the upgrade first; an older lock syncs', () => {
      const newer = makeRepo(['core'])
      expect(sync(newer, [], KIT_B).code).toBe(0)
      const before = snapshot(newer)
      const r = sync(newer, [], KIT_A)
      expect(r.code).toBe(1)
      expect(r.lines[0]).toBe(
        "refused: kit 1.0.0 is older than the lock's 1.1.0; sync from a kit at 1.1.0 or newer (upgrade saenlabs-kit, or pass --kit <dir>); --force downgrades the repo to 1.0.0 instead",
      )
      expect(r.text).not.toMatch(/--force syncs/)
      expect(snapshot(newer)).toEqual(before)
      const older = makeRepo(['core'])
      expect(sync(older).code).toBe(0)
      expect(sync(older, [], KIT_B).code).toBe(0)
      expect(JSON.parse(read(older, LOCK)).kitVersion).toBe('1.1.0')
    })

    it('a lock kitVersion that is not semver gets its own line in check and status', () => {
      const repo = syncedRepo(['core'])
      withLock(repo, (lock) => (lock.kitVersion = 'next'))
      const c = check(repo)
      expect(c.code).toBe(1)
      // a lock whose kitVersion cannot be read must list the quality floor (security L1); this test kit has none
      expect(c.lines).toEqual([
        'quality floor: not checked (.saen/quality-floor.mjs is not in the lock)',
        'kitVersion differs: the lock\'s kitVersion "next" is not a semver version, so it cannot be compared with the kit this saenlabs-kit carries (1.0.0) and was not written by saenlabs-kit sync; restore the lock from git, or pass --allow-version-mismatch to check without the kit',
      ])
      expect(status(repo).lines[0]).toMatch(/  drift: quality floor, kitVersion \(not a semver version; saenlabs-kit carries 1\.0\.0\)$/)
    })

    it('break-it: a lock raised to 99.0.0 with a kit file and its hash edited still fails check without the flag', () => {
      const repo = syncedRepo(['core'])
      const edited = 'a rule rewritten in the repo\n'
      put(repo, 'docs/WORKFLOW.md', edited)
      withLock(repo, (lock) => {
        lock.kitVersion = '99.0.0'
        lock.files['docs/WORKFLOW.md'] = `sha256-${sha(edited)}`
      })
      // the dependency-free script compares bytes with the lock only, so the edited file passes there: the CLI's
      // check is the guard. Its one line is the quality floor's, which a lock of 1.5.0 or later must list (L1)
      const floorLine = 'quality floor: not checked (.saen/quality-floor.mjs is not in the lock)'
      const mjs = runMjs(repo)
      expect([mjs.code, mjs.lines]).toEqual([1, [floorLine]])
      const c = check(repo)
      expect(c.code).toBe(1)
      expect(c.lines).toEqual([
        floorLine,
        'kitVersion differs: lock 99.0.0 is newer than the kit this saenlabs-kit carries (1.0.0); upgrade saenlabs-kit, or pass --allow-version-mismatch to check without the kit',
      ])
      expect(status(repo).code).toBe(1)
    })

    it('the help points neither a newer lock nor a refused downgrade at sync --force', () => {
      const help = run(scratch(), ['--help'])
      expect(help.text).not.toContain('(run sync)')
      expect(help.text).toContain('a newer lock needs a newer saenlabs-kit')
      expect(help.text).toContain('--force downgrades the repo to the older kit')
    })
  })

  describe('Unicode direction marks are escaped wherever text from a repo is printed (DW-6, Y4)', () => {
    const MARKS = ['\u061c', '\u200e', '\u200f', '\u2028', '\u2029', '\u202a', '\u202b', '\u202c', '\u202d', '\u202e', '\u2066', '\u2067', '\u2068', '\u2069']
    const RAW = /[\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/

    it('safeText prints each mark as \\uXXXX, keeps the control escapes, and leaves the neighbours alone', () => {
      for (const m of MARKS) {
        const shown = safeText(`a${m}b`)
        expect(shown).toBe(`a\\u${m.charCodeAt(0).toString(16).padStart(4, '0')}b`)
        expect(safeText(shown)).toBe(shown) // escaping twice changes nothing
      }
      expect(safeText('\u001b[2K\r')).toBe('\\x1b[2K\\x0d')
      // marks that do not reorder text, and ordinary non-ASCII text, print as they are
      expect(safeText('\u200d\u202f\u2065\u206a \u00e9 \u00df \u65e5\u672c')).toBe('\u200d\u202f\u2065\u206a \u00e9 \u00df \u65e5\u672c')
    })

    it('a lock key holding U+202E: the CLI and process-kit-check.mjs print the same escaped line', () => {
      const repo = syncedRepo(['core'])
      const path = 'docs/x\u202eok.md\u2066\u2069'
      withLock(repo, (lock) => (lock.files[path] = lock.files['docs/WORKFLOW.md']))
      const shown = 'missing: docs/x\\u202eok.md\\u2066\\u2069'
      const mjs = runMjs(repo)
      expect(mjs.code).toBe(1)
      expect(mjs.lines).toContain(shown)
      expect(mjs.lines.join('\n')).not.toMatch(RAW)
      const cli = check(repo)
      expect(cli.lines).toContain(shown)
      expect(cli.text).not.toMatch(RAW)
    })

    it("a kitVersion holding direction marks: the .mjs ok line, and the CLI's mismatch line", () => {
      const repo = syncedRepo(['core'])
      withLock(repo, (lock) => (lock.kitVersion = '1.0.0\u2067\u202e'))
      const mjs = runMjs(repo)
      expect(mjs.code).toBe(0)
      expect(mjs.lines).toEqual([expect.stringMatching(/^ok: \d+ files match the lock \(kit 1\.0\.0\\u2067\\u202e, layers core\)$/)])
      const cli = check(repo)
      expect(cli.code).toBe(1)
      expect(cli.lines[0]).toContain('"1.0.0\\u2067\\u202e"')
      expect(cli.text).not.toMatch(RAW)
    })

    it('an exclude reason holding direction marks: status escapes it', () => {
      const repo = syncedRepo(['core'], (c) => {
        c.exclude = [{ path: 'docs/not-in-the-kit.md', reason: 'keeps \u202eits own\u2028second line' }]
      })
      const s = status(repo)
      expect(s.lines).toHaveLength(1)
      expect(s.lines[0]).toContain('excluded: docs/not-in-the-kit.md (keeps \\u202eits own\\u2028second line)')
      expect(s.text).not.toMatch(RAW)
    })
  })
}
