import { describe, it, expect, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readLock, serializeLock, lockFiles } from '../../src/process/lock.mjs'
import { checkRepo } from '../../src/process/check.mjs'
import { exemptCommand } from '../../src/process/exempt.mjs'
import { recordName } from '../../kit/core/.saen/approvals-exempt.mjs'
import { KIT_A, LOCK, check, cleanup, copyKit, deleteKey, installMjs, makeRepo, read, run, runBin, runMjs, scratch, sync } from '../fixtures/cli/helpers.mjs'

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

// ── story 108.9, DW-3 (review D L5): the owner's one way to change the list ─────────────────────────────────────────

describe('108.9 DW-3: saenlabs-kit exempt <folder> adds to the list, the log and the record on this computer', () => {
  const gitHere = (repo, args) => {
    const r = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
    })
    expect(r.status, r.stderr).toBe(0)
    return r.stdout.trim()
  }
  /** A repo synced at 1.8.1 with epic 3-old, committed, with folder 13-new made after; git user.name `Owner Name`. */
  const adopted = () => {
    const repo = makeRepo(['core'])
    epics(repo, ['3-old'])
    gitHere(repo, ['config', 'user.name', 'Owner Name'])
    gitHere(repo, ['config', 'user.email', 'owner@example.invalid'])
    expect(sync(repo, [], kitAt('1.8.1')).code).toBe(0)
    gitHere(repo, ['add', '-A'])
    gitHere(repo, ['commit', '-q', '-m', 'sync 1.8.1'])
    epics(repo, ['13-new'])
    const state = scratch('saenlabs-kit-state-')
    return { repo, state, stateSystem: { stateDir: () => state, repo: () => 'repo-0123456789ab' } }
  }
  const exempt = (t, argv, now = Date.parse('2026-12-10T04:00:00Z')) => {
    const out = []
    const err = []
    return exemptCommand(argv, { cwd: t.repo, out: (l) => out.push(l), err: (l) => err.push(l), now, stateSystem: t.stateSystem })
      .then((code) => ({ code, out, err }))
  }
  const record = (t) => join(t.state, ...recordName('repo-0123456789ab').split('/'))

  it('adds the folder, writes who and when in approvalsExemptLog, and records it on this computer (0600)', async () => {
    const t = adopted()
    const r = await exempt(t, ['13-new'])
    expect(r).toEqual({
      code: 0,
      out: [`exempt: docs/epics/13-new added to approvalsExempt by Owner Name at 2026-12-10T04:00:00.000Z; commit ${LOCK}`],
      err: [],
    })
    expect(lockData(t.repo).approvalsExempt).toEqual(['13-new', '3-old'])
    expect(lockData(t.repo).approvalsExemptLog).toEqual([{ folder: '13-new', who: 'Owner Name', when: '2026-12-10T04:00:00.000Z' }])
    expect(JSON.parse(readFileSync(record(t), 'utf8')).names).toEqual(['13-new', '3-old'])
    expect(statSync(record(t)).mode & 0o777).toBe(0o600)
    expect(statSync(join(t.state, 'approvals')).mode & 0o777).toBe(0o700)
    // `docs/epics/<folder>/` is the same folder; a second run changes nothing
    expect((await exempt(t, ['docs/epics/13-new/'])).code).toBe(0)
    expect(lockData(t.repo).approvalsExemptLog).toHaveLength(1)
  })

  it('check accepts a name the log holds and prints the entry as a note; a name added by hand is still reported', async () => {
    const t = adopted()
    expect((await exempt(t, ['13-new'])).code).toBe(0)
    gitHere(t.repo, ['commit', '-q', '-am', 'exempt 13-new'])
    const result = checkRepo(t.repo, null)
    expect(result.problems.filter((p) => p.kind === 'exempt')).toEqual([])
    expect(result.notes).toContain('note: approvalsExempt: 13-new added by Owner Name on 2026-12-10T04:00:00.000Z (saenlabs-kit exempt)')
    writeFileSync(join(t.repo, LOCK), `${JSON.stringify({ ...lockData(t.repo), approvalsExempt: ['13-new', '14-x', '3-old'] }, null, 2)}\n`)
    expect(checkRepo(t.repo, null).problems.filter((p) => p.kind === 'exempt').map((p) => p.line)).toEqual([
      `approvalsExempt grew: ${LOCK} lists 14-x, which the first sync at kit 1.8.1 did not record; restore it from git`,
    ])
  })

  it('a later sync keeps the log; readLock refuses a log that is not of its shape', async () => {
    const t = adopted()
    expect((await exempt(t, ['13-new'])).code).toBe(0)
    const before = read(t.repo, LOCK)
    expect(sync(t.repo, [], kitAt('1.8.1')).lines.at(-1)).toBe('0 changed')
    expect(read(t.repo, LOCK)).toBe(before)
    expect(sync(t.repo, [], kitAt('1.9.0')).code).toBe(0)
    expect(lockData(t.repo).approvalsExemptLog).toEqual([{ folder: '13-new', who: 'Owner Name', when: '2026-12-10T04:00:00.000Z' }])
    const good = { folder: '13-new', who: 'Owner Name', when: '2026-12-10T04:00:00.000Z' }
    for (const bad of [{}, [{ ...good, extra: 1 }], [{ ...good, folder: '../x' }], [{ ...good, who: '' }], [{ ...good, who: 'a\nb' }], [{ ...good, when: 'today' }]]) {
      writeFileSync(join(t.repo, LOCK), `${JSON.stringify({ ...lockData(t.repo), approvalsExemptLog: bad }, null, 2)}\n`)
      expect(readLock(t.repo), JSON.stringify(bad)).toEqual({ state: 'invalid', reason: 'approvalsExemptLog must be a list of { folder, who, when }' })
      writeFileSync(join(t.repo, LOCK), before)
    }
  })

  it('a folder that is not a real folder under docs/epics/ exits 2 and changes nothing', async () => {
    const t = adopted()
    symlinkSync(join(t.repo, 'docs', 'epics', '13-new'), join(t.repo, 'docs', 'epics', '15-link'))
    mkdirSync(join(t.repo, 'docs', 'x'), { recursive: true })
    const before = read(t.repo, LOCK)
    for (const argv of [['99-none'], ['../x'], ['13-new; rm'], ['15-link'], ['docs/epics/../x'], [], ['13-new', '3-old'], ['']]) {
      const r = await exempt(t, argv)
      expect(r.code, JSON.stringify(argv)).toBe(2)
      expect(r.err.at(-1)).toMatch(/^usage: saenlabs-kit exempt /)
    }
    expect(read(t.repo, LOCK)).toBe(before)
    expect(existsSync(record(t))).toBe(false)
    // the command line routes `exempt` to it
    const bin = runBin(['exempt', '../x'], t.repo)
    expect(bin.code).toBe(2)
    expect(bin.stderr).toContain('error: exempt: no epic folder docs/epics/../x')
  })

  it('a lock with no list, or no git user.name, is refused with exit 1', async () => {
    const t = adopted()
    gitHere(t.repo, ['config', '--unset', 'user.name'])
    const saved = process.env.GIT_CONFIG_GLOBAL
    process.env.GIT_CONFIG_GLOBAL = '/dev/null' // no user.name from this machine's own git settings
    try {
      expect(await exempt(t, ['13-new'])).toMatchObject({ code: 1, err: ['error: exempt: git user.name is not set (it is written as who added the folder)'] })
    } finally {
      if (saved === undefined) delete process.env.GIT_CONFIG_GLOBAL
      else process.env.GIT_CONFIG_GLOBAL = saved
    }
    expect(existsSync(record(t))).toBe(false)
    const old = makeRepo(['core'])
    epics(old, ['13-new'])
    expect(sync(old, [], kitAt('1.8.0')).code).toBe(0)
    const r = await exempt({ ...t, repo: old }, ['13-new'])
    expect(r.code).toBe(1)
    expect(r.err).toEqual([`error: exempt: ${LOCK} has no approvalsExempt (a kit below 1.8.1); run saenlabs-kit sync first`])
  })
})
