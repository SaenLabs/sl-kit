import { describe, it, expect } from 'vitest'
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { UsageError } from '../../../src/lib/errors.mjs'
import {
  ALL,
  KIT_A,
  KIT_B,
  LOCK,
  check,
  copyKit,
  makeRepo,
  put,
  read,
  rewriteConfig,
  run,
  runMjs,
  scratch,
  sha,
  snapshot,
  sync,
  syncedRepo,
} from './helpers.mjs'

// Story 97.3, final-review round: the kit's version order (M1), the check against
// the kit's bytes (S2), repo text printed safely (S3), links inside a kit (S4) and
// the kits loadKit refuses (L4). Registered from
// tests/cli/process-command.test.mjs.

const editLock = (repo, patch) => {
  const lock = JSON.parse(read(repo, LOCK))
  patch(lock)
  writeFileSync(join(repo, LOCK), `${JSON.stringify(lock, null, 2)}\n`)
}
const withVersion = (v) => copyKit(KIT_A, (k) => (k.kitVersion = v))

/** Kits that loadKit must refuse, each naming the reason. */
const badKits = [
  { name: 'a kitVersion that is not semver', make: () => withVersion('1.0'), reason: /kitVersion "1\.0"; it must be a semver string/ },
  { name: 'a kitVersion with a leading zero', make: () => withVersion('01.0.0'), reason: /kitVersion "01\.0\.0"/ },
  {
    name: 'two paths that differ only by letter case',
    make: () => {
      const kit = copyKit(KIT_A, (k) => k.layers.extra.files.push('docs/workflow.md'))
      put(join(kit, 'extra'), 'docs/workflow.md', 'x\n')
      return kit
    },
    reason: /"docs\/workflow\.md" and "docs\/WORKFLOW\.md", which differ only by letter case/,
  },
  {
    name: 'two folders that differ only by letter case',
    make: () => copyKit(KIT_A, (k) => k.layers.extra.files.push('Docs/other.md')),
    reason: /whose folders "Docs" and "docs" differ only by letter case/,
  },
  {
    name: 'a file that another path needs as a folder',
    make: () => copyKit(KIT_A, (k) => k.layers.extra.files.push('docs/epics')),
    reason: /one would be a file inside the other/,
  },
  { name: '"retired" that is not a list', make: () => copyKit(KIT_A, (k) => (k.retired = 'docs/x.md')), reason: /"retired" must be a list/ },
  { name: 'an unsafe retired path', make: () => copyKit(KIT_A, (k) => k.retired.push('docs/../../x.md')), reason: /unsafe retired path/ },
  { name: 'a retired path a layer still ships', make: () => copyKit(KIT_A, (k) => k.retired.push('docs/WORKFLOW.md')), reason: /still ships/ },
  {
    name: "a kit path at the repo's .saen/process.json",
    make: () => copyKit(KIT_A, (k) => k.layers.core.files.push('.saen/process.json')),
    reason: /"\.saen\/process\.json" in layer "core", which is the repo's own \.saen\/process\.json/,
  },
  {
    name: 'a retired path at the lock, in another letter case',
    make: () => copyKit(KIT_A, (k) => k.retired.push('.saen/Process-Kit.lock.json')),
    reason: /retires "\.saen\/Process-Kit\.lock\.json", which is the lock the sync writes/,
  },
  { name: 'a kit path inside .git', make: () => copyKit(KIT_A, (k) => k.layers.core.files.push('.git/hooks/pre-commit')), reason: /inside \.git/ },
  {
    name: 'a kit file that is a symbolic link to a file outside the kit',
    make: () => {
      const kit = copyKit(KIT_A, () => {})
      const outside = scratch('saenlabs-kit-outside-')
      writeFileSync(join(outside, 'secret.md'), 'bytes from outside the kit\n')
      unlinkSync(join(kit, 'core/docs/WORKFLOW.md'))
      symlinkSync(join(outside, 'secret.md'), join(kit, 'core/docs/WORKFLOW.md'))
      return kit
    },
    reason: /core\/docs\/WORKFLOW\.md in the kit folder is a symbolic link/,
  },
  {
    name: 'a folder inside the kit that is a symbolic link',
    make: () => {
      const kit = copyKit(KIT_A, () => {})
      const outside = scratch('saenlabs-kit-outside-')
      renameSync(join(kit, 'core/docs/epics'), join(outside, 'epics'))
      symlinkSync(join(outside, 'epics'), join(kit, 'core/docs/epics'))
      return kit
    },
    reason: /core\/docs\/epics in the kit folder is a symbolic link/,
  },
  {
    name: 'a layer folder that is a symbolic link',
    make: () => {
      const kit = copyKit(KIT_A, () => {})
      const outside = scratch('saenlabs-kit-outside-')
      renameSync(join(kit, 'core'), join(outside, 'core'))
      symlinkSync(join(outside, 'core'), join(kit, 'core'))
      return kit
    },
    reason: /core in the kit folder is a symbolic link/,
  },
  {
    name: 'kit.json that is a symbolic link',
    make: () => {
      const kit = copyKit(KIT_A, () => {})
      const outside = scratch('saenlabs-kit-outside-')
      renameSync(join(kit, 'kit.json'), join(outside, 'kit.json'))
      symlinkSync(join(outside, 'kit.json'), join(kit, 'kit.json'))
      return kit
    },
    reason: /kit\.json is a symbolic link/,
  },
]

export function registerKitSuite() {
  describe('a kit older than the lock (M1)', () => {
    it('sync refuses a kit older than the lock unless --force', () => {
      const repo = makeRepo(['core'])
      expect(sync(repo, [], KIT_B).code).toBe(0)
      const before = snapshot(repo)
      // the way to a newer kit first, and --force named as the downgrade it is (story 97.14, DW-12)
      const line =
        "refused: kit 1.0.0 is older than the lock's 1.1.0; sync from a kit at 1.1.0 or newer (upgrade saenlabs-kit, or pass --kit <dir>); --force downgrades the repo to 1.0.0 instead"
      for (const mode of [[], ['--dry-run']]) {
        const r = sync(repo, mode, KIT_A)
        expect(r.code, mode.join(' ')).toBe(1)
        expect(r.lines, mode.join(' ')).toContain(line)
        expect(snapshot(repo), mode.join(' ')).toEqual(before)
      }
      const forced = sync(repo, ['--force'], KIT_A)
      expect(forced.code).toBe(0)
      expect(JSON.parse(read(repo, LOCK)).kitVersion).toBe('1.0.0')
      expect(forced.lines).toContain('add docs/old/deep/LEGACY.md') // what kit B retired comes back: --force was asked for
    })

    it('sync orders kit versions as semver numbers, not strings', () => {
      const repo = makeRepo(['core'])
      expect(sync(repo, [], withVersion('1.9.0')).code).toBe(0)
      expect(sync(repo, [], withVersion('1.10.0')).code).toBe(0) // a string compare calls this older
      const older = sync(repo, [], withVersion('1.9.0'))
      expect(older.code).toBe(1)
      expect(older.lines).toContain(
        "refused: kit 1.9.0 is older than the lock's 1.10.0; sync from a kit at 1.10.0 or newer (upgrade saenlabs-kit, or pass --kit <dir>); --force downgrades the repo to 1.9.0 instead",
      )
      expect(sync(repo, [], withVersion('1.10.0-rc.1')).code).toBe(1) // a pre-release comes before its release
      expect(sync(repo, [], withVersion('1.10.0+build.7')).code).toBe(0) // build metadata does not order
      expect(sync(repo, [], withVersion('2.0.0')).code).toBe(0)
    })

    it('sync refuses a lock whose kitVersion is not semver unless --force', () => {
      const repo = syncedRepo(['core'])
      editLock(repo, (l) => (l.kitVersion = 'latest'))
      const r = sync(repo)
      expect(r.code).toBe(1)
      expect(r.lines[0]).toMatch(/^refused: the lock's kitVersion "latest" is not a semver version/)
      expect(sync(repo, ['--force']).code).toBe(0)
    })
  })

  describe('check compares the lock with the kit (S2)', () => {
    it('check exits 1 when a kit file and its lock hash were edited together', () => {
      const repo = syncedRepo(['core', 'checkpoint'])
      const edited = `${read(repo, 'docs/WORKFLOW.md')}a rule nobody reviewed\n`
      writeFileSync(join(repo, 'docs/WORKFLOW.md'), edited)
      editLock(repo, (l) => (l.files['docs/WORKFLOW.md'] = `sha256-${sha(edited)}`))
      const cli = check(repo)
      expect(cli.code).toBe(1)
      expect(cli.lines).toEqual(['drift from kit: docs/WORKFLOW.md (differs from the kit this saenlabs-kit carries; run saenlabs-kit sync to re-sync it)'])
      expect(run(repo, ['status']).lines[0]).toMatch(/drift: docs\/WORKFLOW\.md$/)
      // the dependency-free script has no kit to compare with: it exits 0, by design (README C6)
      const mjs = runMjs(repo)
      expect(mjs.code).toBe(0)
    })

    it("check exits 1 when a kit file, its lock hash and the lock's kitVersion were all edited", () => {
      const repo = syncedRepo(['core', 'checkpoint'])
      const edited = `${read(repo, 'docs/WORKFLOW.md')}a rule nobody reviewed\n`
      writeFileSync(join(repo, 'docs/WORKFLOW.md'), edited)
      editLock(repo, (l) => {
        l.files['docs/WORKFLOW.md'] = `sha256-${sha(edited)}`
        l.kitVersion = '0.9.0'
      })
      const cli = check(repo)
      expect(cli.code).toBe(1)
      expect(cli.lines).toEqual([
        'kitVersion differs: lock 0.9.0, this saenlabs-kit carries 1.0.0; run saenlabs-kit sync, or pass --allow-version-mismatch to check without the kit',
      ])
      const s = run(repo, ['status'])
      expect(s.code).toBe(1)
      expect(s.lines[0]).toMatch(/^\.  kit 0\.9\.0  .*  drift: kitVersion \(saenlabs-kit carries 1\.0\.0\)$/)
      // the flag is the owner's accepted cost: with it, only review catches this edit
      const allowed = run(repo, ['check', '--allow-version-mismatch'])
      expect(allowed.code).toBe(0)
      expect(allowed.lines[1]).toMatch(/^note: kitVersion differs: lock 0\.9\.0, this saenlabs-kit carries 1\.0\.0;/)
      // the dependency-free script holds no kit: it cannot see this edit (README C6)
      expect(runMjs(repo).code).toBe(0)
    })

    it('check names a lock layer the kit does not have instead of failing on it', () => {
      const repo = syncedRepo(['core'])
      rewriteConfig(repo, (c) => (c.layers = ['core', 'constructor']))
      editLock(repo, (l) => (l.layers = ['core', 'constructor']))
      const r = check(repo)
      expect(r.code).toBe(1)
      expect(r.lines).toContain('unknown layer: constructor (kit 1.0.0 has core, checkpoint, skills, extra)')
    })
  })

  describe('text from a repo is printed safely (S3)', () => {
    const NASTY = 'keeps\nits own\x1b[1A\x1b[2K\x9b2K\x7f'
    const SHOWN = 'keeps\\x0aits own\\x1b[1A\\x1b[2K\\x9b2K\\x7f'
    const raw = /[\u0000-\u001f\u007f-\u009f]/

    it('status, check and sync print control characters from a repo as visible escapes', () => {
      const tricky = syncedRepo(['core'], (c) => {
        c.exclude = [{ path: 'docs/epics/EPIC-BLUEPRINT.md', reason: NASTY }]
      })
      editLock(tricky, (l) => (l.kitVersion = '1.0.0\x1b[8m'))
      const drifted = syncedRepo(['core'])
      writeFileSync(join(drifted, 'docs/WORKFLOW.md'), 'edited\n')
      const s = run(tricky, ['status', '--repos', tricky, drifted])
      expect(s.lines).toHaveLength(2) // one line per repo: nothing hides the second
      for (const l of s.lines) expect(l).not.toMatch(raw)
      expect(s.lines[0]).toContain(`kit 1.0.0\\x1b[8m`)
      expect(s.lines[0]).toContain(`docs/epics/EPIC-BLUEPRINT.md (${SHOWN})`)
      expect(s.lines[1]).toMatch(/drift: docs\/WORKFLOW\.md$/)

      // check: an exclude entry whose path carries an escape, and a lock path that does
      const repo = syncedRepo(['core'])
      rewriteConfig(repo, (c) => (c.exclude = [{ path: 'docs/x\x1b[2K.md' }]))
      editLock(repo, (l) => (l.files['docs/evil\x1b[2K.md'] = l.files['docs/WORKFLOW.md']))
      const c = check(repo)
      expect(c.code).toBe(1)
      for (const l of c.lines) expect(l).not.toMatch(raw)
      // an exclude path may hold only printable ASCII (S8): the entry is refused, the escape shown as \u001b
      expect(c.lines).toContain(
        'invalid exclude entry: "docs/x\\u001b[2K.md" (a path part may hold only the ASCII characters A-Z a-z 0-9 . _ @ + -)',
      )
      expect(c.lines).toContain('missing: docs/evil\\x1b[2K.md')

      // sync: the same settings stop it, and its message is escaped too
      const stopped = sync(repo)
      expect(stopped.code).toBe(1)
      expect(stopped.error?.message).toContain('"docs/x\\u001b[2K.md"')
      expect(stopped.error?.message).not.toMatch(raw)
      rewriteConfig(repo, (c) => (c.exclude = []))
      const unlocked = sync(repo)
      expect(unlocked.code).toBe(0)
      expect(unlocked.lines).toContain('unlock docs/evil\\x1b[2K.md')
      for (const l of unlocked.lines) expect(l).not.toMatch(raw)
    })
  })

  describe('a kit is read without following links, by loadKit (S4, L4)', () => {
    it('sync never copies bytes from outside the kit through a symbolic link', () => {
      const kit = badKits.find((k) => k.name.startsWith('a kit file that is a symbolic link')).make()
      const repo = makeRepo(['core'])
      const r = run(repo, ['sync', '--kit', kit], KIT_A)
      expect(r.code).toBe(2)
      expect(r.error).toBeInstanceOf(UsageError)
      expect(r.text).toMatch(/symbolic link/)
      expect(existsSync(join(repo, 'docs'))).toBe(false)
    })

    // the build step of the command this came from copied the kit and refused these kits too; this
    // package ships kit/ as it is, so only loadKit is left to refuse them.
    it.each(badKits.map((k) => [k.name, k]))('loadKit refuses: %s', (_name, { make, reason }) => {
      const kit = make()
      const repo = makeRepo(['core'])
      const before = snapshot(repo)
      const r = run(repo, ['sync', '--kit', kit], KIT_A)
      expect(r.code).toBe(2)
      expect(r.error).toBeInstanceOf(UsageError)
      expect(r.text).toMatch(reason)
      expect(snapshot(repo)).toEqual(before)
    })
  })
}
