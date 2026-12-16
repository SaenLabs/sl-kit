/**
 * process-kit-story-scope-changed-test.test.mjs: story 112.7, DW-5. A `- Changed test:` item with no `old:` or `new:`
 * quote counts its first code span as a listed path and says so in one stderr line; with a quote, the 1.8.5 rule holds.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('../../kit/core/.saen/story-scope.mjs', import.meta.url))
const made = []
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })))
const ENV = { PATH: process.env.PATH ?? '', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' }

function git(dir, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8', env: { ...ENV, HOME: dir } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
}

/** A repo whose story branch changes tests/f.test.mjs (line 1 to line 2); the story lists `item` as its only file item. */
function run(item) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-scope-ct-')))
  made.push(dir)
  const repo = join(dir, 'repo')
  mkdirSync(join(repo, 'tests'), { recursive: true })
  const put = (path, text) => (mkdirSync(dirname(join(repo, path)), { recursive: true }), writeFileSync(join(repo, path), text))
  git(dir, 'init', '-q', '-b', 'main', repo)
  put('README.md', 'x\n')
  put('.saen/process.json', '{ "schemaVersion": 1 }\n')
  put('tests/f.test.mjs', 'line 1\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'base')
  git(repo, 'checkout', '-q', '-b', 'story')
  put('tests/f.test.mjs', 'line 2\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'story')
  const story = join(dir, 'STORY-9.1-a.md')
  writeFileSync(story, `# Story 9.1: a\n\n## Files\n\n${item}\n\n## Test Evidence\n\nLater.\n`)
  const r = spawnSync(process.execPath, [SCRIPT, '--story', story, '--base', 'main'], { cwd: repo, encoding: 'utf8', env: { ...ENV, HOME: dir }, timeout: 30_000 })
  return { status: r.status, out: r.stdout, err: r.stderr }
}

describe('112.7 DW-5: a Changed test item with no quote', () => {
  it('counts its first code span as a listed path, with one stderr line saying so', () => {
    const r = run('- Changed test: `tests/f.test.mjs` (a line is changed)')
    expect(r.status, r.out + r.err).toBe(0)
    expect(r.out).toContain('listed: tests/f.test.mjs')
    expect(r.err.trim().split('\n').filter((l) => /no old: or new: quote/.test(l))).toHaveLength(1)
  })

  it('with quotes, the 1.8.5 rule holds: quoted lines pass as a companion, others are outside', () => {
    const ok = run('- Changed test: `tests/f.test.mjs`, old: `line 1`, new: `line 2`')
    expect(ok.out).toContain('companion: tests/f.test.mjs (a changed test, old and new lines quoted)')
    expect(ok.err).not.toMatch(/no old: or new: quote/)
    const bad = run('- Changed test: `tests/f.test.mjs`, new: `line 3`')
    expect(bad.out).toContain('outside: tests/f.test.mjs')
    expect(bad.err).toContain('a changed line is not quoted in the story')
  })
})
