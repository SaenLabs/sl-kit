import { describe, it, expect, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import {
  BIN,
  KIT_A,
  LOCK,
  PROCESS_JSON,
  cleanup,
  copyKit,
  installMjs,
  makeRepo,
  put,
  snapshot,
  sync,
  walk,
} from '../fixtures/cli/helpers.mjs'

// Story 100.4's break-it list, the items no moved test already covers. (A symbolic
// link at a kit path and a locally edited retired file are in process-command.test.mjs:
// "sync never writes through a symbolic link", "sync refuses to remove a locally
// edited retired path without --force". A tarball holding tests is package.test.mjs.)

afterEach(cleanup)

// A settings file or lock that is a link to an endless device: read through the link, the command would never reach
// the end of the file and runs out of memory. Each run is capped at 4 GB of address space and 60 seconds so the old
// behaviour fails the test instead of the machine.
describe.skipIf(process.platform === 'win32')('a settings file or lock that is a link to /dev/zero', () => {
  const bounded = (file, argv, cwd) => {
    const r = spawnSync('sh', ['-c', 'ulimit -v 4000000; exec "$0" "$@"', process.execPath, file, ...argv], {
      cwd,
      encoding: 'utf8',
      timeout: 60_000,
    })
    return { code: r.status, signal: r.signal, text: `${r.stdout}${r.stderr}` }
  }

  for (const [rel, words] of [
    [PROCESS_JSON, 'invalid: .saen/process.json (a symbolic link; it must be a regular file)'],
    [LOCK, 'invalid: .saen/process-kit.lock.json (a symbolic link; it must be a regular file)'],
  ]) {
    it(`${rel}: check, status, sync and process-kit-check.mjs refuse it with exit 1, no crash`, () => {
      const repo = makeRepo(['core'])
      expect(sync(repo).code).toBe(0)
      installMjs(repo)
      unlinkSync(join(repo, rel))
      symlinkSync('/dev/zero', join(repo, rel))

      const checked = bounded(BIN, ['check'], repo)
      expect(checked.signal, checked.text).toBe(null)
      expect(checked.code, checked.text).toBe(1)
      expect(checked.text).toContain(words)

      const mjs = bounded(join(repo, '.saen', 'process-kit-check.mjs'), [], repo)
      expect(mjs.signal, mjs.text).toBe(null)
      expect(mjs.code, mjs.text).toBe(1)
      expect(mjs.text).toContain(words)

      const status = bounded(BIN, ['status'], repo)
      expect(status.signal, status.text).toBe(null)
      expect(status.code, status.text).toBe(1)

      const synced = bounded(BIN, ['sync'], repo)
      expect(synced.signal, synced.text).toBe(null)
      expect(synced.code, synced.text).toBe(1)
      expect(lstatSync(join(repo, rel)).isSymbolicLink()).toBe(true)
    })
  }
})

describe('--kit pointing at a folder with a file outside the kit list', () => {
  it('sync copies only the files kit.json lists: the extra file never reaches the repo', () => {
    const kit = copyKit(KIT_A, () => {})
    put(kit, 'core/docs/EXTRA.md', 'not in kit.json\n')
    put(kit, 'core/.github/workflows/extra.yml', 'not in kit.json\n')
    put(kit, 'unlisted-layer/docs/x.md', 'not in kit.json\n')
    const repo = makeRepo(['core'])
    const r = sync(repo, ['--kit', kit])
    expect(r.code, r.text).toBe(0)
    expect(existsSync(join(repo, 'docs', 'EXTRA.md'))).toBe(false)
    expect(existsSync(join(repo, '.github'))).toBe(false)
    expect(existsSync(join(repo, 'docs', 'x.md'))).toBe(false)
    expect(r.lines.filter((l) => /EXTRA|extra\.yml|x\.md/.test(l))).toEqual([])
    // exactly the core layer of kit A, the settings and the lock
    expect(walk(repo)).toEqual(
      [...walk(join(KIT_A, 'core')), '.saen/process.json', '.saen/process-kit.lock.json'].sort(),
    )
  })

  it('a kit.json that lists a path missing from the folder is a broken kit: exit 2, nothing written', () => {
    const kit = copyKit(KIT_A, (k) => k.layers.core.files.push('docs/MISSING.md'))
    const repo = makeRepo(['core'])
    const before = snapshot(repo)
    const r = sync(repo, ['--kit', kit])
    expect(r.code).toBe(2)
    expect(r.text).toContain('error: broken kit — core/docs/MISSING.md')
    expect(snapshot(repo)).toEqual(before)
  })
})
