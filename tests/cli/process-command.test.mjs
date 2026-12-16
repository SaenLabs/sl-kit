import { describe, it, expect, afterEach } from 'vitest'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { processCommand } from '../../src/commands/process.mjs'
import { PreconditionError, UsageError } from '../../src/lib/errors.mjs'
import {
  ALL,
  CASE_SENSITIVE_DISK,
  BIN,
  CHECK_MJS,
  KIT_A,
  KIT_B,
  LEGACY,
  LOCK,
  LOWER,
  PROCESS_JSON,
  UPPER,
  baseConfig,
  check,
  cleanup,
  copyKit,
  deleteKey,
  installMjs,
  kitContents,
  kitJson,
  makeRepo,
  opLines,
  put,
  read,
  rewriteConfig,
  run,
  runBin,
  runMjs,
  scratch,
  sha,
  snapshot,
  sync,
  syncedRepo,
  walk,
} from '../fixtures/cli/helpers.mjs'
import { agreementScenarios, brokenKitCases } from '../fixtures/cli/scenarios.mjs'
import { registerKitSuite } from '../fixtures/cli/suite-kit.mjs'
import { registerRetiredSuite } from '../fixtures/cli/suite-retired.mjs'
import { registerRound3Suite } from '../fixtures/cli/suite-round3.mjs'
import { registerRound4Suite } from '../fixtures/cli/suite-round4.mjs'
import { register9714Suite } from '../fixtures/cli/suite-97-14.mjs'

// `saenlabs-kit sync | check | status` and the dependency-free
// `.saen/process-kit-check.mjs` (first written as story 97.3). Every repo here is a
// mkdtempSync folder, and the only kits read are the two fixture kits under
// tests/fixtures/cli/ (the helpers are in the same folder). The real kit/ text is
// never read; only a copy of the kit's check script is copied into the repos that
// run it (tests/fixtures/cli/process-kit-check.mjs).

afterEach(cleanup)

// ---- DW-1, DW-2, DW-3 -------------------------------------------------------
describe('sync', () => {
  const layerSets = [
    ['core'],
    ['core', 'checkpoint', 'extra'],
    ['core', 'checkpoint', 'skills'],
    ['core', 'checkpoint', 'skills', 'extra'],
  ]

  it.each(layerSets)('sync copies exactly the layers named in .saen/process.json: %j', (...layers) => {
    const repo = makeRepo(layers)
    const r = sync(repo)
    expect(r.code).toBe(0)
    const expected = kitContents(KIT_A, layers)
    const written = walk(repo).filter((f) => f !== PROCESS_JSON && f !== LOCK)
    expect(written).toEqual([...expected.keys()].sort())
    for (const [path, bytes] of expected) expect(readFileSync(join(repo, path)).equals(bytes)).toBe(true)
    expect(opLines(r.lines)).toEqual([
      ...[...expected.keys()].sort().map((p) => `add ${p}`),
      'lock .saen/process-kit.lock.json (new, kit 1.0.0)',
    ])
    expect(r.lines).toContain(`${expected.size + 1} changed`) // the files and the lock
  })

  it('sync writes the lock of contract C5', () => {
    const layers = ['core', 'checkpoint', 'skills']
    const repo = makeRepo(layers)
    expect(sync(repo).code).toBe(0)
    const raw = read(repo, LOCK)
    const lock = JSON.parse(raw)
    expect(lock.schemaVersion).toBe(1)
    expect(lock.kitVersion).toBe(kitJson(KIT_A).kitVersion)
    expect(lock.layers).toEqual(layers)
    const expected = kitContents(KIT_A, layers)
    expect(Object.keys(lock.files)).toEqual([...expected.keys()].sort())
    for (const [path, bytes] of expected) {
      expect(lock.files[path]).toMatch(/^sha256-[0-9a-f]{64}$/)
      expect(lock.files[path]).toBe(`sha256-${sha(bytes)}`)
      expect(lock.files[path]).toBe(`sha256-${sha(readFileSync(join(repo, path)))}`)
    }
    expect(raw.endsWith('\n')).toBe(true)
  })

  it('a second sync reports zero changes', () => {
    const repo = makeRepo(ALL)
    expect(sync(repo).code).toBe(0)
    const before = snapshot(repo)
    const second = sync(repo)
    expect(second.code).toBe(0)
    expect(second.lines).toContain('0 changed')
    expect(opLines(second.lines)).toEqual([])
    expect(snapshot(repo)).toEqual(before)
  })
})

// ---- DW-4, DW-5, DW-20, DW-22, DW-25 ----------------------------------------
describe('check', () => {
  it('check exits 0 on a freshly synced repo', () => {
    const repo = syncedRepo(ALL)
    const r = check(repo)
    expect(r.code).toBe(0)
    expect(r.lines[0]).toMatch(/^ok: \d+ files match the lock \(kit 1\.0\.0, layers core,checkpoint,skills,extra\)$/)
  })

  it('check exits 1 and names a file edited by one byte', () => {
    const repo = syncedRepo(['core'])
    writeFileSync(join(repo, 'docs/WORKFLOW.md'), `${read(repo, 'docs/WORKFLOW.md')}x`)
    const r = check(repo)
    expect(r.code).toBe(1)
    expect(r.lines).toContain('drift: docs/WORKFLOW.md')
  })

  it('check exits 1 and names a deleted kit file', () => {
    const repo = syncedRepo(['core'])
    unlinkSync(join(repo, 'docs/epics/EPIC-BLUEPRINT.md'))
    const r = check(repo)
    expect(r.code).toBe(1)
    expect(r.lines).toContain('missing: docs/epics/EPIC-BLUEPRINT.md')
  })

  it('check exits 1 when a locked path exists only in another letter case', () => {
    const repo = syncedRepo(['core'])
    renameSync(join(repo, 'docs/WORKFLOW.md'), join(repo, 'docs/workflow.md'))
    // the listing, not existsSync, is what must show the stored spelling (a case-ignoring disk answers true to both)
    expect(readdirSync(join(repo, 'docs'))).toContain('workflow.md')
    expect(readdirSync(join(repo, 'docs'))).not.toContain('WORKFLOW.md')
    const r = check(repo)
    expect(r.code).toBe(1)
    expect(r.lines).toContain('missing: docs/WORKFLOW.md')
  })

  const requiredKeys = [
    'schemaVersion',
    'layers',
    'integrationBranch',
    'worktreeRoot',
    'commands.verifyCommit',
    'commands.verifyPr',
    'productRules',
  ]
  it('check exits 1 and names each missing required .saen/process.json key', () => {
    for (const key of requiredKeys) {
      const repo = syncedRepo(['core'])
      rewriteConfig(repo, (c) => deleteKey(c, key))
      const r = check(repo)
      expect(r.code, key).toBe(1)
      expect(r.lines, key).toContain(`missing key: ${key} in .saen/process.json`)
      // only the removed key is named
      expect(r.lines.filter((l) => l.startsWith('missing key:')), key).toHaveLength(1)
    }
  })

  it('check exits 0 with every optional key absent', () => {
    const repo = syncedRepo(['core'])
    rewriteConfig(repo, (c) => {
      for (const key of ['exclude', 'commands.worktreeSetup', 'productConstitution', 'storyProductSections']) deleteKey(c, key)
    })
    expect(check(repo).code).toBe(0)
  })

  it('check exits 1 and names a missing .saen/process.json or a missing lock', () => {
    const noConfig = syncedRepo(['core'])
    unlinkSync(join(noConfig, PROCESS_JSON))
    const a = check(noConfig)
    expect(a.code).toBe(1)
    expect(a.lines).toContain('missing: .saen/process.json')

    const noLock = syncedRepo(['core'])
    unlinkSync(join(noLock, LOCK))
    const b = check(noLock)
    expect(b.code).toBe(1)
    expect(b.lines).toContain('missing: .saen/process-kit.lock.json')
  })

  it("check exits 1 when the lock's layers differ from .saen/process.json", () => {
    const repo = syncedRepo(['core'])
    rewriteConfig(repo, (c) => {
      c.layers = ['core', 'checkpoint']
    })
    const r = check(repo)
    expect(r.code).toBe(1)
    expect(r.lines).toContain('layers differ: lock core process.json core,checkpoint')
    const m = runMjs(repo)
    expect(m.code).toBe(1)
    expect(m.lines).toContain('layers differ: lock core process.json core,checkpoint')
  })

  it('check exits 1 when a lock entry was deleted by hand', () => {
    const repo = syncedRepo(['core', 'checkpoint'])
    const lock = JSON.parse(read(repo, LOCK))
    delete lock.files['docs/epics/EPIC-BLUEPRINT.md']
    writeFileSync(join(repo, LOCK), `${JSON.stringify(lock, null, 2)}\n`)
    const cli = check(repo)
    expect(cli.code).toBe(1)
    expect(cli.lines).toContain('missing: docs/epics/EPIC-BLUEPRINT.md')
    // the dependency-free script has no kit to compare the lock's list with: it exits 0, by design
    const mjs = runMjs(repo)
    expect(mjs.code).toBe(0)
    expect(mjs.lines.join('\n')).not.toContain('docs/epics/EPIC-BLUEPRINT.md')
  })

  it('check exits 1 and names a lock entry that is not in the kit', () => {
    const repo = syncedRepo(['core'])
    const lock = JSON.parse(read(repo, LOCK))
    lock.files['docs/extra.md'] = lock.files['docs/WORKFLOW.md']
    writeFileSync(join(repo, LOCK), `${JSON.stringify(lock, null, 2)}\n`)
    put(repo, 'docs/extra.md', read(repo, 'docs/WORKFLOW.md'))
    const r = check(repo)
    expect(r.code).toBe(1)
    expect(r.lines).toContain('extra in lock: docs/extra.md')
  })

  // Owner's ruling at the final gate, 2026-11-19 (finding S2): a lock from another
  // kit version fails the CLI's check unless --allow-version-mismatch.
  const MISMATCH = 'kitVersion differs: lock 1.0.0, this saenlabs-kit carries 1.1.0; run saenlabs-kit sync, or pass --allow-version-mismatch to check without the kit'
  const MISMATCH_NOTE =
    "note: kitVersion differs: lock 1.0.0, this saenlabs-kit carries 1.1.0; the lock's file list and hashes were not compared with the kit (--allow-version-mismatch)"

  it('check exits 1 on a lock from another kit version and names both versions', () => {
    const repo = syncedRepo(['core'])
    const r = check(repo, KIT_B)
    expect(r.code).toBe(1)
    expect(r.lines).toEqual([MISMATCH])
    // the dependency-free script holds no kit, so it has no version to compare: unchanged
    expect(runMjs(repo).code).toBe(0)
  })

  it('check --allow-version-mismatch turns the version failure into a note and skips the kit comparisons', () => {
    const repo = syncedRepo(['core'])
    const r = run(repo, ['check', '--allow-version-mismatch'], KIT_B)
    expect(r.code).toBe(0)
    expect(r.lines).toEqual([expect.stringMatching(/^ok: \d+ files match the lock \(kit 1\.0\.0, layers core\)$/), MISMATCH_NOTE])
    // the flag changes nothing else: a drifted file still fails
    writeFileSync(join(repo, 'docs/WORKFLOW.md'), 'edited\n')
    const drifted = run(repo, ['check', '--allow-version-mismatch'], KIT_B)
    expect(drifted.code).toBe(1)
    expect(drifted.lines).toEqual(['drift: docs/WORKFLOW.md', MISMATCH_NOTE])
    // and at the same version the flag has nothing to allow: the kit comparisons run
    const same = syncedRepo(['core'])
    const lock = JSON.parse(read(same, LOCK))
    delete lock.files['docs/WORKFLOW.md']
    writeFileSync(join(same, LOCK), `${JSON.stringify(lock, null, 2)}\n`)
    const flagged = run(same, ['check', '--allow-version-mismatch'])
    expect(flagged.code).toBe(1)
    expect(flagged.lines).toEqual(['missing: docs/WORKFLOW.md'])
  })

  it('sync skips an excluded path and check ignores it', () => {
    const own = '# this repo keeps its own blueprint\n'
    const repo = makeRepo(['core'], (c) => {
      c.exclude = [{ path: 'docs/epics/EPIC-BLUEPRINT.md', reason: 'keeps its own' }]
    })
    put(repo, 'docs/epics/EPIC-BLUEPRINT.md', own)
    const r = sync(repo)
    expect(r.code).toBe(0)
    expect(read(repo, 'docs/epics/EPIC-BLUEPRINT.md')).toBe(own)
    expect(JSON.parse(read(repo, LOCK)).files).not.toHaveProperty(['docs/epics/EPIC-BLUEPRINT.md'])
    expect(opLines(r.lines)).not.toContain('add docs/epics/EPIC-BLUEPRINT.md')
    installMjs(repo)
    expect(check(repo).code).toBe(0)
    expect(runMjs(repo).code).toBe(0)
    const s = run(repo, ['status'])
    expect(s.code).toBe(0)
    expect(s.lines[0]).toContain('excluded: docs/epics/EPIC-BLUEPRINT.md (keeps its own)')

    // an exclude entry with no reason is named and exits 1, in sync and in check
    rewriteConfig(repo, (c) => {
      c.exclude = [{ path: 'docs/epics/EPIC-BLUEPRINT.md' }]
    })
    const s2 = sync(repo)
    expect(s2.code).toBe(1)
    expect(s2.text).toContain('docs/epics/EPIC-BLUEPRINT.md')
    expect(s2.text).toContain('reason')
    const c2 = check(repo)
    expect(c2.code).toBe(1)
    expect(c2.lines).toContain('invalid exclude entry: docs/epics/EPIC-BLUEPRINT.md (reason is required)')
    const m2 = runMjs(repo)
    expect(m2.code).toBe(1)
    expect(m2.lines).toContain('invalid exclude entry: docs/epics/EPIC-BLUEPRINT.md (reason is required)')
  })
})

// ---- DW-6, DW-7, DW-8, DW-9 -------------------------------------------------
describe('upgrade, refusal and dry run', () => {
  it('an upgrade from kit A to kit B removes the retired path and the lock says B', () => {
    const repo = makeRepo(ALL)
    expect(sync(repo).code).toBe(0)
    expect(existsSync(join(repo, LEGACY))).toBe(true)
    const r = sync(repo, [], KIT_B)
    expect(r.code).toBe(0)
    expect(r.lines).toContain(`remove ${LEGACY}`)
    expect(existsSync(join(repo, LEGACY))).toBe(false)
    expect(existsSync(join(repo, 'docs/old'))).toBe(false) // the empty parent folders go with it
    expect(existsSync(join(repo, 'docs'))).toBe(true) // a folder that still holds a kit file stays
    const lock = JSON.parse(read(repo, LOCK))
    expect(lock.kitVersion).toBe('1.1.0')
    expect(Object.keys(lock.files)).not.toContain(LEGACY)
    expect(read(repo, 'docs/WORKFLOW.md')).toBe(readFileSync(join(KIT_B, 'core/docs/WORKFLOW.md'), 'utf8'))
    expect(r.lines).toContain('update docs/WORKFLOW.md')
    expect(check(repo, KIT_B).code).toBe(0)
  })

  it('sync refuses to overwrite a locally edited kit file without --force', () => {
    const repo = makeRepo(['core', 'checkpoint'])
    expect(sync(repo).code).toBe(0)
    writeFileSync(join(repo, 'docs/WORKFLOW.md'), `${read(repo, 'docs/WORKFLOW.md')}my own line\n`)
    const before = snapshot(repo)

    const refused = sync(repo)
    expect(refused.code).toBe(1)
    expect(refused.lines.some((l) => l.startsWith('refused: docs/WORKFLOW.md'))).toBe(true)
    expect(snapshot(repo)).toEqual(before) // no file and no lock byte changed

    const forced = sync(repo, ['--force'])
    expect(forced.code).toBe(0)
    expect(forced.lines).toContain('overwritten docs/WORKFLOW.md')
    expect(readFileSync(join(repo, 'docs/WORKFLOW.md')).equals(readFileSync(join(KIT_A, 'core/docs/WORKFLOW.md')))).toBe(true)
    expect(check(repo).code).toBe(0)
  })

  it('sync refuses to remove a locally edited retired path without --force', () => {
    const repo = makeRepo(['core'])
    expect(sync(repo).code).toBe(0)
    writeFileSync(join(repo, LEGACY), `${read(repo, LEGACY)}my own line\n`)
    const before = snapshot(repo)

    const refused = sync(repo, [], KIT_B)
    expect(refused.code).toBe(1)
    expect(refused.lines.some((l) => l.startsWith(`refused: ${LEGACY}`))).toBe(true)
    expect(snapshot(repo)).toEqual(before)

    const forced = sync(repo, ['--force'], KIT_B)
    expect(forced.code).toBe(0)
    expect(existsSync(join(repo, LEGACY))).toBe(false)
  })

  it('sync replaces a file that has no lock entry and lists it as replaced', () => {
    const repo = makeRepo(['core'])
    put(repo, 'docs/WORKFLOW.md', "# this repo's own workflow\n")
    const r = sync(repo)
    expect(r.code).toBe(0)
    expect(r.lines).toContain('replace docs/WORKFLOW.md')
    expect(r.lines).toContain('add docs/epics/EPIC-BLUEPRINT.md')
    expect(readFileSync(join(repo, 'docs/WORKFLOW.md')).equals(readFileSync(join(KIT_A, 'core/docs/WORKFLOW.md')))).toBe(true)
    expect(JSON.parse(read(repo, LOCK)).files['docs/WORKFLOW.md']).toBe(
      `sha256-${sha(readFileSync(join(KIT_A, 'core/docs/WORKFLOW.md')))}`,
    )
  })

  it('--dry-run prints the change list and writes nothing', () => {
    // 1. a first adoption into a repo that holds its own file
    const adopt = makeRepo(ALL)
    put(adopt, 'docs/WORKFLOW.md', "# this repo's own workflow\n")
    const adoptBefore = snapshot(adopt)
    const dry1 = sync(adopt, ['--dry-run'])
    expect(dry1.code).toBe(0)
    expect(snapshot(adopt)).toEqual(adoptBefore)
    expect(existsSync(join(adopt, LOCK))).toBe(false)
    expect(opLines(dry1.lines)).toContain('replace docs/WORKFLOW.md')
    const real1 = sync(adopt)
    expect(real1.code).toBe(dry1.code)
    expect(opLines(real1.lines)).toEqual(opLines(dry1.lines))

    // 2. an upgrade with a retired path, a case-only rename and a changed file
    const up = makeRepo(ALL)
    expect(sync(up).code).toBe(0)
    const upBefore = snapshot(up)
    const dry2 = sync(up, ['--dry-run'], KIT_B)
    expect(dry2.code).toBe(0)
    expect(snapshot(up)).toEqual(upBefore)
    expect(readdirSync(join(up, '.claude/skills'))).toContain('old-final-pr-check')
    const real2 = sync(up, [], KIT_B)
    expect(real2.code).toBe(0)
    expect(opLines(dry2.lines)).toEqual(opLines(real2.lines))
    expect(opLines(dry2.lines).some((l) => l.startsWith('remove '))).toBe(true)
    expect(opLines(dry2.lines).some((l) => l.startsWith('rename '))).toBe(true)
    expect(opLines(dry2.lines).some((l) => l.startsWith('update '))).toBe(true)

    // 3. a refusal: the dry run reports it and exits 1, like the real run, and writes nothing
    const edited = makeRepo(['core'])
    expect(sync(edited).code).toBe(0)
    writeFileSync(join(edited, 'docs/WORKFLOW.md'), 'edited\n')
    const editedBefore = snapshot(edited)
    const dry3 = sync(edited, ['--dry-run'])
    const real3 = sync(edited)
    expect(dry3.code).toBe(1)
    expect(real3.code).toBe(dry3.code)
    expect(dry3.lines.some((l) => l.startsWith('refused: docs/WORKFLOW.md'))).toBe(true)
    expect(snapshot(edited)).toEqual(editedBefore)
  })
})

// ---- DW-10, DW-12 -----------------------------------------------------------
describe('broken kits and exit codes', () => {
  it('sync refuses an unsafe or unknown kit', () => {
    for (const c of brokenKitCases) {
      const { repo, kit } = c.setup()
      const before = snapshot(repo)
      const r = run(repo, ['sync', '--kit', kit], KIT_A)
      expect(r.code, c.name).toBe(2)
      expect(r.error, c.name).toBeInstanceOf(UsageError)
      expect(r.text, c.name).toMatch(c.reason)
      expect(snapshot(repo), c.name).toEqual(before)
    }
  })

  it('exit codes follow contract C6', () => {
    // 0: clean
    const repo = syncedRepo(['core'])
    expect(check(repo).code).toBe(0)
    expect(run(repo, ['status']).code).toBe(0)
    expect(run(repo, ['--help']).code).toBe(0)

    // 1: drift, a refusal, a missing file or a missing key
    writeFileSync(join(repo, 'docs/WORKFLOW.md'), 'edited\n')
    expect(check(repo).code).toBe(1)
    expect(sync(repo).code).toBe(1)
    const noConfig = scratch()
    const missingFile = sync(noConfig)
    expect(missingFile.code).toBe(1)
    expect(missingFile.error).toBeInstanceOf(PreconditionError)
    expect(missingFile.text).toContain('.saen/process.json')
    const noKey = makeRepo(['core'], (c) => deleteKey(c, 'layers'))
    const missingKey = sync(noKey)
    expect(missingKey.code).toBe(1)
    expect(missingKey.error).toBeInstanceOf(PreconditionError)
    expect(missingKey.text).toContain('layers')

    // 2: an unknown flag, an unknown subcommand, a broken kit
    for (const argv of [['sync', '--bogus'], ['check', '--bogus'], ['status', '--bogus'], ['sync', 'extra'], ['sync', '--kit']]) {
      const r = run(repo, argv)
      expect(r.code, argv.join(' ')).toBe(2)
      expect(r.error, argv.join(' ')).toBeInstanceOf(UsageError)
    }
    const unknown = run(repo, ['bogus'])
    expect(unknown.code).toBe(2)
    expect(unknown.error).toBeInstanceOf(UsageError)
    const broken = run(repo, ['sync'], scratch('saenlabs-kit-empty-kit-'))
    expect(broken.code).toBe(2)
    expect(broken.error).toBeInstanceOf(UsageError)
  })
})

// ---- DW-11 ------------------------------------------------------------------
describe('status', () => {
  const line = (dir, kit, layers, excluded, drift) =>
    `${dir}  kit ${kit}  layers ${layers}  excluded: ${excluded}  drift: ${drift}`

  it('status --repos prints kit version, layers, excluded paths and drift per repo', () => {
    const green = syncedRepo(['core', 'checkpoint'], (c) => deleteKey(c, 'exclude'))
    const drifted = syncedRepo(['core'], (c) => {
      c.exclude = [{ path: 'docs/epics/EPIC-BLUEPRINT.md', reason: 'keeps its own' }]
    })
    writeFileSync(join(drifted, 'docs/WORKFLOW.md'), 'edited\n')
    const bare = scratch()

    // one green and one drifted repo: one line each, exit 1 because one drifted
    const mixed = run(green, ['status', '--repos', green, drifted])
    expect(mixed.code).toBe(1)
    expect(mixed.lines).toEqual([
      line(green, '1.0.0', 'core,checkpoint', 'none', 'none'),
      line(drifted, '1.0.0', 'core', 'docs/epics/EPIC-BLUEPRINT.md (keeps its own)', 'docs/WORKFLOW.md'),
    ])

    // both green: exit 0
    const greenToo = syncedRepo(['core'])
    const clean = run(green, ['status', '--repos', green, greenToo])
    expect(clean.code).toBe(0)
    expect(clean.lines).toHaveLength(2)
    expect(clean.lines.every((l) => l.endsWith('drift: none'))).toBe(true)

    // a folder with no lock prints `no kit` and exits 1
    const none = run(green, ['status', '--repos', green, bare])
    expect(none.code).toBe(1)
    expect(none.lines).toEqual([line(green, '1.0.0', 'core,checkpoint', 'none', 'none'), `${bare}  no kit`])

    // with no --repos the current folder is used
    const cwdOnly = run(green, ['status'])
    expect(cwdOnly.code).toBe(0)
    expect(cwdOnly.lines).toEqual([line('.', '1.0.0', 'core,checkpoint', 'none', 'none')])
    const cwdDrifted = run(drifted, ['status'])
    expect(cwdDrifted.code).toBe(1)
    expect(cwdDrifted.lines[0]).toContain('drift: docs/WORKFLOW.md')
  })

  it('status lists a lock from another kit version as drift, as check fails it', () => {
    const repo = syncedRepo(['core'], (c) => deleteKey(c, 'exclude'))
    const r = run(repo, ['status'], KIT_B)
    expect(r.code).toBe(1)
    expect(r.lines).toEqual([line('.', '1.0.0', 'core', 'none', 'kitVersion (saenlabs-kit carries 1.1.0)')])
  })

  it('status names a missing required key and a layer mismatch as drift', () => {
    const repo = syncedRepo(['core'])
    rewriteConfig(repo, (c) => {
      deleteKey(c, 'commands.verifyPr')
      c.layers = ['core', 'checkpoint']
    })
    const r = run(repo, ['status'])
    expect(r.code).toBe(1)
    expect(r.lines[0]).toContain('drift: key:commands.verifyPr, layers')
  })
})

// ---- DW-13, DW-14, DW-26 ----------------------------------------------------
describe('process-kit-check.mjs', () => {
  it('process-kit-check.mjs and saenlabs-kit check agree on every fixture', () => {
    for (const s of agreementScenarios) {
      const repo = syncedRepo(['core', 'checkpoint'])
      s.mutate(repo)
      const cli = check(repo)
      const mjs = runMjs(repo)
      expect(mjs.stderr, s.name).toBe('')
      expect(mjs.code, s.name).toBe(cli.code)
      // the same words, naming the same paths and keys
      expect(mjs.lines, s.name).toEqual(cli.lines.filter((l) => !l.startsWith('note:')))
      if (s.name === 'green') expect(cli.code).toBe(0)
      else expect(cli.code, s.name).toBe(1)
    }
  })

  it('process-kit-check.mjs finds the repo from a subfolder', () => {
    for (const edited of [false, true]) {
      const repo = syncedRepo(['core'])
      if (edited) writeFileSync(join(repo, 'docs/WORKFLOW.md'), `${read(repo, 'docs/WORKFLOW.md')}x`)
      mkdirSync(join(repo, 'frontend', 'src'), { recursive: true })
      const root = runMjs(repo)
      const deep = runMjs(repo, join(repo, 'frontend', 'src'))
      expect(deep.code).toBe(root.code)
      expect(deep.lines).toEqual(root.lines)
      expect(root.code).toBe(edited ? 1 : 0)
      // the CLI's check walks up the same way
      const viaCli = run(repo, ['check'], KIT_A, join(repo, 'frontend'))
      expect(viaCli.code).toBe(root.code)
    }
  })

  it('process-kit-check.mjs imports only node: built-ins', () => {
    const text = readFileSync(CHECK_MJS, 'utf8')
    // the story's grep: no import or require line that is not a 'node: import
    const offenders = text.split('\n').filter((l) => /^import|require\(/.test(l) && !l.includes("'node:"))
    expect(offenders).toEqual([])
    expect(text.split('\n').filter((l) => /^import /.test(l)).length).toBeGreaterThan(0)
    // it reads the process settings, the lock and the locked files, never a kit copy
    expect(text).not.toMatch(/process-kit\/|kit\.json/)
  })
})

// ---- DW-15 ------------------------------------------------------------------
// (The command this came from was one subcommand of a larger CLI, and this test read
// that CLI's source; here the bin runs the command itself, so the test runs the bin.)
describe('cli registration', () => {
  it('bin/saenlabs-kit.mjs runs the command and lists every subcommand in --help', () => {
    const src = readFileSync(BIN, 'utf8')
    expect(src).toMatch(/processCommand\(process\.argv\.slice\(2\)\)/)
    const r = runBin(['--help'], scratch())
    expect(r.code, r.stderr).toBe(0)
    expect(r.stdout).toContain('saenlabs-kit sync [--kit <dir>] [--dry-run] [--force]')
    expect(r.stdout).toContain('saenlabs-kit check [--allow-version-mismatch]')
    expect(r.stdout).toContain('saenlabs-kit status [--repos <dir>…]')
    expect(r.stdout).toMatch(/Exit codes: 0 clean · 1 drift/)
  })

  it('--help lists set and every key it takes (story 112.5 DW-7)', () => {
    const r = runBin(['--help'], scratch())
    expect(r.code, r.stderr).toBe(0)
    expect(r.stdout).toContain('saenlabs-kit set <key> <json value>')
    const text = r.stdout.replace(/\s+/g, ' ')
    expect(text).toContain(
      'The keys it takes: watchman.enabled, watchman.everyMin, watchman.fix, watchman.sessionIdleMinutes, checks.batch.',
    )
  })
})

// ---- DW-21, DW-27 -----------------------------------------------------------
describe('a retired path that differs only by letter case', () => {
  const RENAME_LINE = `rename ${LOWER} -> ${UPPER}`

  it('a retired path that differs from a kit path only by letter case is renamed in two steps, never deleted', () => {
    const repo = makeRepo(ALL)
    expect(sync(repo).code).toBe(0)
    expect(readdirSync(join(repo, '.claude/skills'))).toContain('old-final-pr-check')

    const r = sync(repo, [], KIT_B)
    expect(r.code).toBe(0)
    const dirs = readdirSync(join(repo, '.claude/skills'))
    expect(dirs).toContain('old-final-PR-check')
    expect(dirs).not.toContain('old-final-pr-check')
    expect(read(repo, UPPER)).toBe(readFileSync(join(KIT_B, 'skills', UPPER), 'utf8'))
    expect(readdirSync(join(repo, '.claude/skills/old-final-PR-check'))).toEqual(['SKILL.md'])
    const lock = JSON.parse(read(repo, LOCK))
    expect(Object.keys(lock.files)).toContain(UPPER)
    expect(Object.keys(lock.files)).not.toContain(LOWER)
    expect(r.lines.filter((l) => l.startsWith('rename '))).toEqual([RENAME_LINE])
    expect(check(repo, KIT_B).code).toBe(0)
    // a second run has nothing left to do
    const again = sync(repo, [], KIT_B)
    expect(again.lines).toContain('0 changed')
  })

  it('a first adoption renames the retired lower-case skill folder and replaces its file', () => {
    const repo = makeRepo(['core', 'skills'])
    put(repo, LOWER, "# this repo's own final check\n")
    expect(existsSync(join(repo, LOCK))).toBe(false)

    const r = sync(repo, [], KIT_B)
    expect(r.code).toBe(0) // no lock entry, so nothing to be refused against
    const dirs = readdirSync(join(repo, '.claude/skills'))
    expect(dirs).toContain('old-final-PR-check')
    expect(dirs).not.toContain('old-final-pr-check')
    expect(read(repo, UPPER)).toBe(readFileSync(join(KIT_B, 'skills', UPPER), 'utf8'))
    const lock = JSON.parse(read(repo, LOCK))
    expect(Object.keys(lock.files)).toContain(UPPER)
    expect(Object.keys(lock.files)).not.toContain(LOWER)
    expect(r.lines.filter((l) => l.startsWith('rename '))).toEqual([RENAME_LINE])
    expect(check(repo, KIT_B).code).toBe(0)
  })

  // needs a disk that tells the two spellings apart; elsewhere the skip shows in the test output
  it.skipIf(!CASE_SENSITIVE_DISK)('a retired path of another spelling is removed, not renamed, when the kit spelling already exists beside it', () => {
    const repo = makeRepo(['core', 'skills'])
    put(repo, LOWER, "# this repo's own final check\n")
    put(repo, UPPER, "# and an upper-case copy of its own\n")
    const r = sync(repo, [], KIT_B)
    expect(r.code).toBe(0)
    expect(r.lines).toContain(`remove ${LOWER}`)
    expect(r.lines.some((l) => l.startsWith('rename '))).toBe(false)
    expect(readdirSync(join(repo, '.claude/skills'))).toEqual(['old-final-PR-check', 'old-next'])
    expect(read(repo, UPPER)).toBe(readFileSync(join(KIT_B, 'skills', UPPER), 'utf8'))
  })
})

// ---- misc contract points ---------------------------------------------------
describe('sync edge cases', () => {
  it('sync finds the repo from a subfolder', () => {
    const repo = makeRepo(['core'])
    mkdirSync(join(repo, 'frontend'))
    const lines = []
    expect(processCommand(['sync'], { cwd: join(repo, 'frontend'), kitDir: KIT_A, out: (l) => lines.push(l) })).toBe(0)
    expect(existsSync(join(repo, 'docs/WORKFLOW.md'))).toBe(true)
    expect(existsSync(join(repo, 'frontend', 'docs'))).toBe(false)
  })

  it('sync takes the kit from --kit, relative to the current folder', () => {
    const repo = makeRepo(['core'])
    const lines = []
    const rel = relative(repo, KIT_B)
    expect(processCommand(['sync', '--kit', rel], { cwd: repo, kitDir: KIT_A, out: (l) => lines.push(l) })).toBe(0)
    expect(JSON.parse(read(repo, LOCK)).kitVersion).toBe('1.1.0')
  })

  it('a layer dropped from .saen/process.json leaves the lock and keeps the file', () => {
    const repo = makeRepo(['core', 'checkpoint'])
    expect(sync(repo).code).toBe(0)
    rewriteConfig(repo, (c) => (c.layers = ['core']))
    const r = sync(repo)
    expect(r.code).toBe(0)
    expect(r.lines).toContain('unlock .claude/skills/old-sync-it/SKILL.md')
    expect(existsSync(join(repo, '.claude/skills/old-sync-it/SKILL.md'))).toBe(true)
    expect(Object.keys(JSON.parse(read(repo, LOCK)).files)).not.toContain('.claude/skills/old-sync-it/SKILL.md')
    expect(check(repo).code).toBe(0)
  })

  it('sync refuses a kit path that exists only in another letter case', () => {
    const repo = makeRepo(['core'])
    put(repo, 'docs/workflow.md', "# this repo's own\n")
    const before = snapshot(repo)
    const r = sync(repo)
    expect(r.code).toBe(1)
    expect(r.lines.some((l) => l.startsWith('refused: docs/workflow.md') && l.includes('docs/WORKFLOW.md'))).toBe(true)
    expect(snapshot(repo)).toEqual(before)
  })

  it('sync refuses an invalid lock instead of treating it as a first adoption', () => {
    const repo = makeRepo(['core'])
    put(repo, LOCK, '{ not json')
    const r = sync(repo)
    expect(r.code).toBe(1)
    expect(r.error).toBeInstanceOf(PreconditionError)
    expect(r.text).toContain('.saen/process-kit.lock.json')
  })

  it('check reports every problem, not only the first', () => {
    const repo = syncedRepo(['core'])
    writeFileSync(join(repo, 'docs/WORKFLOW.md'), 'edited\n')
    unlinkSync(join(repo, 'docs/epics/EPIC-BLUEPRINT.md'))
    rewriteConfig(repo, (c) => deleteKey(c, 'productRules'))
    const r = check(repo)
    expect(r.code).toBe(1)
    expect(r.lines).toEqual(
      expect.arrayContaining([
        'missing key: productRules in .saen/process.json',
        'drift: docs/WORKFLOW.md',
        'missing: docs/epics/EPIC-BLUEPRINT.md',
      ]),
    )
  })

  it('--help prints the usage and exits 0', () => {
    const r = run(scratch(), ['--help'])
    expect(r.code).toBe(0)
    expect(r.lines.join('\n')).toContain('saenlabs-kit sync [--kit <dir>] [--dry-run] [--force]')
  })
})

// ---- symbolic links and the settings file ------------------------------------
describe('symbolic links and schemaVersion', () => {
  const MODES = [[], ['--force'], ['--dry-run']]
  const LINK_LINE = (p) => `refused: ${p} passes through a symbolic link`

  it('sync never writes through a symbolic link', () => {
    const repo = makeRepo(['core'])
    const outside = scratch('saenlabs-kit-outside-')
    put(outside, 'keep.md', 'outside\n')
    symlinkSync(outside, join(repo, 'docs')) // docs -> a folder outside the repo
    const outsideBefore = snapshot(outside)
    const repoBefore = snapshot(repo)
    for (const mode of MODES) {
      const r = sync(repo, mode)
      expect(r.code, mode.join(' ')).toBe(1) // --force does not override, --dry-run reports the same exit code
      expect(r.lines, mode.join(' ')).toContain(LINK_LINE('docs/WORKFLOW.md'))
      expect(r.lines, mode.join(' ')).toContain(LINK_LINE('docs/epics/EPIC-BLUEPRINT.md'))
      expect(snapshot(outside), mode.join(' ')).toEqual(outsideBefore)
      expect(snapshot(repo), mode.join(' ')).toEqual(repoBefore) // nothing else was written either
      expect(existsSync(join(repo, LOCK)), mode.join(' ')).toBe(false)
    }
  })

  it('sync never removes a retired path through a symbolic link', () => {
    const repo = makeRepo(['core'])
    expect(sync(repo).code).toBe(0) // kit A ships docs/old/deep/LEGACY.md
    const outside = scratch('saenlabs-kit-outside-')
    renameSync(join(repo, 'docs/old'), join(outside, 'old')) // docs/old -> a folder outside the repo
    put(outside, 'old/other.md', 'not the repo\'s\n')
    put(outside, 'old/deep/keep.md', 'not the repo\'s either\n')
    symlinkSync(join(outside, 'old'), join(repo, 'docs/old'))
    const outsideBefore = snapshot(outside)
    const lockBefore = read(repo, LOCK)
    for (const mode of MODES) {
      const r = sync(repo, mode, KIT_B) // kit B retires docs/old/deep/LEGACY.md
      expect(r.code, mode.join(' ')).toBe(1)
      expect(r.lines, mode.join(' ')).toContain(LINK_LINE('docs/old/deep/LEGACY.md'))
      expect(snapshot(outside), mode.join(' ')).toEqual(outsideBefore)
      expect(existsSync(join(outside, 'old/deep/LEGACY.md')), mode.join(' ')).toBe(true)
      expect(read(repo, LOCK), mode.join(' ')).toBe(lockBefore)
    }
  })

  it('sync refuses a .saen folder that is a symbolic link', () => {
    const repo = scratch()
    const outside = scratch('saenlabs-kit-outside-')
    writeFileSync(join(outside, 'process.json'), `${JSON.stringify(baseConfig(['core']), null, 2)}\n`)
    symlinkSync(outside, join(repo, '.saen'))
    const outsideBefore = snapshot(outside)
    for (const mode of MODES) {
      const r = sync(repo, mode)
      expect(r.code, mode.join(' ')).toBe(1)
      // the settings behind the link are refused unread, before anything is planned
      expect(r.text, mode.join(' ')).toContain(
        'invalid: .saen/process.json (behind a symbolic link; .saen must be a folder in the repo)',
      )
      expect(snapshot(outside), mode.join(' ')).toEqual(outsideBefore)
      expect(existsSync(join(repo, 'docs')), mode.join(' ')).toBe(false)
    }
  })

  it('check treats a locked file that is a symbolic link as drift and says so', () => {
    const file = syncedRepo(['core'])
    const outside = scratch('saenlabs-kit-outside-')
    writeFileSync(join(outside, 'WORKFLOW.md'), read(file, 'docs/WORKFLOW.md')) // identical bytes
    unlinkSync(join(file, 'docs/WORKFLOW.md'))
    symlinkSync(join(outside, 'WORKFLOW.md'), join(file, 'docs/WORKFLOW.md'))
    const a = check(file)
    expect(a.code).toBe(1)
    expect(a.lines).toContain('drift: docs/WORKFLOW.md (symbolic link)')
    expect(runMjs(file).lines).toContain('drift: docs/WORKFLOW.md (symbolic link)')

    const folder = syncedRepo(['core'])
    renameSync(join(folder, 'docs/epics'), join(outside, 'epics'))
    symlinkSync(join(outside, 'epics'), join(folder, 'docs/epics'))
    const b = check(folder)
    expect(b.code).toBe(1)
    expect(b.lines).toContain('drift: docs/epics/EPIC-BLUEPRINT.md (passes through a symbolic link)')
    expect(runMjs(folder).lines).toContain('drift: docs/epics/EPIC-BLUEPRINT.md (passes through a symbolic link)')
  })

  it('sync stops on a .saen/process.json whose schemaVersion is not 1', () => {
    for (const [value, shown] of [[2, '2'], ['1', '"1"']]) {
      const repo = makeRepo(['core'], (c) => (c.schemaVersion = value))
      const before = snapshot(repo)
      for (const mode of MODES) {
        const r = sync(repo, mode)
        expect(r.code, `${shown} ${mode.join(' ')}`).toBe(1)
        expect(r.error).toBeInstanceOf(PreconditionError)
        expect(r.text).toContain(`invalid key: schemaVersion in .saen/process.json (must be 1, found ${shown})`)
        expect(snapshot(repo)).toEqual(before)
      }
    }
  })
})

// ---- final-review round: the retired-path rule, the kit's version and bytes, safe output, kit links ----
registerRetiredSuite()
registerKitSuite()
registerRound3Suite()
registerRound4Suite()
register9714Suite()

// ---- final-gate fix round (2026-11-19), finding N1 ---------------------------
describe("a file the kit did not put there, once the lock lists its layer (N1)", () => {
  const NEW = 'docs/process/NEW.md'
  const OWN_TEXT = "# this repo's own file at a path a newer kit adds\n"
  const REFUSAL = `refused: ${NEW} is this repo's own file (the lock does not list it) and kit 1.1.0 ships that path; exclude it in .saen/process.json to keep it, or --force replaces it`
  /** Kit A raised to 1.1.0, with one new `core` path. */
  const kitAdding = () => {
    const kit = copyKit(KIT_A, (k) => {
      k.kitVersion = '1.1.0'
      k.layers.core.files.push(NEW)
    })
    put(join(kit, 'core'), NEW, '# the kit text of the new path\n')
    return kit
  }

  it('sync refuses to replace a file with no lock entry in a layer the lock lists, naming it, and writes nothing', () => {
    const kit = kitAdding()
    const repo = syncedRepo(['core'])
    put(repo, NEW, OWN_TEXT)
    const before = snapshot(repo)
    for (const mode of [[], ['--dry-run']]) {
      const r = sync(repo, mode, kit)
      expect(r.code, mode.join(' ')).toBe(1)
      expect(r.lines, mode.join(' ')).toContain(REFUSAL)
      expect(snapshot(repo), mode.join(' ')).toEqual(before)
    }
    expect(read(repo, NEW)).toBe(OWN_TEXT)
  })

  it('sync --force replaces it, lists it as replaced and locks it', () => {
    const kit = kitAdding()
    const repo = syncedRepo(['core'])
    put(repo, NEW, OWN_TEXT)
    const r = sync(repo, ['--force'], kit)
    expect(r.code).toBe(0)
    expect(opLines(r.lines)).toContain(`replace ${NEW}`)
    expect(readFileSync(join(repo, NEW)).equals(readFileSync(join(kit, 'core', NEW)))).toBe(true)
    expect(JSON.parse(read(repo, LOCK)).files[NEW]).toBe(`sha256-${sha(readFileSync(join(kit, 'core', NEW)))}`)
    expect(check(repo, kit).code).toBe(0)
  })

  it('a newer kit adds the path as usual when the repo has no file there', () => {
    const kit = kitAdding()
    const repo = syncedRepo(['core'])
    const r = sync(repo, [], kit)
    expect(r.code).toBe(0)
    expect(opLines(r.lines)).toContain(`add ${NEW}`)
  })

  it('the first adoption (no lock) still replaces the repo\'s own file', () => {
    const kit = kitAdding()
    const repo = makeRepo(['core'])
    put(repo, NEW, OWN_TEXT)
    const r = sync(repo, [], kit)
    expect(r.code).toBe(0)
    expect(opLines(r.lines)).toContain(`replace ${NEW}`)
    expect(readFileSync(join(repo, NEW)).equals(readFileSync(join(kit, 'core', NEW)))).toBe(true)
  })

  it('the first adoption of a layer still replaces the repo\'s own file in that layer', () => {
    const repo = syncedRepo(['core'])
    put(repo, 'docs/process/RULES-EXTRA.md', "# this repo's own extra-layer rules\n")
    rewriteConfig(repo, (c) => (c.layers = ['core', 'extra']))
    const r = sync(repo)
    expect(r.code).toBe(0)
    expect(opLines(r.lines)).toContain('replace docs/process/RULES-EXTRA.md')
    expect(readFileSync(join(repo, 'docs/process/RULES-EXTRA.md')).equals(readFileSync(join(KIT_A, 'extra/docs/process/RULES-EXTRA.md')))).toBe(true)
    // once the lock lists the layer, the same situation is refused
    const kit = copyKit(KIT_A, (k) => {
      k.kitVersion = '1.1.0'
      k.layers.extra.files.push('docs/process/EXTRA-NEW.md')
    })
    put(join(kit, 'extra'), 'docs/process/EXTRA-NEW.md', '# kit text\n')
    put(repo, 'docs/process/EXTRA-NEW.md', "# this repo's own\n")
    const again = sync(repo, [], kit)
    expect(again.code).toBe(1)
    expect(again.lines.some((l) => l.startsWith('refused: docs/process/EXTRA-NEW.md is this repo\'s own file'))).toBe(true)
  })

  it('a path the repo stops excluding is its own file: refused unless --force', () => {
    const repo = syncedRepo(['core'], (c) => {
      c.exclude = [{ path: 'docs/epics/EPIC-BLUEPRINT.md', reason: 'keeps its own' }]
    })
    put(repo, 'docs/epics/EPIC-BLUEPRINT.md', "# this repo's own blueprint\n")
    rewriteConfig(repo, (c) => (c.exclude = []))
    const r = sync(repo)
    expect(r.code).toBe(1)
    expect(r.lines.some((l) => l.startsWith("refused: docs/epics/EPIC-BLUEPRINT.md is this repo's own file"))).toBe(true)
    expect(sync(repo, ['--force']).code).toBe(0)
  })
})

// ---- story 110.6 DW-8: the sync's hook line ------------------------------------
describe('sync: the missing hook entries line', () => {
  const HOOK_LINE = 'hooks: 1 entries missing; run node .saen/hooks.mjs check'
  /** Kit A with a core hook script, a repo of its core layer, and a home folder of its own. */
  function hookWorld() {
    const kitDir = copyKit(KIT_A, (k) => k.layers.core.files.push('.saen/brief-warning.mjs'))
    writeFileSync(join(kitDir, 'core', '.saen', 'brief-warning.mjs'), '// a hook script of the core layer\n')
    const home = scratch('saenlabs-kit-home-')
    const repo = makeRepo(['core'])
    const syncIt = () => {
      const lines = []
      const code = processCommand(['sync'], { cwd: repo, kitDir, home: () => home, out: (l) => lines.push(l) })
      return { code, lines }
    }
    return { repo, home, syncIt }
  }
  const BRIEF = {
    matcher: 'Write|Edit|MultiEdit',
    hooks: [{ type: 'command', command: 'node .saen/brief-warning.mjs', timeout: 10 }],
  }

  it('prints one line while entries are missing, and changes no settings file; the exit code stays 0', () => {
    const { repo, home, syncIt } = hookWorld()
    put(repo, '.claude/settings.json', '{ "model": "x" }\n')
    put(home, '.claude/settings.json', '{ "theme": "light" }\n')
    const before = [readFileSync(join(repo, '.claude/settings.json')), readFileSync(join(home, '.claude/settings.json'))]
    const first = syncIt()
    expect(first.code).toBe(0)
    expect(first.lines.filter((l) => l.startsWith('hooks:'))).toEqual([HOOK_LINE])
    const again = syncIt()
    expect(again.code).toBe(0)
    expect(again.lines.filter((l) => l.startsWith('hooks:'))).toEqual([HOOK_LINE])
    expect(readFileSync(join(repo, '.claude/settings.json')).equals(before[0])).toBe(true)
    expect(readFileSync(join(home, '.claude/settings.json')).equals(before[1])).toBe(true)
    expect(existsSync(join(repo, '.claude/settings.local.json'))).toBe(false)
  })
  it('prints none when the entries are present, and still changes no settings file', () => {
    const { repo, home, syncIt } = hookWorld()
    put(repo, '.claude/settings.json', `${JSON.stringify({ hooks: { PostToolUse: [BRIEF] } })}\n`)
    const before = readFileSync(join(repo, '.claude/settings.json'))
    const r = syncIt()
    expect(r.code).toBe(0)
    expect(r.lines.filter((l) => l.startsWith('hooks:'))).toEqual([])
    expect(readFileSync(join(repo, '.claude/settings.json')).equals(before)).toBe(true)
    expect(existsSync(join(home, '.claude'))).toBe(false)
  })
  it('a missing settings file is not made', () => {
    const { repo, home, syncIt } = hookWorld()
    expect(syncIt().lines).toContain(HOOK_LINE)
    expect(existsSync(join(repo, '.claude'))).toBe(false)
    expect(existsSync(join(home, '.claude'))).toBe(false)
  })
})
