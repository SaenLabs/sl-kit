/**
 * process-kit-check-records-notes.test.mjs — story 112.36: a notes-only commit does not void a running check.
 *
 * Each case runs a real `broker.mjs run --record` (SAEN_BROKER=off) or batch-check.mjs in its own git repo and state
 * folder; the command that runs makes the commit, so HEAD moves while the check is running.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const { read, SYSTEM } = await import(join(CORE, 'check-records.mjs'))
const { readBatches } = await import(join(CORE, 'batch-records.mjs'))

const scratch = []
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true })
})
const GIT = 'git -c user.name=kit -c user.email=kit@example.invalid -c commit.gpgsign=false -c core.hooksPath=/dev/null'
const EPIC = '12-x'
const NOTES = `docs/epics/${EPIC}`
/** Shell that writes `path` and commits it. */
const commit = (path) => `mkdir -p "$(dirname '${path}')" && echo x >> '${path}' && git add -A && ${GIT} commit -q -m c`

function lab(commands = {}, more = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-notes-')))
  scratch.push(dir)
  const repo = join(dir, 'repo')
  const state = join(dir, 'state')
  for (const one of [join(repo, '.saen'), join(repo, NOTES), join(repo, 'src'), join(dir, 'home')]) {
    mkdirSync(one, { recursive: true })
  }
  mkdirSync(state, { mode: 0o700 })
  const env = { PATH: process.env.PATH, HOME: join(dir, 'home'), TMPDIR: tmpdir(), LC_ALL: 'C', SAEN_STATE_DIR: state,
    SAEN_BROKER: 'off', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
  const sh = (text) => {
    const r = spawnSync('/bin/bash', ['-ec', text], { cwd: repo, env, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`${text}: ${r.stderr}`)
    return r.stdout.trim()
  }
  writeFileSync(join(repo, '.saen', 'process.json'), JSON.stringify({ ...more, commands }))
  writeFileSync(join(repo, NOTES, 'README.md'), '# epic\n')
  writeFileSync(join(repo, 'src', 'a.js'), 'a\n')
  sh(`git init -q -b main && git add -A && ${GIT} commit -q -m base && git checkout -q -b feature/epic-${EPIC}`)
  sh(commit('src/b.js'))
  const system = { ...SYSTEM, stateDir: () => state, cwd: () => repo }
  const run = (script, args) =>
    spawnSync(process.execPath, [join(CORE, script), ...args], { cwd: repo, env, encoding: 'utf8', timeout: 60_000 })
  /** Runs `during` under --record: the record it wrote, and the commit HEAD was on at the start. */
  const recorded = (during) => {
    const head = sh('git rev-parse HEAD')
    const r = run('broker.mjs', ['run', '--record', 'light-check', '--epic', EPIC, '--', '/bin/bash', '-ec', during])
    expect(r.status, r.stderr).toBe(0)
    return { record: read({}, system).at(-1), head }
  }
  return { sh, system, run, recorded, repo, env }
}

const kept = [
  ['Markdown, JSONL and text files', [commit(`${NOTES}/HANDOFF.md`), commit(`${NOTES}/a/log.jsonl`),
    commit(`${NOTES}/_evidence/out.txt`)].join(' && ')],
  ['a removed note', `git rm -q ${NOTES}/README.md && ${GIT} commit -q -m gone`],
]
const voided = [
  ['a code file', commit('src/a.js')],
  ['a code file and a note in one commit', `echo y >> src/a.js && ${commit(`${NOTES}/n.md`)}`],
  ['a code change and its revert', `${commit('src/a.js')} && ${GIT} revert -n HEAD && ${GIT} commit -q -m back`],
  ['another file type under docs/epics', commit(`${NOTES}/data.json`)],
  ['a Markdown file outside docs/epics', commit('docs/notes.md')],
  ['a code file renamed to a note', `git mv src/a.js ${NOTES}/a.md && ${GIT} commit -q -m mv`],
  ["a link with a note's name", `ln -s ../../../src/a.js ${NOTES}/l.md && git add -A && ${GIT} commit -q -m link`],
  ['a rewrite', `${GIT} commit -q --amend -m again`],
  ['a step back', 'git reset -q --hard HEAD~1'],
  ['a checkout of another branch', `git checkout -q -b other && ${commit(`${NOTES}/n.md`)}`],
  ['a detached HEAD', `git checkout -q --detach && ${commit(`${NOTES}/n.md`)}`],
  ['a merge', `git checkout -q -b side && ${commit(`${NOTES}/s.md`)} && git checkout -q - && ` +
    `${GIT} merge -q --no-ff -m m side`],
  ['an empty commit', `${GIT} commit -q --allow-empty -m moved`],
  ['a dirty tree',`${commit(`${NOTES}/n.md`)} && echo z >> src/a.js`],
  ['an uncommitted note', `echo z >> ${NOTES}/README.md`],
]

describe('112.36: broker.mjs run --record', () => {
  it.each(kept)('stays clean over %s, and keeps the commit it started on', (_name, during) => {
    const { record, head } = lab().recorded(during)
    expect(record).toMatchObject({ clean: true, commit: head })
  })

  it.each(voided)('is voided by %s', (_name, during) => {
    const { record, head } = lab().recorded(during)
    expect(record).toMatchObject({ clean: false, commit: head })
  })
})

describe('R120: the unit suite is recorded only from the top folder', () => {
  const UNITS = 'echo units'
  const record = (l, cwd, words) => spawnSync(process.execPath,
    [join(CORE, 'broker.mjs'), 'run', '--record', 'light-check', '--epic', EPIC, '--', ...words],
    { cwd, env: l.env, encoding: 'utf8', timeout: 60_000 })

  it.each([[['bash', '-c', UNITS]], [UNITS.split(' ')]])('refused below it, with no record and no run: %j', (words) => {
    const l = lab({ unitAll: UNITS })
    const r = record(l, join(l.repo, 'src'), words)
    expect(r.status, r.stderr).toBe(1)
    expect(r.stderr).toBe(`broker: refused: the unit suite counts only from the top folder; run it from ${l.repo}\n`)
    expect(r.stdout).toBe('')
    expect(read({}, l.system)).toEqual([])
  })

  it('story 113.1 DW-4b: a run on other pool stacks, which counts as the unit suite, is refused below it too', () => {
    const l = lab({ unitAll: 'echo units t1,t2' }, { broker: { stacks: { names: ['t1', 't2', 't3'] } } })
    for (const words of [['bash', '-c', 'echo units t3'], ['echo', 'units', 't2,t3']]) {
      const r = record(l, join(l.repo, 'src'), words)
      expect(r.status, r.stderr).toBe(1)
      expect(r.stderr).toBe(`broker: refused: the unit suite counts only from the top folder; run it from ${l.repo}\n`)
    }
    expect(record(l, join(l.repo, 'src'), ['bash', '-c', 'echo units t9']).status).toBe(0) // an owner's stack: not the suite
    expect(read({}, l.system)).toHaveLength(1)
  })

  it('recorded from the top folder, also through a link; another command is recorded from below', () => {
    const l = lab({ unitShared: UNITS })
    symlinkSync(l.repo, join(l.repo, '..', 'link'))
    for (const [cwd, words] of [[l.repo, ['bash', '-c', UNITS]], [join(l.repo, '..', 'link'), ['sh', '-c', UNITS]],
      [join(l.repo, 'src'), ['bash', '-c', 'echo other']]]) {
      const r = record(l, cwd, words)
      expect(r.status, r.stderr).toBe(0)
    }
    expect(read({}, l.system)).toHaveLength(3)
  })
})

describe('112.36: the batch check', () => {
  const batch = (during) => {
    const l = lab({ unitAll: `echo units ran && ${during}` })
    const head = l.sh('git rev-parse HEAD')
    const r = l.run('batch-check.mjs', ['--epic', EPIC])
    return { l, r, head, line: readBatches({}, l.system).at(-1) }
  }

  it('stays green over a notes commit, on the commit it started on, which a later check takes as its base', () => {
    const { l, r, head, line } = batch(commit(`${NOTES}/HANDOFF.md`))
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(line).toMatchObject({ clean: true, commit: head })
    const later = l.run('batch-check.mjs', ['--epic', EPIC])
    expect(later.status, later.stdout + later.stderr).toBe(0)
    expect(later.stdout).toContain(`base ${head.slice(0, 12)} (`)
    expect(readBatches({}, l.system).at(-1)).toMatchObject({ base: head })
  })

  it('is voided by a code commit, with the same words', () => {
    const { r, line } = batch(commit('src/a.js'))
    expect(r.status).toBe(1)
    expect(r.stdout + r.stderr).toContain('the tree is not clean or HEAD moved')
    expect(line).toMatchObject({ clean: false })
  })
})
