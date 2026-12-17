/**
 * process-kit-unit-stacks.test.mjs — story 113.1 DW-4b: a green unit record counts when its command is
 * commands.unitAll in every word but its stack list, and that list names only pool stacks (broker.stacks.names on the
 * default branch). builder-return.mjs `unitsCheck`, and unit-match.mjs `unitArgvs` and `poolStacks`, with real git
 * repos. Both are imported as namespaces (unit-match.mjs may be missing), so the file loads on a kit before the story:
 * the fail-before proof is the cases that count a record through unitsCheck.
 *
 * The attacks: a run that selects fewer tests (any other word changed, dropped or added), an owner's stack, a list
 * with a name twice or none, a pool the default branch does not hold.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as returns from '../../kit/core/.saen/builder-return.mjs'

const matcher = await import('../../kit/core/.saen/unit-match.mjs').catch(() => ({}))
const unitsCheck = (...args) => returns.unitsCheck(...args)
const poolStacks = (...args) => matcher.poolStacks(...args)
const unitArgvs = (...args) => matcher.unitArgvs(...args)

const ENV = { PATH: process.env.PATH ?? '', LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const FOLDER = '12-units'
const LEASED = 'node run.mjs leased t3,t2,t1 --keep-going'
const names = (n) => Array.from({ length: n }, (_, i) => `t${i + 1}`)

const scratch = []
afterAll(() => scratch.forEach((d) => rmSync(d, { recursive: true, force: true })))
const sha = (words) => createHash('sha256').update(words.join('\0')).digest('hex')
const shell = (text) => sha(['bash', '-c', text])

/** main holds the settings (unitAll and broker.stacks.names); story/12.1-a adds one code commit. */
function lab({ unitAll = LEASED, pool = names(3), afterCut = null } = {}) {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'kit-unit-stacks-')))
  scratch.push(repo)
  const git = (...args) => {
    const who = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
    const r = spawnSync('git', [...who, ...args], { cwd: repo, env: ENV, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  const commit = (files) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true })
      writeFileSync(join(repo, path), text)
    }
    git('add', '-A')
    git('commit', '-q', '-m', 'change')
    return git('rev-parse', 'HEAD')
  }
  const settings = (list) => JSON.stringify({ schemaVersion: 1, layers: ['core', 'guard'], commands: { unitAll },
    ...(list === null ? {} : { broker: { stacks: { names: list } } }) })
  git('init', '-q', '-b', 'main')
  commit({ '.saen/process.json': settings(pool) })
  git('switch', '-q', '-c', 'story/12.1-a')
  const tip = commit({ 'src/x.mjs': 'export const x = 1\n' })
  if (afterCut !== undefined && afterCut !== null) {
    git('switch', '-q', 'main')
    commit({ '.saen/process.json': settings(afterCut) })
    git('switch', '-q', 'story/12.1-a')
  }
  const system = {
    git: (top, args) => {
      const r = spawnSync('git', args, { cwd: top, env: ENV, encoding: 'utf8' })
      return { status: r.status, stdout: r.stdout ?? '' }
    },
  }
  /** The finding lines of unitsCheck at the story tip, with one green own-tests record of `argv` there. */
  const judge = (argv) => unitsCheck({ top: repo, tip, base: 'main', story: '12.1', epic: FOLDER }, system, [{
    kind: 'own-tests', exit: 0, clean: true, commit: tip, argv, summary: { pass: 3, fail: 0, skip: 0 },
  }]).lines
  return { repo, git, tip, judge, system }
}
const counts = (made, argv) => made.judge(argv).length === 0

describe('DW-4b: a unit record that differs only in its pool stacks counts', () => {
  it('the same command with fewer of the listed stacks, in the setting\'s order or the pool\'s, counts', () => {
    const made = lab()
    expect(counts(made, shell(LEASED))).toBe(true)
    expect(counts(made, shell('node run.mjs leased t3,t1 --keep-going'))).toBe(true)
    expect(counts(made, shell('node run.mjs leased t1,t3 --keep-going'))).toBe(true)
    expect(counts(made, shell('node run.mjs leased t2 --keep-going'))).toBe(true)
    expect(counts(made, shell('node run.mjs leased t1,t2,t3 --keep-going'))).toBe(true)
    expect(counts(made, sha('node run.mjs leased t2,t1 --keep-going'.split(' ')))).toBe(true)
    expect(counts(made, sha(['sh', '-c', 'node run.mjs leased t3 --keep-going']))).toBe(true)
  })

  it('a <name>= list keeps its name', () => {
    const made = lab({ unitAll: 'STACKS=t1,t2,t3 node --test tests/' })
    expect(counts(made, shell('STACKS=t2 node --test tests/'))).toBe(true)
    expect(counts(made, shell('OTHER=t2 node --test tests/'))).toBe(false)
    expect(counts(made, shell('t2 node --test tests/'))).toBe(false)
  })

  it('pool stacks the setting does not list count too, in the pool\'s order; a one-stack setting gets them', () => {
    const made = lab({ unitAll: 'node run.mjs leased t1,t2,t3 --keep-going', pool: names(10) })
    expect(counts(made, shell('node run.mjs leased t2,t3,t4 --keep-going'))).toBe(true)
    expect(counts(made, shell('node run.mjs leased t4 --keep-going'))).toBe(true)
    expect(counts(made, shell(`node run.mjs leased ${names(10).join(',')} --keep-going`))).toBe(true)
    expect(counts(made, shell('node run.mjs leased t4,t2 --keep-going'))).toBe(false)
    expect(counts(made, shell('node run.mjs leased t4,t11 --keep-going'))).toBe(false)
    const one = lab({ unitAll: 'node run.mjs leased t1 --keep-going', pool: names(4) })
    expect(counts(one, shell('node run.mjs leased t3,t4 --keep-going'))).toBe(true)
  })

  it('counts through the system a merge script passes (none: check-records.mjs\'s own)', () => {
    const made = lab({ unitAll: 'node run.mjs leased t1,t2,t3 --keep-going', pool: names(4) })
    const judged = (argv) => unitsCheck({ top: made.repo, tip: made.tip, base: 'main', story: '12.1', epic: FOLDER },
      undefined, [{ kind: 'own-tests', exit: 0, clean: true, commit: made.tip, argv, summary: { pass: 3, fail: 0, skip: 0 } }]).lines
    expect(judged(shell('node run.mjs leased t4,t3 --keep-going'))).toHaveLength(1)
    expect(judged(shell('node run.mjs leased t3,t4 --keep-going'))).toEqual([])
  })

  it('the refusal line names the setting\'s own command, and says other pool stacks count', () => {
    const lines = lab().judge(shell('node run.mjs leased t9 --keep-going'))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('no green unit record (commands.unitAll) covering')
    expect(lines[0]).toContain('; a run with its list of stacks made any of the pool stacks t1,t2,t3 also counts; run from the top folder: ')
    expect(lines[0]).toContain(`bash -c '${LEASED}'`)
    expect(lab({ pool: null }).judge(shell('x'))[0]).not.toContain('pool stacks')
  })
})

describe('DW-4b attacks: nothing that selects fewer tests, no stack outside the pool', () => {
  it('any other word changed, dropped, added or moved does not count', () => {
    const made = lab()
    for (const text of ['node run.mjs leased t3,t2 tests/one --keep-going', 'node run.mjs leased t3,t2',
      'node run.mjs leased t3,t2 --keep-going --bail', 'node run.mjs leased --keep-going t3,t2',
      'node run.mjs alone t3,t2 --keep-going', 'node run.mjs leased t3,t2  --keep-going', ' node run.mjs leased t3 --keep-going']) {
      expect(counts(made, shell(text)), text).toBe(false)
    }
  })

  it('an owner\'s stack, an unknown name, a name twice or an empty list does not count', () => {
    const made = lab()
    for (const list of ['t9', 't3,t9', 'own', 't3,own', 't3,t3', 't1,t1', '', ',', 't3,', 'T3', 't3,t2,t1,t4']) {
      const text = `node run.mjs leased ${list} --keep-going`
      expect(counts(made, shell(text)), text).toBe(false)
    }
  })

  it('a pool of more than 12 stacks: only parts of the setting\'s own list count', () => {
    const made = lab({ unitAll: 'node run.mjs leased t1,t2 --keep-going', pool: names(13) })
    expect(counts(made, shell('node run.mjs leased t2 --keep-going'))).toBe(true)
    expect(counts(made, shell('node run.mjs leased t4 --keep-going'))).toBe(false)
    expect(counts(made, shell('node run.mjs leased t2,t4 --keep-going'))).toBe(false)
  })

  it('an order that is neither the setting\'s nor the pool\'s does not count', () => {
    const made = lab({ unitAll: 'node run.mjs leased t2,t3,t1 --keep-going' })
    expect(counts(made, shell('node run.mjs leased t3,t1 --keep-going'))).toBe(true)
    expect(counts(made, shell('node run.mjs leased t2,t3 --keep-going'))).toBe(true)
    expect(counts(made, shell('node run.mjs leased t3,t2,t1 --keep-going'))).toBe(false)
    expect(counts(made, shell('node run.mjs leased t3,t2 --keep-going'))).toBe(false)
  })

  it('with no pool on the default branch only the exact command counts', () => {
    const made = lab({ pool: null })
    expect(poolStacks(made.repo, (...args) => made.system.git(made.repo, args))).toEqual([])
    expect(counts(made, shell('node run.mjs leased t3 --keep-going'))).toBe(false)
    expect(counts(made, shell(LEASED))).toBe(true)
  })

  it('a setting that lists a stack outside the pool, two lists, or more than 12 stacks: only the exact command', () => {
    const owner = lab({ unitAll: 'node run.mjs leased t9,t1 --keep-going' })
    expect(counts(owner, shell('node run.mjs leased t1 --keep-going'))).toBe(false)
    expect(counts(owner, shell('node run.mjs leased t9,t1 --keep-going'))).toBe(true)
    const two = lab({ unitAll: 'node run.mjs t1,t2 t3' })
    expect(counts(two, shell('node run.mjs t1 t3'))).toBe(false)
    expect(counts(two, shell('node run.mjs t1,t2 t3'))).toBe(true)
    const many = lab({ unitAll: `node run.mjs leased ${names(13).join(',')}`, pool: names(13) })
    expect(counts(many, shell(`node run.mjs leased ${names(12).join(',')}`))).toBe(false)
    const twelve = lab({ unitAll: `node run.mjs leased ${names(12).join(',')}`, pool: names(12) })
    expect(counts(twelve, shell(`node run.mjs leased ${names(11).join(',')}`))).toBe(true)
  })

  it('the pool is the default branch\'s, not the one the story was cut from', () => {
    const made = lab({ pool: names(4), unitAll: 'node run.mjs leased t1,t2,t3,t4', afterCut: names(3) })
    expect(poolStacks(made.repo, (...args) => made.system.git(made.repo, args))).toEqual(names(3))
    expect(counts(made, shell('node run.mjs leased t1,t2'))).toBe(false)
    expect(counts(made, shell('node run.mjs leased t1,t2,t3,t4'))).toBe(true)
  })

  it('with origin\'s default refs, their pool counts, not the local main\'s; two refs: the stacks both hold', () => {
    const made = lab({ pool: names(3) })
    const pool = () => poolStacks(made.repo, (...args) => made.system.git(made.repo, args))
    made.git('update-ref', 'refs/remotes/origin/main', 'main')
    expect(pool()).toEqual(names(3))
    made.git('switch', '-q', 'main')
    writeFileSync(join(made.repo, '.saen/process.json'), JSON.stringify({ schemaVersion: 1, layers: ['core', 'guard'],
      commands: { unitAll: LEASED }, broker: { stacks: { names: names(2) } } }))
    made.git('-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', 'commit', '-q', '-am', 'two stacks')
    made.git('update-ref', 'refs/remotes/origin/master', 'main')
    expect(pool()).toEqual(names(2))
    made.git('switch', '-q', 'story/12.1-a')
    // the setting's list holds t3, which the pool no longer has: only the exact command counts
    expect(counts(made, shell('node run.mjs leased t2,t1 --keep-going'))).toBe(false)
    expect(counts(made, shell('node run.mjs leased t3 --keep-going'))).toBe(false)
    expect(counts(made, shell(LEASED))).toBe(true)
  })
})

describe('DW-4b: the shared matcher', () => {
  it('holds the five exact forms, and with a pool every subset in two orders', () => {
    expect(unitArgvs('node --test tests/').size).toBe(5)
    expect(unitArgvs(LEASED, [])).toEqual(unitArgvs(LEASED))
    expect(unitArgvs(LEASED).has(sha(LEASED.split(' ')))).toBe(true)
    // 7 lists in the setting's order (the exact one among them), 7 in the pool's, the 3 one-stack lists in both: 11 texts
    expect(unitArgvs(LEASED, names(3)).size).toBe(5 * 11)
  })
})
