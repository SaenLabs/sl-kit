import { describe, it, expect, afterEach, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { localDate, readLock, serializeLock, lockFiles } from '../../src/process/lock.mjs'
import { KIT_A, LOCK, check, cleanup, copyKit, deleteKey, installMjs, makeRepo, read, run, runMjs, sync } from '../fixtures/cli/helpers.mjs'

// Story 107.7: the kit lock records `approvalsSince`, the date of the first sync at kit 1.8.1 or later
// (R-Q3, R2). `.saen/approvals.mjs` reads it from the default branch's committed lock.

afterEach(() => {
  vi.useRealTimers()
  cleanup()
})

const kitAt = (version) => copyKit(KIT_A, (k) => (k.kitVersion = version))
const lockData = (repo) => JSON.parse(read(repo, LOCK))
/** Sets the clock to a UTC time (107.9, L7: the lock's date is the UTC date). */
const at = (y, m, d, h = 23, min = 30) => vi.setSystemTime(new Date(Date.UTC(y, m - 1, d, h, min)))

describe('sync records approvalsSince (DW-1, DW-2)', () => {
  it('DW-1: a first sync at 1.8.1 over a 1.8.0 lock writes today; a later sync keeps that date', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const repo = makeRepo(['core', 'checkpoint'])
    at(2026, 12, 7)
    expect(sync(repo, [], kitAt('1.8.0')).code).toBe(0)
    expect(lockData(repo)).not.toHaveProperty('approvalsSince')

    at(2026, 12, 8)
    const first = sync(repo, [], kitAt('1.8.1'))
    expect(first.code).toBe(0)
    expect(lockData(repo).approvalsSince).toBe('2026-12-08')

    at(2026, 12, 9)
    expect(sync(repo, [], kitAt('1.8.1')).code).toBe(0)
    expect(lockData(repo).approvalsSince).toBe('2026-12-08')

    at(2027, 1, 15)
    expect(sync(repo, [], kitAt('1.9.0')).code).toBe(0)
    expect(lockData(repo).approvalsSince).toBe('2026-12-08')
  })

  it('DW-1: a second sync at the same kit a day later changes nothing', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const repo = makeRepo(['core'])
    const kit = kitAt('1.8.1')
    at(2026, 12, 8)
    expect(sync(repo, [], kit).code).toBe(0)
    expect(lockData(repo).approvalsSince).toBe('2026-12-08')
    const before = read(repo, LOCK)
    at(2026, 12, 9)
    const again = sync(repo, [], kit)
    expect(again.code).toBe(0)
    expect(again.lines.at(-1)).toBe('0 changed')
    expect(read(repo, LOCK)).toBe(before)
  })

  it('DW-2: a repo synced fresh at 1.8.1 (no lock) gets the date', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(2026, 12, 8, 0, 5)
    const repo = makeRepo(['core'])
    expect(sync(repo, [], kitAt('1.8.1')).code).toBe(0)
    expect(lockData(repo).approvalsSince).toBe('2026-12-08')
  })

  it('DW-2: a lock below 1.8.1 never gets one, even after a date was recorded', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(2026, 12, 8)
    for (const v of ['1.0.0', '1.8.0', '1.8.1-rc.1']) {
      const repo = makeRepo(['core'])
      expect(sync(repo, [], kitAt(v)).code).toBe(0)
      expect(lockData(repo)).not.toHaveProperty('approvalsSince')
    }
    // a forced downgrade below 1.8.1 drops the date
    const repo = makeRepo(['core'])
    expect(sync(repo, [], kitAt('1.8.1')).code).toBe(0)
    expect(lockData(repo).approvalsSince).toBe('2026-12-08')
    expect(sync(repo, ['--force'], kitAt('1.8.0')).code).toBe(0)
    expect(lockData(repo)).not.toHaveProperty('approvalsSince')
  })
})

describe('readLock and serializeLock carry approvalsSince (DW-3)', () => {
  const base = { schemaVersion: 1, kitVersion: '1.8.1', layers: ['core'], files: {} }
  const repoWithLock = (data) => {
    const repo = makeRepo(['core'])
    writeFileSync(join(repo, LOCK), `${JSON.stringify(data, null, 2)}\n`)
    return repo
  }

  it('returns a valid date', () => {
    const r = readLock(repoWithLock({ ...base, approvalsSince: '2026-12-08' }))
    expect(r.state).toBe('ok')
    expect(r.lock.approvalsSince).toBe('2026-12-08')
  })

  it('ignores an invalid value with the lock still valid, reads a missing one as not set, and sync then dates it', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(2026, 12, 8)
    for (const bad of [undefined, '2026-02-30', '2026-12-8', 'yesterday', '2026-12-08T00:00:00Z', 20261208, null, ['2026-12-08']]) {
      const repo = repoWithLock(bad === undefined ? base : { ...base, approvalsSince: bad })
      const r = readLock(repo)
      expect(r.state).toBe('ok')
      expect(r.lock).not.toHaveProperty('approvalsSince')
      // the next sync at 1.8.1 treats it as never recorded
      expect(sync(repo, [], kitAt('1.8.1')).code).toBe(0)
      expect(lockData(repo).approvalsSince).toBe('2026-12-08')
    }
  })

  it('serializeLock writes it only when set, in a stable key order', () => {
    const files = lockFiles()
    files['b.md'] = `sha256-${'b'.repeat(64)}`
    files['a.md'] = `sha256-${'a'.repeat(64)}`
    const lock = { schemaVersion: 1, kitVersion: '1.8.1', layers: ['core'], files }
    expect(serializeLock(lock)).not.toContain('approvalsSince')
    // the key order of the input does not change the bytes
    const dated = { files, approvalsSince: '2026-12-08', layers: ['core'], kitVersion: '1.8.1', schemaVersion: 1 }
    expect(serializeLock(dated)).toBe(`{
  "schemaVersion": 1,
  "kitVersion": "1.8.1",
  "layers": [
    "core"
  ],
  "approvalsSince": "2026-12-08",
  "files": {
    "a.md": "sha256-${'a'.repeat(64)}",
    "b.md": "sha256-${'b'.repeat(64)}"
  }
}
`)
  })
})

describe('check and status treat approvalsSince as kit-owned (DW-4)', () => {
  it('no drift is reported for the field', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(2026, 12, 8)
    const kit = kitAt('1.8.1')
    const repo = makeRepo(['core', 'checkpoint'], (c) => deleteKey(c, 'exclude'))
    expect(sync(repo, [], kit).code).toBe(0)
    installMjs(repo)
    expect(lockData(repo).approvalsSince).toBe('2026-12-08')

    // the fixture kit ships no quality floor, so a 1.8.1 lock gets the floor's note and exit 1 whatever the date
    // says; the field is kit-owned when check, status and the check script answer the same with it and without it
    const answers = () => {
      const c = check(repo, kit)
      const s = run(repo, ['status', '--repos', repo], kit)
      const m = runMjs(repo)
      return { check: [c.code, c.lines], status: [s.code, s.lines], mjs: [m.code, m.lines] }
    }
    const dated = answers()
    expect(JSON.stringify(dated)).not.toMatch(/approvalsSince|invalid|drift: (?!quality floor")/)
    // the floor is the only drift status lists, with the date in the lock
    expect(dated.status[1]).toEqual([`${repo}  kit 1.8.1  layers core,checkpoint  excluded: none  drift: quality floor`])

    const undated = lockData(repo)
    delete undated.approvalsSince
    writeFileSync(join(repo, LOCK), `${JSON.stringify(undated, null, 2)}\n`)
    expect(answers()).toEqual(dated)
  })
})

describe('107.9: the lock date is a UTC day, and check reports one moved forward', () => {
  /** localDate(time) with the process in time zone `tz`. */
  const inZone = (tz, time) => {
    const before = process.env.TZ
    process.env.TZ = tz
    try {
      return localDate(new Date(time))
    } finally {
      if (before === undefined) delete process.env.TZ
      else process.env.TZ = before
    }
  }
  it('L7 (DW-5): the date written is the UTC day, east and west of UTC', () => {
    // 09:00 on the 9th in Sydney is the 8th in UTC; 18:00 on the 8th in Los Angeles is the 9th in UTC
    expect(inZone('Australia/Sydney', '2026-12-08T22:00:00Z')).toBe('2026-12-08')
    expect(inZone('America/Los_Angeles', '2026-12-09T02:00:00Z')).toBe('2026-12-09')
  })

  const gitIn = (repo, args, date = '2026-12-08T12:00:00Z') => {
    const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date },
    })
    expect(r.status, r.stderr).toBe(0)
  }
  const setSince = (repo, value) => writeFileSync(join(repo, LOCK), `${JSON.stringify({ ...lockData(repo), approvalsSince: value }, null, 2)}\n`)
  const moved = (repo, kit) => check(repo, kit).lines.filter((l) => l.startsWith('approvalsSince moved forward'))

  it('L8 (DW-6): a date later than the first sync that recorded it, or than today, is reported; the recorded one is not', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    at(2026, 12, 8, 12, 0)
    const kit = kitAt('1.8.1')
    const repo = makeRepo(['core'])
    expect(sync(repo, [], kit).code).toBe(0)
    gitIn(repo, ['init', '-q', '-b', 'main'])
    gitIn(repo, ['add', '-A'])
    gitIn(repo, ['commit', '-q', '-m', 'sync 1.8.1'])
    at(2026, 12, 30, 12, 0)
    expect(moved(repo, kit)).toEqual([])

    setSince(repo, '2026-12-20') // before today, after the first sync
    expect(moved(repo, kit)).toEqual([`approvalsSince moved forward: ${LOCK} says 2026-12-20, later than 2026-12-08, when the first sync recorded it (or today); restore it from git`])
    gitIn(repo, ['commit', '-q', '-am', 'move the date'], '2026-12-21T12:00:00Z') // committing the move does not hide it
    expect(moved(repo, kit)).toHaveLength(1)

    setSince(repo, '2026-12-01') // earlier: the gate is on longer, nothing to report
    expect(moved(repo, kit)).toEqual([])

    const fresh = makeRepo(['core']) // no git: today is the limit
    expect(sync(fresh, [], kit).code).toBe(0)
    setSince(fresh, '2099-01-01')
    expect(moved(fresh, kit)).toEqual([`approvalsSince moved forward: ${LOCK} says 2099-01-01, later than 2026-12-30, when the first sync recorded it (or today); restore it from git`])
  })
})
