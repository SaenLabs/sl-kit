/**
 * process-kit-proof-1-9-7.test.mjs — kit 1.9.7, the release story: prove.mjs carries P1 to P9 of the release plan as
 * rows 17 to 25, each with its scene file, each one that must fail on the base (1.9.6), none paid and none a Mac row,
 * so a default run on Linux takes them; the version is 1.9.7 in package.json, kit/kit.json and the root kit lock; and
 * the CHANGELOG entry states the narrowed promises ("Known limits") and the tarball's sha256.
 */
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { ROWS, rowIds, rowsOf } from '../live/prove.mjs'

const LIVE = join(dirname(fileURLToPath(import.meta.url)), '..', 'live')
const REPO = join(LIVE, '..', '..')
const json = (rel) => JSON.parse(readFileSync(join(REPO, rel), 'utf8'))
const NEW = [17, 18, 19, 20, 21, 22, 23, 24, 25]

describe('prove.mjs: the 1.9.7 rows (P1 to P9)', () => {
  it('rows 17 to 25 name P1 to P9 in order, each with its scene file, each must fail on the base', () => {
    const rows = NEW.map((n) => ROWS.find((row) => row.n === n))
    expect(rows.every(Boolean)).toBe(true)
    rows.forEach((row, at) => {
      expect(row.promise.startsWith(`P${at + 1}, `), `row ${row.n}`).toBe(true)
      expect(row.baseFails, `row ${row.n}`).toBe(true)
      expect(row.paid ?? false, `row ${row.n}`).toBe(false)
      expect(row.mac ?? false, `row ${row.n}`).toBe(false)
      expect(existsSync(join(LIVE, row.file)), row.file).toBe(true)
    })
  })
  it('a default run on Linux takes them; --rows reads two-digit rows', () => {
    const linux = rowsOf(null, 'linux').map((row) => row.n)
    for (const n of NEW) expect(linux).toContain(n)
    expect(rowsOf(rowIds('25,17'), 'linux').map((row) => row.n)).toEqual([17, 25])
  })
  it('--list names each new row with its file and "fails on the base"', () => {
    const ran = spawnSync(process.execPath, [join(LIVE, 'prove.mjs'), '--list'], { encoding: 'utf8', timeout: 30_000 })
    expect(ran.status).toBe(0)
    for (const n of NEW) expect(ran.stdout).toMatch(new RegExp(`^row ${n}: tests/live/row${n}-[a-z-]+\\.mjs: P${n - 16}, .*\\[fails on the base`, 'm'))
    expect(ran.stdout).not.toMatch(/NOT THERE/)
  })
})

describe('the 1.9.7 release files', () => {
  it('package.json, package-lock.json, kit/kit.json and the root kit lock name one version, 1.9.7 or later (1.9.8 moved the pin to process-kit-mac-proof.test.mjs)', () => {
    const versions = [json('package.json').version, json('package-lock.json').version, json('kit/kit.json').kitVersion, json('.saen/process-kit.lock.json').kitVersion]
    expect(new Set(versions).size).toBe(1)
    const [major, minor, patch] = versions[0].split('.').map(Number)
    expect(major * 1e6 + minor * 1e3 + patch).toBeGreaterThanOrEqual(1_009_007)
  })
  const log = readFileSync(join(REPO, 'CHANGELOG.md'), 'utf8')
  const entry = log.slice(log.indexOf('\n## 1.9.7\n'), log.indexOf('\n## 1.9.6\n'))
  it('one 1.9.7 entry, above 1.9.6', () => {
    expect(log.match(/^## 1\.9\.7$/gm)).toHaveLength(1)
    expect(log.indexOf('\n## 1.9.7\n')).toBeLessThan(log.indexOf('\n## 1.9.6\n'))
    expect(entry.length).toBeGreaterThan(1000)
  })
  it('its Known limits state the narrowed promises', () => {
    const limits = entry.slice(entry.indexOf('Known limits:'), entry.indexOf('Proof ('))
    expect(limits).toMatch(/Adopting 1\.9\.7 itself is still an owner step/)
    expect(limits).toMatch(/mistake guard/)
    expect(limits).toMatch(/bytes rule carries the safety/)
    expect(limits).toMatch(/brokered runs under live caps/)
    expect(limits.replace(/\s+/g, ' ')).toMatch(/run `node \.saen\/watchman\.mjs install` after the adopt: it is a required step/)
  })
  it('it records the tarball with its sha256 and holds the proof table, no placeholder left', () => {
    expect(entry).toMatch(/`saenlabs-kit-1\.9\.7\.tgz`, sha256\s+`[0-9a-f]{64}`, \d+ files/)
    expect(entry).not.toMatch(/PROOF-TABLE|TARBALL/)
    for (let p = 1; p <= 9; p += 1) expect(entry).toMatch(new RegExp(`^\\| P${p} \\|`, 'm'))
  })
  it('no prose line of the entry is over 120 characters', () => {
    expect(entry.split('\n').filter((line) => !line.startsWith('|') && line.length > 120)).toEqual([])
  })
})
