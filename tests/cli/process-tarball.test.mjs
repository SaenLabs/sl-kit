/**
 * process-tarball.test.mjs — `saenlabs-kit sync --tarball <file>` (story 118.11): the kit of a released tarball, read
 * in memory, moves a synced repo up; --force, --kit, no lock, and a kit at or below the lock's are refused; a tarball
 * with a link or a path outside package/ is refused. The repos are fixture repos with no src/ (a product repo).
 */
import { describe, it, expect, afterEach } from 'vitest'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { KIT_A, KIT_B, LEGACY, LOCK, cleanup, kitContents, makeRepo, opLines, run, runBin, scratch, sha, snapshot, sync } from '../fixtures/cli/helpers.mjs'
import { kitTarball, tarball } from '../fixtures/adopt/tarball.mjs'

afterEach(cleanup)

const LAYERS = ['core', 'checkpoint', 'skills']
/** A repo synced from kit A (1.0.0), and kit B (1.1.0) as a tarball file beside it. */
function setup(bytes = kitTarball(KIT_B)) {
  const repo = makeRepo(LAYERS)
  expect(sync(repo).code).toBe(0)
  const file = join(scratch('tarball-'), 'saenlabs-kit-1.1.0.tgz')
  writeFileSync(file, bytes)
  return { repo, file, bytes }
}

describe('sync --tarball (118.11)', () => {
  it('moves a synced repo with no src/ to the tarball kit, prints its sha256, and writes what sync --kit writes', () => {
    const { repo, file, bytes } = setup()
    expect(existsSync(join(repo, 'src'))).toBe(false)
    const twin = makeRepo(LAYERS)
    expect(sync(twin).code).toBe(0)
    const r = run(repo, ['sync', '--tarball', file])
    expect([r.code, r.error]).toEqual([0, undefined])
    expect(r.lines[0]).toBe(`tarball ${file}: sha256 ${sha(bytes)}, kit 1.1.0`)
    expect(sync(twin, [], KIT_B).code).toBe(0)
    expect(snapshot(repo)).toEqual(snapshot(twin))
    expect(JSON.parse(readFileSync(join(repo, LOCK), 'utf8')).kitVersion).toBe('1.1.0')
    for (const [path, data] of kitContents(KIT_B, LAYERS)) expect(readFileSync(join(repo, path))).toEqual(data)
    expect(existsSync(join(repo, LEGACY))).toBe(false) // a path kit B retires
  })

  it('the dry run lists the changes and writes nothing', () => {
    const { repo, file } = setup()
    const before = snapshot(repo)
    const r = run(repo, ['sync', '--tarball', file, '--dry-run'])
    expect(r.code).toBe(0)
    expect(opLines(r.lines).length).toBeGreaterThan(0)
    expect(snapshot(repo)).toEqual(before)
  })

  it('is refused with --force or --kit, nothing written', () => {
    const { repo, file } = setup()
    const before = snapshot(repo)
    for (const extra of [['--force'], ['--kit', KIT_B]]) {
      const r = run(repo, ['sync', '--tarball', file, ...extra])
      expect([r.code, r.lines.at(-1)]).toEqual([1, 'nothing written'])
      expect(r.lines[0]).toMatch(/^refused: --tarball takes no --(force|kit)/)
    }
    expect(snapshot(repo)).toEqual(before)
  })

  it('is refused for a kit at or below the lock, and in a repo with no lock', () => {
    const same = setup(kitTarball(KIT_A))
    const r = run(same.repo, ['sync', '--tarball', same.file])
    expect([r.code, r.lines[0]]).toEqual([1, "refused: the tarball holds kit 1.0.0, not above the lock's 1.0.0; --tarball only moves a repo up"])
    const up = setup()
    expect(run(up.repo, ['sync', '--tarball', up.file]).code).toBe(0)
    const older = join(scratch('tarball-'), 'a.tgz')
    writeFileSync(older, kitTarball(KIT_A))
    expect(run(up.repo, ['sync', '--tarball', older]).lines[0]).toMatch(/^refused: the tarball holds kit 1\.0\.0, not above the lock's 1\.1\.0/)
    const fresh = makeRepo(LAYERS)
    const none = run(fresh, ['sync', '--tarball', same.file])
    expect([none.code, none.lines[0]]).toEqual([1, "refused: --tarball moves a synced repo to a newer kit; this repo has no lock (the first sync is the owner's, with --kit)"])
    expect(existsSync(join(fresh, LOCK))).toBe(false)
  })

  it('refuses a tarball with a link, a device, a path outside package/ or a listed file it lacks', () => {
    const json = readFileSync(join(KIT_B, 'kit.json'))
    const bad = {
      link: [{ path: 'package/kit/core/docs/WORKFLOW.md', type: '2', linkname: '/etc/passwd' }],
      'hard link': [{ path: 'package/kit/x', type: '1', linkname: 'package/kit/kit.json' }],
      device: [{ path: 'package/kit/dev', type: '3' }],
      '..': [{ path: 'package/../../escape', data: 'x' }],
      absolute: [{ path: '/etc/escape', data: 'x' }],
      outside: [{ path: 'other/kit/kit.json', data: json }],
    }
    for (const [what, extra] of Object.entries(bad)) {
      const { repo, file } = setup(kitTarball(KIT_B, extra))
      const before = snapshot(repo)
      const r = run(repo, ['sync', '--tarball', file])
      expect([what, r.code, r.lines.at(-1)]).toEqual([what, 1, 'nothing written'])
      expect(r.lines[0]).toMatch(/^refused: the tarball .* has (a link or a special file|a path outside package\/)/)
      expect(snapshot(repo)).toEqual(before)
    }
    const lacking = setup(tarball([{ path: 'package/kit/kit.json', data: json }]))
    expect(run(lacking.repo, ['sync', '--tarball', lacking.file]).lines[0]).toMatch(/lists core\/docs\/WORKFLOW\.md, which it does not hold$/)
    const notGzip = setup(Buffer.from('not a tarball'))
    expect(run(notGzip.repo, ['sync', '--tarball', notGzip.file]).lines[0]).toMatch(/is not gzip data/)
  })

  it('reads only package/kit/: a file elsewhere in the package is never written', () => {
    const { repo, file } = setup(kitTarball(KIT_B, [{ path: 'package/src/evil.mjs', data: 'x' }, { path: 'package/kit/core/evil.md', data: 'x' }]))
    expect(run(repo, ['sync', '--tarball', file]).code).toBe(0)
    expect(['src/evil.mjs', 'evil.md', 'core/evil.md'].some((p) => existsSync(join(repo, p)))).toBe(false)
  })

  it('the help names --tarball, and the bin runs it', () => {
    const { repo, file } = setup()
    const help = runBin(['--help'], repo)
    expect(help.stdout).toContain('saenlabs-kit sync --tarball <file.tgz> [--dry-run]')
    const r = runBin(['sync', '--tarball', file, '--dry-run'], repo)
    expect([r.code, r.stderr]).toEqual([0, ''])
  })
})
