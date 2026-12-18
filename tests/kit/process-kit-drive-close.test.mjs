/**
 * process-kit-drive-close.test.mjs: kit 1.9.5, drive-close.mjs, the epic driver's bookkeeping before its PR gates.
 * The version (the README's Release line, else unreleased-<epic folder>; an unsafe one refused), the cause of a
 * failure the driver retried and a later try passed (quoting its first output line, markup and control characters
 * removed), no cause for a failure with no later pass, and the check's open-proposals flag passed by the driver only.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { causeOf, openRows, plain, versionOf } from '../../kit/core/.saen/drive-close.mjs'

const KIT = fileURLToPath(new URL('../../kit/', import.meta.url))

describe('the version of the report', () => {
  it('the README\'s Release line, in its usual shapes', () => {
    for (const line of ['Release: 1.9.5', '**Release**: 1.9.5', '- **Release:** `1.9.5`', 'Release: 1.9.5-rc.1']) {
      expect(versionOf(`# Epic 12\n\n${line}\n`, '12-live').version).toBe(line.includes('rc') ? '1.9.5-rc.1' : '1.9.5')
    }
  })
  it('no Release line: unreleased-<epic folder>', () => {
    expect(versionOf('# Epic 12\n', '12-live')).toEqual({ version: 'unreleased-12-live' })
    expect(versionOf(null, '12-live')).toEqual({ version: 'unreleased-12-live' })
  })
  it('a version that is not a safe file name is refused', () => {
    for (const bad of ['../../etc', '1.2.3/../x', 'v1.2', 'unreleased-x', '1.2.3-a..b/c']) {
      expect(versionOf(`Release: ${bad}\n`, '12-live').why).toMatch(/is not a safe file name$/)
    }
  })
})

describe('the cause of a failure the driver retried', () => {
  const failure = { id: 'r-1', time: '2026-12-18T11:28:51.000Z', source: 'check', story: '12.1', what: 'own-tests exit 1' }
  const log = [
    { type: 'step-end', time: '2026-12-18T11:28:52.219Z', step: 'ready:12.1', code: 1, then: 'fix' },
    { type: 'step-end', time: '2026-12-18T11:29:20.000Z', step: 'fix:12.1.1', state: 'ok', code: 0 },
    { type: 'step-end', time: '2026-12-18T11:29:52.740Z', step: 'ready:12.1', code: 1, then: 'fix' },
    { type: 'step-end', time: '2026-12-18T11:30:40.000Z', step: 'ready:12.1', state: 'ok', code: 0 },
    { type: 'step-end', time: '2026-12-18T11:31:00.000Z', step: 'merge:12.2', state: 'ok', code: 0 },
  ]
  it('a later try of the same step of the same story passed: the cause quotes the failure\'s first output line', () => {
    const first = (e) => (e.time === '2026-12-18T11:28:52.219Z' ? 'story-ready: no evidence: `src/sum.mjs` <b>x</b>\u001b[31m' : null)
    expect(causeOf(failure, log, first)).toEqual({
      cause: 'retried by the driver: ready:12.1 failed ("story-ready: no evidence: src/sum.mjs bx/b 31m"); a later try passed (ready:12.1 at 2026-12-18T11:30:40.000Z)',
      fix: "a builder fix session (fix:12.1.1), then the driver's retry", prevent: 'none needed: the retry passed' })
  })
  it('no kept output: the failure\'s own text is quoted', () => {
    expect(causeOf(failure, log).cause).toContain('("own-tests exit 1")')
  })
  it('no later pass of that story: no cause (left open; the check refuses it)', () => {
    expect(causeOf(failure, log.slice(0, 3))).toBeNull()
    expect(causeOf({ ...failure, story: '12.2', time: '2026-12-18T11:31:30.000Z' }, log)).toBeNull()
  })
  it('no story or no time: no cause', () => {
    expect(causeOf({ ...failure, story: null }, log)).toBeNull()
    expect(causeOf({ ...failure, time: 'x' }, log)).toBeNull()
  })
  it('the open rows of failure-log.mjs list', () => {
    const text = 'r-a 2026-12-18T11:28:51.000Z check 12.1 open own-tests exit 1\nr-b 2026-12-18T11:28:51.000Z check - explained x\nr-c t broker - open kit stop\n'
    expect(openRows(text).map((r) => [r.id, r.story, r.what])).toEqual([['r-a', '12.1', 'own-tests exit 1'], ['r-c', null, 'stop']]) // ` kit` is the kit mark, not the text
  })
  it('plain text: no markup or control characters, cut', () => {
    expect(plain('a `b` *c* [d](e) | f\u0007g', 200)).toBe('a b c d(e) f g')
    expect(plain('x'.repeat(300))).toHaveLength(160)
  })
})

describe('only the driver passes --open-proposals-end-list', () => {
  it('no kit script but release-report.mjs (which reads it) and drive-close.mjs (which passes it) names it', () => {
    const named = []
    for (const layer of readdirSync(KIT, { withFileTypes: true }).filter((d) => d.isDirectory())) {
      const dir = join(KIT, layer.name, '.saen')
      let names = []
      try { names = readdirSync(dir).filter((n) => /\.(mjs|js|cjs|sh)$/.test(n)) } catch { continue }
      for (const name of names) if (readFileSync(join(dir, name), 'utf8').includes('--open-proposals-end-list')) named.push(`${layer.name}/${name}`)
    }
    expect(named.sort()).toEqual(['core/drive-close.mjs', 'core/release-report.mjs'])
  })
  it('the driver\'s gate runs drive-close.mjs, not the bare check', () => {
    const drive = readFileSync(join(KIT, 'core', '.saen', 'drive.mjs'), 'utf8')
    expect(drive).toContain("node('drive-close.mjs', '--epic', e, '--log', ctx.file('log.jsonl'))")
    expect(drive).not.toContain("node('release-report.mjs', 'check'")
  })
})
