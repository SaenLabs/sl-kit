/**
 * process-kit-changelog-1-9-5.test.mjs — the 1.9.5 fix round (final review M2): the CHANGELOG entry for 1.9.5 names
 * story 115.8's change for every repo: a lead incident no longer goes to the owner at 30 minutes, the per-incident
 * desktop notice is replaced by one summary of end-list items, and the new setting `watchman.notify`. One entry, no
 * new version.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const REPO = join(__dirname, '..', '..')
const CHANGELOG = readFileSync(join(REPO, 'CHANGELOG.md'), 'utf8')
const entry = CHANGELOG.split('\n## 1.9.5\n')[1]?.split('\n## ')[0] ?? ''
const part = (name) => entry.split(`\n${name}:\n`)[1]?.split(/\n(?:Added|Changed|Fixed):\n/)[0].replace(/\s+/g, ' ') ?? ''

describe('the 1.9.5 CHANGELOG entry names story 115.8', () => {
  it('Added names the setting watchman.notify, its two values and what it counts', () => {
    expect(part('Added')).toContain('`watchman.notify` (`summary`, the default, or `off`)')
    expect(part('Added')).toMatch(/one desktop notice, at most once an hour, counts the owner's end-list items/)
  })
  it('Changed says a lead incident no longer goes to the owner, in every repo, and the notice per incident is gone', () => {
    expect(part('Changed')).toContain('In every repo, Ready or not, a `lead` incident 30 minutes old no longer goes to the owner')
    expect(part('Changed')).toContain('The desktop notice for each incident is gone')
  })
  it('is one entry: 1.9.5 appears once as a heading, and the kit version is unchanged', () => {
    expect(CHANGELOG.match(/^## 1\.9\.5$/gm)).toHaveLength(1)
    // 1.9.6 follows 1.9.5 on this line: the kit version is the newest heading of the CHANGELOG, not 1.9.5 for ever
    const newest = /^## (\d+\.\d+\.\d+)$/m.exec(CHANGELOG)?.[1]
    expect(JSON.parse(readFileSync(join(REPO, 'kit', 'kit.json'), 'utf8')).kitVersion).toBe(newest)
  })
  it('120 columns at most in the entry', () => {
    expect(entry.split('\n').filter((line) => line.length > 120)).toEqual([])
  })
})
