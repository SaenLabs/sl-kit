/**
 * process-kit-rules-198.test.mjs — story 119.1 DW-4: `rules198(top, epic)` in `kit/core/.saen/rules-198.mjs` says
 * whether an epic is under the 1.9.8 rules: its Ready answer and its merge base with the default ref both at or after
 * the adopt commit (the first default-ref commit whose kit lock names 1.9.8 or later).
 *
 * The story's three cases (approved before the adopt: false; approved after: true; planned after with no Ready yet:
 * true), no 1.9.8 lock on a default ref (false), a lock that cannot be read (true), B-6 (a lock on a branch that is no
 * default ref changes nothing), a merge base before the adopt, and a Ready record dated back. Each case makes a git repo
 * in a temporary folder, with fixed commit times.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { rules198 } from '../../kit/core/.saen/rules-198.mjs'
import { childEnv } from '../setup/no-real-home.mjs'

const LOCK = join('.saen', 'process-kit.lock.json')

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})

function git(dir, args, date = '2026-01-01T12:00:00+00:00') {
  const r = spawnSync(
    'git',
    ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: dir, encoding: 'utf8', env: childEnv({ GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }) },
  )
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

function put(dir, path, content) {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), content)
}

/** Writes the files and commits them on the current branch at `day` (YYYY-MM-DD, noon UTC). */
function commit(dir, day, files, message = 'change') {
  for (const [path, text] of Object.entries(files)) put(dir, path, text)
  git(dir, ['add', '-A'], `${day}T12:00:00+00:00`)
  git(dir, ['commit', '-q', '-m', message], `${day}T12:00:00+00:00`)
}

const lock = (version) => `${JSON.stringify({ schemaVersion: 1, kitVersion: version, layers: ['core'], files: {} }, null, 2)}\n`

/** An epic README; `ready` is the Ready record's date, or null for none yet. */
const readme = (ready) => [
  '# Epic',
  '',
  '## Approvals',
  '',
  '- **Plan approved**: 2026-01-01, the owner: "the plan is fine"',
  '- **UI approved**: not needed: no screens',
  ...(ready ? [`- **Ready to implement**: ${ready}, the owner: "Ready to implement"`] : []),
  '',
].join('\n')

const epicFile = (epic) => `docs/epics/${epic}/README.md`

/** A repo on main with kit 1.9.7 from 2026-01-01; `adopt` (a day) adds the 1.9.8 lock then, unless null. */
function repo({ adopt = '2026-02-01', version = '1.9.8' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kit-rules-198-'))
  scratch.push(dir)
  git(dir, ['init', '-q', '-b', 'main'])
  commit(dir, '2026-01-01', { [LOCK]: lock('1.9.7'), 'README.md': 'x\n' }, 'kit 1.9.7')
  commit(dir, '2026-01-02', { [epicFile('5-old')]: readme('2026-01-02') }, 'epic 5 ready')
  commit(dir, '2026-01-03', { [epicFile('8-branch')]: readme(null) }, 'epic 8 planned')
  git(dir, ['branch', 'feature/epic-8-branch'])
  if (adopt !== null) commit(dir, adopt, { [LOCK]: lock(version) }, `kit ${version}`)
  return dir
}

describe('DW-4: rules198 says which rules an epic is under', () => {
  it('an epic approved before the adopt commit is false', () => {
    expect(rules198(repo(), '5-old')).toBe(false)
  })

  it('an epic approved after the adopt commit is true', () => {
    const dir = repo()
    commit(dir, '2026-02-03', { [epicFile('6-new')]: readme('2026-02-03') }, 'epic 6 ready')
    expect(rules198(dir, '6-new')).toBe(true)
    expect(rules198(dir, '5-old'), 'the older epic keeps the 1.9.7 rules on the same tip').toBe(false)
  })

  it('an epic planned after the adopt commit with no Ready answer yet is true', () => {
    const dir = repo()
    commit(dir, '2026-02-03', { [epicFile('7-planned')]: readme(null) }, 'epic 7 planned')
    expect(rules198(dir, '7-planned')).toBe(true)
    expect(rules198(dir, '9-no-folder'), 'an epic with no README at the tip has no Ready answer yet').toBe(true)
  })

  it('an epic approved on the adopt day counts as after it (the stricter rules)', () => {
    const dir = repo()
    commit(dir, '2026-02-01', { [epicFile('6-same')]: readme('2026-02-01') }, 'epic ready the same day')
    expect(rules198(dir, '6-same')).toBe(true)
  })

  it('no default ref with a 1.9.8 lock: false, with a Ready answer or none', () => {
    const dir = repo({ adopt: null })
    commit(dir, '2026-02-03', { [epicFile('6-new')]: readme('2026-02-03'), [epicFile('7-planned')]: readme(null) })
    expect([rules198(dir, '5-old'), rules198(dir, '6-new'), rules198(dir, '7-planned')]).toEqual([false, false, false])
  })

  it('a later version counts as 1.9.8 or later; an earlier one does not', () => {
    const later = repo({ version: '1.10.0' })
    commit(later, '2026-02-03', { [epicFile('7-planned')]: readme(null) })
    expect(rules198(later, '7-planned')).toBe(true)
    const earlier = repo({ version: '1.9.6' })
    commit(earlier, '2026-02-03', { [epicFile('7-planned')]: readme(null) })
    expect(rules198(earlier, '7-planned')).toBe(false)
  })

  it('B-6: a lock on a branch that is no default ref, naming 1.9.8, changes nothing', () => {
    const dir = repo({ adopt: null })
    git(dir, ['checkout', '-q', '-b', 'feature/epic-7-planned'])
    commit(dir, '2026-02-01', { [LOCK]: lock('1.9.8') }, 'the branch syncs 1.9.8')
    commit(dir, '2026-02-03', { [epicFile('7-planned')]: readme('2026-02-03') })
    expect(rules198(dir, '7-planned')).toBe(false)
    expect(rules198(dir, '5-old')).toBe(false)
  })

  it('the adopt commit is read from the default refs: a merge of the branch into main moves it to the merge', () => {
    const dir = repo({ adopt: null })
    git(dir, ['checkout', '-q', '-b', 'feature/epic-7-planned'])
    commit(dir, '2026-01-10', { [LOCK]: lock('1.9.8'), [epicFile('7-planned')]: readme('2026-01-10') }, 'epic 7 with 1.9.8')
    git(dir, ['checkout', '-q', 'main'])
    git(dir, ['merge', '-q', '--no-ff', '-m', 'merge epic 7', 'feature/epic-7-planned'], '2026-02-01T12:00:00+00:00')
    expect(rules198(dir, '7-planned', 'feature/epic-7-planned'), 'approved before the merge put 1.9.8 on main').toBe(false)
    commit(dir, '2026-02-03', { [epicFile('6-new')]: readme('2026-02-03') })
    expect(rules198(dir, '6-new')).toBe(true)
  })

  it('an epic whose merge base with the default ref is before the adopt commit is false, even with a Ready answer after it', () => {
    const dir = repo()
    git(dir, ['checkout', '-q', 'feature/epic-8-branch'])
    commit(dir, '2026-02-05', { [epicFile('8-branch')]: readme('2026-02-05') }, 'epic 8 ready')
    expect(rules198(dir, '8-branch')).toBe(false)
    git(dir, ['merge', '-q', '--no-ff', '-m', 'merge main', 'main'], '2026-02-06T12:00:00+00:00')
    expect(rules198(dir, '8-branch'), 'merged with the default branch after its Ready answer').toBe(true)
  })

  it('F-M9: an epic approved on the adopt day on a branch cut before the adopt commit stays false after it merges the default branch', () => {
    const dir = repo()
    git(dir, ['checkout', '-q', 'feature/epic-8-branch'])
    commit(dir, '2026-02-01', { [epicFile('8-branch')]: readme('2026-02-01') }, 'epic 8 ready on the adopt day')
    expect(rules198(dir, '8-branch')).toBe(false)
    git(dir, ['merge', '-q', '--no-ff', '-m', 'merge main', 'main'], '2026-02-02T12:00:00+00:00')
    expect(rules198(dir, '8-branch'), 'its Ready record was first committed without the adopt commit').toBe(false)
  })

  it('a Ready record dated back, on a branch cut after the adopt commit, is still true', () => {
    const dir = repo()
    commit(dir, '2026-02-03', { [epicFile('6-new')]: readme('2025-06-01') }, 'epic 6 ready, the date written back')
    expect(rules198(dir, '6-new')).toBe(true)
  })

  it('a lock that cannot be read is true', () => {
    const broken = repo()
    commit(broken, '2026-02-03', { [LOCK]: '{ not json' }, 'the lock is broken')
    expect(rules198(broken, '5-old')).toBe(true)
    const noVersion = repo()
    commit(noVersion, '2026-02-03', { [LOCK]: '{}\n' }, 'the lock names no version')
    expect(rules198(noVersion, '5-old')).toBe(true)
    const source = repo()
    const shallow = mkdtempSync(join(tmpdir(), 'kit-rules-198-shallow-'))
    scratch.push(shallow)
    git(tmpdir(), ['clone', '-q', '--depth', '1', '--no-local', pathToFileURL(source).href, shallow])
    expect(rules198(shallow, '5-old'), 'a shallow clone').toBe(true)
  })

  it('a bad epic name or tip is true', () => {
    const dir = repo()
    expect(rules198(dir, '../5-old')).toBe(true)
    expect(rules198(dir, '5-old', '--all')).toBe(true)
    expect(rules198(dir, '5-old', 'no-such-ref')).toBe(true)
  })

  it('the tip is read as committed: a Ready record only in the work tree does not count', () => {
    const dir = repo()
    put(dir, epicFile('5-old'), readme('2026-03-01'))
    expect(rules198(dir, '5-old')).toBe(false)
  })
})
