import { describe, it, expect, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readLock, serializeLock, lockFiles } from '../../src/process/lock.mjs'
import { KIT_A, LOCK, check, cleanup, copyKit, deleteKey, installMjs, makeRepo, read, run, runMjs, sync } from '../fixtures/cli/helpers.mjs'

// R17 (review C M3, epic 107): the kit lock records `approvalsExempt`, the epic folders that exist at the repo's first
// sync at kit 1.8.1 or later. `.saen/approvals.mjs` reads it from the default branch's committed lock: only those
// epics are exempt from the approvals gate, and no date decides it. It replaces 107.7's `approvalsSince`.

afterEach(() => cleanup())

const kitAt = (version) => copyKit(KIT_A, (k) => (k.kitVersion = version))
const lockData = (repo) => JSON.parse(read(repo, LOCK))
const gitIn = (repo, args) => {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
}
/** Epic folders with a README that git tracks (R19, review D M3: only those are listed). */
const epics = (repo, names) => {
  if (!existsSync(join(repo, '.git'))) gitIn(repo, ['init', '-q'])
  for (const name of names) {
    mkdirSync(join(repo, 'docs', 'epics', name), { recursive: true })
    writeFileSync(join(repo, 'docs', 'epics', name, 'README.md'), '# Epic\n')
    gitIn(repo, ['add', '--', `docs/epics/${name}/README.md`])
  }
}

describe('sync records approvalsExempt (R17, M3)', () => {
  it('the first sync at 1.8.1 records the epic folders there; later syncs keep the list whatever is added', () => {
    const repo = makeRepo(['core', 'checkpoint'])
    epics(repo, ['3-old', '12-demo'])
    writeFileSync(join(repo, 'docs', 'epics', '7-a-file.md'), 'not a folder\n')
    expect(sync(repo, [], kitAt('1.8.0')).code).toBe(0)
    expect(lockData(repo)).not.toHaveProperty('approvalsExempt')

    expect(sync(repo, [], kitAt('1.8.1')).code).toBe(0)
    expect(lockData(repo).approvalsExempt).toEqual(['12-demo', '3-old'])

    epics(repo, ['13-new'])
    const before = read(repo, LOCK)
    const again = sync(repo, [], kitAt('1.8.1'))
    expect(again.code).toBe(0)
    expect(again.lines.at(-1)).toBe('0 changed')
    expect(read(repo, LOCK)).toBe(before)
    expect(sync(repo, [], kitAt('1.9.0')).code).toBe(0)
    expect(lockData(repo).approvalsExempt).toEqual(['12-demo', '3-old'])
  })

  it('review D M3: the first sync lists only epic folders git tracks: not an untracked or empty folder, nothing outside git', () => {
    const repo = makeRepo(['core'])
    epics(repo, ['12-demo'])
    mkdirSync(join(repo, 'docs', 'epics', '900-not-yet-planned'), { recursive: true })
    mkdirSync(join(repo, 'docs', 'epics', '901-untracked'), { recursive: true })
    writeFileSync(join(repo, 'docs', 'epics', '901-untracked', 'README.md'), '# Epic\n')
    expect(sync(repo, [], kitAt('1.8.1')).code).toBe(0)
    expect(lockData(repo).approvalsExempt).toEqual(['12-demo'])
    const plain = makeRepo(['core'])
    mkdirSync(join(plain, 'docs', 'epics', '12-demo'), { recursive: true })
    writeFileSync(join(plain, 'docs', 'epics', '12-demo', 'README.md'), '# Epic\n')
    expect(sync(plain, [], kitAt('1.8.1')).code).toBe(0)
    expect(lockData(plain).approvalsExempt).toEqual([])
  })

  it('a repo with no epics folder gets an empty list; one with only non-epic folders too', () => {
    const repo = makeRepo(['core'])
    expect(sync(repo, [], kitAt('1.8.1')).code).toBe(0)
    expect(lockData(repo).approvalsExempt).toEqual([])
    const other = makeRepo(['core'])
    epics(other, ['templates', '_drafts'])
    expect(sync(other, [], kitAt('1.8.1')).code).toBe(0)
    expect(lockData(other).approvalsExempt).toEqual([])
  })

  it('a lock below 1.8.1 never gets one, and a forced downgrade drops it; a 1.8.1 lock with the old date gets a list', () => {
    for (const v of ['1.0.0', '1.8.0', '1.8.1-rc.1']) {
      const repo = makeRepo(['core'])
      expect(sync(repo, [], kitAt(v)).code).toBe(0)
      expect(lockData(repo)).not.toHaveProperty('approvalsExempt')
    }
    const repo = makeRepo(['core'])
    epics(repo, ['12-demo'])
    expect(sync(repo, [], kitAt('1.8.1')).code).toBe(0)
    expect(lockData(repo).approvalsExempt).toEqual(['12-demo'])
    expect(sync(repo, ['--force'], kitAt('1.8.0')).code).toBe(0)
    expect(lockData(repo)).not.toHaveProperty('approvalsExempt')

    const dated = makeRepo(['core'])
    expect(sync(dated, [], kitAt('1.8.1')).code).toBe(0)
    const old = { ...lockData(dated), approvalsSince: '2026-12-08' }
    delete old.approvalsExempt
    writeFileSync(join(dated, LOCK), `${JSON.stringify(old, null, 2)}\n`)
    epics(dated, ['12-demo'])
    expect(sync(dated, [], kitAt('1.8.1')).code).toBe(0)
    expect(lockData(dated)).not.toHaveProperty('approvalsSince')
    expect(lockData(dated).approvalsExempt).toEqual(['12-demo'])
  })
})

describe('readLock and serializeLock carry approvalsExempt', () => {
  const base = { schemaVersion: 1, kitVersion: '1.8.1', layers: ['core'], files: {} }
  const repoWithLock = (data) => {
    const repo = makeRepo(['core'])
    writeFileSync(join(repo, LOCK), `${JSON.stringify(data, null, 2)}\n`)
    return repo
  }

  it('returns a valid list; a value that is not a list of epic folder names makes the lock invalid', () => {
    const r = readLock(repoWithLock({ ...base, approvalsExempt: ['12-demo'] }))
    expect(r.state).toBe('ok')
    expect(r.lock.approvalsExempt).toEqual(['12-demo'])
    expect(readLock(repoWithLock(base)).lock).not.toHaveProperty('approvalsExempt')
    for (const bad of ['12-demo', null, [12], ['demo'], ['12-a/b'], ['12-a\nb'], {}]) {
      expect(readLock(repoWithLock({ ...base, approvalsExempt: bad })), JSON.stringify(bad)).toEqual({ state: 'invalid', reason: 'approvalsExempt must be a list of epic folder names' })
    }
  })

  it('serializeLock writes it only when set, in a stable key order', () => {
    const files = lockFiles()
    files['b.md'] = `sha256-${'b'.repeat(64)}`
    files['a.md'] = `sha256-${'a'.repeat(64)}`
    const lock = { schemaVersion: 1, kitVersion: '1.8.1', layers: ['core'], files }
    expect(serializeLock(lock)).not.toContain('approvalsExempt')
    const listed = { files, approvalsExempt: ['12-demo'], layers: ['core'], kitVersion: '1.8.1', schemaVersion: 1 }
    expect(serializeLock(listed)).toBe(`{
  "schemaVersion": 1,
  "kitVersion": "1.8.1",
  "layers": [
    "core"
  ],
  "approvalsExempt": [
    "12-demo"
  ],
  "files": {
    "a.md": "sha256-${'a'.repeat(64)}",
    "b.md": "sha256-${'b'.repeat(64)}"
  }
}
`)
  })
})

describe('check and status treat approvalsExempt as kit-owned', () => {
  it('no drift is reported for the field', () => {
    const kit = kitAt('1.8.1')
    const repo = makeRepo(['core', 'checkpoint'], (c) => deleteKey(c, 'exclude'))
    epics(repo, ['12-demo'])
    expect(sync(repo, [], kit).code).toBe(0)
    installMjs(repo)
    expect(lockData(repo).approvalsExempt).toEqual(['12-demo'])
    // the fixture kit ships no quality floor, so a 1.8.1 lock gets the floor's note and exit 1 whatever the list says
    const answers = () => {
      const c = check(repo, kit)
      const s = run(repo, ['status', '--repos', repo], kit)
      const m = runMjs(repo)
      return { check: [c.code, c.lines], status: [s.code, s.lines], mjs: [m.code, m.lines] }
    }
    const listed = answers()
    expect(JSON.stringify(listed)).not.toMatch(/approvalsExempt|invalid|drift: (?!quality floor")/)
    expect(listed.status[1]).toEqual([`${repo}  kit 1.8.1  layers core,checkpoint  excluded: none  drift: quality floor`])
    const unlisted = lockData(repo)
    delete unlisted.approvalsExempt
    writeFileSync(join(repo, LOCK), `${JSON.stringify(unlisted, null, 2)}\n`)
    expect(answers()).toEqual(listed)
  })
})

describe('check reports a name added to approvalsExempt after the first sync recorded it (R17, M3)', () => {
  const gitIn = (repo, args) => {
    const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
    })
    expect(r.status, r.stderr).toBe(0)
  }
  const setList = (repo, value) => writeFileSync(join(repo, LOCK), `${JSON.stringify({ ...lockData(repo), approvalsExempt: value }, null, 2)}\n`)
  const grew = (repo, kit) => check(repo, kit).lines.filter((l) => l.startsWith('approvalsExempt grew'))

  it('an added name is reported, committed or not; a removed one is not; with no commit nothing is compared', () => {
    const kit = kitAt('1.8.1')
    const repo = makeRepo(['core'])
    epics(repo, ['3-old'])
    expect(sync(repo, [], kit).code).toBe(0)
    gitIn(repo, ['init', '-q', '-b', 'main'])
    gitIn(repo, ['add', '-A'])
    gitIn(repo, ['commit', '-q', '-m', 'sync 1.8.1'])
    expect(grew(repo, kit)).toEqual([])

    setList(repo, ['12-demo', '3-old'])
    const line = `approvalsExempt grew: ${LOCK} lists 12-demo, which the first sync at kit 1.8.1 did not record; restore it from git`
    expect(grew(repo, kit)).toEqual([line])
    gitIn(repo, ['commit', '-q', '-am', 'exempt epic 12'])
    expect(grew(repo, kit)).toEqual([line])

    setList(repo, []) // fewer: more epics gated, nothing to report
    expect(grew(repo, kit)).toEqual([])

    const fresh = makeRepo(['core'])
    expect(sync(fresh, [], kit).code).toBe(0)
    setList(fresh, ['12-demo'])
    expect(grew(fresh, kit)).toEqual([])
  })
})
